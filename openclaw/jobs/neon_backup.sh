#!/bin/bash
# Neon backup (read-only pg_dump) of the ORO working branch.
# Fail-closed: the only allowed branch is the hardcoded working branch, and the
# only allowed host is the direct (non-pooler) endpoint whose SHA-256 is pinned
# below. Env vars and secret files may only cross-check those pins.
# Writes ~/.openclaw/backups/neon/neon-YYYYMMDD-HHMM.sql.gz (Melbourne time),
# or neon-YYYYMMDD-HHMM-pre-NNN.sql.gz / post-NNN with --label.
# Checks gzip integrity, keeps 30 days of unlabelled dumps without dropping
# below the newest 16, never deletes labelled dumps, then runs the off-site copy.
# Never prints the connection string.
set -uo pipefail
umask 077
export TZ=Australia/Melbourne

# Hardcoded allow list. Do not read these from the environment.
ALLOWED_BRANCH="br-soft-paper-a7pdzxfd"
REJECTED_BRANCH="br-dry-field-a79cq56f"
# SHA-256 of the lowercase direct endpoint hostname (not the pooler).
ALLOWED_HOST_SHA256="67a0ae5c68d8f0a38870fa9a173c2201b09b877f48f1b1708dd11a6b518de03d"
KEEP_NEWEST=16
DEFAULT_TIMEOUT_SEC=1200

URL_FILE="$HOME/.openclaw/secrets/platform_database_url"
BRANCH_FILE="$HOME/.openclaw/secrets/neon_expected_branch_id"
HOST_HASH_FILE="$HOME/.openclaw/secrets/neon_expected_host_sha256"
DIR="$HOME/.openclaw/backups/neon"
STATE_DIR="$HOME/.openclaw/state"
LOG="$STATE_DIR/neon-backup.log"
LOCK="$STATE_DIR/neon-backup-dump.lock"
LOCAL_STATE="$STATE_DIR/neon-backup-local-success.json"
OFFSITE_STATE="$STATE_DIR/neon-backup-offsite-success.json"
PG_DUMP="${NEON_BACKUP_PG_DUMP:-/usr/lib/postgresql/18/bin/pg_dump}"
OFFSITE="${NEON_BACKUP_OFFSITE:-$HOME/.openclaw/jobs/neon_backup_offsite.py}"

mkdir -p "$DIR" "$STATE_DIR" && chmod 700 "$DIR"
log() { echo "$(date -Is) $*" >> "$LOG"; }

LABEL=""
while [ "$#" -gt 0 ]; do
  case "$1" in
    --label)
      [ "$#" -ge 2 ] || { log "failed: --label requires a value"; exit 1; }
      LABEL="$2"
      shift 2
      ;;
    --label=*)
      LABEL="${1#--label=}"
      shift
      ;;
    *)
      log "failed: unknown argument"
      exit 1
      ;;
  esac
done
if [ -n "$LABEL" ] && ! [[ "$LABEL" =~ ^(pre|post)-[0-9]+$ ]]; then
  log "failed: label must be pre-NNN or post-NNN"
  exit 1
fi

# Timeout is hardcoded. Inherited env vars cannot skip, disable, or extend it.
timeout_parent_duration() {
  local cmdline="/proc/${PPID}/cmdline"
  [ -r "$cmdline" ] || return 1
  local -a args=()
  mapfile -d '' -t args < "$cmdline" || return 1
  [ "${#args[@]}" -ge 2 ] || return 1
  local base
  base="$(basename "${args[0]}")"
  [ "$base" = "timeout" ] || return 1
  local i=1
  while [ "$i" -lt "${#args[@]}" ]; do
    case "${args[$i]}" in
      --foreground|--preserve-status|--verbose|-v)
        i=$((i + 1))
        ;;
      --signal=*|--kill-after=*)
        i=$((i + 1))
        ;;
      --signal|--kill-after|-s|-k)
        i=$((i + 2))
        ;;
      --)
        i=$((i + 1))
        break
        ;;
      -*)
        i=$((i + 1))
        ;;
      *)
        printf '%s' "${args[$i]}"
        return 0
        ;;
    esac
  done
  if [ "$i" -lt "${#args[@]}" ]; then
    printf '%s' "${args[$i]}"
    return 0
  fi
  return 1
}

PARENT_TIMEOUT="$(timeout_parent_duration || true)"
UNDER_TIMEOUT=0
if [[ "$PARENT_TIMEOUT" =~ ^[1-9][0-9]*$ ]] && [ "$PARENT_TIMEOUT" -le "$DEFAULT_TIMEOUT_SEC" ]; then
  UNDER_TIMEOUT=1
fi

