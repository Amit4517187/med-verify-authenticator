# CDSCO Staging Setup & Free Cloud Architecture

## 1. Zero-Billing Cloud Architecture (Free Tiers Only)
All components run on existing free tiers with no credit card or paid billing account:
- **GitHub Actions (`ubuntu-latest`)**: Free for public repositories. Runs discovery daily on schedule (`18:30 UTC`) and staging on manual opt-in.
- **Vercel Hobby (`bom1` Mumbai)**: [vercel.json](../vercel.json) pins [api/cdsco-fetch.js](../api/cdsco-fetch.js) to `bom1` (Mumbai, India) so GitHub's US runners can fetch `www.cdsco.gov.in` via an authenticated, host-allowlisted HTTPS endpoint.
- **BigQuery Sandbox**: Free tier with no billing account (10 GB storage, 1 TB queries/month, batch load jobs via `load_table_from_json`).

### Relay Setup (Vercel + GitHub Actions)
1. Generate a random secret string (`openssl rand -hex 32`).
2. In **Vercel → Project Settings → Environment Variables**, add:
   - `CDSCO_RELAY_SECRET`: `<your-random-secret>`
3. Redeploy on Vercel (automatic on push to `main`).
4. In **GitHub → Settings → Secrets and variables → Actions**, add:
   - `CDSCO_RELAY_URL`: `https://<your-vercel-domain>/api/cdsco-fetch`
   - `CDSCO_RELAY_SECRET`: `<same-random-secret>`

## 2. Staging Table DDL (BigQuery Sandbox Compatible)
Create the staging table in your configured project, dataset, and location before enabling `staging` mode. Do **not** point `BIGQUERY_STAGING_TABLE` at `banned_drugs_clean`.

```sql
CREATE TABLE IF NOT EXISTS `<BIGQUERY_PROJECT>.<BIGQUERY_DATASET>.<BIGQUERY_STAGING_TABLE>` (
  doc_key STRING NOT NULL,
  content_hash STRING NOT NULL,
  source_name STRING,
  source_page STRING,
  title STRING,
  release_date STRING,
  download_id STRING,
  download_url STRING,
  review_status STRING NOT NULL,
  candidate_drugs STRING,
  ingested_at TIMESTAMP NOT NULL,
  load_job_id STRING NOT NULL
);
```

## 3. Required GitHub Actions Secrets for Staging
- `GCP_JSON_KEY`: Service account JSON with BigQuery Data Editor + Job User on the staging dataset.
- `BIGQUERY_PROJECT`: Target GCP project ID.
- `BIGQUERY_DATASET`: Target BigQuery dataset.
- `BIGQUERY_LOCATION`: Dataset region (e.g. `US`, `EU`, `asia-south1`).
- `BIGQUERY_STAGING_TABLE`: Staging table name (never `banned_drugs_clean`).

## 4. Consumer Boundaries & Bigger-Version Free Scaling
- **`/recent-bans`** ([docs/api-contract.md](api-contract.md)): Served by the separate private backend. A write to the BigQuery staging table does **not** update `/recent-bans`.
- **Web Offline Cache** ([src/utils/offlineSearch.ts](../src/utils/offlineSearch.ts)): Reads `public/medicine_db.json` directly. A write to the BigQuery staging table does **not** update `public/medicine_db.json`.
- **Review Policy**: `scripts/cdsco_monitor.py` writes notice-level records with `review_status` (`pending_review` or `needs_manual_review_*`) and JSON-encoded `candidate_drugs`. Extracted lines are unreviewed candidates, not published bans.
- **60-day Sandbox Expiry**: Refresh table lifetimes separately via `scripts/db_immortality.py` (never inside the ingestion workflow's pass/fail path) to stay within BigQuery Sandbox limits at zero cost.
