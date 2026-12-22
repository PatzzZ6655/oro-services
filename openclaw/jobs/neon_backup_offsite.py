#!/usr/bin/env python3
"""Encrypt a local Neon dump with a public GPG key and upload only the ciphertext.

Usage: neon_backup_offsite.py /path/to/neon-YYYYMMDD-HHMM.sql.gz
       neon_backup_offsite.py /path/to/neon-YYYYMMDD-HHMM-pre-NNN.sql.gz

The VM must hold the recipient PUBLIC key only. A private key is refused.
Folder id and public key come from env or secret files, never from git.
The recipient is the hardcoded full 40-hex primary-key fingerprint. Env vars
and secret files may only cross-check that fingerprint.
Missing key or folder config fails closed for upload and leaves the local dump.
A failed upload never deletes or rewrites the local dump.
No remote deletion or retention. A remote file with the same name is refused.

Config (env wins over files):
  NEON_BACKUP_DRIVE_FOLDER_ID or ~/.openclaw/secrets/neon_backup_drive_folder_id
  NEON_BACKUP_GPG_PUBLIC_KEY_FILE or ~/.openclaw/secrets/neon_backup_gpg_public.asc
  NEON_BACKUP_GPG_RECIPIENT (optional full fingerprint cross-check) or
    ~/.openclaw/secrets/neon_backup_gpg_recipient
OAuth (same files as transcript Drive sync):
  ~/.openclaw/secrets/{oro_client_id, oro_client_secret, oro-drive-refresh-token-new.txt}

Logs ~/.openclaw/state/neon-backup.log. Never logs secrets, tokens, or folder ids.
"""
from __future__ import annotations

import hashlib
import json
import os
import re
import shutil
import subprocess
import sys
import tempfile
import urllib.error
import urllib.parse
import urllib.request
import uuid
from datetime import datetime

HOME = os.path.expanduser("~")
STATE = os.path.join(HOME, ".openclaw", "state")
SECRETS = os.path.join(HOME, ".openclaw", "secrets")
JOBS = os.path.join(HOME, ".openclaw", "jobs")
LOG = os.path.join(STATE, "neon-backup.log")
FOLDER_FILE = os.path.join(SECRETS, "neon_backup_drive_folder_id")
PUBKEY_FILE_DEFAULT = os.path.join(SECRETS, "neon_backup_gpg_public.asc")
RECIPIENT_FILE = os.path.join(SECRETS, "neon_backup_gpg_recipient")
DUMP_NAME_RE = re.compile(r"^neon-\d{8}-\d{4}(?:-(?:pre|post)-\d+)?\.sql\.gz$")
FOLDER_ID_RE = re.compile(r"^[A-Za-z0-9_-]{10,128}$")
FINGERPRINT_RE = re.compile(r"^[A-Fa-f0-9]{40}$")
REQUIRED_GPG_FINGERPRINT = "C405023B427E2F70A74FDD5EEB6F74479BF577C9"
GZIP_MAGIC = b"\x1f\x8b"
TOKEN_URL = os.environ.get("NEON_BACKUP_OAUTH_TOKEN_URL", "https://oauth2.googleapis.com/token")
DRIVE_UPLOAD_URL = os.environ.get(
    "NEON_BACKUP_DRIVE_UPLOAD_URL",
    "https://www.googleapis.com/upload/drive/v3/files",
)
DRIVE_API_URL = os.environ.get("NEON_BACKUP_DRIVE_API_URL", "https://www.googleapis.com/drive/v3/files")


def now():
    return datetime.now().astimezone().isoformat(timespec="seconds")


def log(msg):
    os.makedirs(STATE, exist_ok=True)
    line = f"{now()} {msg}"
    with open(LOG, "a", encoding="utf-8") as f:
        f.write(line + "\n")


def alert(msg):
    script = os.path.join(JOBS, "telegram_dual_write.py")
    if not os.path.isfile(script):
        log("alert skipped: telegram helper missing")
        return
    try:
        subprocess.run(
            [sys.executable, script, "--category", "jobs", "--silent", "--kind", "neon_backup"],
            input=msg,
            text=True,
            timeout=30,
            check=False,
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
        )
    except Exception:
        log("alert failed")


