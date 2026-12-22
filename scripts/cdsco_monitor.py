"""
CDSCO Real-Time Legal Intelligence Monitor
Phase 2 of MedVerify's 5-Pillar Differentiation Strategy.

Modes:
  - discovery (default): Credential-free check of official CDSCO indexes,
    verifies one sample PDF, makes no BigQuery writes, and never modifies
    scripts/processed_pdfs.json.
  - staging: Explicit opt-in. Stages notice-level records and unreviewed
    candidate lines into a configured BigQuery staging table using batch
    load jobs (Sandbox-compatible, no streaming, no DML/MERGE).
"""

import argparse
import hashlib
import io
import json
import os
import re
import sys
from dataclasses import dataclass, asdict
from datetime import datetime, timezone
from typing import Dict, List, Optional, Set, Tuple
from urllib.parse import quote, unquote, urljoin, urlparse, urlunparse

import requests
from bs4 import BeautifulSoup
from dotenv import load_dotenv

load_dotenv()

# ==========================================
# Configuration
# ==========================================
TRACKER_FILE = "scripts/processed_pdfs.json"
ALLOWED_HOSTS = {"www.cdsco.gov.in", "cdsco.gov.in"}
REQUEST_TIMEOUT_SEC = 25
MAX_DOWNLOAD_BYTES = 25 * 1024 * 1024  # 25 MB cap
MAX_REDIRECTS = 5
MAX_PDF_PAGES = 100
MAX_PDF_EXTRACTED_CHARS = 500_000
MAX_PDF_CANDIDATES = 5000
PRODUCTION_TABLE_NAME = "banned_drugs_clean"

SOURCES = [
    {
        "name": "CDSCO Fixed Dose Combinations",
        "url": "https://www.cdsco.gov.in/opencms/opencms/en/Drugs/FDC/",
    },
    {
        "name": "CDSCO Gazette Notifications",
        "url": "https://www.cdsco.gov.in/opencms/opencms/en/Notifications/Gazette-Notifications/",
    },
]

HEADERS = {
    "User-Agent": "MedVerify-RegulatoryMonitor/2.1",
    "Accept": "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
}

SKIP_PHRASES = [
    "government of india", "ministry of health", "gazette", "extraordinary",
    "section 26a", "drugs and cosmetics act", "central government", "new delhi",
    "notification", "whereas", "therefore", "hereby", "schedule", "sl.no",
    "s.no", "serial", "name of", "composition", "dosage", "strength",
    "the following", "prohibited to", "manufacture", "sale or distribution",
    "fixed dose", "fdc", "page", "dated", "vide", "published", "registered",
    "printed by", "price", "rupee", "part ii", "part iii", "official gazette",
]

AMBIGUOUS_OR_DRAFT_MARKERS = [
    "draft", "corrigendum", "amendment", "restriction", "restricted",
    "proposed", "comments invited", "public notice", "clarification",
]


@dataclass
class NoticeItem:
    source_name: str
    source_page: str
    title: str
    release_date: str
    download_id: str
    download_url: str

    @property
    def doc_key(self) -> str:
        basis = f"{self.source_page}|{self.download_id or self.download_url}"
        return hashlib.sha256(basis.encode("utf-8")).hexdigest()[:32]


@dataclass
class SourceResult:
    source_name: str
    source_url: str
    status: str  # ok | source_failure | unexpected_structure
    notices: List[NoticeItem]
    error: Optional[str] = None


# ==========================================
# URL & Security Helpers
# ==========================================
def encode_url_path(raw_url: str) -> str:
    """Percent-encode URL path without double-encoding already encoded segments."""
    parsed = urlparse(raw_url)
    clean_path = quote(unquote(parsed.path), safe="/:@-._~!$&'()*+,;=")
    return urlunparse(parsed._replace(path=clean_path))


