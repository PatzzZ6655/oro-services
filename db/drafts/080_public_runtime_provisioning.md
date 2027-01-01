# Public runtime schema provisioning gate

Legacy staff/tools and enquiry modules use `DATABASE_URL`, which is not necessarily the platform/workflow database. In explicitly enabled isolated mode, staff, contacts, and enquiry use separate restricted connections targeting the same database as the platform connector. Inspect the actual connection identity without disclosing its URL or credentials. Do not infer readiness from a different branch's catalog.

Before deploying the runtime change, verify the five public-schema contracts on the exact runtime database using a read-only connection. Where missing, prepare a maintenance-only transaction from the already-reviewed migration files below. Verify table/column types, defaults, keys, indexes, sequences, existing data and scope before applying any DDL. Do not reinstall, reset or reseed present tables just to fulfill a checklist.

- Jobs and forms: `001_jobs.sql` (including the sequence).
- Drawings: `002_drawings.sql`, `003_drawing_images.sql`.
- Water/gas checklists: `005_water_steps.sql`.
- Contacts storage: `010_contacts_google_grant.sql`, `011_contacts_google_audit.sql`.
- Enquiry shared rate limiter: `080_public_enquiry_rate.sql`.

Use the same migration/install process for fresh development, test and SaaS tenant databases; the application itself is not a schema installer. The legacy public schema checks require visible, correctly named tables/columns and valid indexes, with a real sequence for existing job numbering. They do not prove tenant authorization or least-privilege data access. The application's current in-memory enquiry fallback remains unchanged when the shared table is unavailable, so verify readiness before deployment to avoid degrading cross-instance rate limiting.

A production deployment is gated separately on read-only runtime identity/schema proof, reviewed explicit provisioning if needed, and a non-owner runtime regression. No production DB operations are authorized by this document.



## Explicit connection cutover (not enabled by this PR)

1. Verify the real target identity and catalog using approved separate maintenance. Back up both sources. Provision missing tables only; never rebuild existing jobs, reports or sequences. Preserve the drawing rows, versions and any referenced images and existing contact audit records with stable identifiers and full invariant checks. No refresh-token copy: reconnect the Google account through the owner consent flow. Do not remove the source or let a drawing list open trigger garbage collection before the history is protected.
2. Provision three restricted login roles `oro_staff_runtime`, `oro_contacts_runtime` and `oro_enquiry_runtime` with explicit per-table/sequence grants only. No superuser, bypass-RLS, database/role creation, inherited role memberships, or public schema creation. The staff role must not read contacts credentials/audit or platform business tables. The contacts role must not read staff or platform records or edit/delete audit history. The enquiry role needs only enquiry-rate SELECT/INSERT/DELETE. Validate using actual logins and separately verify application-level staff/company authorization before making this SaaS accessible.
3. Configure `ORO_STAFF_DATABASE_URL`, `ORO_CONTACTS_DATABASE_URL`, and `ORO_ENQUIRY_DATABASE_URL` separately. The runtime accepts the isolated profile only when `ORO_PUBLIC_DATABASE_ISOLATED=true` and all three have the expected distinct role names, a matching canonical database target with `PLATFORM_DATABASE_URL`, and verified TLS. Partial/incorrect configuration does not fall back to an owner URL. Legacy mode is preserved until separately authorized cutover; rollback must be explicit and protect any new records.
4. The signed-owner diagnostic remains configuration-only and reports staff/contacts/enquiry target classifications, not credentials or actual authenticated sessions. The runtime additionally checks the actual principal and catalog before using each scoped service. Test actual non-owner connection permissions, readiness, source/target data equality and the user-facing entry points before enabling. The enquiry limiter retains its existing local availability fallback when shared storage is unavailable, not a privileged DB fallback.
5. This is an offline/CI candidate, not a production migration, OAuth action, permission grant, or deployment authorization.
