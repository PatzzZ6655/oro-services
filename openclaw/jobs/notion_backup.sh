#!/bin/bash
# Notion backup: every 15 min. Writes queued own-database changes for jobs after 2026-12-07 to Notion.
# Pat approved adding this schedule on 2026-12-20. Logs HTTP status only; never prints the secret.
# 2026-12-21: posts one silent Telegram alert to ORO Alerts > Jobs when new rows become
# exhausted (failed after all retries). The same failed ids are not re-alerted every 15 min.
LOCK="$HOME/.openclaw/state/notion-backup.lock"
mkdir -p "$HOME/.openclaw/state"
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
  summary=$(python3 - "$BODY" "$ALERT_STATE" <<'PY' 2>/dev/null
import json, sys, os

body_path, state_path = sys.argv[1], sys.argv[2]
try:
    data = json.load(open(body_path, encoding="utf-8"))
except Exception:
    print("parse_error")
    sys.exit(0)

ex = data.get("exhausted")
if isinstance(ex, list):
    rows = [r for r in ex if isinstance(r, dict)]
elif isinstance(ex, (int, float)):
    rows = [{"id": "count-%d" % i} for i in range(int(ex))]
else:
    rows = []

ids = []
for row in rows:
    value = str(row.get("id") or row.get("notionId") or "").strip()
    if value:
        ids.append(value)
ids = sorted(set(ids))

alerted = set()
if os.path.isfile(state_path):
    try:
        alerted = {line.strip() for line in open(state_path, encoding="utf-8") if line.strip()}
    except Exception:
        alerted = set()

if not ids:
    print("none")
    sys.exit(0)

new_ids = [value for value in ids if value not in alerted]
errors = sorted({str(r.get("lastError", "")).strip() for r in rows if r.get("lastError")})
err = "; ".join(errors)[:160] or "-"
if new_ids:
    print("alert %d %d %s" % (len(new_ids), len(ids), err))
else:
    print("quiet %d %s" % (len(ids), ",".join(ids)))
PY
)
  set -- $summary
  if [ "${1:-}" = "alert" ]; then
    n="$2"; total="$3"; shift 3; errs="$*"
    msg=$(printf '⚠️ *Notion backup exhausted*\n%d new backup change(s) failed after all retries (%d still exhausted): %s\nCheck platform.notion_backup_outbox (status=failed).' "$n" "$total" "$errs")
    if printf '%s' "$msg" | python3 "$HOME/.openclaw/jobs/telegram_dual_write.py" --category jobs --silent --kind notion_backup >/dev/null 2>&1; then
      python3 - "$BODY" "$ALERT_STATE" <<'PY' 2>/dev/null
import json, sys
body_path, state_path = sys.argv[1], sys.argv[2]
data = json.load(open(body_path, encoding="utf-8"))
ex = data.get("exhausted")
rows = ex if isinstance(ex, list) else []
ids = sorted({str(r.get("id") or r.get("notionId") or "").strip() for r in rows if isinstance(r, dict) and str(r.get("id") or r.get("notionId") or "").strip()})
open(state_path, "w", encoding="utf-8").write(("\n".join(ids) + ("\n" if ids else "")))
PY
      echo "$(date -Is) exhausted_new=$n exhausted=$total telegram_alert=sent" >> "$LOG"
    else
      echo "$(date -Is) exhausted_new=$n telegram_alert=failed" >> "$LOG"
    fi
  elif [ "${1:-}" = "quiet" ]; then
    echo "$(date -Is) exhausted=$2 telegram_alert=suppressed_repeat" >> "$LOG"
    python3 - "$BODY" "$ALERT_STATE" <<'PY' 2>/dev/null
import json, sys
body_path, state_path = sys.argv[1], sys.argv[2]
data = json.load(open(body_path, encoding="utf-8"))
ex = data.get("exhausted")
rows = ex if isinstance(ex, list) else []
ids = sorted({str(r.get("id") or r.get("notionId") or "").strip() for r in rows if isinstance(r, dict) and str(r.get("id") or r.get("notionId") or "").strip()})
open(state_path, "w", encoding="utf-8").write(("\n".join(ids) + ("\n" if ids else "")))
PY
  elif [ "${1:-}" = "none" ]; then
    rm -f "$ALERT_STATE"
  fi
fi
