#!/usr/bin/env bash
# Wrapper: sync new .txt transcripts from 168.138.8.117:/srv/transcribe/outbox to Google Drive.
# Usage: transcript_drive_sync.sh [--dry-run]
set -uo pipefail
export PATH="/usr/local/bin:/usr/bin:/bin:$PATH"
STATE="$HOME/.openclaw/state"
mkdir -p "$STATE"
# flock is taken inside the python script (state/transcript-drive-sync.lock)
exec /usr/bin/python3 "$HOME/.openclaw/jobs/transcript_drive_sync.py" "$@"
