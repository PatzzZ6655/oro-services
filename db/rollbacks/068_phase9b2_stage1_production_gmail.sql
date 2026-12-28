-- Rollback for 068_phase9b2_stage1_production_gmail.sql.
-- Local isolated PostgreSQL only. Never run against Neon or production.

DROP TABLE IF EXISTS platform.invoice_gmail_send_gate;
DROP TABLE IF EXISTS platform.invoice_published_pdf;
DROP TABLE IF EXISTS platform.invoice_send_attachment;
DROP TABLE IF EXISTS platform.invoice_send_approval;
DROP TRIGGER IF EXISTS invoice_gmail_send_attempt_ledger_append_only_truncate ON platform.invoice_gmail_send_attempt_ledger;
DROP TRIGGER IF EXISTS invoice_gmail_send_attempt_ledger_append_only ON platform.invoice_gmail_send_attempt_ledger;
DROP FUNCTION IF EXISTS platform.invoice_gmail_send_attempt_ledger_reject_mutation();
DROP TABLE IF EXISTS platform.invoice_gmail_send_attempt_ledger;
DROP TABLE IF EXISTS platform.invoice_send_family_barrier;