def validate_cdsco_url(url: str) -> str:
    """Ensure URL uses HTTPS and an approved CDSCO host."""
    parsed = urlparse(url)
    if parsed.scheme.lower() != "https":
        raise ValueError(f"Unapproved URL scheme (must be https): {url}")
    host = (parsed.hostname or "").lower()
    if host not in ALLOWED_HOSTS:
        raise ValueError(f"Unapproved host '{host}' in URL: {url}")
    return url


def validate_relay_url(relay_url: str) -> str:
    """Ensure configured relay URL is HTTPS (or localhost for local testing)."""
    parsed = urlparse(relay_url)
    host = (parsed.hostname or "").lower()
    if parsed.scheme.lower() == "https":
        return relay_url
    if parsed.scheme.lower() == "http" and host in {"127.0.0.1", "localhost"}:
        return relay_url
    raise ValueError(f"Unapproved CDSCO_RELAY_URL (must be https): {relay_url}")


def redact_relay_secrets(text: str) -> str:
    """Redact CDSCO_RELAY_URL and its host/path so exception logs cannot leak them."""
    relay_url = os.getenv("CDSCO_RELAY_URL", "").strip()
    if not relay_url:
        return text
    masked = text.replace(relay_url, "[REDACTED_RELAY_URL]")
    parsed = urlparse(relay_url)
    if parsed.hostname:
        masked = masked.replace(parsed.hostname, "[REDACTED_RELAY_HOST]")
    if parsed.path and parsed.path != "/":
        masked = masked.replace(parsed.path, "[REDACTED_RELAY_PATH]")
    return masked


def safe_log_str(value: object) -> str:
    """Escape untrusted URLs/errors and redact relay secrets before stdout logging."""
    return repr(redact_relay_secrets(str(value)))


def safe_get(
    session: requests.Session,
    url: str,
    timeout: int = REQUEST_TIMEOUT_SEC,
    max_bytes: int = MAX_DOWNLOAD_BYTES,
) -> requests.Response:
    """Perform HTTPS GET (directly or via authenticated regional relay) with host validation."""
    encoded = encode_url_path(url)
    validate_cdsco_url(encoded)

    relay_url = os.getenv("CDSCO_RELAY_URL", "").strip()
    if relay_url:
        validate_relay_url(relay_url)
        req_headers = dict(HEADERS)
        relay_secret = os.getenv("CDSCO_RELAY_SECRET", "").strip()
        if relay_secret:
            req_headers["x-relay-secret"] = relay_secret
        try:
            resp = session.get(
                relay_url,
                params={"url": encoded},
                headers=req_headers,
                timeout=timeout,
                verify=True,
                allow_redirects=False,
                stream=True,
            )
            resp.raise_for_status()
        except Exception as exc:
            raise requests.RequestException(redact_relay_secrets(str(exc))) from None
        final_target = resp.headers.get("X-Final-Url") or resp.headers.get("x-final-url") or encoded
        validate_cdsco_url(final_target)
        resp.url = final_target
    else:
        current_url = encoded
        for _ in range(MAX_REDIRECTS + 1):
            resp = session.get(
                current_url,
                headers=HEADERS,
                timeout=timeout,
                verify=True,
                allow_redirects=False,
                stream=True,
            )
            for hist in getattr(resp, "history", []) or []:
                validate_cdsco_url(hist.url)
            if 300 <= getattr(resp, "status_code", 200) < 400:
                location = resp.headers.get("Location") or resp.headers.get("location")
                resp.close()
                if not location:
                    raise ValueError("Redirect without Location header")
                current_url = validate_cdsco_url(encode_url_path(urljoin(current_url, location)))
                continue
            break
        else:
            raise ValueError(f"Too many redirects (> {MAX_REDIRECTS})")
        validate_cdsco_url(resp.url)
        resp.raise_for_status()

    content_length = resp.headers.get("Content-Length")
    if content_length and int(content_length) > max_bytes:
        resp.close()
        raise ValueError(f"Response exceeds max size ({content_length} > {max_bytes} bytes)")

    chunks = []
    total = 0
    for chunk in resp.iter_content(chunk_size=65536):
        if chunk:
            total += len(chunk)
            if total > max_bytes:
                resp.close()
                raise ValueError(f"Download exceeded max size of {max_bytes} bytes")
            chunks.append(chunk)
    resp._content = b"".join(chunks)
    return resp