def write_offsite_success(dump_name, file_id, sha, size):
    os.makedirs(STATE, exist_ok=True)
    path = os.path.join(STATE, "neon-backup-offsite-success.json")
    payload = {
        "ok_at": now(),
        "file": dump_name,
        "drive_id": file_id,
        "sha256": sha,
        "bytes": int(size),
    }
    tmp = path + ".tmp"
    with open(tmp, "w", encoding="utf-8") as f:
        json.dump(payload, f, separators=(",", ":"))
        f.write("\n")
    os.chmod(tmp, 0o600)
    os.replace(tmp, path)


def fail(reason, dump_path=None):
    kept = ""
    if dump_path and os.path.isfile(dump_path):
        kept = f"; local dump kept: {os.path.basename(dump_path)}"
    log(f"offsite failed: {reason}{kept}")
    alert(f"Neon off-site backup failed: {reason}. Local dump was kept.")
    return 1


def read_secret(name):
    path = os.path.join(SECRETS, name)
    with open(path, encoding="utf-8") as f:
        return f.read().strip()


def read_config(env_name, file_path):
    value = (os.environ.get(env_name) or "").strip()
    if value:
        return value
    if file_path and os.path.isfile(file_path):
        with open(file_path, encoding="utf-8") as f:
            return f.read().strip()
    return ""


def file_hashes(path):
    sha = hashlib.sha256()
    md5 = hashlib.md5()
    size = 0
    with open(path, "rb") as f:
        while True:
            chunk = f.read(1024 * 1024)
            if not chunk:
                break
            size += len(chunk)
            sha.update(chunk)
            md5.update(chunk)
    return size, sha.hexdigest(), md5.hexdigest()


def file_head(path, n=16):
    with open(path, "rb") as f:
        return f.read(n)


def is_gzip_dump(path):
    return file_head(path, 2).startswith(GZIP_MAGIC)


def looks_like_plaintext_dump(path):
    head = file_head(path, 16)
    return (
        head.startswith(GZIP_MAGIC)
        or head.startswith(b"PGDMP")
        or head.startswith(b"--")
        or head.startswith(b"SET ")
    )


def gpg_bin():
    return os.environ.get("NEON_BACKUP_GPG", "gpg")


def run_gpg(args, homedir, input_bytes=None):
    env = os.environ.copy()
    env["GNUPGHOME"] = homedir
    return subprocess.run(
        [gpg_bin(), "--batch", "--no-tty", "--homedir", homedir, *args],
        input=input_bytes,
        capture_output=True,
        env=env,
        timeout=120,
        check=False,
    )


def load_public_key(pubkey_path, expected_recipient):
    if not os.path.isfile(pubkey_path):
        raise RuntimeError("gpg public key file is missing")
    with open(pubkey_path, "rb") as f:
        raw = f.read()
    if b"PRIVATE KEY" in raw or b"BEGIN PGP PRIVATE" in raw:
        raise RuntimeError("refusing key material that contains a private key")
    if b"PUBLIC KEY" not in raw and b"BEGIN PGP PUBLIC" not in raw:
        raise RuntimeError("gpg key file is not a public key")

    homedir = tempfile.mkdtemp(prefix="neon-backup-gpg-")
    os.chmod(homedir, 0o700)
    try:
        imported = run_gpg(["--import", pubkey_path], homedir)
        if imported.returncode != 0:
            raise RuntimeError("gpg public key import failed")
        secrets = run_gpg(["--list-secret-keys", "--with-colons"], homedir)
        secret_lines = [
            line for line in (secrets.stdout or b"").decode("utf-8", "replace").splitlines()
            if line.startswith("sec:") or line.startswith("ssb:")
        ]
        if secret_lines:
            raise RuntimeError("refusing to use a keyring that contains a private key")
        listed = run_gpg(["--list-keys", "--with-colons"], homedir)
        if listed.returncode != 0:
            raise RuntimeError("gpg public key list failed")
        primary = ""
        encrypt_ok = False
        saw_pub = False
        for line in (listed.stdout or b"").decode("utf-8", "replace").splitlines():
            parts = line.split(":")
            if parts[0] in {"pub", "sub"}:
                caps = parts[11] if len(parts) > 11 else ""
                if "e" in caps.lower():
                    encrypt_ok = True
            if parts[0] == "pub":
                if saw_pub:
                    continue
                saw_pub = True
            elif parts[0] == "fpr" and saw_pub and not primary and len(parts) > 9:
                primary = parts[9].upper()
        if not primary:
            raise RuntimeError("gpg public key has no fingerprint")
        if not encrypt_ok:
            raise RuntimeError("gpg public key cannot encrypt")
        if primary != REQUIRED_GPG_FINGERPRINT:
            raise RuntimeError("gpg primary key fingerprint does not match the required recipient")
        if expected_recipient:
            want = expected_recipient.replace(" ", "").upper()
            if not FINGERPRINT_RE.match(want):
                raise RuntimeError("gpg recipient fingerprint is invalid")
            if want != REQUIRED_GPG_FINGERPRINT:
                raise RuntimeError("gpg recipient does not match the required fingerprint")
        return homedir, REQUIRED_GPG_FINGERPRINT
    except Exception:
        shutil.rmtree(homedir, ignore_errors=True)
        raise


