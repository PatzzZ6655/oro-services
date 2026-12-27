-- A2 F17: read-only invoice lifecycle reconciliation.
-- SELECT only. LEFT JOIN review so missing review rows are visible.
-- Reports row-by-row drift for status, paid_date, amount, entity, 3D columns, pending protection, and paid_at.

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

SELECT invoice.notion_id, invoice.business, invoice.status, invoice.paid_date, invoice.amount_ex_gst
FROM platform.invoices AS invoice
LEFT JOIN platform.invoice_lifecycle_review AS review ON review.notion_id = invoice.notion_id
WHERE review.notion_id IS NULL
ORDER BY invoice.notion_id;

SELECT invoice.notion_id,
       invoice.status,
       review.legacy_status_seen,
       invoice.paid_date,
       review.legacy_paid_date_seen,
       invoice.business,
       invoice.amount_ex_gst
FROM platform.invoices AS invoice
JOIN platform.invoice_lifecycle_review AS review ON review.notion_id = invoice.notion_id
WHERE review.legacy_status_seen IS DISTINCT FROM invoice.status
   OR review.legacy_paid_date_seen IS DISTINCT FROM invoice.paid_date
ORDER BY invoice.notion_id;

SELECT invoice.notion_id,
       invoice.status,
       invoice.paid_date,
       invoice.document_status,
       invoice.delivery_status,
       invoice.payment_status,
       review.review_state
FROM platform.invoices AS invoice
JOIN platform.invoice_lifecycle_review AS review ON review.notion_id = invoice.notion_id
WHERE review.review_state = 'auto_mapped'
  AND (
    (btrim(coalesce(invoice.status, '')) IN ('Draft', 'Draft Send') AND (invoice.document_status, invoice.delivery_status, invoice.payment_status) IS DISTINCT FROM ('draft', 'not_sent', 'unpaid'))
    OR (btrim(coalesce(invoice.status, '')) LIKE 'Ready %' AND (invoice.document_status, invoice.delivery_status, invoice.payment_status) IS DISTINCT FROM ('issued', 'not_sent', 'unpaid'))
    OR (btrim(coalesce(invoice.status, '')) IN ('Sent (Deposit Tax Invoice)', 'Send (Stage 1 Tax Invoice)', 'Send (Stage 2 Tax Invoice)', 'Sent (Final Tax Invoice)', 'Sent', 'Overdue')
        AND (invoice.document_status, invoice.delivery_status, invoice.payment_status) IS DISTINCT FROM ('issued', 'sent', 'unpaid'))
    OR (btrim(coalesce(invoice.status, '')) = 'Paid (Final)' AND (invoice.document_status, invoice.delivery_status, invoice.payment_status) IS DISTINCT FROM ('issued', 'sent', 'paid'))
    OR (
      btrim(coalesce(invoice.status, '')) IN ('Paid (Deposit)_Webhook', 'Paid (Stage 1)', 'Paid (Stage 2)', 'Paid (Deposit)')
      AND platform.invoice_valid_calendar_date(invoice.paid_date)
      AND (invoice.document_status, invoice.delivery_status, invoice.payment_status) IS DISTINCT FROM ('issued', 'sent', 'paid')
    )
    OR (btrim(coalesce(invoice.status, '')) = 'Bad Debt' AND (invoice.document_status, invoice.delivery_status, invoice.payment_status) IS DISTINCT FROM ('issued', 'sent', 'written_off'))
  )
ORDER BY invoice.notion_id;

SELECT invoice.notion_id, invoice.status, invoice.document_status, invoice.delivery_status, invoice.payment_status, review.review_state
FROM platform.invoices AS invoice
JOIN platform.invoice_lifecycle_review AS review ON review.notion_id = invoice.notion_id
WHERE review.review_state = 'pending_manual_review'
  AND (invoice.document_status, invoice.delivery_status, invoice.payment_status) IS DISTINCT FROM ('draft', 'not_sent', 'unpaid')
ORDER BY invoice.notion_id;

SELECT invoice.notion_id, invoice.paid_date, invoice.paid_at
FROM platform.invoices AS invoice
WHERE invoice.paid_at IS NOT NULL
  AND (
    invoice.paid_date IS NULL
    OR btrim(invoice.paid_date) = ''
    OR NOT platform.invoice_valid_calendar_date(invoice.paid_date)
    OR invoice.paid_at::date <> left(btrim(invoice.paid_date), 10)::date
  )
ORDER BY invoice.notion_id;

SELECT invoice.notion_id, invoice.paid_date
FROM platform.invoices AS invoice
WHERE invoice.paid_date IS NOT NULL
  AND btrim(invoice.paid_date) <> ''
  AND NOT platform.invoice_valid_calendar_date(invoice.paid_date)
ORDER BY invoice.notion_id;

SELECT invoice.notion_id, invoice.amount_ex_gst, audit.legacy_amount_ex_gst
FROM platform.invoices AS invoice
LEFT JOIN LATERAL (
  SELECT legacy_amount_ex_gst
  FROM platform.invoice_lifecycle_backfill_audit
  WHERE notion_id = invoice.notion_id
  ORDER BY lifecycle_version DESC NULLS LAST, created_at DESC, id DESC
  LIMIT 1
) AS audit ON true
WHERE audit.legacy_amount_ex_gst IS NULL AND NOT EXISTS (
    SELECT 1 FROM platform.invoice_lifecycle_backfill_audit missing WHERE missing.notion_id = invoice.notion_id
  )
   OR invoice.amount_ex_gst IS DISTINCT FROM audit.legacy_amount_ex_gst
ORDER BY invoice.notion_id;

SELECT audit.notion_id, audit.business, invoice.business AS invoice_business, audit.legacy_status, invoice.status
FROM platform.invoice_lifecycle_backfill_audit AS audit
LEFT JOIN platform.invoices AS invoice ON invoice.notion_id = audit.notion_id
WHERE invoice.notion_id IS NULL
   OR audit.business IS DISTINCT FROM invoice.business
ORDER BY audit.notion_id, audit.created_at;

SELECT count(*) AS audit_rows
FROM platform.invoice_lifecycle_backfill_audit;