# ==========================================
# Tracker (only modified in staging mode)
# ==========================================
def load_tracker(tracker_file: str = TRACKER_FILE) -> Dict[str, str]:
    """Load processed doc_key -> content_hash mapping (supports legacy list format)."""
    if not os.path.exists(tracker_file):
        return {}
    with open(tracker_file, "r", encoding="utf-8") as f:
        data = json.load(f)
    processed = data.get("processed", {})
    if isinstance(processed, list):
        return {item: "" for item in processed}
    if isinstance(processed, dict):
        return dict(processed)
    return {}


def save_tracker(processed: Dict[str, str], tracker_file: str = TRACKER_FILE) -> None:
    os.makedirs(os.path.dirname(tracker_file), exist_ok=True)
    with open(tracker_file, "w", encoding="utf-8") as f:
        json.dump(
            {
                "processed": processed,
                "last_run": datetime.now(timezone.utc).isoformat(),
            },
            f,
            indent=2,
        )


# ==========================================
# CDSCO Discovery & PDF Download
# ==========================================
def _extract_download_id(href: str) -> str:
    parsed = urlparse(href)
    if "num_id=" in parsed.query:
        for part in parsed.query.split("&"):
            if part.startswith("num_id="):
                return part.split("=", 1)[1]
    return ""


def _is_notice_link(href: str) -> bool:
    lower = href.lower()
    if lower.endswith(".pdf"):
        return True
    if "download_file_division.jsp" in lower and "num_id=" in lower:
        return True
    return False


def _find_header_indices(table) -> Tuple[Optional[int], Optional[int]]:
    """Map title and release_date column indices from table headers."""
    header_row = None
    for tr in table.find_all("tr"):
        if tr.find_all("th"):
            header_row = tr
            break
    if not header_row:
        return None, None

    headers = [th.get_text(" ", strip=True).lower() for th in header_row.find_all(["th", "td"])]
    title_idx: Optional[int] = None
    date_idx: Optional[int] = None

    for idx, h in enumerate(headers):
        if title_idx is None and any(k in h for k in ("title", "subject", "notification", "particulars", "description", "circular", "name")):
            if not any(s in h for s in ("sl", "s.no", "serial")):
                title_idx = idx
        if date_idx is None and any(k in h for k in ("date", "release", "issued", "published")):
            date_idx = idx
    return title_idx, date_idx


def parse_notices_from_html(html: str, response_url: str, source_name: str) -> Tuple[List[NoticeItem], bool]:
    """
    Parse notice rows from CDSCO index HTML.
    Returns (notices, has_expected_structure).
    """
    soup = BeautifulSoup(html, "html.parser")
    tables = soup.find_all("table")
    notices: List[NoticeItem] = []
    seen_urls: Set[str] = set()

    for table in tables:
        title_idx, date_idx = _find_header_indices(table)
        for row in table.find_all("tr"):
            if row.find_all("th") and not row.find_all("td"):
                continue
            links = [a for a in row.find_all("a", href=True) if _is_notice_link(a["href"].strip())]
            if not links:
                continue
            cells = [td.get_text(" ", strip=True) for td in row.find_all(["td", "th"])]
            row_text = " | ".join(c for c in cells if c)
            for a in links:
                raw_href = a["href"].strip()
                abs_url = encode_url_path(urljoin(response_url, raw_href))
                if abs_url in seen_urls:
                    continue
                seen_urls.add(abs_url)

                link_text = a.get_text(" ", strip=True)
                if title_idx is not None and title_idx < len(cells) and cells[title_idx]:
                    title = cells[title_idx]
                elif link_text and not re.fullmatch(r"\d+", link_text) and link_text.lower() not in {"download", "view", "pdf", "click here"}:
                    title = link_text
                else:
                    non_serial = [c for c in cells if c and not re.fullmatch(r"\d+", c) and c.lower() not in {"download", "view", "pdf", "click here"}]
                    title = non_serial[0] if non_serial else (link_text or "Untitled Notice")

                release_date = ""
                if date_idx is not None and date_idx < len(cells) and cells[date_idx]:
                    date_match = re.search(r"\b(\d{1,2}[-/]\d{1,2}[-/]\d{2,4}|\d{4}-\d{2}-\d{2})\b", cells[date_idx])
                    release_date = date_match.group(1) if date_match else cells[date_idx]
                else:
                    date_match = re.search(r"\b(\d{1,2}[-/]\d{1,2}[-/]\d{2,4}|\d{4}-\d{2}-\d{2})\b", row_text)
                    release_date = date_match.group(1) if date_match else ""

                notices.append(
                    NoticeItem(
                        source_name=source_name,
                        source_page=response_url,
                        title=title[:300],
                        release_date=release_date,
                        download_id=_extract_download_id(abs_url),
                        download_url=abs_url,
                    )
                )

    has_expected_structure = len(tables) > 0
    return notices, has_expected_structure


