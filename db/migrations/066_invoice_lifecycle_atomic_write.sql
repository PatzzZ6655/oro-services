-- A2 F13-F15: atomic invoice lifecycle write.
-- Additive only. This pull request does not apply this file to Neon.
-- One statement locks the invoice, decides keep/apply/pending, then writes legacy fields,
-- 3D columns, review, and audit together. paid_at is preserved when already present.

CREATE SCHEMA IF NOT EXISTS platform;

CREATE OR REPLACE FUNCTION platform.invoice_valid_calendar_date(p_value text)
RETURNS boolean
LANGUAGE plpgsql
IMMUTABLE
AS $fn$
DECLARE
  parsed date;
BEGIN
  IF p_value IS NULL OR btrim(p_value) = '' THEN
    RETURN false;
  END IF;
  IF btrim(p_value) !~ '^\d{4}-\d{2}-\d{2}' THEN
    RETURN false;
  END IF;
  BEGIN
    parsed := left(btrim(p_value), 10)::date;
  EXCEPTION WHEN others THEN
    RETURN false;
  END;
  RETURN to_char(parsed, 'YYYY-MM-DD') = left(btrim(p_value), 10);
END;
$fn$;

CREATE OR REPLACE FUNCTION platform.write_invoice_lifecycle(payload jsonb)
RETURNS TABLE(action text, reason text, out_notion_id text, out_lifecycle_version integer)
LANGUAGE plpgsql
AS $fn$
DECLARE
  v_id text := payload->>'notion_id';
  v_business text := payload->>'business';
  v_status text := payload->>'status';
  v_paid_date text := payload->>'paid_date';
  v_amount numeric := NULLIF(payload->>'amount_ex_gst', '')::numeric;
  v_source text := coalesce(payload->>'source', '');
  v_event_at timestamptz := NULLIF(payload->>'event_at', '')::timestamptz;
  v_expected integer := NULLIF(payload->>'expected_version', '')::integer;
  v_invoice_number text := coalesce(payload->>'invoice_number', 'Invoice');
  v_job_id text := NULLIF(payload->>'job_id', '');
  v_property_id text := NULLIF(payload->>'property_id', '');
  v_customer_id text := NULLIF(payload->>'customer_id', '');
  v_invoice_type text := payload->>'invoice_type';
  v_issue_date text := NULLIF(payload->>'issue_date', '');
  v_reminder boolean := coalesce((payload->>'reminder_send')::boolean, false);
  v_pm_email text := NULLIF(payload->>'pm_email', '');
  v_created_at timestamptz := NULLIF(payload->>'notion_created_at', '')::timestamptz;
  v_mode text := coalesce(payload->>'mode', 'upsert');
  current_row platform.invoices%ROWTYPE;
  review_row platform.invoice_lifecycle_review%ROWTYPE;
  v_exists boolean := false;
  v_low_trust boolean := v_source IN ('notion_sync', 'copy_platform');
  v_priority integer := CASE v_source
    WHEN 'manual_status' THEN 40
    WHEN 'manual_paid' THEN 40
    WHEN 'manual_adjudication' THEN 50
    WHEN 'native_sent' THEN 30
    WHEN 'copy_platform' THEN 20
    WHEN 'notion_sync' THEN 10
    ELSE 0
  END;
  v_current_priority integer;
  v_paid_now boolean;
  v_paid_incoming boolean;
  v_mapping_pending boolean := false;
  v_doc text := 'draft';
  v_delivery text := 'not_sent';
  v_payment text := 'unpaid';
  v_apply_3d boolean := true;
  v_rule text := 'unknown_status';
  v_review text := 'pending_manual_review';
  v_precision text := 'none';
  v_next_version integer := 1;
  v_keep_reason text := '';
  v_status_trim text := btrim(coalesce(v_status, ''));
