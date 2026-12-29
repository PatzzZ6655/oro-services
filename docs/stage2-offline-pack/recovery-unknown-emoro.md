# Recovery card — unknown Emoro row

**UNAPPROVED until Pat signs.** No manual SQL writes. Do not resend. Do not reopen the revoked session.

Target row: outbox `194f1db9-1402-4542-9061-d72a9362f573`, session `e3384257-44da-490e-9d3e-d9afb6d5ce7a`, provider id `1a2c16251162ad4a`.

Pinned duplicate evidence: `docs/stage2-offline-pack/unknown-emoro-duplicate-evidence.json`, SHA-256 `34077ee216ed45d791a64ee3a399e41a01242c2ad9b457619e644d1b7d5ffde1`. Query `in:sent after:1798539873 before:1798541674` returned exactly `[1a2c16251162ad4a]` with no next page. This proof is only for that outbox, provider id, attempt 1, and session.

## Exact env

Leave send flags OFF:

- `INVOICE_GMAIL_PRODUCTION_SEND_ENABLED` unset or not `true`
- `INVOICE_GMAIL_PRODUCTION_CUSTOMER_SEND_ENABLED` unset or not `true`
- `INVOICE_GMAIL_PRODUCTION_RECONCILE_ENABLED` off until the recovery window
- `INVOICE_GMAIL_PRODUCTION_RECONCILE_MODE=gmail_metadata_bounded`
- `INVOICE_GMAIL_PRODUCTION_OAUTH_SCOPE=https://www.googleapis.com/auth/gmail.metadata`
- `INVOICE_GMAIL_PRODUCTION_MAILBOX=pat.z@orosvc.com`
- `INVOICE_GMAIL_PRODUCTION_CLIENT_ID` existing production client
- `INVOICE_GMAIL_PRODUCTION_CLIENT_SECRET` existing production secret
- `INVOICE_GMAIL_PRODUCTION_REFRESH_TOKEN` existing production refresh token

Do not add OAuth scopes. Do not change cron or migrations.

## Deploy and recovery steps

1. After merge, wait until production READY is the same post-merge SHA.
2. Set only `INVOICE_GMAIL_PRODUCTION_RECONCILE_ENABLED=true`. Leave send flags off.
3. Redeploy that same SHA once so the reconcile flag is live.
4. Owner signs in and opens `https://www.orosvc.com/internal/stage2cd`.
5. Confirm preflight shows `unknownRecovery` for outbox `194f1db9-1402-4542-9061-d72a9362f573`, `flags.send=false`, and reconcile enabled.
6. Run the pre-check SQL below. Do not write SQL.
7. Press **Recover unknown Emoro row** once. The button disables after a confirmed recovery.
8. Regardless of outcome: set `INVOICE_GMAIL_PRODUCTION_RECONCILE_ENABLED` off, redeploy from the post-merge deployment without `withLatestCommit`, verify READY and the `www.orosvc.com` alias, delete the reconcile env var, then run the independent post-check SQL.

## Expected result

- Outbox status becomes `sent`.
- `provider_message_id` stays `1a2c16251162ad4a`.
- `delivered_rfc_message_id` is the Gmail Message-ID from the stored SENT message.
- Session `e3384257-44da-490e-9d3e-d9afb6d5ce7a` stays `revoked`.
- Barrier moves to `sent`. Attempt ledger stays one row.
- Both brand gates stay closed/revoked.
- No Gmail send call is made.

## Pre-check and post-check SQL

Read-only:

```sql
SELECT id, status, provider_message_id, delivered_rfc_message_id, reconciliation_ref, claimed_at
  FROM platform.email_outbox
 WHERE id = '194f1db9-1402-4542-9061-d72a9362f573';

SELECT business, family_key, state, outbox_id
  FROM platform.invoice_send_family_barrier
 WHERE outbox_id = '194f1db9-1402-4542-9061-d72a9362f573';

SELECT count(*) AS attempt_count, min(attempt_no) AS attempt_no
  FROM platform.invoice_gmail_send_attempt_ledger
 WHERE outbox_id = '194f1db9-1402-4542-9061-d72a9362f573';

SELECT session_id, status, run_id
  FROM platform.invoice_gmail_controlled_session
 WHERE session_id = 'e3384257-44da-490e-9d3e-d9afb6d5ce7a';

SELECT business, send_enabled, revoked
  FROM platform.invoice_gmail_session_gate
 WHERE session_id = 'e3384257-44da-490e-9d3e-d9afb6d5ce7a'
 ORDER BY business;

SELECT business, send_enabled, revoked
  FROM platform.invoice_gmail_send_gate
 WHERE org_id = 'oro'
 ORDER BY business;
```

Pre-check expect: outbox `unknown` or `sending`, provider `1a2c16251162ad4a`, one ledger attempt, session `revoked`, gates `send_enabled=false`.

Post-check expect: outbox `sent` / `1a2c16251162ad4a` / a non-empty RFC Message-ID, barrier `sent`, one ledger attempt, session `revoked`, gates still closed.

## Shutdown

1. Set `INVOICE_GMAIL_PRODUCTION_RECONCILE_ENABLED` off (unset or not `true`).
2. Redeploy from the post-merge deployment without `withLatestCommit`, then verify READY and the `www.orosvc.com` alias. Send flags stay off.
3. Delete the reconcile env var.
4. Leave `INVOICE_GMAIL_PRODUCTION_SEND_ENABLED` and `INVOICE_GMAIL_PRODUCTION_CUSTOMER_SEND_ENABLED` off.
5. Do not reopen the revoked session. A later full run needs a new approved session.

## Live send baseline argument

The live send path does not GET ~800 SENT messages. Before the first outbox claim, and only while the row is unclaimed, the server always lists SENT ids fresh (`maxResults=500`, until no `nextPageToken`) under one 10s deadline and stores that baseline in `email_outbox.payload.gmailSentBaseline`, bound to outbox id, reconciliation ref, mailbox, and capture time. A baseline already present on a queued row is never reused. After capture the server re-reads the DB clock and re-checks approval liveness before claiming. Recovery requires `baseline.outboxId` to equal the row id and `capturedAt <= claimedAt`. Enqueue already writes the ledger before any Gmail POST, so capture allows 0 or 1 ledger rows for that outbox. Baseline capture allows at most one ledger row for that outbox. After a clean pre-POST failure the family ledger can show `attempt_no` greater than 1 on a later retry; that retry still captures a fresh baseline, and baseline reconcile is used only when the recovered row has exactly one ledger attempt with `attempt_no=1`. The reconciliation ref is unique, and this row has never been posted, so the ref cannot have been used by this outbox before the baseline. After send, reconcile lists SENT again and GETs only ids absent from the baseline. The stored provider id must be in that new set and not in the baseline. A second ref hit fails. A final re-list catches ids that arrived during the scan. More than 20 new ids fails closed. Without a baseline, recovery keeps the exhaustive fail-closed scan. The one-off Emoro recovery uses pinned evidence instead of either scan.

Expected Gmail cost per live send: 6 list calls + 2 profile + 1 GET ≈ 52 quota units. That is two SENT pages before claim, then after send two more SENT pages, a final re-list of two pages, and one metadata GET for the new id. 800 metadata GETs would be 16,000 quota units and is not used on the live path.

## Emporo-only follow-up

See `docs/stage2-offline-pack/emporo-only-retest.md`. The revoked Emoro session stays closed.
