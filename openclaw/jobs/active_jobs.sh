#!/bin/sh
set -eu
export PYTHONPATH=/home/ubuntu/.openclaw/jobs
exec python3 /home/ubuntu/.openclaw/jobs/active_jobs.py "$@"