BEGIN
  IF v_id IS NULL OR btrim(v_id) = '' THEN
    RAISE EXCEPTION 'invoice notion_id is required';
  END IF;

  PERFORM pg_advisory_xact_lock(hashtext(replace(v_id, '-', '')));

  SELECT * INTO current_row
  FROM platform.invoices
  WHERE platform.invoices.notion_id = v_id
     OR replace(platform.invoices.notion_id, '-', '') = replace(v_id, '-', '')
  FOR UPDATE;
  v_exists := FOUND;

  IF v_exists THEN
    v_id := current_row.notion_id;
    SELECT * INTO review_row
    FROM platform.invoice_lifecycle_review
    WHERE platform.invoice_lifecycle_review.notion_id = v_id
    FOR UPDATE;
  END IF;

  IF NOT v_exists AND v_mode = 'status_only' THEN
    action := 'keep';
    reason := 'invoice_not_found';
    out_notion_id := v_id;
    out_lifecycle_version := 0;
    RETURN NEXT;
    RETURN;
  END IF;

  IF v_exists AND current_row.business IS NOT NULL AND v_business IS NOT NULL AND current_row.business <> v_business THEN
    action := 'keep';
    reason := 'entity_conflict';
    out_notion_id := v_id;
    out_lifecycle_version := coalesce(review_row.lifecycle_version, 0);
    RETURN NEXT;
    RETURN;
  END IF;

  IF platform.invoice_valid_calendar_date(v_paid_date) THEN
    v_precision := 'date_only';
  ELSIF v_paid_date IS NOT NULL AND btrim(v_paid_date) <> '' THEN
    v_mapping_pending := true;
    v_rule := 'invalid_paid_date';
  END IF;

  IF v_status IS NULL OR v_status_trim = '' THEN
    v_mapping_pending := true;
    v_rule := CASE WHEN v_status IS NULL THEN 'null_status' ELSE 'empty_status' END;
  ELSIF v_status_trim IN ('Refund', 'Combined') THEN
    v_mapping_pending := true;
    v_rule := CASE WHEN v_status_trim = 'Refund' THEN 'refund' ELSE 'combined_unconfirmed' END;
  ELSIF v_status_trim IN ('Paid (Deposit)_Webhook', 'Paid (Stage 1)', 'Paid (Stage 2)', 'Paid (Deposit)')
        AND NOT platform.invoice_valid_calendar_date(v_paid_date) THEN
    v_mapping_pending := true;
    v_rule := 'paid_without_paid_date';
  ELSIF v_status_trim NOT IN (
    'Draft', 'Draft Send',
    'Ready to send (Deposit)_Webhook', 'Ready ro send (Stage 1)', 'Ready to send (Stage 2)', 'Ready to send (Final)',
    'Sent (Deposit Tax Invoice)', 'Send (Stage 1 Tax Invoice)', 'Send (Stage 2 Tax Invoice)', 'Sent (Final Tax Invoice)', 'Sent',
    'Overdue', 'Paid (Final)', 'Paid (Deposit)_Webhook', 'Paid (Stage 1)', 'Paid (Stage 2)', 'Paid (Deposit)', 'Bad Debt'
  ) THEN
    v_mapping_pending := true;
    v_rule := 'unknown_status';
  ELSE
    v_review := 'auto_mapped';
    v_rule := 'legacy_map';
    IF v_status_trim IN ('Draft', 'Draft Send') THEN
      v_doc := 'draft'; v_delivery := 'not_sent'; v_payment := 'unpaid';
    ELSIF v_status_trim LIKE 'Ready %' THEN
      v_doc := 'issued'; v_delivery := 'not_sent'; v_payment := 'unpaid';
    ELSIF v_status_trim = 'Paid (Final)' OR (
      v_status_trim IN ('Paid (Deposit)_Webhook', 'Paid (Stage 1)', 'Paid (Stage 2)', 'Paid (Deposit)')
      AND platform.invoice_valid_calendar_date(v_paid_date)
    ) THEN
      v_doc := 'issued'; v_delivery := 'sent'; v_payment := 'paid';
    ELSIF v_status_trim = 'Bad Debt' THEN
      v_doc := 'issued'; v_delivery := 'sent'; v_payment := 'written_off';
    ELSE
      v_doc := 'issued'; v_delivery := 'sent'; v_payment := 'unpaid';
    END IF;
  END IF;

  IF v_mapping_pending THEN
    v_review := 'pending_manual_review';
    v_apply_3d := false;
  END IF;

  v_paid_now := v_exists AND (
    coalesce(current_row.payment_status, '') IN ('paid', 'part_paid')
    OR coalesce(current_row.status, '') ~* '^paid\M'
    OR coalesce(current_row.paid_date, '') <> ''
  );
  -- paid_date alone is not payment evidence when status contradicts it (for example Sent + an old paid_date).
  v_paid_incoming := v_payment IN ('paid', 'part_paid')
    OR v_status_trim ~* '^paid\M'
    OR (
      coalesce(v_paid_date, '') <> ''
      AND (v_status_trim = '' OR v_status_trim ~* '^paid\M')
    );
  v_current_priority := CASE coalesce(review_row.last_write_source, '')
    WHEN 'manual_adjudication' THEN 50
    WHEN 'manual_status' THEN 40
    WHEN 'manual_paid' THEN 40
    WHEN 'native_sent' THEN 30
    WHEN 'copy_platform' THEN 20
    WHEN 'notion_sync' THEN 10
    ELSE 0
  END;

  IF v_exists THEN
    IF v_expected IS NOT NULL AND coalesce(review_row.lifecycle_version, 0) > 0 AND v_expected <> review_row.lifecycle_version THEN
      v_keep_reason := 'version_conflict';
    ELSIF v_event_at IS NOT NULL AND review_row.last_event_at IS NOT NULL AND v_event_at < review_row.last_event_at THEN
      v_keep_reason := 'stale_event';
    ELSIF v_priority = 0 THEN
      v_keep_reason := 'untrusted_source';
    ELSIF review_row.review_state = 'manually_adjudicated' AND (v_low_trust OR v_source = 'native_sent') THEN
      v_keep_reason := 'manual_adjudication_protected';
    ELSIF (v_low_trust OR v_source = 'native_sent') AND v_paid_now AND NOT v_paid_incoming THEN
      v_keep_reason := 'stale_sync_cannot_unpay';
    ELSIF (v_low_trust OR v_source = 'native_sent') AND v_paid_now AND v_status_trim <> '' AND v_status_trim !~* '^paid\M' AND coalesce(v_paid_date, '') <> '' THEN
      v_keep_reason := 'contradictory_paid_date';
    ELSIF (v_low_trust OR v_source = 'native_sent') AND v_paid_now AND coalesce(v_paid_date, '') = '' AND coalesce(current_row.paid_date, '') <> '' THEN
      v_keep_reason := 'stale_sync_cannot_clear_paid_date';
    ELSIF (v_low_trust OR v_source = 'native_sent') AND v_current_priority > v_priority THEN
      v_keep_reason := 'lower_priority_sync';
    ELSIF review_row.review_state = 'pending_manual_review' AND (v_low_trust OR v_source = 'native_sent') THEN
      v_keep_reason := 'pending_protected';
    END IF;
  END IF;

  IF v_keep_reason <> '' THEN
    action := 'keep';
    reason := v_keep_reason;
    out_notion_id := v_id;
    out_lifecycle_version := coalesce(review_row.lifecycle_version, 0);
    RETURN NEXT;
    RETURN;
  END IF;

  IF NOT v_exists THEN
    INSERT INTO platform.invoices (
      notion_id, business, invoice_number, job_id, property_id, customer_id, status, invoice_type,
      issue_date, paid_date, amount_ex_gst, reminder_send, pm_email, notion_created_at
    ) VALUES (
      v_id, v_business, v_invoice_number, v_job_id, v_property_id, v_customer_id, v_status, v_invoice_type,
      v_issue_date, NULLIF(v_paid_date, ''), v_amount, v_reminder, v_pm_email, v_created_at
    );
    v_next_version := 1;
  ELSE
    UPDATE platform.invoices SET
      business = coalesce(v_business, business),
      invoice_number = CASE WHEN v_mode = 'status_only' THEN invoice_number ELSE coalesce(NULLIF(v_invoice_number, ''), invoice_number) END,
      job_id = CASE WHEN v_mode = 'status_only' THEN job_id ELSE coalesce(v_job_id, job_id) END,
      property_id = CASE WHEN v_mode = 'status_only' THEN property_id ELSE coalesce(v_property_id, property_id) END,
      customer_id = CASE WHEN v_mode = 'status_only' THEN customer_id ELSE coalesce(v_customer_id, customer_id) END,
      status = coalesce(v_status, status),
      invoice_type = coalesce(v_invoice_type, invoice_type),
      issue_date = CASE WHEN v_mode = 'status_only' THEN issue_date ELSE coalesce(v_issue_date, issue_date) END,
      paid_date = CASE
        WHEN payload ? 'paid_date' THEN NULLIF(v_paid_date, '')
        ELSE paid_date
      END,
      amount_ex_gst = CASE
        WHEN v_amount IS NULL THEN amount_ex_gst
        WHEN v_low_trust AND amount_ex_gst IS NOT NULL AND v_amount IS DISTINCT FROM amount_ex_gst THEN amount_ex_gst
        ELSE v_amount
      END,
      reminder_send = CASE WHEN payload ? 'reminder_send' THEN v_reminder ELSE reminder_send END,
      pm_email = CASE WHEN v_mode = 'status_only' THEN pm_email ELSE coalesce(v_pm_email, pm_email) END,
      copied_at = now()
    WHERE platform.invoices.notion_id = v_id;
    v_next_version := coalesce(review_row.lifecycle_version, 0) + 1;
  END IF;

  IF v_apply_3d THEN
    UPDATE platform.invoices SET
      document_status = v_doc,
      delivery_status = v_delivery,
      payment_status = v_payment
    WHERE platform.invoices.notion_id = v_id;
  END IF;

  INSERT INTO platform.invoice_lifecycle_review (
    notion_id, review_state, lifecycle_version, legacy_status_seen, legacy_paid_date_seen,
    last_write_source, last_event_at, updated_at
  ) VALUES (
    v_id, v_review, v_next_version, v_status, NULLIF(v_paid_date, ''),
    v_source, v_event_at, now()
  )
  ON CONFLICT (notion_id) DO UPDATE SET
    review_state = EXCLUDED.review_state,
    lifecycle_version = EXCLUDED.lifecycle_version,
    legacy_status_seen = EXCLUDED.legacy_status_seen,
    legacy_paid_date_seen = EXCLUDED.legacy_paid_date_seen,
    last_write_source = EXCLUDED.last_write_source,
    last_event_at = COALESCE(EXCLUDED.last_event_at, platform.invoice_lifecycle_review.last_event_at),
    updated_at = now();

  INSERT INTO platform.invoice_lifecycle_backfill_audit (
    notion_id, business, legacy_status, legacy_paid_date, legacy_amount_ex_gst,
    document_status, delivery_status, payment_status,
    review_state, mapping_rule, paid_date_precision, batch_id, write_source, lifecycle_version
  ) VALUES (
    v_id, coalesce(v_business, ''), v_status, NULLIF(v_paid_date, ''),
    (SELECT amount_ex_gst FROM platform.invoices WHERE notion_id = v_id),
    CASE WHEN v_apply_3d THEN v_doc ELSE coalesce(current_row.document_status, 'draft') END,
    CASE WHEN v_apply_3d THEN v_delivery ELSE coalesce(current_row.delivery_status, 'not_sent') END,
    CASE WHEN v_apply_3d THEN v_payment ELSE coalesce(current_row.payment_status, 'unpaid') END,
    v_review, CASE WHEN v_mapping_pending THEN v_rule ELSE 'legacy_map' END, v_precision,
    'dual-write:' || v_source, v_source, v_next_version
  );

  action := CASE WHEN v_mapping_pending THEN 'pending' ELSE 'apply' END;
  reason := v_rule;
  out_notion_id := v_id;
  out_lifecycle_version := v_next_version;
  RETURN NEXT;
END;
$fn$;
