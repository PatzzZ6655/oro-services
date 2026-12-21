#!/bin/bash
# LUM-59 dual-write wrapper. Inner script is unchanged; Slack still gets stdout.
if [ "${ORO_TG_INNER:-0}" != "1" ]; then
  out=$(ORO_TG_INNER=1 /bin/bash "$0" "$@")
  code=$?
  printf '%s\n' "$out"
  printf '%s\n' "$out" | python3 /home/ubuntu/.openclaw/jobs/telegram_dual_write.py --category jobs || true
  exit "$code"
fi
# Check public sites; print a message only on failure or recovery.
# If nothing changed (or first success), print only NO_REPLY so OpenClaw stays silent.
set -u
STATE_FILE="${OPENCLAW_SITE_HEALTH_STATE:-$HOME/.openclaw/state/site-health.json}"
mkdir -p "$(dirname "$STATE_FILE")"

check_url() {
  local url="$1"
  local code body_err
  code="$(curl -sS -L --max-time 25 --retry 1 -o /dev/null -w "%{http_code}" "$url" 2>/tmp/site-health-curl.err || true)"
  if [[ -z "$code" || "$code" == "000" ]]; then
    body_err="$(tr '\n' ' ' </tmp/site-health-curl.err 2>/dev/null | cut -c1-160)"
    printf 'FAIL %s\n' "${body_err:-connection failed}"
    return 1
  fi
  if [[ "$code" =~ ^2[0-9][0-9]$ ]]; then
    printf 'OK %s\n' "$code"
    return 0
  fi
  printf 'FAIL HTTP %s\n' "$code"
  return 1
}

now="$(TZ=Australia/Melbourne date '+%Y-%m-%d %H:%M %Z')"
urls=("https://tape.orosvc.com/login" "https://www.orosvc.com")
declare -A results
declare -A okmap
fail=0
for url in "${urls[@]}"; do
  res="$(check_url "$url")"
  results["$url"]="$res"
  if [[ "$res" == OK* ]]; then
    okmap["$url"]="ok"
  else
    okmap["$url"]="fail"
    fail=1
  fi
done

prev_fail="unknown"
if [[ -f "$STATE_FILE" ]]; then
  prev_fail="$(python3 - "$STATE_FILE" <<'PY'
import json,sys
from pathlib import Path
p=Path(sys.argv[1])
try:
    d=json.loads(p.read_text())
    print("yes" if d.get("fail") else "no")
except Exception:
    print("unknown")
PY
)"
fi

python3 - "$STATE_FILE" "$fail" <<'PY'
import json,sys
from pathlib import Path
Path(sys.argv[1]).write_text(json.dumps({"fail": sys.argv[2]=="1"}, indent=2)+"\n")
PY

if [[ "$fail" -eq 1 ]]; then
  echo "网站体检失败（$now）"
  for url in "${urls[@]}"; do
    echo "- ${url}: ${results[$url]}"
  done
  echo "恢复后会再通知一次。"
  exit 0
fi

if [[ "$prev_fail" == "yes" ]]; then
  echo "网站已恢复（$now）。"
  for url in "${urls[@]}"; do
    echo "- ${url}: ${results[$url]}"
  done
  exit 0
fi

echo "NO_REPLY"
exit 0
