-- Rollback for 069_phase9b2_stage2cd_session_recovery.sql.
-- Local isolated PostgreSQL only. Never run against Neon or production.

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