def fetch_source_notices(session: requests.Session, source: Dict[str, str]) -> SourceResult:
    """Fetch and parse notices from one CDSCO index page."""
    try:
        resp = safe_get(session, source["url"])
    except Exception as e:
        return SourceResult(
            source_name=source["name"],
            source_url=source["url"],
            status="source_failure",
            notices=[],
            error=redact_relay_secrets(str(e)),
        )

    notices, has_structure = parse_notices_from_html(resp.text, resp.url, source["name"])
    if not has_structure:
        return SourceResult(
            source_name=source["name"],
            source_url=source["url"],
            status="unexpected_structure",
            notices=[],
            error="No <table> notice structure found on page",
        )

    return SourceResult(
        source_name=source["name"],
        source_url=source["url"],
        status="ok",
        notices=notices,
    )


def download_pdf_bytes(session: requests.Session, download_url: str) -> Tuple[bytes, str]:
    """
    Download PDF bytes from a direct PDF link or an HTML wrapper with an <iframe>.
    Validates %PDF- signature before returning.
    Returns (pdf_bytes, final_pdf_url).
    """
    resp = safe_get(session, download_url)
    content = resp.content
    content_type = resp.headers.get("Content-Type", "").lower()

    if content.startswith(b"%PDF-"):
        return content, resp.url

    # Check if it's an HTML wrapper containing an iframe pointing to the PDF
    if "html" in content_type or content.lstrip().startswith(b"<"):
        soup = BeautifulSoup(resp.text, "html.parser")
        iframe = soup.find("iframe", src=True)
        if not iframe:
            raise ValueError(f"HTML wrapper at {resp.url} has no <iframe src=...>")
        iframe_url = encode_url_path(urljoin(resp.url, iframe["src"].strip()))
        pdf_resp = safe_get(session, iframe_url)
        if not pdf_resp.content.startswith(b"%PDF-"):
            raise ValueError(f"Iframe target {pdf_resp.url} did not return valid %PDF- bytes")
        return pdf_resp.content, pdf_resp.url

    raise ValueError(f"Response from {resp.url} is neither %PDF- nor an HTML iframe wrapper")


# ==========================================
# PDF Parsing
# ==========================================
def is_likely_drug_name(line: str) -> bool:
    line = line.strip()
    if len(line) < 5 or len(line) > 250:
        return False
    lower = line.lower()
    if any(skip in lower for skip in SKIP_PHRASES):
        return False
    if re.match(r"^[\d\.\,\s\-]+$", line):
        return False
    words = re.findall(r"[a-zA-Z]{4,}", line)
    return len(words) >= 1


