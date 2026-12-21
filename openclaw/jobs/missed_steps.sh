#!/bin/bash
# Missed-step monitor: daily 08:00 Melbourne. Posts silent Telegram notes to ORO Alerts > Jobs
# only when PLATFORM_NATIVE_AFTERCARE=1 on Vercel. Logs HTTP status only; never prints the secret.
# Usage: missed_steps.sh [--dry-run]
SECRET_FILE="$HOME/.openclaw/secrets/cron_secret"
LOG="$HOME/.openclaw/state/missed-steps.log"
BODY="$HOME/.openclaw/state/missed-steps-last.json"
DRY=false; [ "${1:-}" = "--dry-run" ] && DRY=true
[ -r "$SECRET_FILE" ] || { echo "$(date -Is) skipped: no secret file" >> "$LOG"; exit 0; }
umask 077
code=$(printf 'header = "Authorization: Bearer %s"\n' "$(tr -d '\r\n' < "$SECRET_FILE")" | curl -sS -m 120 -K - -X POST -H "content-type: application/json" -d "{\"dry_run\":$DRY}" -o "$BODY" -w "%{http_code}" https://www.orosvc.com/api/platform/missed-steps 2>/dev/null)
echo "$(date -Is) dry_run=$DRY status=${code:-000}" >> "$LOG"
