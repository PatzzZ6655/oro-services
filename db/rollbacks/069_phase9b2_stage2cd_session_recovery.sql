-- Rollback for 069_phase9b2_stage2cd_session_recovery.sql.
-- ISOLATED-LOCAL ONLY. Drops recovery audit tables. Never run against Neon or production.
-- Production recovery is forward-fix / close-only; see docs/stage2-offline-pack/draft-production-controlled-entry.md.

DROP TRIGGER IF EXISTS email_outbox_voided_immutable ON platform.email_outbox;
DROP FUNCTION IF EXISTS platform.email_outbox_reject_voided_mutation();
DROP TRIGGER IF EXISTS invoice_gmail_session_gate_immutable ON platform.invoice_gmail_session_gate;
DROP FUNCTION IF EXISTS platform.invoice_gmail_session_gate_reject_reopen();
DROP TRIGGER IF EXISTS invoice_gmail_controlled_session_immutable ON platform.invoice_gmail_controlled_session;
DROP FUNCTION IF EXISTS platform.invoice_gmail_controlled_session_reject_reopen();

DROP TRIGGER IF EXISTS invoice_gmail_void_audit_append_only ON platform.invoice_gmail_void_audit;
DROP FUNCTION IF EXISTS platform.invoice_gmail_void_audit_reject_mutation();
DROP TABLE IF EXISTS platform.invoice_gmail_void_audit;
DROP TABLE IF EXISTS platform.invoice_gmail_session_fixture;
DROP TABLE IF EXISTS platform.invoice_gmail_session_gate;
DROP TABLE IF EXISTS platform.invoice_gmail_controlled_session;

ALTER TABLE platform.invoice_send_family_barrier
  DROP CONSTRAINT IF EXISTS invoice_send_family_barrier_state_check;

ALTER TABLE platform.invoice_send_family_barrier
  ADD CONSTRAINT invoice_send_family_barrier_state_check
  CHECK (state IN (
    'claimed',
    'in_flight',
    'sent',
    'legacy_sent',
    'unknown',
    'accepted_unverified',
    'stranded',
    'post_send_db_failed'
  ));
