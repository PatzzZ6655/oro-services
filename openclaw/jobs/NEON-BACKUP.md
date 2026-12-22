# Neon database backup

Job: `neon_backup.sh`. The reference crontab is every 3 hours at minute 15 (`15 */3 * * *`, `CRON_TZ=Australia/Melbourne`). This repository does not install crontab. Until an operator changes the live crontab, the existing VM schedule stays whatever is already installed (currently documented as daily 03:15).

The job takes a read-only `pg_dump` of the working branch, writes `~/.openclaw/backups/neon/neon-YYYYMMDD-HHMM.sql.gz`, keeps 30 days of unlabelled dumps locally without deleting below the newest 16, then runs `neon_backup_offsite.py`. Labelled dumps from `--label pre-NNN` or `--label post-NNN` are kept and are not part of that 30-day cleanup.

The off-site step encrypts that dump with GnuPG using a **public key only**, uploads **only** the `.sql.gz.gpg` ciphertext to a dedicated Google Drive folder, and checks the uploaded size and checksum. It does not delete remote files. A Drive object with the same name is refused rather than overwritten.

## Fail-closed target

The only allowed Neon branch is `br-soft-paper-a7pdzxfd`. The old branch `br-dry-field-a79cq56f` is hard-rejected. The only allowed host is the direct (non-pooler) endpoint of the working branch in `ap-southeast-2.aws.neon.tech`. The hostname itself is not stored in this public repository; `neon_backup.sh` pins its SHA-256.

The job checks the host **before** connecting, then checks `neon.branch_id` **before** dumping, using the same connection string for both. `NEON_EXPECTED_BRANCH_ID`, `~/.openclaw/secrets/neon_expected_branch_id`, `NEON_EXPECTED_HOST_SHA256`, and `~/.openclaw/secrets/neon_expected_host_sha256` may only cross-check the pinned values. They cannot widen the allow list.

The connection URI must use `postgres://` or `postgresql://`, a single unambiguous host, and database path `/neondb`. A literal `@` in the password must be percent-encoded as `%40`. Query parameters are limited to `sslmode=require|verify-ca|verify-full` and `channel_binding=require|prefer|disable`. Target-override parameters such as `host`, `hostaddr`, `port`, `service`, `options`, and `passfile` are rejected. When `libpq` is installed, the URI is also parse-checked with `PQconninfoParse` and never connected during that check. Any `PG*` libpq environment variable also fails the job before `psql` or `pg_dump` is invoked. The overall timeout is hardcoded at 20 minutes and cannot be skipped or lengthened by environment variables.

## Manual install (not run by CI)

Do this on the backup VM as `ubuntu`. Do not put a private key on the VM or in git.

1. On a machine the owner controls, **not** the backup VM, keep the dedicated key pair offline. The VM recipient must be the full 40-hex primary-key fingerprint `C405023B427E2F70A74FDD5EEB6F74479BF577C9`. Short IDs and suffix matches are refused.

   ```bash
   gpg --fingerprint "ORO Neon backup"
   ```

2. Copy **only** `neon_backup_gpg_public.asc` to the VM:

   ```bash
   install -m 600 neon_backup_gpg_public.asc ~/.openclaw/secrets/neon_backup_gpg_public.asc
   ```

   Confirm the VM has no matching private key:

   ```bash
   gpg --list-secret-keys "ORO Neon backup"   # must print nothing for this key
   grep -c "PRIVATE KEY" ~/.openclaw/secrets/neon_backup_gpg_public.asc   # must be 0
   ```

3. Create a dedicated Drive folder for these ciphertext files. Write its folder id to a secret file (do not commit it):

   ```bash
   umask 077
   printf '%s\n' 'FOLDER_ID_FROM_DRIVE' > ~/.openclaw/secrets/neon_backup_drive_folder_id
   ```

4. Optional cross-check: pin the recipient fingerprint. If the file or `NEON_BACKUP_GPG_RECIPIENT` is set, it must be the full 40-hex fingerprint above.

   ```bash
   printf '%s\n' 'C405023B427E2F70A74FDD5EEB6F74479BF577C9' > ~/.openclaw/secrets/neon_backup_gpg_recipient
   ```

5. Optional cross-check: the working branch id. If set, it must be `br-soft-paper-a7pdzxfd`.

   ```bash
   printf '%s\n' 'br-soft-paper-a7pdzxfd' > ~/.openclaw/secrets/neon_expected_branch_id
   ```

6. Drive upload reuses the existing OAuth files already used by transcript sync:

   - `~/.openclaw/secrets/oro_client_id`
   - `~/.openclaw/secrets/oro_client_secret`
   - `~/.openclaw/secrets/oro-drive-refresh-token-new.txt`

7. `gpg` must be installed on the VM (`gpg --version`). Cron still calls `~/.openclaw/jobs/neon_backup.sh`. Deploying jobs does not install crontab or secret files.

`~/.openclaw/secrets/platform_database_url` must be the **direct** endpoint of the working branch, not the pooler host. Do not commit that URL.

## Labelled migration dumps

```bash
~/.openclaw/jobs/neon_backup.sh --label pre-001
# run the migration only after the labelled command exits 0
~/.openclaw/jobs/neon_backup.sh --label post-001
```

A labelled run exits non-zero unless both the local dump and the off-site copy succeed. Use that exit status to gate a migration. This repository does not include a migration runner.

## State, timeout, and locking

- Overall timeout is 20 minutes.
- If another backup holds the lock, the job logs `failed: previous backup still running` and exits non-zero.
- Local success is recorded in `~/.openclaw/state/neon-backup-local-success.json`.
- Off-site success is recorded in `~/.openclaw/state/neon-backup-offsite-success.json`, including the current dump filename, Drive file id, ciphertext SHA-256, and ciphertext byte size.
- A failure does not overwrite the last success time in either file.
- Logs include the full SHA-256 of the local dump and of the uploaded ciphertext.

If the public key or folder id is missing, the local dump is kept and the job exits non-zero. Failures are written to `~/.openclaw/state/neon-backup.log` and, when the helper is present, posted through `telegram_dual_write.py` to the existing Jobs alerts topic.

## Decrypt and restore verification (do not run against production)

Run these steps on the owner machine that holds the **private** key. Download one `.sql.gz.gpg` object from the dedicated Drive folder first.

```bash
# Decrypt with the offline private key. Never copy that key to the backup VM.
gpg --decrypt neon-YYYYMMDD-HHMM.sql.gz.gpg > neon-YYYYMMDD-HHMM.sql.gz

# Integrity of the gzip dump
gzip -t neon-YYYYMMDD-HHMM.sql.gz
zcat neon-YYYYMMDD-HHMM.sql.gz | tail -n 5   # expect: PostgreSQL database dump complete

# Restore verification on a scratch database only. Do not point this at Neon production
# or at the working branch.
createdb neon_restore_check
zcat neon-YYYYMMDD-HHMM.sql.gz | psql -v ON_ERROR_STOP=1 -d neon_restore_check
psql -d neon_restore_check -c '\dt'
dropdb neon_restore_check
```

Compare table counts with a known-good dump if you need a stronger check. This repository does not run decrypt or restore.