def encrypt_dump(dump_path, pubkey_path, expected_recipient, dest_path):
    homedir, fingerprint = load_public_key(pubkey_path, expected_recipient)
    try:
        encrypted = run_gpg(
            [
                "--yes",
                "--trust-model",
                "always",
                "--encrypt",
                "--recipient",
                fingerprint,
                "--output",
                dest_path,
                dump_path,
            ],
            homedir,
        )
        if encrypted.returncode != 0 or not os.path.isfile(dest_path):
            raise RuntimeError("gpg encryption failed")
        os.chmod(dest_path, 0o600)
        if looks_like_plaintext_dump(dest_path):
            raise RuntimeError("refusing to upload a file that is not ciphertext")
        packets = run_gpg(["--list-packets", dest_path], homedir)
        packet_text = ((packets.stdout or b"") + (packets.stderr or b"")).decode("utf-8", "replace")
        if "encrypted" not in packet_text.lower() and "pubkey enc" not in packet_text.lower():
            raise RuntimeError("gpg output is not encrypted")
    finally:
        shutil.rmtree(homedir, ignore_errors=True)


def drive_token():
    data = urllib.parse.urlencode({
        "client_id": read_secret("oro_client_id"),
        "client_secret": read_secret("oro_client_secret"),
        "refresh_token": read_secret("oro-drive-refresh-token-new.txt"),
        "grant_type": "refresh_token",
    }).encode()
    try:
        r = json.load(urllib.request.urlopen(TOKEN_URL, data, timeout=30))
    except FileNotFoundError:
        raise RuntimeError("Drive OAuth secret file is missing")
    except urllib.error.HTTPError as e:
        try:
            err = json.loads(e.read().decode() or "{}").get("error")
        except Exception:
            err = "?"
        raise RuntimeError(f"Drive token refresh failed: HTTP {e.code} {err}")
    token = r.get("access_token")
    if not token:
        raise RuntimeError("Drive token refresh returned no access token")
    return token


def drive_name_taken(token, name, folder_id):
    query = urllib.parse.urlencode({
        "q": f"name = '{name}' and '{folder_id}' in parents and trashed = false",
        "fields": "files(id,name)",
        "pageSize": "10",
        "spaces": "drive",
    })
    url = f"{DRIVE_API_URL}?{query}"
    req = urllib.request.Request(url, headers={"Authorization": "Bearer " + token})
    try:
        with urllib.request.urlopen(req, timeout=60) as resp:
            payload = json.load(resp)
    except urllib.error.HTTPError as e:
        raise RuntimeError(f"Drive name check failed: HTTP {e.code}")
    files = payload.get("files") or []
    return any((item.get("name") or "") == name for item in files)


def drive_upload(token, name, path, folder_id):
    boundary = "b" + uuid.uuid4().hex
    meta = json.dumps({
        "name": name,
        "parents": [folder_id],
        "mimeType": "application/octet-stream",
    })
    with open(path, "rb") as f:
        content = f.read()
    body = (
        f"--{boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n".encode()
        + meta.encode()
        + f"\r\n--{boundary}\r\nContent-Type: application/octet-stream\r\n\r\n".encode()
        + content
        + f"\r\n--{boundary}--\r\n".encode()
    )
    url = DRIVE_UPLOAD_URL + "?uploadType=multipart&fields=id,name,parents,size,md5Checksum"
    req = urllib.request.Request(
        url,
        data=body,
        method="POST",
        headers={
            "Authorization": "Bearer " + token,
            "Content-Type": "multipart/related; boundary=" + boundary,
        },
    )
    try:
        r = json.load(urllib.request.urlopen(req, timeout=180))
    except urllib.error.HTTPError as e:
        raise RuntimeError(f"Drive upload failed: HTTP {e.code}")
    if folder_id not in (r.get("parents") or []):
        raise RuntimeError("Drive upload landed outside the target folder")
    file_id = r.get("id")
    if not file_id:
        raise RuntimeError("Drive upload returned no file id")
    return file_id, r


