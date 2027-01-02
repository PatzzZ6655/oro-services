# Manual, exact-target admission records

These are byte-for-byte copies of the separately approved 084 and 085 work-database installation packages. The migration ledger records each exact wrapper SHA-256. They are **not** entries for an automatic migration runner, never run on deploy, and must not be run on a different database by altering their target/approval guards. For new SaaS deployments, use separately reviewed portable schema provisioning rather than these one-time wrappers.

- `084_a5_a13_schema_only.sql`: `682cfaab4e17e404758e17d0a45311cdc4074a699910a2b53de62a3546a44928`. Five calendar evidence fields and two initially empty archive ledgers. No expansion of prior role privileges.
- `085_a5_a13_permission_foundation.sql`: `10b40c7074f16004d474047ac8a0a2b679c5550e1c553d75e25a5f7ea549c084`. Two separate NOLOGIN principals, empty archive ACL, limited policies/grants; no scope membership or credential created.

Both were applied in individually approved transactions on 2027-01-02 AEDT after verified encrypted backup and preservation checks. Production data and prior privilege fingerprints matched before/after. The SQL wrappers require explicit transaction-local admission markers; a marker is not authorization. Any future live repair must independently verify the approved target, fresh recovery point, scope, and before/after consistency; register the exact wrapper checksum only after postflight in the same transaction. Preserve historical backup and existing customer data.

The isolated PG test adapter extracts the reviewed DDL body only after attesting a unique loopback fixture database, verifying wrapper and body hashes, then replaces role names with random fixture names. It cannot run on Neon. The production runtime remains disconnected: no public route, credential, provider mutation, ACL admission, or automatic execution is enabled by this change.
