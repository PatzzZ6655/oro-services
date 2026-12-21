#!/bin/sh
set -eu
cd /home/ubuntu/.openclaw/jobs/life-reminders
export PYTHONPATH=/home/ubuntu/.openclaw/jobs/life-reminders
out=$(python3 /home/ubuntu/.openclaw/jobs/life-reminders/birthdays.py "$@") || exit $?
printf '%s\n' "$out"
# LUM-59: also post to Telegram topic Life; Slack announce still uses stdout.
printf '%s\n' "$out" | python3 /home/ubuntu/.openclaw/jobs/telegram_dual_write.py --category life || true