def extract_candidates_from_pdf_bytes(pdf_bytes: bytes) -> Tuple[List[str], str]:
    """
    Extract candidate drug lines from validated PDF bytes.
    Returns (sorted_candidates, review_status).
    """
    if not pdf_bytes.startswith(b"%PDF-"):
        raise ValueError("Invalid PDF signature")

    import pdfplumber

    candidates: Set[str] = set()
    extracted_chars = 0
    full_text_lower = ""

    with pdfplumber.open(io.BytesIO(pdf_bytes)) as pdf:
        if len(pdf.pages) > MAX_PDF_PAGES:
            raise ValueError(f"PDF exceeds max page limit ({len(pdf.pages)} > {MAX_PDF_PAGES})")
        text_chunks: List[str] = []
        for page in pdf.pages:
            text = page.extract_text() or ""
            extracted_chars += len(text.strip())
            if extracted_chars > MAX_PDF_EXTRACTED_CHARS:
                raise ValueError(f"PDF extracted text exceeds limit ({extracted_chars} > {MAX_PDF_EXTRACTED_CHARS})")
            text_chunks.append(text.lower())
            for line in text.split("\n"):
                clean = re.sub(r"^\s*[\d]+[\.\)]\s*", "", line).strip()
                clean = re.sub(r"^\s*[ivxIVX]+[\.\)]\s*", "", clean).strip()
                if is_likely_drug_name(clean):
                    candidates.add(clean)
                    if len(candidates) > MAX_PDF_CANDIDATES:
                        raise ValueError(f"PDF candidate count exceeds limit ({MAX_PDF_CANDIDATES})")
        full_text_lower = " ".join(text_chunks)

    if extracted_chars < 20:
        return [], "needs_manual_review_scanned"
    if any(marker in full_text_lower for marker in AMBIGUOUS_OR_DRAFT_MARKERS):
        return sorted(candidates), "needs_manual_review_ambiguous"
    if not candidates:
        return [], "needs_manual_review_no_candidates"
    return sorted(candidates), "pending_review"


# ==========================================
# BigQuery Staging (Batch Load Only)
# ==========================================
def get_staging_config() -> Dict[str, str]:
    project = os.getenv("BIGQUERY_PROJECT", "").strip()
    dataset = os.getenv("BIGQUERY_DATASET", "").strip()
    location = os.getenv("BIGQUERY_LOCATION", "").strip()
    table = os.getenv("BIGQUERY_STAGING_TABLE", "").strip()

    missing = [
        name
        for name, val in [
            ("BIGQUERY_PROJECT", project),
            ("BIGQUERY_DATASET", dataset),
            ("BIGQUERY_LOCATION", location),
            ("BIGQUERY_STAGING_TABLE", table),
        ]
        if not val
    ]
    if missing:
        raise ValueError(f"Missing required staging env vars: {', '.join(missing)}")
    if table == PRODUCTION_TABLE_NAME or table.endswith(f".{PRODUCTION_TABLE_NAME}"):
        raise ValueError(f"Refusing to write to production table '{PRODUCTION_TABLE_NAME}'")

    return {
        "project": project,
        "dataset": dataset,
        "location": location,
        "table": table,
        "full_table_id": f"{project}.{dataset}.{table}",
    }


def get_bigquery_client(project_id: str, location: str):
    from google.cloud import bigquery
    from google.oauth2 import service_account

    gcp_json = os.getenv("GCP_JSON_KEY", "").strip()
    if not gcp_json:
        raise ValueError("GCP_JSON_KEY not found in environment")
    creds = service_account.Credentials.from_service_account_info(
        json.loads(gcp_json, strict=False),
        scopes=["https://www.googleapis.com/auth/cloud-platform"],
    )
    return bigquery.Client(credentials=creds, project=project_id, location=location)


def validate_staging_table(client, full_table_id: str) -> None:
    """Verify staging table exists and has required columns."""
    table = client.get_table(full_table_id)
    existing_cols = {field.name for field in table.schema}
    required_cols = {
        "doc_key", "content_hash", "source_name", "source_page",
        "title", "release_date", "download_id", "download_url",
        "review_status", "candidate_drugs", "ingested_at", "load_job_id",
    }
    missing = required_cols - existing_cols
    if missing:
        raise ValueError(f"Staging table {full_table_id} missing columns: {sorted(missing)}")


