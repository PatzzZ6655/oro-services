-- A2 PR-3: idempotent invoice lifecycle backfill.
-- Run only after 056 and 064, in the same controlled transaction as those files during A4/A5.
-- This pull request does not apply this file to Neon. Never production br-dry-field-a79cq56f.
-- Legacy status, paid_date, and amount_ex_gst are left unchanged.
-- Existing paid_at values are preserved. Date-only paid_date values are never given a fabricated timestamp.
-- manually_adjudicated rows are never overwritten by this automatic backfill.
-- Unknown, empty, Refund, Combined, and paid-without-date rows become pending_manual_review.
-- Pending rows keep 056 storage defaults; those defaults are not real draft/unpaid proof.

UPDATE platform.invoices AS invoice
SET
  document_status = CASE
    WHEN btrim(coalesce(invoice.status, '')) IN (
      'Sent (Deposit Tax Invoice)',
      'Send (Stage 1 Tax Invoice)',
      'Send (Stage 2 Tax Invoice)',
      'Sent (Final Tax Invoice)',
      'Sent',
      'Overdue',
      'Paid (Final)',
      'Bad Debt',
      'Ready to send (Deposit)_Webhook',
      'Ready ro send (Stage 1)',
      'Ready to send (Stage 2)',
      'Ready to send (Final)'
    ) THEN 'issued'
    WHEN btrim(coalesce(invoice.status, '')) IN ('Paid (Deposit)_Webhook', 'Paid (Stage 1)', 'Paid (Stage 2)', 'Paid (Deposit)')
      AND platform.invoice_valid_calendar_date(invoice.paid_date) THEN 'issued'
    WHEN btrim(coalesce(invoice.status, '')) IN ('Draft', 'Draft Send') THEN 'draft'
    ELSE invoice.document_status
  END,
  delivery_status = CASE
    WHEN btrim(coalesce(invoice.status, '')) = 'Draft Send' THEN 'not_sent'
    WHEN btrim(coalesce(invoice.status, '')) IN (
      'Sent (Deposit Tax Invoice)',
      'Send (Stage 1 Tax Invoice)',
      'Send (Stage 2 Tax Invoice)',
      'Sent (Final Tax Invoice)',
      'Sent',
      'Overdue',
      'Paid (Final)',
      'Bad Debt'
    ) THEN 'sent'
    WHEN btrim(coalesce(invoice.status, '')) IN ('Paid (Deposit)_Webhook', 'Paid (Stage 1)', 'Paid (Stage 2)', 'Paid (Deposit)')
      AND platform.invoice_valid_calendar_date(invoice.paid_date) THEN 'sent'
    WHEN btrim(coalesce(invoice.status, '')) IN (
      'Draft',
      'Ready to send (Deposit)_Webhook',
      'Ready ro send (Stage 1)',
      'Ready to send (Stage 2)',
      'Ready to send (Final)'
    ) THEN 'not_sent'
    ELSE invoice.delivery_status
  END,
  payment_status = CASE
    WHEN btrim(coalesce(invoice.status, '')) = 'Paid (Final)' THEN 'paid'
    WHEN btrim(coalesce(invoice.status, '')) IN ('Paid (Deposit)_Webhook', 'Paid (Stage 1)', 'Paid (Stage 2)', 'Paid (Deposit)')
      AND platform.invoice_valid_calendar_date(invoice.paid_date) THEN 'paid'
    WHEN btrim(coalesce(invoice.status, '')) = 'Bad Debt' THEN 'written_off'
    WHEN btrim(coalesce(invoice.status, '')) IN (
      'Draft',
      'Draft Send',
      'Ready to send (Deposit)_Webhook',
      'Ready ro send (Stage 1)',
      'Ready to send (Stage 2)',
      'Ready to send (Final)',
      'Sent (Deposit Tax Invoice)',
      'Send (Stage 1 Tax Invoice)',
      'Send (Stage 2 Tax Invoice)',
      'Sent (Final Tax Invoice)',
      'Sent',
      'Overdue'
    ) THEN 'unpaid'
    ELSE invoice.payment_status
  END,
  paid_at = invoice.paid_at
WHERE NOT EXISTS (
  SELECT 1
  FROM platform.invoice_lifecycle_review AS review
  WHERE review.notion_id = invoice.notion_id
    AND (
      review.review_state = 'manually_adjudicated'
      OR (
        review.legacy_status_seen IS NOT DISTINCT FROM invoice.status
        AND review.legacy_paid_date_seen IS NOT DISTINCT FROM invoice.paid_date
      )
    )
);

