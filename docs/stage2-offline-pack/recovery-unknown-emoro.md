# Recovery card — unknown Emoro row

**UNAPPROVED until Pat signs.** No manual SQL writes. Do not resend. Do not reopen the revoked session.

Target row: outbox `194f1db9-1402-4542-9061-d72a9362f573`, session `e3384257-44da-490e-9d3e-d9afb6d5ce7a`, provider id `1a2c16251162ad4a`.

## Exact env

Leave send flags OFF:

- `INVOICE_GMAIL_PRODUCTION_SEND_ENABLED` unset or not `true`
- `INVOICE_GMAIL_PRODUCTION_CUSTOMER_SEND_ENABLED` unset or not `true`
- `INVOICE_GMAIL_PRODUCTION_RECONCILE_ENABLED=true`
- `INVOICE_GMAIL_PRODUCTION_RECONCILE_MODE=gmail_metadata_bounded`
- `INVOICE_GMAIL_PRODUCTION_OAUTH_SCOPE=https://www.googleapis.com/auth/gmail.metadata`
- `INVOICE_GMAIL_PRODUCTION_MAILBOX=pat.z@orosvc.com`
- `INVOICE_GMAIL_PRODUCTION_CLIENT_ID` existing production client
- `INVOICE_GMAIL_PRODUCTION_CLIENT_SECRET` existing production secret
- `INVOICE_GMAIL_PRODUCTION_REFRESH_TOKEN` existing production refresh token

Do not change cron, migrations, or any other send flag.

## Operator steps

1. Owner signs in and opens `https://www.orosvc.com/internal/stage2cd`.
2. Confirm preflight shows `unknownRecovery` for outbox `194f1db9-1402-4542-9061-d72a9362f573`, `flags.send=false`, and reconcile enabled.
3. Press **Recover unknown Emoro row** once. The button disables after a confirmed recovery.
4. Confirm the JSON log shows `sent_confirmed` for that outbox only.
5. Run the post-check query below. Do not write SQL.

## Expected result

- Outbox status becomes `sent`.
- `provider_message_id` stays `1a2c16251162ad4a`.
- `delivered_rfc_message_id` is the Gmail Message-ID from the stored SENT message.
- Session `e3384257-44da-490e-9d3e-d9afb6d5ce7a` stays `revoked`.
- No Gmail send call is made.

## Post-check query

Read-only:

```sql
SELECT status, provider_message_id, delivered_rfc_message_id
  FROM platform.email_outbox
 WHERE id = '194f1db9-1402-4542-9061-d72a9362f573';

SELECT status
  FROM platform.invoice_gmail_controlled_session
 WHERE session_id = 'e3384257-44da-490e-9d3e-d9afb6d5ce7a';
```

Expect outbox `sent` / `1a2c16251162ad4a` / a non-empty RFC Message-ID, and session `revoked`.

## Shutdown

1. Set `INVOICE_GMAIL_PRODUCTION_RECONCILE_ENABLED` off (unset or not `true`).
2. Leave `INVOICE_GMAIL_PRODUCTION_SEND_ENABLED` and `INVOICE_GMAIL_PRODUCTION_CUSTOMER_SEND_ENABLED` off.
3. Do not reopen the revoked session. A later full run needs a new approved session.

## Emporo-only follow-up

Not feasible as a safe one-brand send with the current runner. The deterministic runner always sends both brands, and a revoked session cannot be reopened. This card does not add a rerun pack.