def fetch_existing_staged_hashes(client, full_table_id: str) -> Dict[str, Set[str]]:
    """Return mapping of doc_key -> set of content_hash already in staging."""
    query = f"SELECT doc_key, content_hash FROM `{full_table_id}`"
    rows = client.query(query).result()
    existing: Dict[str, Set[str]] = {}
    for row in rows:
        existing.setdefault(row["doc_key"], set()).add(row["content_hash"])
    return existing


def stage_notice_batch(client, full_table_id: str, location: str, row: Dict) -> str:
    """Load a single notice record via BigQuery batch load job and verify readability."""
    from google.cloud import bigquery

    job_id = f"cdsco_stage_{row['doc_key'][:16]}_{row['content_hash'][:12]}"
    schema = [
        bigquery.SchemaField("doc_key", "STRING", mode="REQUIRED"),
        bigquery.SchemaField("content_hash", "STRING", mode="REQUIRED"),
        bigquery.SchemaField("source_name", "STRING"),
        bigquery.SchemaField("source_page", "STRING"),
        bigquery.SchemaField("title", "STRING"),
        bigquery.SchemaField("release_date", "STRING"),
        bigquery.SchemaField("download_id", "STRING"),
        bigquery.SchemaField("download_url", "STRING"),
        bigquery.SchemaField("review_status", "STRING", mode="REQUIRED"),
        bigquery.SchemaField("candidate_drugs", "STRING"),
        bigquery.SchemaField("ingested_at", "TIMESTAMP", mode="REQUIRED"),
        bigquery.SchemaField("load_job_id", "STRING", mode="REQUIRED"),
    ]
    row["load_job_id"] = job_id
    job_config = bigquery.LoadJobConfig(
        schema=schema,
        write_disposition=bigquery.WriteDisposition.WRITE_APPEND,
    )
    job = client.load_table_from_json(
        [row], full_table_id, job_id=job_id, location=location, job_config=job_config
    )
    job.result()

    verify_query = (
        f"SELECT COUNT(1) AS cnt FROM `{full_table_id}` "
        f"WHERE doc_key = @doc_key AND content_hash = @content_hash"
    )
    verify_cfg = bigquery.QueryJobConfig(
        query_parameters=[
            bigquery.ScalarQueryParameter("doc_key", "STRING", row["doc_key"]),
            bigquery.ScalarQueryParameter("content_hash", "STRING", row["content_hash"]),
        ]
    )
    verify_rows = list(client.query(verify_query, job_config=verify_cfg).result())
    if not verify_rows or verify_rows[0]["cnt"] < 1:
        raise RuntimeError(f"Load job {job_id} completed but row not readable in {full_table_id}")
    return job_id


# ==========================================
# Pipeline Runners
# ==========================================
def run_discovery(session: Optional[requests.Session] = None) -> int:
    """Credential-free discovery mode. Never writes BigQuery or processed_pdfs.json."""
    sess = session or requests.Session()
    results = [fetch_source_notices(sess, src) for src in SOURCES]

    total_notices = 0
    failures = 0
    samples_verified = 0

    for res in results:
        if res.status != "ok":
            failures += 1
            print(f"[FAIL] {res.source_name}: {res.status} ({safe_log_str(res.error)})")
        else:
            total_notices += len(res.notices)
            print(f"[OK] {res.source_name}: {len(res.notices)} notice(s) found")

    # Verify one sample PDF per healthy source that has notices
    for res in results:
        if res.status == "ok" and res.notices:
            sample = res.notices[0]
            try:
                pdf_bytes, final_url = download_pdf_bytes(sess, sample.download_url)
                candidates, review_status = extract_candidates_from_pdf_bytes(pdf_bytes)
                samples_verified += 1
                print(
                    f"[SAMPLE VERIFIED] source={res.source_name!r} title={sample.title!r} "
                    f"date={sample.release_date!r} url={safe_log_str(final_url)} "
                    f"bytes={len(pdf_bytes)} pdf_verified=True review_status={review_status} "
                    f"candidates={len(candidates)}"
                )
            except Exception as e:
                failures += 1
                print(f"[SAMPLE FAIL] source={res.source_name!r} {safe_log_str(sample.download_url)}: {safe_log_str(e)}")

    print(
        f"SUMMARY mode=discovery sources={len(SOURCES)} notices={total_notices} "
        f"samples_verified={samples_verified} failures={failures}"
    )
    return 1 if failures > 0 else 0


