#!/bin/bash
# Intro email bounce check: every 30 min 07:00-18:30 Melbourne. Marks permanent intro bounces
# and alerts the Jobs Telegram topic (handled by the endpoint).
# Same auth pattern as intro_flush.sh / pm_review_flush.sh. Logs HTTP status and counts only; never prints the secret.
# Usage: intro_bounce.sh [--dry-run]
SECRET_FILE="$HOME/.openclaw/secrets/cron_secret"
LOG="$HOME/.openclaw/state/intro-bounce.log"
BODY="$HOME/.openclaw/state/intro-bounce-last.json"
LOCK="$HOME/.openclaw/state/intro-bounce.lock"
exec 9>"$LOCK"
if ! flock -n 9; then
  echo "$(date -Is) skipped: previous run still going" >> "$LOG"
  exit 0
fi
DRY=false; [ "${1:-}" = "--dry-run" ] && DRY=true
[ -r "$SECRET_FILE" ] || { echo "$(date -Is) skipped: no secret file" >> "$LOG"; exit 0; }
umask 077
if [ "$DRY" = true ]; then
  PAYLOAD='{"dry_run":true}'
else
  PAYLOAD='{}'
fi
code=$(printf 'header = "Authorization: Bearer %s"\n' "$(tr -d '\r\n' < "$SECRET_FILE")" | curl -sS -m 120 -K - -X POST -H "content-type: application/json" -d "$PAYLOAD" -o "$BODY" -w "%{http_code}" https://www.orosvc.com/api/platform/intro-bounce 2>/dev/null)
counts=$(python3 -c '
import json, sys
try:
    data = json.load(open(sys.argv[1], encoding="utf-8"))
    print("dry_run=%s ok=%s scanned=%s matched=%s alerted=%s" % (
        data.get("dryRun", "?"),
        data.get("ok", "?"),
        data.get("scanned", "?"),
        data.get("matched", "?"),
        data.get("alerted", "?"),
    ))
except Exception:
    print("scanned=? matched=? alerted=? parse_error")
' "$BODY" 2>/dev/null || echo "scanned=? matched=? alerted=? parse_error")
echo "$(date -Is) dry_run=$DRY status=${code:-000} $counts" >> "$LOG"
