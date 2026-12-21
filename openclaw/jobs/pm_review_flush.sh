#!/bin/bash
# PM review flush: daily 08:05 Melbourne. Releases PM review emails queued overnight
# and sends the next-day reminder for an unhandled low score.
# Same auth pattern as intro_flush.sh / completion_flush.sh. Logs HTTP status and counts only; never prints the secret.
# Usage: pm_review_flush.sh [--dry-run]
SECRET_FILE="$HOME/.openclaw/secrets/cron_secret"
LOG="$HOME/.openclaw/state/pm-review-flush.log"
BODY="$HOME/.openclaw/state/pm-review-flush-last.json"
DRY=false; [ "${1:-}" = "--dry-run" ] && DRY=true
[ -r "$SECRET_FILE" ] || { echo "$(date -Is) skipped: no secret file" >> "$LOG"; exit 0; }
umask 077
if [ "$DRY" = true ]; then
  PAYLOAD='{"dry_run":true}'
else
  PAYLOAD='{}'
fi
code=$(printf 'header = "Authorization: Bearer %s"\n' "$(tr -d '\r\n' < "$SECRET_FILE")" | curl -sS -m 120 -K - -X POST -H "content-type: application/json" -d "$PAYLOAD" -o "$BODY" -w "%{http_code}" https://www.orosvc.com/api/platform/pm-review-flush 2>/dev/null)
counts=$(python3 -c '
import json, sys
try:
    data = json.load(open(sys.argv[1], encoding="utf-8"))
    queued = data.get("queued", "?")
    if isinstance(queued, list):
        queued = len(queued)
    print("dry_run=%s queued=%s sent=%s reminded=%s" % (
        data.get("dryRun", "?"),
        queued,
        data.get("sent", "?"),
        data.get("reminded", "?"),
    ))
except Exception:
    print("queued=? sent=? reminded=? parse_error")
' "$BODY" 2>/dev/null || echo "queued=? sent=? reminded=? parse_error")
echo "$(date -Is) dry_run=$DRY status=${code:-000} $counts" >> "$LOG"
