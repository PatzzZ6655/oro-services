# Emporo-only controlled retest

**UNAPPROVED until Pat signs.** Offline plan only. No live send from this card. Do not reopen session `e3384257-44da-490e-9d3e-d9afb6d5ce7a`. Do not touch outbox `194f1db9-1402-4542-9061-d72a9362f573`.

R1 already sent Emoro `TEST_INV_R7224313181`. This retest sends Emporo only, once, to `zhuyubskl@gmail.com`.

## Plan

1. Deploy the merged SHA. Confirm READY and `www.orosvc.com`.
2. Seed a new run with `send_mode: "emporo_only"` in the seed, bind, and send manifests. The mode is part of each approved hash.
3. Server seed creates only the Emporo fixture. The Emoro session gate is inserted already revoked. Approve, enqueue, gate-open, and dispatch reject Emoro for that session.
4. Strict guard must pass before seed, authorize, runner start, and claim: reconcile flag on, `INVOICE_GMAIL_PRODUCTION_RECONCILE_MODE=gmail_metadata_bounded`, `INVOICE_GMAIL_PRODUCTION_OAUTH_SCOPE=https://www.googleapis.com/auth/gmail.metadata`, mailbox `pat.z@orosvc.com`.
5. One Emporo send. Runner reconciles because confirm-send stays off the live path. Any failure locks back. No retry.
6. Lock back, delete temporary env vars, run the post-check SQL.

## Temporary env

Set only for the window, then delete:

- `INVOICE_GMAIL_PRODUCTION_SEND_ENABLED=true`
- `INVOICE_GMAIL_PRODUCTION_APPROVAL_ENABLED=true`
- `INVOICE_GMAIL_PRODUCTION_RECONCILE_ENABLED=true`
- `INVOICE_GMAIL_PRODUCTION_WATCHDOG_ENABLED=true`
- `INVOICE_GMAIL_PRODUCTION_RECONCILE_MODE=gmail_metadata_bounded`
- `INVOICE_GMAIL_PRODUCTION_OAUTH_SCOPE=https://www.googleapis.com/auth/gmail.metadata`
- `INVOICE_GMAIL_PRODUCTION_MAILBOX=pat.z@orosvc.com`
- `STAGE2CD_PRODUCTION_ADMISSION_ENABLED=true`
- `STAGE2CD_CONTROLLED_SEND_AUTH_ENABLED=true`

Leave `INVOICE_GMAIL_PRODUCTION_CUSTOMER_SEND_ENABLED` off. Do not add OAuth scopes. Do not change migrations.

## Steps

1. After merge, wait until production READY is the post-merge SHA and `www.orosvc.com` aliases it.
2. Set the temporary env vars and redeploy that same SHA.
3. Open `https://www.orosvc.com/internal/stage2cd`. Preflight `strictReconcile.ok` must be true. No secrets are shown.
4. Run the pre-check SQL. Do not write SQL.
5. Load seed, bind, and send manifests whose `send_mode` is `emporo_only`. Seed, bind, authorize, then start the runner once.
6. Confirm one Emporo send, baseline evidence on the outbox payload (`baselineIdCount`, `captureDurationMs`, `newIdCount`, `reconcileDurationMs`), and session closed.
7. Regardless of outcome: turn send, approval, reconcile, watchdog, admission, and send-auth flags off, redeploy the post-merge SHA without `withLatestCommit`, verify READY and the alias, delete the temporary env vars, then run the post-check SQL.

## Read-only SQL

```sql
SELECT session_id, run_id, status
  FROM platform.invoice_gmail_controlled_session
 WHERE run_id = '<new-emporo-only-run-id>';

SELECT business, send_enabled, revoked
  FROM platform.invoice_gmail_session_gate
 WHERE session_id = '<new-session-id>'
 ORDER BY business;

SELECT invoice_number, business
  FROM platform.invoice_gmail_session_fixture
 WHERE session_id = '<new-session-id>';

SELECT id, business, status, provider_message_id, payload->'gmailSentBaseline'->>'idCount' AS baseline_id_count,
       payload->'baselineEvidence' AS baseline_evidence
  FROM platform.email_outbox
 WHERE payload->>'productionGmail' = 'true'
   AND business = 'emporo'
   AND payload->>'invoiceNumber' = '<emporo-invoice-number>';

SELECT count(*) AS emoro_approvals
  FROM platform.invoice_send_approval
 WHERE business = 'emoro'
   AND invoice_number = '<emoro-invoice-number-for-this-run>';

SELECT business, family_key, state, outbox_id
  FROM platform.invoice_send_family_barrier
 WHERE business = 'emporo'
   AND invoice_number = '<emporo-invoice-number>';

SELECT count(*) AS attempt_count, min(attempt_no) AS attempt_no
  FROM platform.invoice_gmail_send_attempt_ledger
 WHERE business = 'emporo'
   AND outbox_id = '<emporo-outbox-id>';

SELECT id, status, provider_message_id
  FROM platform.email_outbox
 WHERE id = '194f1db9-1402-4542-9061-d72a9362f573';

SELECT session_id, status
  FROM platform.invoice_gmail_controlled_session
 WHERE session_id = 'e3384257-44da-490e-9d3e-d9afb6d5ce7a';
```

Pre-check expect: old Emoro row `sent`, old session `revoked`, no new session yet.

Post-check expect: new session `closed`, Emporo gate revoked, Emoro gate revoked and never opened, one Emporo fixture, one Emporo outbox `sent`, zero Emoro approvals for the new run, old rows unchanged.
