# Owner-only A5/A13 manual pilot
Default off. The new review endpoint and owner page do nothing until the explicit manual entry switch and the separately approved provider modes are enabled. Ordinary visits, reports, quotes, invoices, existing Google Calendar, Drive and customer communications stay unchanged.

## Before enabling
- Verify current main and both normal production deployments, database recovery evidence, 084/085 ledger and exact narrow role catalog. Do not rerun migrations.
- Separately authorize the dedicated database logins and a single exact active, newly enrolled Job/Visit/Intent (A5) and a single private, non-sensitive app-authorized binary (A13). Keep historical jobs and files unchanged.
- The operator must be the authenticated ORO owner, also an admitted workflow actor for A5; no browser-provided account, owner, scope or destination. The managed Calendar owner must match that actor.
- Provision a dedicated company-specific app-created secondary Calendar with owner-only ACL and exact marker; dedicated Drive root and folders, source chosen explicitly and app-authorized, owner-only. Separate backup-account synthetic profiles cannot be used for business data.
- Dedicated server-only OAuth credentials: A5 calendar.app.created and calendar.acls.readonly; A13 drive.file. The runtime rejects extra/missing returned scopes. No fallback to old OAuth credentials, primary calendar or broad Drive access. A fresh approved authorization is required for formal account setup.
- Store a separate random 32+ byte approval signing secret in managed server secrets. Never place a secret in the selection JSON, source code, client props, logs, or CI. Enable the flags only after separate exact review/approval.

## Single selection contract
- ORO_A5_MANUAL_SELECTION: selectionId, business, jobId, visitId, intentId, calendarId, ownerEmail, marker (64 lowercase hex characters). The address is read from the independently verified restricted A12 database, not supplied in the config.
- ORO_A13_MANUAL_SELECTION: selectionId, business, scopeId, filename, accountId (Google Drive permission identity), accountRootId, rootMarker, managedRootId, sourceFolderId, targetFolderId, sourceObjectId.
- Existing providerDatabaseUrl gate verifies exact working branch connection and minimum role. New server-only credentials use the ORO_A5_GOOGLE_ and ORO_A13_GOOGLE_ prefixes (CLIENT_ID, CLIENT_SECRET, REFRESH_TOKEN), without legacy overrides.
- A5 owner sees the review inside the exact active job. A13 is available from the owner-only /jobs/provider-review pilot page. Preview is separate from confirmation, expires after five minutes, and explicitly shows no customer messages.
- A lost/ambiguous response must never trigger a repeat. Refresh the review: a durable calendar claim or existing archive reservation can only be reviewed for recovery, not a fresh create. Archive verification does not register or mutate the existing file. Only explicit confirmation can submit the exact reviewed operation.

If a gate fails, keep the pilot disabled and inspect the evidence. Do not relax ACLs, change scopes or use an owner database connection to bypass a failed safety check.