def drive_get(token, file_id, query):
    url = f"{DRIVE_API_URL}/{urllib.parse.quote(file_id)}?{query}"
    req = urllib.request.Request(url, headers={"Authorization": "Bearer " + token})
    try:
        return urllib.request.urlopen(req, timeout=180)
    except urllib.error.HTTPError as e:
        raise RuntimeError(f"Drive verify failed: HTTP {e.code}")


def verify_upload(token, file_id, folder_id, local_size, local_sha, local_md5):
    with drive_get(token, file_id, "fields=id,name,parents,size,md5Checksum") as resp:
        meta = json.load(resp)
    if folder_id not in (meta.get("parents") or []):
        raise RuntimeError("uploaded file is not in the target folder")
    remote_size = int(meta.get("size") or 0)
    if remote_size != local_size:
        raise RuntimeError("uploaded size does not match local ciphertext")
    remote_md5 = (meta.get("md5Checksum") or "").lower()
    if remote_md5 and remote_md5 != local_md5:
        raise RuntimeError("uploaded md5 does not match local ciphertext")
    sha = hashlib.sha256()
    downloaded = 0
    with drive_get(token, file_id, "alt=media") as resp:
        while True:
            chunk = resp.read(1024 * 1024)
            if not chunk:
                break
            downloaded += len(chunk)
            sha.update(chunk)
    if downloaded != local_size:
        raise RuntimeError("downloaded size does not match local ciphertext")
    if sha.hexdigest() != local_sha:
        raise RuntimeError("downloaded checksum does not match local ciphertext")
    if not remote_md5:
        # Drive omitted md5; download sha256 already compared.
        pass
    return meta.get("name") or ""


def main(argv):
    if len(argv) != 2:
        log("offsite failed: expected a local dump path")
        return 1
    dump_path = os.path.abspath(argv[1])
    dump_name = os.path.basename(dump_path)
    if not DUMP_NAME_RE.match(dump_name):
        return fail("local dump name is not a neon gzip dump", dump_path)
    if not os.path.isfile(dump_path):
        return fail("local dump is missing")
    if not is_gzip_dump(dump_path):
        return fail("local dump is not a gzip file", dump_path)

    folder_id = read_config("NEON_BACKUP_DRIVE_FOLDER_ID", FOLDER_FILE)
    pubkey_path = read_config("NEON_BACKUP_GPG_PUBLIC_KEY_FILE", None) or PUBKEY_FILE_DEFAULT
    recipient = read_config("NEON_BACKUP_GPG_RECIPIENT", RECIPIENT_FILE)

    if not folder_id or not FOLDER_ID_RE.match(folder_id):
        return fail("Drive folder config is missing", dump_path)
    if not os.path.isfile(pubkey_path):
        return fail("gpg public key config is missing", dump_path)

    cipher_dir = os.path.join(os.path.dirname(dump_path), "offsite")
    os.makedirs(cipher_dir, exist_ok=True)
    os.chmod(cipher_dir, 0o700)
    cipher_name = dump_name + ".gpg"
    cipher_path = os.path.join(cipher_dir, cipher_name)
    if os.path.exists(cipher_path):
        return fail("local ciphertext already exists", dump_path)
    try:
        encrypt_dump(dump_path, pubkey_path, recipient, cipher_path)
        size, sha, md5 = file_hashes(cipher_path)
        token = drive_token()
        if drive_name_taken(token, cipher_name, folder_id):
            raise RuntimeError("remote file with the same name already exists")
        file_id, _uploaded = drive_upload(token, cipher_name, cipher_path, folder_id)
        verify_upload(token, file_id, folder_id, size, sha, md5)
        write_offsite_success(dump_name, file_id, sha, size)
        log(f"offsite ok: {cipher_name} bytes={size} sha256={sha} drive_id={file_id}")
        return 0
    except Exception as e:
        return fail(str(e)[:200], dump_path)
    finally:
        try:
            if os.path.isfile(cipher_path):
                os.remove(cipher_path)
        except OSError:
            pass
        if os.path.isfile(dump_path):
            os.chmod(dump_path, 0o600)


if __name__ == "__main__":
    sys.exit(main(sys.argv))
