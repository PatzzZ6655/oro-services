#!/bin/bash
# Daily Neon backup (read-only pg_dump) of the ORO working branch br-soft-paper-a7pdzxfd.
# Writes /home/ubuntu/.openclaw/backups/neon/neon-YYYYMMDD-HHMM.sql.gz (Melbourne time),
# checks gzip integrity, keeps 30 days. Never prints the connection string.
set -uo pipefail
umask 077
export TZ=Australia/Melbourne
URL_FILE="$HOME/.openclaw/secrets/platform_database_url"
DIR="$HOME/.openclaw/backups/neon"
LOG="$HOME/.openclaw/state/neon-backup.log"
PG_DUMP=/usr/lib/postgresql/18/bin/pg_dump
EXPECTED_BRANCH="br-soft-paper-a7pdzxfd"
mkdir -p "$DIR" && chmod 700 "$DIR"
log() { echo "$(date -Is) $*" >> "$LOG"; }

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