INSERT INTO platform.invoice_lifecycle_review (
  notion_id, review_state, lifecycle_version, legacy_status_seen, legacy_paid_date_seen, last_write_source, last_event_at, updated_at
)
SELECT
  invoice.notion_id,
  CASE
    WHEN invoice.status IS NULL OR btrim(invoice.status) = '' THEN 'pending_manual_review'
    WHEN btrim(invoice.status) IN ('Refund', 'Combined') THEN 'pending_manual_review'
    WHEN btrim(invoice.status) IN ('Paid (Deposit)_Webhook', 'Paid (Stage 1)', 'Paid (Stage 2)', 'Paid (Deposit)')
      AND NOT platform.invoice_valid_calendar_date(invoice.paid_date) THEN 'pending_manual_review'
    WHEN btrim(invoice.status) IN (
      'Draft', 'Draft Send',
      'Ready to send (Deposit)_Webhook', 'Ready ro send (Stage 1)', 'Ready to send (Stage 2)', 'Ready to send (Final)',
      'Sent (Deposit Tax Invoice)', 'Send (Stage 1 Tax Invoice)', 'Send (Stage 2 Tax Invoice)', 'Sent (Final Tax Invoice)', 'Sent',
      'Overdue', 'Paid (Final)', 'Bad Debt'
    ) THEN 'auto_mapped'
    WHEN btrim(invoice.status) IN ('Paid (Deposit)_Webhook', 'Paid (Stage 1)', 'Paid (Stage 2)', 'Paid (Deposit)')
      AND platform.invoice_valid_calendar_date(invoice.paid_date) THEN 'auto_mapped'
    ELSE 'pending_manual_review'
  END,
  1,
  invoice.status,
  invoice.paid_date,
  'backfill',
  now(),
  now()
FROM platform.invoices AS invoice
WHERE NOT EXISTS (
  SELECT 1
  FROM platform.invoice_lifecycle_review AS review
  WHERE review.notion_id = invoice.notion_id
    AND (
      review.review_state = 'manually_adjudicated'
      OR (
        review.legacy_status_seen IS NOT DISTINCT FROM invoice.status
        AND review.legacy_paid_date_seen IS NOT DISTINCT FROM invoice.paid_date
      )
    )
)
ON CONFLICT (notion_id) DO UPDATE SET
  review_state = EXCLUDED.review_state,
  lifecycle_version = platform.invoice_lifecycle_review.lifecycle_version + 1,
  legacy_status_seen = EXCLUDED.legacy_status_seen,
  legacy_paid_date_seen = EXCLUDED.legacy_paid_date_seen,
  last_write_source = EXCLUDED.last_write_source,
  last_event_at = EXCLUDED.last_event_at,
  updated_at = now()
WHERE platform.invoice_lifecycle_review.review_state <> 'manually_adjudicated'
  AND (
    platform.invoice_lifecycle_review.legacy_status_seen IS DISTINCT FROM EXCLUDED.legacy_status_seen
    OR platform.invoice_lifecycle_review.legacy_paid_date_seen IS DISTINCT FROM EXCLUDED.legacy_paid_date_seen
  );

INSERT INTO platform.invoice_lifecycle_backfill_audit (
  notion_id, business, legacy_status, legacy_paid_date, legacy_amount_ex_gst,
  document_status, delivery_status, payment_status,
  review_state, mapping_rule, paid_date_precision, batch_id, write_source, lifecycle_version
)
SELECT
  invoice.notion_id,
  invoice.business,
  invoice.status,
  invoice.paid_date,
  invoice.amount_ex_gst,
  invoice.document_status,
  invoice.delivery_status,
  invoice.payment_status,
  review.review_state,
  CASE
    WHEN invoice.status IS NULL THEN 'null_status'
    WHEN btrim(invoice.status) = '' THEN 'empty_status'
    WHEN btrim(invoice.status) = 'Refund' THEN 'refund'
    WHEN btrim(invoice.status) = 'Combined' THEN 'combined_unconfirmed'
    WHEN btrim(invoice.status) IN ('Paid (Deposit)_Webhook', 'Paid (Stage 1)', 'Paid (Stage 2)', 'Paid (Deposit)')
      AND NOT platform.invoice_valid_calendar_date(invoice.paid_date) THEN 'paid_without_paid_date'
    WHEN btrim(invoice.status) = 'Draft' THEN 'draft'
    WHEN btrim(invoice.status) = 'Draft Send' THEN 'draft_send_legacy'
    WHEN btrim(invoice.status) LIKE 'Ready %' THEN 'ready_legacy'
    WHEN btrim(invoice.status) = 'Sent' THEN 'bare_sent'
    WHEN btrim(invoice.status) = 'Overdue' THEN 'overdue_legacy'
    WHEN btrim(invoice.status) = 'Paid (Final)' THEN 'paid_final'
    WHEN btrim(invoice.status) = 'Bad Debt' THEN 'bad_debt'
    WHEN review.review_state = 'auto_mapped' THEN 'legacy_sent'
    ELSE 'unknown_status'
  END,
  CASE WHEN platform.invoice_valid_calendar_date(invoice.paid_date) THEN 'date_only' ELSE 'none' END,
  '065_invoice_lifecycle_backfill',
  'backfill',
  review.lifecycle_version
FROM platform.invoices AS invoice
JOIN platform.invoice_lifecycle_review AS review ON review.notion_id = invoice.notion_id
WHERE review.review_state <> 'manually_adjudicated'
  AND NOT EXISTS (
    SELECT 1
    FROM platform.invoice_lifecycle_backfill_audit AS audit
    WHERE audit.notion_id = invoice.notion_id
      AND audit.legacy_status IS NOT DISTINCT FROM invoice.status
      AND audit.legacy_paid_date IS NOT DISTINCT FROM invoice.paid_date
      AND audit.batch_id = '065_invoice_lifecycle_backfill'
  );
