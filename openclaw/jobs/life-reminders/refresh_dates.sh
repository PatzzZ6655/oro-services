#!/bin/sh
set -eu
cd /home/ubuntu/.openclaw/jobs/life-reminders
export PYTHONPATH=/home/ubuntu/.openclaw/jobs/life-reminders
exec python3 /home/ubuntu/.openclaw/jobs/life-reminders/refresh_dates.py "$@"
