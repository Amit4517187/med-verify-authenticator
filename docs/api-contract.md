# MedVerify scan API

The web client sends its permitted origin. The existing API-key header remains available to authenticated callers.

## Product lookup

`POST /analyze` accepts multipart fields `image`, `medicineName` or `manual_text`, `barcode`, `barcode_format`, `batchNumber`, and `lang`. A barcode selects identifier lookup. An image without a barcode selects OCR. Manual names and OCR candidates are checked against the medicine catalogue. A name, ingredient, or identifier match describes a record. It does not authenticate the physical package.

The standalone `POST /lookup-barcode` accepts JSON containing the raw `barcode` and optional scanner `barcode_format`. Preserve ASCII group separators, punctuation, and leading zeroes. Both endpoints return decoded `gtin`, `batch_number`, and `encoded_expiry` when present. Encoded expiry is the six printed GS1 digits in YYMMDD order. It is independent of a registry expiry. If a Code 128 decoder loses GS1 separators, the API returns a scan notice and requests the printed lot.

| Outcome | Analyze status | Standalone barcode status |
| --- | --- | --- |
| Identifier matched | verified_barcode | verified |
| Registry recall | danger | recalled |
| Completed identifier lookup without a match | not_found | not_found |
| Incomplete lookup without a match | unavailable (HTTP 503) | unavailable (HTTP 503) |

Other analysis outcomes are `verified_database`, `verified_global`, `caution`, `danger`, and `unable_to_verify`. Invalid inputs return HTTP 400. Results can include `unavailable_sources` alongside a positive finding from another source. A successful ledger insert returns `traceability_id`. An unavailable ledger returns null. The optional `evidence.visual_score` is a raw, uncalibrated model output. The API omits it when prediction is unavailable or the image was not evaluated.

## Batch lookup

`POST /verify-batch` accepts JSON with `batch_number` and an optional `medicine_name`. Batch-only submissions can call it directly.

| Status | Meaning |
| --- | --- |
| verified | A registered product and lot matched and the alert checks completed. |
| recalled | A registry record lists the batch as recalled. |
| caution | A lab alert lists the batch and a failure reason. |
| alert | An alert lists the batch without a failure reason. |
| possible_recall | FDA enforcement text mentions the code. Compare the product and recall details. |
| ambiguous | More than one product uses the submitted lot. |
| not_found | The applicable lookups completed without a matching record. |
| unavailable | A required source failed. The response includes HTTP 503 and the unavailable sources. |

## Related endpoints

`GET /recent-bans` returns up to 50 names from the banned-drug table. The source has no entry timestamp. `POST /report` accepts `medicine_name` and returns success after the report is stored.
