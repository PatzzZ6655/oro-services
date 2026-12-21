#!/bin/sh
set -eu
cd /home/ubuntu/.openclaw/jobs
export PYTHONPATH=/home/ubuntu/.openclaw/jobs
out=$(python3 /home/ubuntu/.openclaw/jobs/enquiry_triage.py "$@") || exit $?
printf '%s\n' "$out"
# LUM-54: urgent enquiry alerts go to Telegram topic Urgent Jobs; Slack announce still uses stdout.
printf '%s\n' "$out" | python3 /home/ubuntu/.openclaw/jobs/telegram_dual_write.py --category urgent || true
