#!/usr/bin/env python3
"""Sync NEW .txt transcripts from the transcribe VM outbox to Google Drive.

Source  : 168.138.8.117:/srv/transcribe/outbox/*.txt  (STRICTLY READ-ONLY: ls + scp download only)
Target  : Google Drive folder 11iHw4Fn6jRys-_x5RGSrQELAoAtrL_gM (Drive REST API v3 multipart upload)
Dedup   : ~/.openclaw/state/transcripts-fetched.log (column 2 = remote filename)
Log     : ~/.openclaw/state/transcript-drive-sync.log (never logs secrets)
Creds   : ~/.openclaw/secrets/{oro_client_id, oro_client_secret, oro-drive-refresh-token-new.txt}
Usage   : transcript_drive_sync.py [--dry-run]
Stdlib only (urllib).
"""
import datetime as dt
import fcntl
import hashlib
import json
import os
import subprocess
import sys
import tempfile
import urllib.error
import urllib.parse
import urllib.request
import uuid

HOME = os.path.expanduser("~")
STATE = os.path.join(HOME, ".openclaw", "state")
SECRETS = os.path.join(HOME, ".openclaw", "secrets")
DEDUP_LOG = os.path.join(STATE, "transcripts-fetched.log")
RUN_LOG = os.path.join(STATE, "transcript-drive-sync.log")
LOCK = os.path.join(STATE, "transcript-drive-sync.lock")
SSH_KEY = os.path.join(SECRETS, "transcribe_vm_ed25519")
REMOTE = "ubuntu@168.138.8.117"
REMOTE_DIR = "/srv/transcribe/outbox"
DRIVE_FOLDER = "11iHw4Fn6jRys-_x5RGSrQELAoAtrL_gM"
SSH_OPTS = ["-o", "BatchMode=yes", "-o", "ConnectTimeout=20", "-o", "StrictHostKeyChecking=yes"]


def now():
    return dt.datetime.now().astimezone().isoformat(timespec="seconds")


def log(msg):
    line = f"{now()} {msg}"
    print(line)
    with open(RUN_LOG, "a") as f:
        f.write(line + "\n")


def read_secret(name):
    with open(os.path.join(SECRETS, name)) as f:
        return f.read().strip()


def known_names():
    names = set()
    if not os.path.exists(DEDUP_LOG):
        return names
    with open(DEDUP_LOG, encoding="utf-8") as f:
        for line in f:
            if not line.strip() or line.startswith("#"):
                continue
            parts = line.rstrip("\n").split("\t")
            if len(parts) >= 2:
                names.add(parts[1].strip())
    return names


def list_remote_txt():
    cmd = ["ssh", "-i", SSH_KEY] + SSH_OPTS + [REMOTE, f"ls -1 {REMOTE_DIR}"]
    out = subprocess.run(cmd, check=True, capture_output=True, text=True, timeout=60).stdout
    return sorted(n for n in (l.strip() for l in out.splitlines()) if n.endswith(".txt") and "/" not in n)


def download(name, dest):
    cmd = ["scp", "-q", "-i", SSH_KEY] + SSH_OPTS + [f"{REMOTE}:{REMOTE_DIR}/{name}", dest]
    subprocess.run(cmd, check=True, capture_output=True, text=True, timeout=300)


def drive_token():
    data = urllib.parse.urlencode({
        "client_id": read_secret("oro_client_id"),
        "client_secret": read_secret("oro_client_secret"),
        "refresh_token": read_secret("oro-drive-refresh-token-new.txt"),
        "grant_type": "refresh_token",
    }).encode()
    try:
        r = json.load(urllib.request.urlopen("https://oauth2.googleapis.com/token", data, timeout=30))
    except urllib.error.HTTPError as e:
        try:
            err = json.loads(e.read().decode() or "{}").get("error")
        except Exception:
            err = "?"
        raise RuntimeError(f"Drive token refresh failed: HTTP {e.code} {err}")
    scope = r.get("scope", "")
    return r["access_token"], scope


def drive_upload(token, name, path):
    boundary = "b" + uuid.uuid4().hex
    meta = json.dumps({"name": name, "parents": [DRIVE_FOLDER], "mimeType": "text/plain"})
    with open(path, "rb") as f:
        content = f.read()
    body = (
        f"--{boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n".encode()
        + meta.encode()
        + f"\r\n--{boundary}\r\nContent-Type: text/plain; charset=UTF-8\r\n\r\n".encode()
        + content
        + f"\r\n--{boundary}--\r\n".encode()
    )
    req = urllib.request.Request(
        "https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&fields=id,name,parents",
        data=body,
        method="POST",
        headers={"Authorization": "Bearer " + token,
                 "Content-Type": "multipart/related; boundary=" + boundary},
    )
    try:
        r = json.load(urllib.request.urlopen(req, timeout=120))
    except urllib.error.HTTPError as e:
        raise RuntimeError(f"Drive upload failed for {name}: HTTP {e.code}")
    if DRIVE_FOLDER not in (r.get("parents") or []):
        raise RuntimeError(f"Drive upload for {name} landed outside target folder")
    return r["id"]


def record(name, sha, size, file_id):
    with open(DEDUP_LOG, "a", encoding="utf-8") as f:
        f.write(f"{now()}\t{name}\t{sha}\t{size}\t{file_id}\n")


def main():
    dry = "--dry-run" in sys.argv[1:]
    os.makedirs(STATE, exist_ok=True)
    lockf = open(LOCK, "w")
    try:
        fcntl.flock(lockf, fcntl.LOCK_EX | fcntl.LOCK_NB)
    except BlockingIOError:
        log("another run holds the lock; exiting")
        return 0

    tag = "[dry-run] " if dry else ""
    try:
        remote = list_remote_txt()
    except subprocess.CalledProcessError as e:
        log(f"{tag}ERROR listing remote outbox (rc={e.returncode}): {(e.stderr or '').strip()[:300]}")
        return 1
    known = known_names()
    new = [n for n in remote if n not in known]
    log(f"{tag}remote .txt={len(remote)} known={len([n for n in remote if n in known])} new={len(new)}")

    try:
        token, scope = drive_token()
        log(f"{tag}Drive OAuth token refresh OK (scope: {scope})")
    except Exception as e:
        log(f"{tag}ERROR {e}")
        return 1

    if not new:
        log(f"{tag}nothing new to sync")
        return 0

    failures = 0
    for name in new:
        if dry:
            log(f"{tag}would sync {name}")
            continue
        fd, tmp = tempfile.mkstemp(prefix="transcript-", suffix=".txt")
        os.close(fd)
        try:
            download(name, tmp)
            with open(tmp, "rb") as f:
                data = f.read()
            sha = hashlib.sha256(data).hexdigest()
            fid = drive_upload(token, name, tmp)
            record(name, sha, len(data), fid)
            log(f"uploaded {name} bytes={len(data)} sha256={sha[:12]} drive_id={fid}")
        except subprocess.CalledProcessError as e:
            failures += 1
            log(f"ERROR download {name} (rc={e.returncode}): {(e.stderr or '').strip()[:300]}")
        except Exception as e:
            failures += 1
            log(f"ERROR {name}: {e}")
        finally:
            try:
                os.remove(tmp)
            except OSError:
                pass
    log(f"{tag}done: new={len(new)} failures={failures}")
    return 1 if failures else 0


if __name__ == "__main__":
    sys.exit(main())
