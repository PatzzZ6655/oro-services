-- Third-layer emergency close-only SQL. DO NOT EXECUTE from this PR.
-- Isolated rehearsal / later approved incident use only.
-- Never reopens gates. Never deletes audit rows. Never sends email.
-- Apply only after independent confirmation that layers 1 and 2 failed.

BEGIN;
SELECT pg_advisory_xact_lock(hashtext('stage2-online-auto-lockback-watchdog'));

UPDATE platform.invoice_gmail_send_gate
   SET send_enabled = false,
       revoked = true
 WHERE org_id = 'oro'
   AND business IN ('emoro', 'emporo')
   AND (send_enabled = true OR revoked = false);

UPDATE platform.invoice_gmail_session_gate
   SET send_enabled = false,
       revoked = true
 WHERE send_enabled = true OR revoked = false;

UPDATE platform.invoice_gmail_controlled_session
   SET status = 'revoked',
       closed_at = clock_timestamp(),
       lockback_reason = 'emergency_third_layer_close_only'
 WHERE status IN ('seeded', 'open');

COMMIT;