if [ "$UNDER_TIMEOUT" -ne 1 ]; then
  if ! command -v timeout >/dev/null 2>&1; then
    log "failed: timeout command is missing"
    exit 1
  fi
  if [ -n "$LABEL" ]; then
    timeout --signal=TERM --kill-after=15 "$DEFAULT_TIMEOUT_SEC" "$0" --label "$LABEL"
  else
    timeout --signal=TERM --kill-after=15 "$DEFAULT_TIMEOUT_SEC" "$0"
  fi
  rc=$?
  if [ "$rc" -eq 124 ] || [ "$rc" -eq 137 ]; then
    log "failed: backup timed out after ${DEFAULT_TIMEOUT_SEC}s"
    exit 1
  fi
  exit "$rc"
fi

cross_check() {
  local name="$1" got="$2" want="$3"
  got="$(printf '%s' "$got" | tr -d '[:space:]')"
  [ -z "$got" ] && return 0
  if [ "$got" != "$want" ]; then
    log "failed: $name does not match the pinned allow list"
    return 1
  fi
  return 0
}

read_optional() {
  local env_name="$1" file_path="$2" value=""
  value="${!env_name:-}"
  if [ -z "$value" ] && [ -r "$file_path" ]; then
    value="$(tr -d '\r\n' < "$file_path")"
  fi
  printf '%s' "$value"
}

if ! cross_check "expected branch id" "$(read_optional NEON_EXPECTED_BRANCH_ID "$BRANCH_FILE")" "$ALLOWED_BRANCH"; then
  exit 1
fi
if ! cross_check "expected host hash" "$(read_optional NEON_EXPECTED_HOST_SHA256 "$HOST_HASH_FILE")" "$ALLOWED_HOST_SHA256"; then
  exit 1
fi

exec 9>"$LOCK"
if ! flock -n 9; then
  log "failed: previous backup still running"
  exit 1
fi

[ -r "$URL_FILE" ] || { log "failed: no database url file"; exit 1; }
[ -x "$PG_DUMP" ] || { log "failed: pg_dump 18 not found"; exit 1; }

# Fail closed if any libpq PG* variable is present before connecting.
while IFS= read -r env_name; do
  case "$env_name" in
    PG*)
      log "failed: libpq environment variable is set; nothing dumped"
      exit 1
      ;;
  esac
done < <(compgen -e)

DB_URL="$(tr -d '\r\n' < "$URL_FILE")"
[ -n "$DB_URL" ] || { log "failed: database url file is empty"; exit 1; }

if printf '%s' "$DB_URL" | grep -Fq "$REJECTED_BRANCH"; then
  log "failed: database url names a rejected branch; nothing dumped"
  exit 1
fi

HOST="$(
  DB_URL="$DB_URL" ALLOWED_HOST_SHA256="$ALLOWED_HOST_SHA256" python3 - <<'PY'
import ctypes
import hashlib
import os
import re
from urllib.parse import parse_qsl, urlsplit

url = os.environ.get("DB_URL", "").strip()
allowed_hash = os.environ.get("ALLOWED_HOST_SHA256", "").strip().lower()
if not url or any(ch.isspace() for ch in url):
    raise SystemExit(2)
parts = urlsplit(url)
if parts.scheme not in {"postgres", "postgresql"}:
    raise SystemExit(2)
if parts.fragment:
    raise SystemExit(2)
if parts.path != "/neondb":
    raise SystemExit(5)
netloc = parts.netloc or ""
if netloc.count("@") > 1 or "," in netloc:
    raise SystemExit(3)
if "@" in netloc:
    userinfo, hostport = netloc.rsplit("@", 1)
    if not userinfo:
        raise SystemExit(3)
else:
    hostport = netloc
if not hostport or hostport.startswith("["):
    raise SystemExit(3)
if "," in hostport or "%" in hostport or "/" in hostport:
    raise SystemExit(3)
if ":" in hostport:
    host, port = hostport.rsplit(":", 1)
    if port != "5432":
        raise SystemExit(3)
else:
    host = hostport
host = host.strip().lower()
if not host or not re.fullmatch(r"[a-z0-9.-]+", host):
    raise SystemExit(3)
if host.startswith(".") or host.endswith(".") or ".." in host:
    raise SystemExit(3)

allowed = {
    "sslmode": {"require", "verify-ca", "verify-full"},
    "channel_binding": {"require", "prefer", "disable"},
}
seen = set()
if parts.query:
    try:
        pairs = parse_qsl(parts.query, keep_blank_values=True, strict_parsing=True)
    except ValueError:
        raise SystemExit(4)
    for key, value in pairs:
        if key in seen:
            raise SystemExit(4)
        seen.add(key)
        if key not in allowed or value not in allowed[key]:
            raise SystemExit(4)

def load_libpq():
    for name in ("libpq.so.5", "libpq.so"):
        try:
            return ctypes.CDLL(name)
        except OSError:
            continue
    return None

