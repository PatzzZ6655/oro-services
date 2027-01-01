#!/bin/bash
# Public site health checks: send only on state changes or hourly for a persistent outage.
# Advance state only after Telegram acknowledges delivery. Gateway delivery is disabled.
set -euo pipefail
STATE_FILE="${OPENCLAW_SITE_HEALTH_STATE:-$HOME/.openclaw/state/site-health.json}"
mkdir -p "$(dirname "$STATE_FILE")"
exec 9>"$STATE_FILE.lock"
if ! flock -n 9; then
  printf 'NO_REPLY\n'
  exit 0
fi
stage=$(mktemp "$STATE_FILE.XXXXXX")
trap 'rm -f "$stage"' EXIT
urls=("https://tape.orosvc.com/login" "https://www.orosvc.com")
declare -a results=() failures=()
for url in "${urls[@]}"; do
  code="$(curl -sS -L --max-time 25 --retry 1 -o /dev/null -w "%{http_code}" "$url" 2>/dev/null || true)"
  if [[ "$code" =~ ^2[0-9][0-9]$ ]]; then
    results+=("$url: HTTP $code")
  else
    results+=("$url: HTTP ${code:-000}")
    failures+=("$url: ${code:-000}")
  fi
done
signature=$(printf '%s\n' "${failures[@]-}" | sha256sum | cut -d ' ' -f1)
now_epoch=$(date +%s)
fail=0
if (( ${#failures[@]} > 0 )); then fail=1; fi
decision=$(python3 - "$STATE_FILE" "$stage" "$fail" "$signature" "$now_epoch" <<'PY'
import json, sys
from pathlib import Path
old, staged = map(Path, sys.argv[1:3])
failed = sys.argv[3] == "1"
signature = sys.argv[4]
now = int(sys.argv[5])
try:
    prev = json.loads(old.read_text())
    if not isinstance(prev, dict):
        prev = {}
except (OSError, ValueError):
    prev = {}
last = prev.get("last_notice")
recent = isinstance(last, int) and 0 <= now - last < 3600
if failed:
    decision = "failure" if not prev.get("fail") or prev.get("signature") != signature or not recent else "quiet"
elif prev.get("fail"):
    decision = "recovery"
else:
    decision = "quiet"
next_state = {"fail": failed, "signature": signature, "last_notice": now if decision != "quiet" else last}
staged.write_text(json.dumps(next_state, indent=2) + "\n")
print(decision)
PY
)
if [[ "$decision" == "quiet" ]]; then
  mv -f "$stage" "$STATE_FILE"
  printf 'NO_REPLY\n'
  exit 0
fi
now="$(TZ=Australia/Melbourne date '+%Y-%m-%d %H:%M %Z')"
if [[ "$decision" == "failure" ]]; then
  heading="网站体检失败（$now）"
  ending="恢复后会再通知一次；持续故障每小时提醒。"
else
  heading="网站已恢复（$now）。"
  ending=""
fi
out=$(printf '%s\n' "$heading"; printf -- '- %s\n' "${results[@]}"; if [[ -n "$ending" ]]; then printf '%s\n' "$ending"; fi)
printf '%s\n' "$out"
# Do not suppress failures or advance successful-delivery state if delivery failed.
printf '%s\n' "$out" | python3 /home/ubuntu/.openclaw/jobs/telegram_dual_write.py --category jobs --kind site_health --loud
mv -f "$stage" "$STATE_FILE"
