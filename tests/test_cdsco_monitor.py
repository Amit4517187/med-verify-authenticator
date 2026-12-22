import json
from types import SimpleNamespace
from unittest.mock import MagicMock

import pytest

from scripts import cdsco_monitor as cm


def _make_response(url, content=b"", text="", status_code=200, headers=None, history=None):
    resp = MagicMock()
    resp.url = url
    resp.content = content
    resp.text = text or (content.decode("utf-8", errors="ignore") if isinstance(content, bytes) else "")
    resp.status_code = status_code
    resp.headers = headers or {}
    resp.history = history or []
    resp.raise_for_status = MagicMock()
    if status_code >= 400:
        resp.raise_for_status.side_effect = Exception(f"HTTP {status_code}")
    resp.iter_content = MagicMock(return_value=[content] if content else [])
    return resp


def test_parse_notices_jsp_direct_pdf_and_ignores_unrelated():
    html = """
    <html><body>
      <nav><a href="/opencms/opencms/en/About/brochure.pdf">About Brochure</a></nav>
      <table>
        <tr>
          <td>1</td>
          <td>FDC Notification 2025</td>
          <td>12-03-2025</td>
          <td><a href="download_file_division.jsp?num_id=MTIzNA==">Download</a></td>
        </tr>
        <tr>
          <td>2</td>
          <td>Gazette Direct PDF</td>
          <td>2025-04-01</td>
          <td><a href="/opencms/export/sites/default/my file.pdf">View</a></td>
        </tr>
        <tr>
          <td>3</td>
          <td>Unrelated link</td>
          <td>2025-04-02</td>
          <td><a href="/opencms/opencms/en/Contact/">Contact Us</a></td>
        </tr>
      </table>
    </body></html>
    """
    notices, has_structure = cm.parse_notices_from_html(
        html,
        "https://www.cdsco.gov.in/opencms/opencms/en/Drugs/FDC/",
        "CDSCO FDC",
    )
    assert has_structure is True
    assert len(notices) == 2
    assert notices[0].download_id == "MTIzNA=="
    assert notices[0].release_date == "12-03-2025"
    assert "download_file_division.jsp?num_id=MTIzNA==" in notices[0].download_url
    assert notices[1].download_url.endswith("my%20file.pdf")
    assert notices[1].release_date == "2025-04-01"


def test_download_pdf_jsp_iframe_and_direct_pdf():
    jsp_url = "https://www.cdsco.gov.in/opencms/opencms/en/Drugs/FDC/download_file_division.jsp?num_id=123"
    iframe_pdf_url = "https://www.cdsco.gov.in/opencms/export/sites/default/sample%20doc.pdf"
    fake_pdf = b"%PDF-1.4\n1 0 obj\n<<>>\nendobj\n"

    session = MagicMock()
    session.get.side_effect = [
        _make_response(
            jsp_url,
            text='<html><iframe src="/opencms/export/sites/default/sample doc.pdf"></iframe></html>',
            headers={"Content-Type": "text/html"},
        ),
        _make_response(iframe_pdf_url, content=fake_pdf, headers={"Content-Type": "application/pdf"}),
    ]

    pdf_bytes, final_url = cm.download_pdf_bytes(session, jsp_url)
    assert pdf_bytes.startswith(b"%PDF-")
    assert final_url == iframe_pdf_url


def test_unapproved_redirect_rejected():
    session = MagicMock()
    bad_hist = SimpleNamespace(url="https://evil.example.com/phish.pdf")
    session.get.return_value = _make_response(
        "https://www.cdsco.gov.in/a.pdf",
        content=b"%PDF-1.4",
        history=[bad_hist],
    )
    with pytest.raises(ValueError, match="Unapproved host"):
        cm.safe_get(session, "https://www.cdsco.gov.in/a.pdf")


def test_direct_mode_rejects_redirect_before_following(monkeypatch):
    monkeypatch.delenv("CDSCO_RELAY_URL", raising=False)
    session = MagicMock()
    session.get.return_value = _make_response(
        "https://www.cdsco.gov.in/start",
        status_code=302,
        headers={"Location": "http://169.254.169.254/latest/meta-data/"},
    )
    with pytest.raises(ValueError, match="Unapproved URL scheme"):
        cm.safe_get(session, "https://www.cdsco.gov.in/start")
    assert session.get.call_count == 1
    assert session.get.call_args.kwargs["allow_redirects"] is False


