#!/bin/bash
# LUM-54: hourly chase reminder check. Logs HTTP status only; never prints the secret.
SECRET_FILE="$HOME/.openclaw/secrets/cron_secret"
LOG="$HOME/.openclaw/state/chase-check.log"
BODY="$HOME/.openclaw/state/chase-check-last.json"
[ -r "$SECRET_FILE" ] || { echo "$(date -Is) skipped: no secret file" >> "$LOG"; exit 0; }
umask 077
code=$(printf "header = \"Authorization: Bearer %s\"\n" "$(tr -d "\r\n" < "$SECRET_FILE")" | curl -sS -m 60 -K - -o "$BODY" -w "%{http_code}" https://www.orosvc.com/api/platform/chase/check 2>/dev/null)
echo "$(date -Is) status=${code:-000}" >> "$LOG"
