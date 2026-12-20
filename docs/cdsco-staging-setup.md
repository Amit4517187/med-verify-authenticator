# CDSCO Staging Setup & Consumer Boundaries

## 1. Staging Table DDL (BigQuery Sandbox Compatible)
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

## 2. Required GitHub Actions Secrets for Staging
- `GCP_JSON_KEY`: Service account JSON with BigQuery Data Editor + Job User on the staging dataset.
- `BIGQUERY_PROJECT`: Target GCP project ID.
- `BIGQUERY_DATASET`: Target BigQuery dataset.
- `BIGQUERY_LOCATION`: Dataset region (e.g. `US`, `EU`, `asia-south1`).
- `BIGQUERY_STAGING_TABLE`: Staging table name (never `banned_drugs_clean`).

## 3. Consumer Boundaries
- **`/recent-bans`** (`docs/api-contract.md`): Served by the separate private backend. A write to the BigQuery staging table does **not** update `/recent-bans`.
- **Web Offline Cache** (`src/utils/offlineSearch.ts`): Reads `public/medicine_db.json` directly. A write to the BigQuery staging table does **not** update `public/medicine_db.json`.
- **Review Policy**: `scripts/cdsco_monitor.py` writes notice-level records with `review_status` (`pending_review` or `needs_manual_review_*`) and JSON-encoded `candidate_drugs`. Extracted lines are unreviewed candidates, not published bans.
