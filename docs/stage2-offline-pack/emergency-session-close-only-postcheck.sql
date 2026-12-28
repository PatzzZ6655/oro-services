-- Read-only post-check for the third-layer emergency close-only SQL.
-- DO NOT EXECUTE from this PR. SELECT only. Never writes.

SELECT business, send_enabled, revoked
  FROM platform.invoice_gmail_send_gate
 WHERE org_id = 'oro'
   AND business IN ('emoro', 'emporo')
 ORDER BY business;

SELECT session_id, business, send_enabled, revoked
  FROM platform.invoice_gmail_session_gate
 ORDER BY session_id, business;

SELECT session_id, status, closed_at, lockback_reason
  FROM platform.invoice_gmail_controlled_session
 ORDER BY created_at;