def test_relay_error_redacts_secret_relay_url(monkeypatch):
    monkeypatch.setenv("CDSCO_RELAY_URL", "https://secret-relay.example.com/api/hidden-endpoint")
    session = MagicMock()
    session.get.side_effect = cm.requests.exceptions.ConnectionError(
        "HTTPSConnectionPool(host='secret-relay.example.com', port=443): Max retries exceeded with /api/hidden-endpoint"
    )
    with pytest.raises(cm.requests.RequestException) as exc_info:
        cm.safe_get(session, "https://www.cdsco.gov.in/a.pdf")
    msg = str(exc_info.value)
    assert "secret-relay.example.com" not in msg
    assert "/api/hidden-endpoint" not in msg


def test_pdf_page_limit_enforced(monkeypatch):
    import pdfplumber
    fake_pdf = MagicMock()
    fake_pdf.pages = [MagicMock()] * (cm.MAX_PDF_PAGES + 1)
    ctx = MagicMock()
    ctx.__enter__.return_value = fake_pdf
    monkeypatch.setattr(pdfplumber, "open", lambda *_a, **_kw: ctx)
    with pytest.raises(ValueError, match="max page limit"):
        cm.extract_candidates_from_pdf_bytes(b"%PDF-1.4\n")


def test_http_failure_vs_healthy_no_new_notices():
    session = MagicMock()
    session.get.side_effect = Exception("Connection timed out")
    res_fail = cm.fetch_source_notices(session, cm.SOURCES[0])
    assert res_fail.status == "source_failure"

    session.get.side_effect = None
    session.get.return_value = _make_response(
        cm.SOURCES[0]["url"],
        text="<html><body><table><tr><th>Title</th></tr></table></body></html>",
    )
    res_ok = cm.fetch_source_notices(session, cm.SOURCES[0])
    assert res_ok.status == "ok"
    assert res_ok.notices == []


def test_invalid_pdf_rejected():
    session = MagicMock()
    session.get.return_value = _make_response(
        "https://www.cdsco.gov.in/bad.pdf",
        content=b"NOT_A_PDF_BYTES",
        headers={"Content-Type": "application/pdf"},
    )
    with pytest.raises(ValueError, match="neither %PDF- nor an HTML iframe wrapper"):
        cm.download_pdf_bytes(session, "https://www.cdsco.gov.in/bad.pdf")


def test_staging_load_failure_leaves_tracker_unchanged(tmp_path, monkeypatch):
    tracker_path = tmp_path / "processed_pdfs.json"
    tracker_path.write_text(json.dumps({"processed": {}, "last_run": ""}))

    monkeypatch.setenv("BIGQUERY_PROJECT", "proj")
    monkeypatch.setenv("BIGQUERY_DATASET", "ds")
    monkeypatch.setenv("BIGQUERY_LOCATION", "US")
    monkeypatch.setenv("BIGQUERY_STAGING_TABLE", "cdsco_staging")

    notice = cm.NoticeItem(
        source_name="CDSCO FDC",
        source_page=cm.SOURCES[0]["url"],
        title="Test Notice",
        release_date="01-01-2025",
        download_id="1",
        download_url="https://www.cdsco.gov.in/test.pdf",
    )
    monkeypatch.setattr(
        cm,
        "fetch_source_notices",
        lambda s, src: cm.SourceResult(src["name"], src["url"], "ok", [notice] if src == cm.SOURCES[0] else []),
    )
    monkeypatch.setattr(cm, "download_pdf_bytes", lambda s, u: (b"%PDF-1.4\n", u))
    monkeypatch.setattr(cm, "extract_candidates_from_pdf_bytes", lambda b: (["Drug A"], "pending_review"))
    monkeypatch.setattr(cm, "validate_staging_table", lambda c, t: None)
    monkeypatch.setattr(cm, "fetch_existing_staged_hashes", lambda c, t: {})
    monkeypatch.setattr(cm, "stage_notice_batch", MagicMock(side_effect=RuntimeError("BQ load failed")))

    rc = cm.run_staging(session=MagicMock(), bq_client=MagicMock(), tracker_file=str(tracker_path))
    assert rc == 1
    saved = json.loads(tracker_path.read_text())
    assert saved["processed"] == {}


