-- A2 PR-3: read-only invoice lifecycle reconciliation.
-- SELECT only. Does not write, backfill, or connect by itself.
-- Legacy status, paid_date, and amount_ex_gst distributions must stay unchanged.

SELECT count(*) AS invoice_rows FROM platform.invoices;

SELECT business, count(*) AS invoice_rows
FROM platform.invoices
GROUP BY business
ORDER BY business;

SELECT coalesce(status, '') AS legacy_status, count(*) AS invoice_rows
FROM platform.invoices
GROUP BY coalesce(status, '')
ORDER BY legacy_status;

SELECT
  count(*) FILTER (WHERE amount_ex_gst IS NOT NULL) AS amount_present,
  count(*) FILTER (WHERE amount_ex_gst IS NULL) AS amount_missing
FROM platform.invoices;

SELECT
  count(*) FILTER (WHERE paid_date IS NOT NULL AND btrim(paid_date) <> '') AS paid_date_present,
  count(*) FILTER (WHERE paid_date IS NULL OR btrim(paid_date) = '') AS paid_date_missing
FROM platform.invoices;

SELECT review_state, count(*) AS invoice_rows
FROM platform.invoice_lifecycle_review
GROUP BY review_state
ORDER BY review_state;

SELECT count(*) AS pending_manual_review
FROM platform.invoice_lifecycle_review
WHERE review_state = 'pending_manual_review';

SELECT count(*) AS lifecycle_drift
FROM platform.invoices AS invoice
JOIN platform.invoice_lifecycle_review AS review ON review.notion_id = invoice.notion_id
WHERE review.review_state = 'auto_mapped'
  AND review.legacy_status_seen IS DISTINCT FROM invoice.status;

SELECT count(*) AS paid_at_fabricated
FROM platform.invoices
WHERE paid_at IS NOT NULL
  AND coalesce(paid_date, '') ~ '^\d{4}-\d{2}-\d{2}$';

SELECT count(*) AS audit_rows
FROM platform.invoice_lifecycle_backfill_audit;
