# Recovery card — unknown Emoro row

**UNAPPROVED until Pat signs.** No manual SQL. Do not resend. Do not reopen the revoked session.

Target row: outbox `194f1db9-1402-4542-9061-d72a9362f573`, session `e3384257-44da-490e-9d3e-d9afb6d5ce7a`, provider id `1a2c16251162ad4a`.

## Minimal env

Leave send flags OFF:

- `INVOICE_GMAIL_PRODUCTION_SEND_ENABLED` unset or not `true`
- `INVOICE_GMAIL_PRODUCTION_CUSTOMER_SEND_ENABLED` unset or not `true`
- `INVOICE_GMAIL_PRODUCTION_RECONCILE_ENABLED=true`
- existing Gmail reconcile credentials, mailbox, scope, and mode unchanged

## Steps

1. Owner signs in and opens `https://www.orosvc.com/internal/stage2cd`.
2. Confirm preflight shows the unknown recovery row and send flags off.
3. Press **Recover unknown Emoro row** once.
4. Confirm the response is `sent_confirmed` for that outbox only. The session stays `revoked`.
5. Turn `INVOICE_GMAIL_PRODUCTION_RECONCILE_ENABLED` off after the readback.

## Emporo-only follow-up

Not feasible as a safe one-brand send with the current runner. The deterministic runner always sends both brands, and a revoked session cannot be reopened. A later full run needs a new approved session after this recovery. This card does not add a rerun pack.