lib = load_libpq()
if lib is not None:
    class PQconninfoOption(ctypes.Structure):
        _fields_ = [
            ("keyword", ctypes.c_char_p),
            ("envvar", ctypes.c_char_p),
            ("compiled", ctypes.c_char_p),
            ("val", ctypes.c_char_p),
            ("label", ctypes.c_char_p),
            ("dispchar", ctypes.c_char_p),
            ("dispsize", ctypes.c_int),
        ]

    lib.PQconninfoParse.argtypes = [ctypes.c_char_p, ctypes.POINTER(ctypes.c_char_p)]
    lib.PQconninfoParse.restype = ctypes.POINTER(PQconninfoOption)
    lib.PQconninfoFree.argtypes = [ctypes.POINTER(PQconninfoOption)]
    lib.PQfreemem.argtypes = [ctypes.c_void_p]
    errmsg = ctypes.c_char_p()
    opts = lib.PQconninfoParse(url.encode("utf-8"), ctypes.byref(errmsg))
    if not opts:
        if errmsg:
            lib.PQfreemem(errmsg)
        raise SystemExit(6)
    values = {}
    index = 0
    while opts[index].keyword:
        keyword = opts[index].keyword.decode("utf-8", "replace")
        raw = opts[index].val
        values[keyword] = None if raw is None else raw.decode("utf-8", "replace")
        index += 1
    lib.PQconninfoFree(opts)
    parsed_host = (values.get("host") or "").strip().lower()
    if not parsed_host or "," in parsed_host or "@" in parsed_host:
        raise SystemExit(6)
    if hashlib.sha256(parsed_host.encode("utf-8")).hexdigest() != allowed_hash:
        raise SystemExit(6)
    if values.get("hostaddr"):
        raise SystemExit(6)
    parsed_port = values.get("port")
    if parsed_port not in (None, "", "5432"):
        raise SystemExit(6)
    if (values.get("dbname") or "") != "neondb":
        raise SystemExit(6)
    sslmode = values.get("sslmode")
    if sslmode not in (None, "") and sslmode not in allowed["sslmode"]:
        raise SystemExit(6)
    channel_binding = values.get("channel_binding")
    if channel_binding not in (None, "") and channel_binding not in allowed["channel_binding"]:
        raise SystemExit(6)
    for banned in ("service", "options", "passfile", "target_session_attrs"):
        if values.get(banned):
            raise SystemExit(6)
print(host)
PY
)" || { log "failed: database url failed strict pre-connect validation; nothing dumped"; exit 1; }

if printf '%s' "$HOST" | grep -Fq -- "-pooler."; then
  log "failed: database host is a pooler endpoint; nothing dumped"
  exit 1
fi

HOST_SHA256="$(printf '%s' "$HOST" | sha256sum | awk '{print $1}')"
if [ "$HOST_SHA256" != "$ALLOWED_HOST_SHA256" ]; then
  log "failed: database host is not the allowed direct endpoint; nothing dumped"
  exit 1
fi

# Unset every PG* variable, then apply only the read-only settings we control.
# psql and pg_dump use this same validated URL and the same connection parameters.
libpq_env=()
while IFS= read -r env_name; do
  case "$env_name" in
    PG*) libpq_env+=(-u "$env_name") ;;
  esac
done < <(compgen -e)

run_psql() {
  env "${libpq_env[@]}" PGCONNECT_TIMEOUT=20 PGOPTIONS='-c default_transaction_read_only=on' \
    psql "$DB_URL" -X -At -c "select current_setting('neon.branch_id', true)"
}

run_pg_dump() {
  env "${libpq_env[@]}" PGCONNECT_TIMEOUT=20 PGOPTIONS='-c default_transaction_read_only=on' \
    "$PG_DUMP" --dbname="$DB_URL" --no-owner --no-privileges
}

# Same connection string for the branch check and the dump. Host is already pinned.
if ! branch=$(run_psql 2>/dev/null); then
  log "failed: database branch check did not complete; nothing dumped"
  exit 1
fi
if [ "$branch" = "$REJECTED_BRANCH" ]; then
  log "failed: database branch is the rejected branch; nothing dumped"
  exit 1
fi
if [ "$branch" != "$ALLOWED_BRANCH" ]; then
  log "failed: database branch check did not match the working branch; nothing dumped"
  exit 1
fi

STAMP="$(date +%Y%m%d-%H%M)"
if [ -n "$LABEL" ]; then
  OUT="$DIR/neon-$STAMP-$LABEL.sql.gz"
  TMP="$DIR/.neon-$STAMP-$LABEL.sql.gz.partial"
  ERR="$DIR/.neon-$STAMP-$LABEL.err"
else
  OUT="$DIR/neon-$STAMP.sql.gz"
  TMP="$DIR/.neon-$STAMP.sql.gz.partial"
  ERR="$DIR/.neon-$STAMP.err"