def run_staging(
    session: Optional[requests.Session] = None,
    bq_client=None,
    tracker_file: str = TRACKER_FILE,
) -> int:
    """Opt-in staging mode. Batch loads new/changed notices into BigQuery staging."""
    sess = session or requests.Session()
    cfg = get_staging_config()
    client = bq_client or get_bigquery_client(cfg["project"], cfg["location"])
    validate_staging_table(client, cfg["full_table_id"])
    existing_staged = fetch_existing_staged_hashes(client, cfg["full_table_id"])
    tracker = load_tracker(tracker_file)

    results = [fetch_source_notices(sess, src) for src in SOURCES]
    failures = sum(1 for r in results if r.status != "ok")
    if failures:
        for r in results:
            if r.status != "ok":
                print(f"[FAIL] {r.source_name}: {r.status} ({safe_log_str(r.error)})")

    notices_found = sum(len(r.notices) for r in results if r.status == "ok")
    pdfs_verified = 0
    rows_staged = 0
    duplicates_skipped = 0

    for res in results:
        if res.status != "ok":
            continue
        for notice in res.notices:
            try:
                pdf_bytes, final_url = download_pdf_bytes(sess, notice.download_url)
                pdfs_verified += 1
                content_hash = hashlib.sha256(pdf_bytes).hexdigest()

                if content_hash in existing_staged.get(notice.doc_key, set()):
                    duplicates_skipped += 1
                    tracker[notice.doc_key] = content_hash
                    continue

                candidates, review_status = extract_candidates_from_pdf_bytes(pdf_bytes)
                row = {
                    "doc_key": notice.doc_key,
                    "content_hash": content_hash,
                    "source_name": notice.source_name,
                    "source_page": notice.source_page,
                    "title": notice.title,
                    "release_date": notice.release_date,
                    "download_id": notice.download_id,
                    "download_url": final_url,
                    "review_status": review_status,
                    "candidate_drugs": json.dumps(candidates),
                    "ingested_at": datetime.now(timezone.utc).isoformat(),
                    "load_job_id": "",
                }
                stage_notice_batch(client, cfg["full_table_id"], cfg["location"], row)
                existing_staged.setdefault(notice.doc_key, set()).add(content_hash)
                tracker[notice.doc_key] = content_hash
                rows_staged += 1
            except Exception as e:
                failures += 1
                print(f"[ERROR] Failed processing {safe_log_str(notice.download_url)}: {safe_log_str(e)}")

    save_tracker(tracker, tracker_file)
    print(
        f"SUMMARY mode=staging sources={len(SOURCES)} notices={notices_found} "
        f"pdfs_verified={pdfs_verified} rows_staged={rows_staged} "
        f"duplicates_skipped={duplicates_skipped} failures={failures}"
    )
    return 1 if failures > 0 else 0


def main(argv: Optional[List[str]] = None) -> int:
    parser = argparse.ArgumentParser(description="MedVerify CDSCO Monitor")
    parser.add_argument(
        "--mode",
        choices=["discovery", "staging"],
        default=os.getenv("CDSCO_MODE", "discovery"),
        help="Execution mode (default: discovery)",
    )
    args = parser.parse_args(argv)

    if args.mode == "discovery":
        return run_discovery()
    return run_staging()


if __name__ == "__main__":
    sys.exit(main())
