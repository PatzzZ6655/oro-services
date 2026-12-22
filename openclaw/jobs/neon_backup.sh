#!/bin/bash
# Daily Neon backup (read-only pg_dump) of the ORO working branch.
# Expected branch id: NEON_EXPECTED_BRANCH_ID, else ~/.openclaw/secrets/neon_expected_branch_id,
# else the working branch id already used by this job.
# Writes /home/ubuntu/.openclaw/backups/neon/neon-YYYYMMDD-HHMM.sql.gz (Melbourne time),
# checks gzip integrity, keeps 30 days. Never prints the connection string.
# After a successful local dump, encrypts a copy with a PUBLIC gpg key and uploads
# only the ciphertext. Off-site failure keeps the local dump and exits non-zero.
set -uo pipefail
umask 077
export TZ=Australia/Melbourne
URL_FILE="$HOME/.openclaw/secrets/platform_database_url"
BRANCH_FILE="$HOME/.openclaw/secrets/neon_expected_branch_id"
DIR="$HOME/.openclaw/backups/neon"
LOG="$HOME/.openclaw/state/neon-backup.log"
PG_DUMP="${NEON_BACKUP_PG_DUMP:-/usr/lib/postgresql/18/bin/pg_dump}"
OFFSITE="${NEON_BACKUP_OFFSITE:-$HOME/.openclaw/jobs/neon_backup_offsite.py}"
mkdir -p "$DIR" "$HOME/.openclaw/state" && chmod 700 "$DIR"
log() { echo "$(date -Is) $*" >> "$LOG"; }

EXPECTED_BRANCH="${NEON_EXPECTED_BRANCH_ID:-}"
if [ -z "$EXPECTED_BRANCH" ] && [ -r "$BRANCH_FILE" ]; then
  EXPECTED_BRANCH="$(tr -d '\r\n' < "$BRANCH_FILE")"
fi
if [ -z "$EXPECTED_BRANCH" ]; then
  EXPECTED_BRANCH="br-soft-paper-a7pdzxfd"
fi

exec 9>"$HOME/.openclaw/state/neon-backup-dump.lock"
if ! flock -n 9; then log "skipped: previous backup still running"; exit 0; fi
[ -r "$URL_FILE" ] || { log "failed: no database url file"; exit 1; }
[ -x "$PG_DUMP" ] || { log "failed: pg_dump 18 not found"; exit 1; }

DB_URL="$(tr -d '\r\n' < "$URL_FILE")"
branch=$(PGCONNECT_TIMEOUT=20 PGOPTIONS='-c default_transaction_read_only=on' psql "$DB_URL" -X -At -c "select current_setting('neon.branch_id', true)" 2>/dev/null)
if [ "$branch" != "$EXPECTED_BRANCH" ]; then
  log "failed: database branch check did not match the working branch; nothing dumped"
  exit 1
fi

STAMP="$(date +%Y%m%d-%H%M)"
OUT="$DIR/neon-$STAMP.sql.gz"
TMP="$DIR/.neon-$STAMP.sql.gz.partial"
ERR="$DIR/.neon-$STAMP.err"

if ! "$PG_DUMP" --dbname="$DB_URL" --no-owner --no-privileges 2>"$ERR" | gzip -9 > "$TMP"; then
  rm -f "$TMP"
  log "failed: pg_dump error: $(tr '\n' ' ' < "$ERR" | sed -E 's#postgres(ql)?://[^ ]+#postgres://[redacted]#g' | cut -c1-200)"
  rm -f "$ERR"; exit 1
fi
rm -f "$ERR"
if ! gzip -t "$TMP" 2>/dev/null; then
  rm -f "$TMP"; log "failed: gzip integrity check failed"; exit 1
fi
if ! zcat "$TMP" | tail -n 5 | grep -q "PostgreSQL database dump complete"; then
  rm -f "$TMP"; log "failed: dump did not finish (no completion marker)"; exit 1
fi
mv -f "$TMP" "$OUT"
chmod 600 "$OUT"
tables=$(zcat "$OUT" | grep -c '^CREATE TABLE ')
size=$(stat -c %s "$OUT")
pruned=$(find "$DIR" -maxdepth 1 -type f -name 'neon-*.sql.gz' -mtime +30 -print -delete | wc -l)
find "$DIR" -maxdepth 1 -type f -name '.neon-*.partial' -mtime +1 -delete 2>/dev/null
kept=$(find "$DIR" -maxdepth 1 -type f -name 'neon-*.sql.gz' | wc -l)
log "ok: $(basename "$OUT") bytes=$size create_tables=$tables pruned=$pruned kept=$kept branch=$branch"

if [ ! -f "$OFFSITE" ]; then
  log "failed: off-site copy script missing; local dump kept: $(basename "$OUT")"
  exit 1
fi
if ! python3 "$OFFSITE" "$OUT"; then
  log "failed: off-site copy did not complete; local dump kept: $(basename "$OUT")"
  [ -f "$OUT" ] || log "failed: local dump missing after off-site step"
  exit 1
fi
exit 0
