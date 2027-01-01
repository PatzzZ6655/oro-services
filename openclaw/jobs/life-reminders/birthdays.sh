#!/bin/sh
set -eu
cd /home/ubuntu/.openclaw/jobs/life-reminders
export PYTHONPATH=/home/ubuntu/.openclaw/jobs/life-reminders
out=$(python3 /home/ubuntu/.openclaw/jobs/life-reminders/birthdays.py "$@") || exit $?
printf '%s\n' "$out"
# Routine internal reminders are silent; delivery failures remain visible to the scheduler.
printf '%s\n' "$out" | python3 /home/ubuntu/.openclaw/jobs/telegram_dual_write.py --category life --silent
