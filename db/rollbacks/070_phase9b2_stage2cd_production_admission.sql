-- Isolated rollback only. Never run against production.
DROP TRIGGER IF EXISTS invoice_gmail_deployment_binding_append_only ON platform.invoice_gmail_deployment_binding;
DROP FUNCTION IF EXISTS platform.invoice_gmail_deployment_binding_immutable();
DROP TABLE IF EXISTS platform.invoice_gmail_deployment_binding;
DROP TRIGGER IF EXISTS invoice_gmail_admission_receipt_append_only ON platform.invoice_gmail_admission_receipt;
DROP FUNCTION IF EXISTS platform.invoice_gmail_admission_receipt_immutable();
DROP TABLE IF EXISTS platform.invoice_gmail_admission_receipt;
ALTER TABLE platform.invoice_gmail_controlled_session
  DROP COLUMN IF EXISTS window_start,
  DROP COLUMN IF EXISTS window_end,
  DROP COLUMN IF EXISTS code_sha,
  DROP COLUMN IF EXISTS deployment_anchor,
  DROP COLUMN IF EXISTS deployment_id,
  DROP COLUMN IF EXISTS previous_deployment_id;
