#!/bin/bash
# Notion backup: every 15 min. Writes queued own-database changes for jobs after 2026-12-07 to Notion.
# Pat approved adding this schedule on 2026-12-20. Logs HTTP status only; never prints the secret.
# 2026-12-21: posts one silent Telegram alert to ORO Alerts > Jobs when the response lists
# exhausted backup rows (failed after all retries). Re-alerts only when the exhausted set changes,
# or once every 24 h while the same rows stay exhausted, so it does not repeat every 15 min.
LOCK="$HOME/.openclaw/state/notion-backup.lock"
exec 9>"$LOCK"
if ! flock -n 9; then
  echo "$(date -Is) skipped: previous run still going" >> "$HOME/.openclaw/state/notion-backup.log"
  exit 0
fi
SECRET_FILE="$HOME/.openclaw/secrets/cron_secret"
LOG="$HOME/.openclaw/state/notion-backup.log"
BODY="$HOME/.openclaw/state/notion-backup-last.json"
ALERT_STATE="$HOME/.openclaw/state/notion-backup-exhausted.state"
DRY=false; [ "${1:-}" = "--dry-run" ] && DRY=true
[ -r "$SECRET_FILE" ] || { echo "$(date -Is) skipped: no secret file" >> "$LOG"; exit 0; }
umask 077
code=$(printf 'header = "Authorization: Bearer %s"\n' "$(tr -d '\r\n' < "$SECRET_FILE")" | curl -sS -m 60 -K - -X POST -H "content-type: application/json" -d "{\"dry_run\":$DRY}" -o "$BODY" -w "%{http_code}" https://www.orosvc.com/api/platform/notion-backup 2>/dev/null)
echo "$(date -Is) dry_run=$DRY status=${code:-000}" >> "$LOG"

# Exhausted check. Only on a successful live (non-dry-run) response.
if [ "$DRY" = false ] && [ "${code:-000}" = "200" ]; then
  summary=$(python3 - "$BODY" <<'PY' 2>/dev/null
import json, sys, hashlib
try:
    data = json.load(open(sys.argv[1], encoding="utf-8"))
except Exception:
    print("parse_error"); sys.exit(0)
ex = data.get("exhausted")
if isinstance(ex, list):
    rows = ex
elif isinstance(ex, (int, float)):
    rows = [{}] * int(ex)
else:
    rows = []
if not rows:
    print("none"); sys.exit(0)
ids = sorted(str(r.get("id", "")) for r in rows if isinstance(r, dict))
sig = hashlib.sha256("|".join(ids).encode()).hexdigest()[:16] if any(ids) else "count-%d" % len(rows)
errors = sorted({str(r.get("lastError", "")).strip() for r in rows if isinstance(r, dict) and r.get("lastError")})
print("exhausted %d %s %s" % (len(rows), sig, "; ".join(errors)[:160] or "-"))
PY
)
  set -- $summary
  if [ "${1:-}" = "exhausted" ]; then
    n="$2"; sig="$3"; shift 3; errs="$*"
    now=$(date +%s)
    prev_sig=""; prev_at=0
    [ -r "$ALERT_STATE" ] && read -r prev_sig prev_at < "$ALERT_STATE"
    case "$prev_at" in ''|*[!0-9]*) prev_at=0;; esac
    if [ "$sig" != "$prev_sig" ] || [ $((now - prev_at)) -ge 86400 ]; then
      msg=$(printf '⚠️ *Notion backup exhausted*\n%d backup change(s) failed after all retries: %s\nCheck platform.notion_backup_outbox (status=failed).' "$n" "$errs")
      if printf '%s' "$msg" | python3 "$HOME/.openclaw/jobs/telegram_dual_write.py" --category jobs --silent --kind notion_backup >/dev/null 2>&1; then
        echo "$sig $now" > "$ALERT_STATE"
        echo "$(date -Is) exhausted=$n telegram_alert=sent" >> "$LOG"
      else
        echo "$(date -Is) exhausted=$n telegram_alert=failed" >> "$LOG"
      fi
    else
      echo "$(date -Is) exhausted=$n telegram_alert=suppressed_repeat" >> "$LOG"
    fi
  elif [ "${1:-}" = "none" ]; then
    rm -f "$ALERT_STATE"
  fi
fi