def test_reprocessing_identical_content_skips_duplicate(tmp_path, monkeypatch):
    tracker_path = tmp_path / "processed_pdfs.json"
    tracker_path.write_text(json.dumps({"processed": {}, "last_run": ""}))

    monkeypatch.setenv("BIGQUERY_PROJECT", "proj")
    monkeypatch.setenv("BIGQUERY_DATASET", "ds")
    monkeypatch.setenv("BIGQUERY_LOCATION", "US")
    monkeypatch.setenv("BIGQUERY_STAGING_TABLE", "cdsco_staging")

    notice = cm.NoticeItem(
        source_name="CDSCO FDC",
        source_page=cm.SOURCES[0]["url"],
        title="Test Notice",
        release_date="01-01-2025",
        download_id="1",
        download_url="https://www.cdsco.gov.in/test.pdf",
    )
    pdf_bytes = b"%PDF-1.4\nidentical"
    import hashlib
    content_hash = hashlib.sha256(pdf_bytes).hexdigest()

    monkeypatch.setattr(
        cm,
        "fetch_source_notices",
        lambda s, src: cm.SourceResult(src["name"], src["url"], "ok", [notice] if src == cm.SOURCES[0] else []),
    )
    monkeypatch.setattr(cm, "download_pdf_bytes", lambda s, u: (pdf_bytes, u))
    monkeypatch.setattr(cm, "validate_staging_table", lambda c, t: None)
    monkeypatch.setattr(cm, "fetch_existing_staged_hashes", lambda c, t: {notice.doc_key: {content_hash}})
    stage_mock = MagicMock()
    monkeypatch.setattr(cm, "stage_notice_batch", stage_mock)

    rc = cm.run_staging(session=MagicMock(), bq_client=MagicMock(), tracker_file=str(tracker_path))
    assert rc == 0
    stage_mock.assert_not_called()


def test_readback_or_tracker_failure_then_retry_stages_once(tmp_path, monkeypatch):
    tracker_path = tmp_path / "processed_pdfs.json"
    tracker_path.write_text(json.dumps({"processed": {}, "last_run": ""}))

    monkeypatch.setenv("BIGQUERY_PROJECT", "proj")
    monkeypatch.setenv("BIGQUERY_DATASET", "ds")
    monkeypatch.setenv("BIGQUERY_LOCATION", "US")
    monkeypatch.setenv("BIGQUERY_STAGING_TABLE", "cdsco_staging")

    notice = cm.NoticeItem(
        source_name="CDSCO FDC",
        source_page=cm.SOURCES[0]["url"],
        title="Test Notice",
        release_date="01-01-2025",
        download_id="1",
        download_url="https://www.cdsco.gov.in/test.pdf",
    )
    pdf_bytes = b"%PDF-1.4\ncontent"
    import hashlib
    content_hash = hashlib.sha256(pdf_bytes).hexdigest()

    monkeypatch.setattr(
        cm,
        "fetch_source_notices",
        lambda s, src: cm.SourceResult(src["name"], src["url"], "ok", [notice] if src == cm.SOURCES[0] else []),
    )
    monkeypatch.setattr(cm, "download_pdf_bytes", lambda s, u: (pdf_bytes, u))
    monkeypatch.setattr(cm, "extract_candidates_from_pdf_bytes", lambda b: (["Drug A"], "pending_review"))
    monkeypatch.setattr(cm, "validate_staging_table", lambda c, t: None)

    staged_rows = []

    def fake_stage(client, full_table_id, location, row):
        staged_rows.append(row)
        raise RuntimeError("Readback failed after load")

    monkeypatch.setattr(cm, "fetch_existing_staged_hashes", lambda c, t: {})
    monkeypatch.setattr(cm, "stage_notice_batch", fake_stage)

    rc1 = cm.run_staging(session=MagicMock(), bq_client=MagicMock(), tracker_file=str(tracker_path))
    assert rc1 == 1
    assert len(staged_rows) == 1
    assert json.loads(tracker_path.read_text())["processed"] == {}

    # Second run: BigQuery now reports the row from the first load
    monkeypatch.setattr(cm, "fetch_existing_staged_hashes", lambda c, t: {notice.doc_key: {content_hash}})
    stage_mock_2 = MagicMock()
    monkeypatch.setattr(cm, "stage_notice_batch", stage_mock_2)

    rc2 = cm.run_staging(session=MagicMock(), bq_client=MagicMock(), tracker_file=str(tracker_path))
    assert rc2 == 0
    stage_mock_2.assert_not_called()
    assert len(staged_rows) == 1


