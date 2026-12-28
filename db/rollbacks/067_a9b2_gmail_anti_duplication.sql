-- Rollback for 067_a9b2_gmail_anti_duplication.sql.
-- Local isolated PostgreSQL only. Never run against Neon or production.
-- Restores platform.email_outbox to the pre-9B-2 column set.

DROP TRIGGER IF EXISTS email_send_attempt_ledger_append_only_truncate ON platform.email_send_attempt_ledger;
DROP TRIGGER IF EXISTS email_send_attempt_ledger_append_only ON platform.email_send_attempt_ledger;
DROP FUNCTION IF EXISTS platform.email_send_attempt_ledger_reject_mutation();
DROP TABLE IF EXISTS platform.email_send_revision_auth;
DROP TABLE IF EXISTS platform.email_send_attempt_ledger;

DROP TRIGGER IF EXISTS email_outbox_protect_reconciliation_ref ON platform.email_outbox;
DROP FUNCTION IF EXISTS platform.email_outbox_protect_reconciliation_ref();

DROP INDEX IF EXISTS platform.email_outbox_delivered_rfc_message_id;
DROP INDEX IF EXISTS platform.email_outbox_provider_message_id;
DROP INDEX IF EXISTS platform.email_outbox_reconciliation_ref_unique;
DROP INDEX IF EXISTS platform.email_outbox_logical_send_active;

ALTER TABLE platform.email_outbox DROP COLUMN IF EXISTS revision_key;
ALTER TABLE platform.email_outbox DROP COLUMN IF EXISTS transport;
ALTER TABLE platform.email_outbox DROP COLUMN IF EXISTS delivered_rfc_message_id;
ALTER TABLE platform.email_outbox DROP COLUMN IF EXISTS provider_message_id;
ALTER TABLE platform.email_outbox DROP COLUMN IF EXISTS logical_send_key;
