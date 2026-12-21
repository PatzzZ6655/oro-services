#!/bin/sh
set -eu
cd /home/ubuntu/.openclaw/jobs
export PYTHONPATH=/home/ubuntu/.openclaw/jobs
out=$(python3 /home/ubuntu/.openclaw/jobs/keys_return.py "$@") || exit $?
printf '%s\n' "$out"
# LUM-59: also post to Telegram topic Jobs; Slack announce still uses stdout.
printf '%s\n' "$out" | python3 /home/ubuntu/.openclaw/jobs/telegram_dual_write.py --category jobs || true
