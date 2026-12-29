-- Third-layer emergency close-only SQL. DO NOT EXECUTE from this PR.
-- Isolated rehearsal / later approved incident use only.
-- Never reopens gates. Never deletes audit rows. Never sends email.
-- Apply only after independent confirmation that layers 1 and 2 failed.
-- Verification failure raises and rolls back the whole transaction.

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

DO $$
DECLARE
  legacy_closed integer;
  session_open integer;
  session_live integer;
BEGIN
  SELECT count(*) INTO legacy_closed
    FROM platform.invoice_gmail_send_gate
   WHERE org_id = 'oro'
     AND business IN ('emoro', 'emporo')
     AND send_enabled = false
     AND revoked = true;
  IF legacy_closed <> 2 THEN
    RAISE EXCEPTION 'emergency close-only verification failed: legacy gates %', legacy_closed;
  END IF;

  SELECT count(*) INTO session_open
    FROM platform.invoice_gmail_session_gate
   WHERE send_enabled = true OR revoked = false;
  IF session_open <> 0 THEN
    RAISE EXCEPTION 'emergency close-only verification failed: session gates still open';
  END IF;

  SELECT count(*) INTO session_live
    FROM platform.invoice_gmail_controlled_session
   WHERE status IN ('seeded', 'open');
  IF session_live <> 0 THEN
    RAISE EXCEPTION 'emergency close-only verification failed: session not terminal';
  END IF;
END $$;

COMMIT;

-- Read-only post-check. Run separately after COMMIT. Does not write.
-- SELECT business, send_enabled, revoked
--   FROM platform.invoice_gmail_send_gate
--  WHERE org_id = 'oro' AND business IN ('emoro', 'emporo')
--  ORDER BY business;
-- SELECT session_id, business, send_enabled, revoked
--   FROM platform.invoice_gmail_session_gate
--  ORDER BY session_id, business;
-- SELECT session_id, status
--   FROM platform.invoice_gmail_controlled_session
--  ORDER BY created_at;
