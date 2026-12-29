# Emporo-only controlled retest

**UNAPPROVED until Pat signs.** Offline plan only. No live send from this card. Do not reopen session `e3384257-44da-490e-9d3e-d9afb6d5ce7a`. Do not touch outbox `194f1db9-1402-4542-9061-d72a9362f573`.

R1 already sent Emoro `TEST_INV_R7224313181`. This retest sends Emporo only, once, to `zhuyubskl@gmail.com`. The undo window is 10 minutes. Generate and hash every manifest before deploy. Do not edit a manifest after its SHA is pinned.

## Plan

1. Generate seed, bind, and send manifests with `send_mode: "emporo_only"` and pin their SHA-256 values.
2. Deploy the merged SHA. Confirm READY and `www.orosvc.com`.
3. Server seed creates only the Emporo fixture. The Emoro session gate is inserted already revoked.
4. Strict guard must pass: reconcile flag on, permanent `INVOICE_GMAIL_PRODUCTION_RECONCILE_MODE=gmail_metadata_bounded`, permanent `INVOICE_GMAIL_PRODUCTION_OAUTH_SCOPE=https://www.googleapis.com/auth/gmail.metadata`, permanent mailbox `pat.z@orosvc.com`.
5. One Emporo send. The runner waits out the 10-minute undo window, then reconciles. Any failure locks back. No retry.
6. Lock back, delete only the temporary env vars, run the post-check SQL.

## Permanent production vars

These stay set. Never delete them:

- `INVOICE_GMAIL_PRODUCTION_RECONCILE_MODE=gmail_metadata_bounded`
- `INVOICE_GMAIL_PRODUCTION_OAUTH_SCOPE=https://www.googleapis.com/auth/gmail.metadata`
- `INVOICE_GMAIL_PRODUCTION_MAILBOX=pat.z@orosvc.com`

## Temporary env

Set only for the window, then delete exactly these:

- `STAGE2CD_PRODUCTION_ADMISSION_ENABLED=true`
- `STAGE2CD_CONTROLLED_SEND_AUTH_ENABLED=true`
- `INVOICE_GMAIL_PRODUCTION_SEND_ENABLED=true`
- `INVOICE_GMAIL_PRODUCTION_APPROVAL_ENABLED=true`
- `INVOICE_GMAIL_PRODUCTION_SYNTHETIC_PROBE_ENABLED=true`
- `INVOICE_GMAIL_PRODUCTION_RECONCILE_ENABLED=true`
- `INVOICE_GMAIL_PRODUCTION_WATCHDOG_ENABLED=true`
- `STAGE2CD_DEPLOYMENT_ANCHOR`
- `STAGE2CD_APPROVED_SHA256S`

Leave `INVOICE_GMAIL_PRODUCTION_CUSTOMER_SEND_ENABLED` off. Leave `INVOICE_GMAIL_PRODUCTION_LEGACY_VOID_ENABLED` off. Do not add OAuth scopes. Do not change migrations.

## Manifest examples

Replace the window, code SHA, anchor, run id, plan hash, and fixture hashes. Keep `send_mode` identical in all three.

```json
{
  "kind": "stage2cd-controlled-session-approval",
  "send_mode": "emporo_only",
  "run_id": "<new-emporo-only-run-id>",
  "recipient": "zhuyubskl@gmail.com",
  "org_id": "oro",
  "plan_sha256": "<plan-sha256>",
  "fixtures": [{ "business": "emporo" }]
}
```

```json
{
  "kind": "stage2cd-deployment-bind-approval",
  "send_mode": "emporo_only",
  "run_id": "<new-emporo-only-run-id>",
  "recipient": "zhuyubskl@gmail.com",
  "session_id": "<SESSION_ID_FROM_CARD_C>",
  "deployment_id": "<NEW_READY_DEPLOYMENT_ID_FROM_D1>"
}
```

```json
{
  "kind": "stage2cd-controlled-send-approval",
  "send_mode": "emporo_only",
  "recipient": "zhuyubskl@gmail.com",
  "session_id": "<SESSION_ID_FROM_CARD_C>",
  "deployment_id": "<NEW_READY_DEPLOYMENT_ID_FROM_D1>"
}
```

## Steps

1. Before deploy, generate the three manifests and record each SHA-256.
2. After merge, wait until production READY is the post-merge SHA and `www.orosvc.com` aliases it.
3. Set the temporary env vars, including the pinned SHA list, and redeploy that same SHA.
4. Open `https://www.orosvc.com/internal/stage2cd`. Preflight `strictReconcile.ok` must be true. No secrets are shown.
5. Run the pre-check SQL. Do not write SQL.
6. Seed, bind, authorize, then start the runner once. Expect one 10-minute undo wait, one Emporo send, baseline evidence on the runner receipt, and session `closed`.
7. Regardless of outcome: turn the temporary flags off, redeploy the post-merge SHA without `withLatestCommit`, verify READY and the alias, delete only the temporary env vars, then run the post-check SQL. Leave the permanent reconcile mode, OAuth scope, and mailbox in place.

## Read-only SQL

Pre-check:

```sql
SELECT session_id, run_id, status
  FROM platform.invoice_gmail_controlled_session
 WHERE status IN ('seeded', 'open');

SELECT count(*) AS unresolved
  FROM platform.email_outbox
 WHERE payload->>'productionGmail' = 'true'
   AND status IN ('queued', 'sending', 'unknown', 'failed');

SELECT id, status, provider_message_id
  FROM platform.email_outbox
 WHERE id = '194f1db9-1402-4542-9061-d72a9362f573';

SELECT session_id, status
  FROM platform.invoice_gmail_controlled_session
 WHERE session_id = 'e3384257-44da-490e-9d3e-d9afb6d5ce7a';
```

Pre-check expect: no live session, zero unresolved production rows, old Emoro row `sent`, old session `revoked`.

Post-check:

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

SELECT id, business, status, provider_message_id, payload->>'to' AS recipient,
       payload->'baselineEvidence' AS baseline_evidence
  FROM platform.email_outbox
 WHERE payload->>'productionGmail' = 'true'
   AND business = 'emporo'
   AND payload->>'invoiceNumber' = '<emporo-invoice-number>';

SELECT count(*) AS emoro_outbox
  FROM platform.email_outbox
 WHERE business = 'emoro'
   AND payload->>'productionGmail' = 'true'
   AND id <> '194f1db9-1402-4542-9061-d72a9362f573'
   AND created_at >= '<window-start>';

SELECT count(*) AS emoro_ledger
  FROM platform.invoice_gmail_send_attempt_ledger
 WHERE business = 'emoro'
   AND created_at >= '<window-start>';
```

Post-check expect: new session `closed`, both gates revoked, one Emporo fixture, one Emporo outbox `sent` to `zhuyubskl@gmail.com`, baseline evidence present, zero new Emoro outbox rows, zero new Emoro ledger rows, old rows unchanged.
