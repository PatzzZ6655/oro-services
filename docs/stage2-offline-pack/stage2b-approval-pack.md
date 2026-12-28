# Stage 2B approval pack

**HOLD / UNAPPROVED.** This package does not authorize live OAuth, Neon writes, Vercel flag changes, cron, or any email.

## Scope

Stage 2B is a read-only production Gmail probe. It is not Stage 2C send and not Stage 2D live watchdog activation.

## Dedicated GCP project

- Use a new dedicated Google Cloud Internal project for production Gmail.
- Do not reuse the isolated A9B test project `865378277531`.
- Do not reuse Drive / Calendar OAuth clients.

## Exact OAuth scopes

The granted scopes must be exactly:

- `https://www.googleapis.com/auth/gmail.send`
- `https://www.googleapis.com/auth/gmail.metadata`

Reject empty, omitted, broad, or extra scopes, including `https://mail.google.com/`, `gmail.readonly`, `gmail.modify`, and settings scopes.

## Production-only sensitive env vars

These stay unset until a later explicit Pat approval:

- `INVOICE_GMAIL_PRODUCTION_CLIENT_ID`
- `INVOICE_GMAIL_PRODUCTION_CLIENT_SECRET`
- `INVOICE_GMAIL_PRODUCTION_REFRESH_TOKEN`
- `INVOICE_GMAIL_PRODUCTION_MAILBOX`

Stage 2B flags:

- `INVOICE_GMAIL_PRODUCTION_STAGE2_PROBE_ENABLED=true`
- `INVOICE_GMAIL_PRODUCTION_SEND_ENABLED` remains not `true`
- `INVOICE_GMAIL_PRODUCTION_RECONCILE_ENABLED` remains not `true`
- `INVOICE_GMAIL_PRODUCTION_CUSTOMER_SEND_ENABLED` remains not `true`
- `INVOICE_GMAIL_PRODUCTION_WATCHDOG_ENABLED` remains not `true`

## Three existing metadata probes

Probe only these already recorded SENT metadata IDs:

1. `1a2bb3357f73c450` — primary_v1_2
2. `1a2bb577c4291bf1` — emoro_v1_1
3. `1a2bb578627b89b2` — emporo_v1_1

Recipient lock remains `zhuyubskl@gmail.com`.

## Hard zeros

- 0 sends
- 0 database writes
- `mode: "probe"` only
- approve / enqueue / dispatch / cancel / reconcile / gate-enable remain rejected
- owner close-only gate remains the only allowed write, and only as emergency shutdown

## Approval

Approval: **HOLD / UNAPPROVED — offline ready only.**