def test_production_table_refused_before_write(monkeypatch):
    monkeypatch.setenv("BIGQUERY_PROJECT", "proj")
    monkeypatch.setenv("BIGQUERY_DATASET", "med_data")
    monkeypatch.setenv("BIGQUERY_LOCATION", "US")
    monkeypatch.setenv("BIGQUERY_STAGING_TABLE", "banned_drugs_clean")

    with pytest.raises(ValueError, match="Refusing to write to production table"):
        cm.get_staging_config()


def test_parse_notices_uses_headers_for_fdc_and_gazette_rows():
    fdc_html = """
    <html><body><table>
      <tr><th>S.No</th><th>Title / Subject</th><th>Release Date</th><th>Download</th></tr>
      <tr>
        <td><a href="download_file_division.jsp?num_id=MTQ1Njc=">1</a></td>
        <td>Circular Regarding Approval of FDC without approval of DCGI</td>
        <td>18-04-2018</td>
        <td><a href="download_file_division.jsp?num_id=MTQ1Njc=">Download</a></td>
      </tr>
    </table></body></html>
    """
    fdc_notices, ok1 = cm.parse_notices_from_html(
        fdc_html, cm.SOURCES[0]["url"], cm.SOURCES[0]["name"]
    )
    assert ok1 is True
    assert len(fdc_notices) == 1
    assert fdc_notices[0].title == "Circular Regarding Approval of FDC without approval of DCGI"
    assert fdc_notices[0].release_date == "18-04-2018"

    gazette_html = """
    <html><body><table>
      <tr><th>Sl. No.</th><th>Notification</th><th>Date of Issue</th><th>File</th></tr>
      <tr>
        <td>1</td>
        <td>G.S.R. 123(E) Prohibition of FDCs under Section 26A</td>
        <td>2024-08-21</td>
        <td><a href="/opencms/export/sites/default/gazette_2024.pdf">View</a></td>
      </tr>
    </table></body></html>
    """
    gaz_notices, ok2 = cm.parse_notices_from_html(
        gazette_html, cm.SOURCES[1]["url"], cm.SOURCES[1]["name"]
    )
    assert ok2 is True
    assert len(gaz_notices) == 1
    assert gaz_notices[0].title == "G.S.R. 123(E) Prohibition of FDCs under Section 26A"
    assert gaz_notices[0].release_date == "2024-08-21"


def test_discovery_verifies_one_sample_per_source_and_keeps_manual_review_separate(monkeypatch, capsys):
    n1 = cm.NoticeItem(
        source_name=cm.SOURCES[0]["name"],
        source_page=cm.SOURCES[0]["url"],
        title="FDC Notice 1",
        release_date="18-04-2018",
        download_id="1",
        download_url="https://www.cdsco.gov.in/fdc1.pdf",
    )
    n2 = cm.NoticeItem(
        source_name=cm.SOURCES[1]["name"],
        source_page=cm.SOURCES[1]["url"],
        title="Gazette Notice 1",
        release_date="21-08-2024",
        download_id="2",
        download_url="https://www.cdsco.gov.in/gaz1.pdf",
    )

    monkeypatch.setattr(
        cm,
        "fetch_source_notices",
        lambda s, src: cm.SourceResult(src["name"], src["url"], "ok", [n1] if src == cm.SOURCES[0] else [n2]),
    )
    monkeypatch.setattr(cm, "download_pdf_bytes", lambda s, u: (b"%PDF-1.4\n", u))
    monkeypatch.setattr(cm, "extract_candidates_from_pdf_bytes", lambda b: ([], "needs_manual_review_scanned"))

    rc = cm.run_discovery(session=MagicMock())
    out = capsys.readouterr().out
    assert rc == 0
    assert "samples_verified=2 failures=0" in out
    assert "pdf_verified=True review_status=needs_manual_review_scanned" in out


