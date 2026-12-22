# Neon database backup

Daily job: `neon_backup.sh` (cron 03:15 Australia/Melbourne). It takes a read-only `pg_dump` of the working branch, writes `~/.openclaw/backups/neon/neon-YYYYMMDD-HHMM.sql.gz`, keeps 30 days locally, then runs `neon_backup_offsite.py`.

The off-site step encrypts that dump with GnuPG using a **public key only**, uploads **only** the `.sql.gz.gpg` ciphertext to a dedicated Google Drive folder, and checks the uploaded size and checksum. It does not delete remote files.

## Manual install (not run by CI)

Do this on the backup VM as `ubuntu`. Do not put a private key on the VM or in git.

1. On a machine the owner controls, **not** the backup VM, create a dedicated key pair. Keep the private key offline.

   ```bash
   gpg --quick-generate-key "ORO Neon backup" default default never
   gpg --armor --export "ORO Neon backup" > neon_backup_gpg_public.asc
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

4. Optional: pin the recipient fingerprint.

   ```bash
   printf '%s\n' 'FINGERPRINT' > ~/.openclaw/secrets/neon_backup_gpg_recipient
   ```

5. Point the dump at the working branch id already used by this job (env `NEON_EXPECTED_BRANCH_ID` or):

   ```bash
   printf '%s\n' 'WORKING_BRANCH_ID' > ~/.openclaw/secrets/neon_expected_branch_id
   ```

6. Drive upload reuses the existing OAuth files already used by transcript sync:

   - `~/.openclaw/secrets/oro_client_id`
   - `~/.openclaw/secrets/oro_client_secret`
   - `~/.openclaw/secrets/oro-drive-refresh-token-new.txt`

7. `gpg` must be installed on the VM (`gpg --version`). Cron still calls `~/.openclaw/jobs/neon_backup.sh`. Deploying jobs does not install crontab or secret files.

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
