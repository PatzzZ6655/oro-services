# Stage 2B approval pack

**HOLD / UNAPPROVED.** This package does not authorize live OAuth, Neon writes, Vercel flag changes, cron, or any email.

## Scope

Stage 2B is a read-only production Gmail probe. It is not Stage 2C send and not Stage 2D live watchdog activation. Production-only. Preview and Development environments stay untouched.

## Dedicated GCP project

- Use a new dedicated Google Cloud Internal project for production Gmail.
- Do **not** reuse old GCP project `704215571180`.
- Do **not** reuse isolated A9B test project `865378277531`.
- Do **not** reuse any existing Drive, Calendar, or Staff credentials.

## Exact OAuth scopes

The granted scopes must be exactly:

- `https://www.googleapis.com/auth/gmail.send`
- `https://www.googleapis.com/auth/gmail.metadata`

Reject empty, omitted, broad, or extra scopes, including `https://mail.google.com/`, `gmail.readonly`, `gmail.modify`, and settings scopes.

## Six production-only env vars

These stay unset until Pat supplies them through the secure input path and gives a later explicit approval:

1. `INVOICE_GMAIL_PRODUCTION_CLIENT_ID`
2. `INVOICE_GMAIL_PRODUCTION_CLIENT_SECRET`
3. `INVOICE_GMAIL_PRODUCTION_REFRESH_TOKEN`
4. `INVOICE_GMAIL_PRODUCTION_MAILBOX=pat.z@orosvc.com`
5. `INVOICE_GMAIL_PRODUCTION_OAUTH_SCOPE=https://www.googleapis.com/auth/gmail.metadata`

`oauth.ts` `configuredScopeAllowed` accepts a single marker (`https://www.googleapis.com/auth/gmail.metadata` or `https://www.googleapis.com/auth/gmail.send`). The actual Google OAuth grant must still be exactly `https://www.googleapis.com/auth/gmail.send` + `https://www.googleapis.com/auth/gmail.metadata`.
6. `INVOICE_GMAIL_PRODUCTION_RECONCILE_MODE=gmail_metadata_bounded`

## Eight flags

Stage 2B allows only the probe flag:

- `INVOICE_GMAIL_PRODUCTION_STAGE2_PROBE_ENABLED=true`

All of the following stay explicitly OFF / not `true`:

- `INVOICE_GMAIL_PRODUCTION_SEND_ENABLED`
- `INVOICE_GMAIL_PRODUCTION_RECONCILE_ENABLED`
- `INVOICE_GMAIL_PRODUCTION_APPROVAL_ENABLED`
- `INVOICE_GMAIL_PRODUCTION_FAMILY_BARRIER_ENABLED`
- `INVOICE_GMAIL_PRODUCTION_CUSTOMER_SEND_ENABLED`
- `INVOICE_GMAIL_PRODUCTION_SYNTHETIC_PROBE_ENABLED`
- `INVOICE_GMAIL_PRODUCTION_WATCHDOG_ENABLED`

## Pat secure input and approval flow (future, HOLD)

1. Pat enters the six production-only env vars through the secure production input path. Preview/Development are not used.
2. Redeploy production and confirm the production alias is `READY`.
3. Owner-only `POST` `mode: "probe"`.
4. Non-owner callers are rejected. Forbidden modes (`approve`, `enqueue`, `dispatch`, `cancel`, `reconcile`, `gate-enable`, send) are rejected.
5. Confirm 0 DB writes and 0 sends before and after the probe.
6. Owner close-only is **not** called in the normal 2B flow. It remains an emergency-only path.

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

## Approval

Approval: **HOLD / UNAPPROVED — offline ready only.**
