#!/bin/bash
# Platform copy sync: every 15 min 07:00-18:45 + 19:00 Melbourne. Copies Notion into the copy DB branch.
# Writes only the copy branch and sends nothing. Logs HTTP status only; never prints the secret.
# Usage: platform_sync.sh [--dry-run]
LOCK="$HOME/.openclaw/state/platform-sync.lock"
exec 9>"$LOCK"
if ! flock -n 9; then
  echo "$(date -Is) skipped: previous run still going" >> "$HOME/.openclaw/state/platform-sync.log"
  exit 0
fi
SECRET_FILE="$HOME/.openclaw/secrets/cron_secret"
LOG="$HOME/.openclaw/state/platform-sync.log"
BODY="$HOME/.openclaw/state/platform-sync-last.json"
DRY=false; [ "${1:-}" = "--dry-run" ] && DRY=true
[ -r "$SECRET_FILE" ] || { echo "$(date -Is) skipped: no secret file" >> "$LOG"; exit 0; }
umask 077
code=$(printf 'header = "Authorization: Bearer %s"\n' "$(tr -d '\r\n' < "$SECRET_FILE")" | curl -sS -m 60 -K - -X POST -H "content-type: application/json" -d "{\"dry_run\":$DRY}" -o "$BODY" -w "%{http_code}" https://www.orosvc.com/api/platform/sync 2>/dev/null)
echo "$(date -Is) dry_run=$DRY status=${code:-000}" >> "$LOG"
