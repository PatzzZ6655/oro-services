# Public runtime schema provisioning gate

The staff/tools and enquiry modules use `DATABASE_URL` directly, which is not necessarily the platform/workflow database. Inspect the actual connection identity without disclosing its URL or credentials. Do not infer readiness from a different branch's catalog.

Before deploying the runtime change, verify the five public-schema contracts on the exact runtime database using a read-only connection. Where missing, prepare a maintenance-only transaction from the already-reviewed migration files below. Verify table/column types, defaults, keys, indexes, sequences, existing data and scope before applying any DDL. Do not reinstall, reset or reseed present tables just to fulfill a checklist.

- Jobs and forms: `001_jobs.sql` (including the sequence).
- Drawings: `002_drawings.sql`, `003_drawing_images.sql`.
- Water/gas checklists: `005_water_steps.sql`.
- Contacts storage: `010_contacts_google_grant.sql`, `011_contacts_google_audit.sql`.
- Enquiry shared rate limiter: `080_public_enquiry_rate.sql`.

Use the same migration/install process for fresh development, test and SaaS tenant databases; the application itself is not a schema installer. The legacy public schema checks require visible, correctly named tables/columns and valid indexes, with a real sequence for existing job numbering. They do not prove tenant authorization or least-privilege data access. The application's current in-memory enquiry fallback remains unchanged when the shared table is unavailable, so verify readiness before deployment to avoid degrading cross-instance rate limiting.

A production deployment is gated separately on read-only runtime identity/schema proof, reviewed explicit provisioning if needed, and a non-owner runtime regression. No production DB operations are authorized by this document.
