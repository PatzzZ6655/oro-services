#!/bin/bash
# Daily 08:00 Melbourne: flush queued completion emails (PLATFORM_NATIVE_COMPLETION_EMAIL=1, TEST-only).
# Logs timestamp, HTTP status, and counts only; never prints the secret.
# Usage: completion_flush.sh [--dry-run]
SECRET_FILE="$HOME/.openclaw/secrets/cron_secret"
LOG="$HOME/.openclaw/state/completion-flush.log"
BODY="$HOME/.openclaw/state/completion-flush-last.json"
DRY=false; [ "${1:-}" = "--dry-run" ] && DRY=true
[ -r "$SECRET_FILE" ] || { echo "$(date -Is) skipped: no secret file" >> "$LOG"; exit 0; }
umask 077
if [ "$DRY" = true ]; then
  PAYLOAD='{"dry_run":true}'
else
  PAYLOAD='{}'
fi
code=$(printf 'header = "Authorization: Bearer %s"\n' "$(tr -d '\r\n' < "$SECRET_FILE")" | curl -sS -m 120 -K - -X POST -H "content-type: application/json" -d "$PAYLOAD" -o "$BODY" -w "%{http_code}" https://www.orosvc.com/api/platform/completion-flush 2>/dev/null)
counts=$(python3 -c '
import json, sys
try:
    data = json.load(open(sys.argv[1], encoding="utf-8"))
    print("queued=%s sent=%s skipped=%s failed=%s" % (
        data.get("queued", "?"),
        data.get("sent", "?"),
        data.get("skipped", "?"),
        data.get("failed", "?"),
    ))
except Exception:
    print("queued=? sent=? skipped=? failed=? parse_error")
' "$BODY" 2>/dev/null || echo "queued=? sent=? skipped=? failed=? parse_error")
echo "$(date -Is) status=${code:-000} $counts" >> "$LOG"