fi

if [ -e "$OUT" ]; then
  log "failed: local dump already exists: $(basename "$OUT")"
  exit 1
fi

if ! run_pg_dump 2>"$ERR" | gzip -9 > "$TMP"; then
  rm -f "$TMP"
  log "failed: pg_dump error: $(tr '\n' ' ' < "$ERR" | sed -E 's#postgres(ql)?://[^ ]+#postgres://[redacted]#g' | cut -c1-200)"
  rm -f "$ERR"; exit 1
fi
rm -f "$ERR"
if ! gzip -t "$TMP" 2>/dev/null; then
  rm -f "$TMP"; log "failed: gzip integrity check failed"; exit 1
fi
if ! zcat "$TMP" | tail -n 5 | grep -q "PostgreSQL database dump complete"; then
  rm -f "$TMP"; log "failed: dump did not finish (no completion marker)"; exit 1
fi
if [ -e "$OUT" ]; then
  rm -f "$TMP"
  log "failed: local dump already exists: $(basename "$OUT")"
  exit 1
fi
mv "$TMP" "$OUT"
chmod 600 "$OUT"
tables=$(zcat "$OUT" | grep -c '^CREATE TABLE ')
size=$(stat -c %s "$OUT")
sha256=$(sha256sum "$OUT" | awk '{print $1}')

# Unlabelled dumps only. Never delete labelled dumps. Never drop below the newest 16.
pruned=0
mapfile -t unlabelled < <(
  find "$DIR" -maxdepth 1 -type f -regextype posix-extended \
    -regex '.*/neon-[0-9]{8}-[0-9]{4}\.sql\.gz' -printf '%T@ %p\n' 2>/dev/null \
    | sort -nr | awk '{print $2}'
)
count=${#unlabelled[@]}
if [ "$count" -gt "$KEEP_NEWEST" ]; then
  idx=$KEEP_NEWEST
  while [ "$idx" -lt "$count" ]; do
    candidate="${unlabelled[$idx]}"
    if [ -n "$candidate" ] && [ -f "$candidate" ] && find "$candidate" -mtime +30 | grep -q .; then
      rm -f "$candidate"
      pruned=$((pruned + 1))
    fi
    idx=$((idx + 1))
  done
fi
find "$DIR" -maxdepth 1 -type f -name '.neon-*.partial' -mtime +1 -delete 2>/dev/null
kept=$(find "$DIR" -maxdepth 1 -type f -name 'neon-*.sql.gz' | wc -l)
log "ok: $(basename "$OUT") bytes=$size sha256=$sha256 create_tables=$tables pruned=$pruned kept=$kept branch=$branch"

if ! python3 - "$LOCAL_STATE" "$(basename "$OUT")" "$sha256" "$size" "$branch" <<'PY'
import json, os, sys
from datetime import datetime
path, name, sha, size, branch = sys.argv[1:6]
payload = {
    "ok_at": datetime.now().astimezone().isoformat(timespec="seconds"),
    "file": name,
    "sha256": sha,
    "bytes": int(size),
    "branch": branch,
}
tmp = path + ".tmp"
with open(tmp, "w", encoding="utf-8") as f:
    json.dump(payload, f, separators=(",", ":"))
    f.write("\n")
os.chmod(tmp, 0o600)
os.replace(tmp, path)
PY
then
  log "failed: could not record local success state; local dump kept: $(basename "$OUT")"
  exit 1
fi

if [ ! -f "$OFFSITE" ]; then
  log "failed: off-site copy script missing; local dump kept: $(basename "$OUT")"
  exit 1
fi
if ! python3 "$OFFSITE" "$OUT"; then
  log "failed: off-site copy did not complete; local dump kept: $(basename "$OUT")"
  [ -f "$OUT" ] || log "failed: local dump missing after off-site step"
  exit 1
fi

if ! python3 - "$OFFSITE_STATE" "$(basename "$OUT")" <<'PY'
import json, os, sys
path, expected_file = sys.argv[1:3]
if not os.path.isfile(path):
    raise SystemExit(1)
with open(path, encoding="utf-8") as f:
    payload = json.load(f)
drive_id = str(payload.get("drive_id") or "")
sha = str(payload.get("sha256") or "")
size = payload.get("bytes")
dump_name = str(payload.get("file") or "")
if dump_name != expected_file:
    raise SystemExit(1)
if not drive_id or not isinstance(size, int) or size < 1:
    raise SystemExit(1)
if len(sha) != 64 or any(ch not in "0123456789abcdef" for ch in sha):
    raise SystemExit(1)
PY
then
  log "failed: off-site success state is missing Drive id, ciphertext checksum, or current dump name; local dump kept: $(basename "$OUT")"
  exit 1
fi
exit 0
