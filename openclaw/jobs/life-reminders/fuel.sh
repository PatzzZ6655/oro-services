#!/bin/sh
set -eu
cd /home/ubuntu/.openclaw/jobs/life-reminders
export PYTHONPATH=/home/ubuntu/.openclaw/jobs/life-reminders
# Fuel nav (2026-12-08): drop any stale nav buttons before this run writes fresh ones.
case " $* " in
  *" --dry-run "*) ;;
  *) rm -f data/fuel-nav-buttons.json ;;
esac
out=$(python3 /home/ubuntu/.openclaw/jobs/life-reminders/fuel.py "$@") || exit $?
printf '%s\n' "$out"
# LUM-59: also post to Telegram topic Life; Slack announce still uses stdout.
# Fuel silent (2026-12-08): --silent makes only this push silent (disable_notification).
# Fuel nav: attach Google Maps navigation buttons written by fuel.py (if any).
btns=""
if [ -s data/fuel-nav-buttons.json ]; then
  btns=$(cat data/fuel-nav-buttons.json)
fi
if [ -n "$btns" ] && [ "$btns" != "[]" ]; then
  printf '%s\n' "$out" | python3 /home/ubuntu/.openclaw/jobs/telegram_dual_write.py --category life --silent --buttons "$btns" || true
else
  printf '%s\n' "$out" | python3 /home/ubuntu/.openclaw/jobs/telegram_dual_write.py --category life --silent || true
fi