def test_relay_mode_sends_secret_and_validates_final_url(monkeypatch):
    monkeypatch.setenv("CDSCO_RELAY_URL", "https://medverify.vercel.app/api/cdsco-fetch")
    monkeypatch.setenv("CDSCO_RELAY_SECRET", "top-secret")

    session = MagicMock()
    target = "https://www.cdsco.gov.in/opencms/opencms/en/Drugs/FDC/"
    session.get.return_value = _make_response(
        "https://medverify.vercel.app/api/cdsco-fetch",
        content=b"<html><table></table></html>",
        headers={"X-Final-Url": target},
    )

    resp = cm.safe_get(session, target)
    assert resp.url == target
    call_kwargs = session.get.call_args.kwargs
    assert call_kwargs["params"] == {"url": target}
    assert call_kwargs["headers"]["x-relay-secret"] == "top-secret"


def test_relay_mode_rejects_unapproved_final_url_and_bad_relay_scheme(monkeypatch):
    monkeypatch.setenv("CDSCO_RELAY_URL", "http://evil.example.com/relay")
    with pytest.raises(ValueError, match="Unapproved CDSCO_RELAY_URL"):
        cm.safe_get(MagicMock(), "https://www.cdsco.gov.in/a.pdf")

    monkeypatch.setenv("CDSCO_RELAY_URL", "https://medverify.vercel.app/api/cdsco-fetch")
    session = MagicMock()
    session.get.return_value = _make_response(
        "https://medverify.vercel.app/api/cdsco-fetch",
        content=b"%PDF-1.4",
        headers={"X-Final-Url": "https://evil.example.com/bad.pdf"},
    )
    with pytest.raises(ValueError, match="Unapproved host"):
        cm.safe_get(session, "https://www.cdsco.gov.in/a.pdf")


def test_direct_mode_rejects_redirect_before_following(monkeypatch):
    monkeypatch.delenv("CDSCO_RELAY_URL", raising=False)
    session = MagicMock()
    session.get.return_value = _make_response(
        "https://www.cdsco.gov.in/start",
        status_code=302,
        headers={"Location": "http://169.254.169.254/latest/meta-data/"},
    )
    with pytest.raises(ValueError, match="Unapproved URL scheme"):
        cm.safe_get(session, "https://www.cdsco.gov.in/start")
    assert session.get.call_count == 1
    assert session.get.call_args.kwargs["allow_redirects"] is False


def test_relay_error_redacts_secret_relay_url(monkeypatch):
    monkeypatch.setenv("CDSCO_RELAY_URL", "https://secret-relay.example.com/api/hidden-endpoint")
    session = MagicMock()
    session.get.side_effect = cm.requests.exceptions.ConnectionError(
        "HTTPSConnectionPool(host='secret-relay.example.com', port=443): Max retries exceeded with /api/hidden-endpoint"
    )
    with pytest.raises(cm.requests.RequestException) as exc_info:
        cm.safe_get(session, "https://www.cdsco.gov.in/a.pdf")
    msg = str(exc_info.value)
    assert "secret-relay.example.com" not in msg
    assert "/api/hidden-endpoint" not in msg


def test_pdf_page_limit_enforced(monkeypatch):
    import pdfplumber
    fake_pdf = MagicMock()
    fake_pdf.pages = [MagicMock()] * (cm.MAX_PDF_PAGES + 1)
    ctx = MagicMock()
    ctx.__enter__.return_value = fake_pdf
    monkeypatch.setattr(pdfplumber, "open", lambda *_a, **_kw: ctx)
    with pytest.raises(ValueError, match="max page limit"):
        cm.extract_candidates_from_pdf_bytes(b"%PDF-1.4\n")
