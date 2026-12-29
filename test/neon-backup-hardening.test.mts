import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawn, spawnSync } from "node:child_process";
import test from "node:test";
import { gzipSync } from "node:zlib";

const offsite = new URL("../openclaw/jobs/neon_backup_offsite.py", import.meta.url);
const dumpScript = new URL("../openclaw/jobs/neon_backup.sh", import.meta.url);
const WORKING_BRANCH = "br-soft-paper-a7pdzxfd";
const OLD_BRANCH = "br-dry-field-a79cq56f";
const REQUIRED_FINGERPRINT = "C405023B427E2F70A74FDD5EEB6F74479BF577C9";
const ALLOWED_HOST_SHA256 = "67a0ae5c68d8f0a38870fa9a173c2201b09b877f48f1b1708dd11a6b518de03d";
const FAKE_HOST = "ep-backup-test.example.neon.invalid";
const FAKE_URL = `postgres://user:secret@${FAKE_HOST}/neondb`;
const FOLDER_ID = "folderTestId01";

function sha256Hex(value: string | Buffer): string {
  return createHash("sha256").update(value).digest("hex");
}

function listen(server: ReturnType<typeof createServer>): Promise<number> {
  return new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => {
      const addr = server.address();
      resolve(typeof addr === "object" && addr ? addr.port : 0);
    });
  });
}

function readBody(req: IncomingMessage): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    req.on("data", (chunk) => chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)));
    req.on("end", () => resolve(Buffer.concat(chunks)));
    req.on("error", reject);
  });
}

function makeHome(): string {
  const home = mkdtempSync(join(tmpdir(), "neon-harden-"));
  mkdirSync(join(home, ".openclaw/secrets"), { recursive: true });
  mkdirSync(join(home, ".openclaw/state"), { recursive: true });
  mkdirSync(join(home, ".openclaw/jobs"), { recursive: true });
  mkdirSync(join(home, ".openclaw/backups/neon"), { recursive: true });
  writeFileSync(join(home, ".openclaw/secrets/oro_client_id"), "client-id\n");
  writeFileSync(join(home, ".openclaw/secrets/oro_client_secret"), "client-secret\n");
  writeFileSync(join(home, ".openclaw/secrets/oro-drive-refresh-token-new.txt"), "refresh-token\n");
  writeFileSync(join(home, ".openclaw/jobs/telegram_dual_write.py"), `#!/usr/bin/env python3
import os, sys
open(os.path.join(os.environ["HOME"], "telegram-calls"), "a", encoding="utf-8").write(sys.stdin.read() + "\\n")
`);
  chmodSync(join(home, ".openclaw/jobs/telegram_dual_write.py"), 0o755);
  return home;
}

function installDumpMocks(home: string, branch = WORKING_BRANCH, dumpSleepSec = 0) {
  const bin = join(home, "bin");
  mkdirSync(bin, { recursive: true });
  writeFileSync(join(bin, "psql"), `#!/bin/bash
echo invoked >> "$HOME/psql-invoked"
echo "${branch}"
`);
  writeFileSync(join(bin, "pg_dump"), `#!/bin/bash
${dumpSleepSec > 0 ? `exec sleep ${dumpSleepSec}` : `printf '%s\\n' '--' '-- PostgreSQL database dump' 'CREATE TABLE example (id int);' '-- PostgreSQL database dump complete'`}
`);
  writeFileSync(join(home, ".openclaw/jobs/neon_backup_offsite.py"), `#!/usr/bin/env python3
import json, os, sys
from datetime import datetime
state = os.path.join(os.environ["HOME"], ".openclaw/state/neon-backup-offsite-success.json")
os.makedirs(os.path.dirname(state), exist_ok=True)
payload = {
    "ok_at": datetime.now().astimezone().isoformat(timespec="seconds"),
    "file": os.path.basename(sys.argv[1]),
    "drive_id": "driveTestId01",
    "sha256": "b" * 64,
    "bytes": 34,
}
with open(state, "w", encoding="utf-8") as f:
    json.dump(payload, f)
    f.write("\\n")
sys.exit(0)
`);
  chmodSync(join(bin, "psql"), 0o755);
  chmodSync(join(bin, "pg_dump"), 0o755);
  chmodSync(join(home, ".openclaw/jobs/neon_backup_offsite.py"), 0o755);
  return bin;
}

function patchDumpScript(home: string, host = FAKE_HOST, timeoutSec?: number): string {
  const dest = join(home, "neon_backup.sh");
  let source = readFileSync(dumpScript, "utf8").replaceAll(ALLOWED_HOST_SHA256, sha256Hex(host));
  if (timeoutSec !== undefined) {
    source = source.replace("DEFAULT_TIMEOUT_SEC=1200", `DEFAULT_TIMEOUT_SEC=${timeoutSec}`);
  }
  writeFileSync(dest, source);
  chmodSync(dest, 0o755);
  return dest;
}

function cleanEnv(home: string, bin: string, extraEnv: Record<string, string> = {}): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env, HOME: home, PATH: `${bin}:${process.env.PATH ?? ""}`, NEON_BACKUP_PG_DUMP: join(bin, "pg_dump"), ...extraEnv };
  for (const key of Object.keys(env)) {
    if (key.startsWith("PG") && extraEnv[key] === undefined) delete env[key];
  }
  return env;
}

function runDump(home: string, bin: string, script: string, extraEnv: Record<string, string> = {}, args: string[] = []) {
  return spawnSync("bash", [script, ...args], {
    env: cleanEnv(home, bin, extraEnv),
    encoding: "utf8",
  });
}

function psqlInvoked(home: string): boolean {
  return existsSync(join(home, "psql-invoked"));
}

function dumpLog(home: string): string {
  try {
    return readFileSync(join(home, ".openclaw/state/neon-backup.log"), "utf8");
  } catch {
    return "";
  }
}

function generatePublicKey(home: string): { fingerprint: string; ownerHome: string } {
  const ownerHome = mkdtempSync(join(tmpdir(), "neon-gpg-owner-"));
  chmodSync(ownerHome, 0o700);
  const gen = spawnSync("gpg", [
    "--batch", "--homedir", ownerHome, "--passphrase", "",
    "--quick-generate-key", "Neon Backup Test", "rsa2048", "encrypt", "never",
  ], { encoding: "utf8" });
  assert.equal(gen.status, 0, gen.stderr);
  const exported = spawnSync("gpg", [
    "--batch", "--homedir", ownerHome, "--armor", "--export", "Neon Backup Test",
  ], { encoding: "utf8" });
  assert.equal(exported.status, 0, exported.stderr);
  const pubPath = join(home, ".openclaw/secrets/neon_backup_gpg_public.asc");
  writeFileSync(pubPath, exported.stdout);
  chmodSync(pubPath, 0o600);
  const listed = spawnSync("gpg", ["--batch", "--homedir", ownerHome, "--list-keys", "--with-colons"], { encoding: "utf8" });
  const fingerprint = listed.stdout.split("\n").find((line) => line.startsWith("fpr:"))?.split(":")[9] ?? "";
  assert.match(fingerprint, /^[A-F0-9]{40}$/);
  writeFileSync(join(home, ".openclaw/secrets/neon_backup_drive_folder_id"), `${FOLDER_ID}\n`);
  writeFileSync(join(home, ".openclaw/secrets/neon_backup_gpg_recipient"), `${fingerprint}\n`);
  return { fingerprint, ownerHome };
}

function writeDump(home: string, name: string): string {
  const dump = Buffer.from("--\n-- PostgreSQL database dump\nCREATE TABLE example (id int);\n-- PostgreSQL database dump complete\n");
  const path = join(home, ".openclaw/backups/neon", name);
  writeFileSync(path, gzipSync(dump));
  chmodSync(path, 0o600);
  return path;
}

function runOffsite(home: string, dumpPath: string, extraEnv: Record<string, string> = {}, scriptPath = offsite.pathname) {
  return spawnSync("python3", [scriptPath, dumpPath], {
    env: { ...process.env, HOME: home, ...extraEnv },
    encoding: "utf8",
  });
}

test("repo pins the endpoint hash and does not store the hostname or a connection string", () => {
  const dump = readFileSync(dumpScript, "utf8");
  const docs = readFileSync(new URL("../openclaw/jobs/NEON-BACKUP.md", import.meta.url), "utf8");
  const cron = readFileSync(new URL("../openclaw/crontab.example", import.meta.url), "utf8");
  assert.match(dump, new RegExp(ALLOWED_HOST_SHA256));
  assert.match(dump, /br-soft-paper-a7pdzxfd/);
  assert.match(dump, /br-dry-field-a79cq56f/);
  assert.doesNotMatch(dump, /[a-z0-9-]+\.ap-southeast-2\.aws\.neon\.tech/);
  assert.doesNotMatch(docs, /[a-z0-9-]+\.ap-southeast-2\.aws\.neon\.tech/);
  assert.doesNotMatch(dump, /postgres(ql)?:\/\/[^[\s]+@/);
  assert.doesNotMatch(docs, /postgres(ql)?:\/\/[^[\s]+@/);
  assert.match(cron, /15 \*\/3 \* \* \*/);
  assert.match(cron, /CRON_TZ=Australia\/Melbourne/);
  const py = readFileSync(offsite, "utf8");
  assert.match(py, new RegExp(REQUIRED_FINGERPRINT));
  assert.doesNotMatch(py, /fp\.endswith|endswith\(want\)/);
});

test("wrong endpoint, pooler host, and old branch are rejected before dump", () => {
  const cases = [
    { url: "postgres://user:secret@ep-wrong.example.neon.invalid/neondb", log: /not the allowed direct endpoint|strict pre-connect validation/ },
    { url: `postgres://user:secret@${FAKE_HOST.replace(".example", "-pooler.example")}/neondb`, log: /pooler endpoint|strict pre-connect validation/ },
    { url: `postgres://user:secret@${FAKE_HOST}/neondb?options=${OLD_BRANCH}`, log: /rejected branch|strict pre-connect validation/ },
  ];
  for (const item of cases) {
    const home = makeHome();
    const bin = installDumpMocks(home);
    writeFileSync(join(home, ".openclaw/secrets/platform_database_url"), `${item.url}\n`);
    const result = runDump(home, bin, dumpScript.pathname);
    assert.equal(result.status, 1, item.url);
    const dumps = readdirSync(join(home, ".openclaw/backups/neon")).filter((name) => name.endsWith(".sql.gz"));
    assert.equal(dumps.length, 0);
    assert.match(dumpLog(home), item.log);
    assert.doesNotMatch(dumpLog(home), /user:secret/);
  }
});

test("old branch id from the database is hard-rejected", () => {
  const home = makeHome();
  const bin = installDumpMocks(home, OLD_BRANCH);
  writeFileSync(join(home, ".openclaw/secrets/platform_database_url"), `${FAKE_URL}\n`);
  const result = runDump(home, bin, patchDumpScript(home));
  assert.equal(result.status, 1);
  assert.equal(readdirSync(join(home, ".openclaw/backups/neon")).filter((name) => name.endsWith(".sql.gz")).length, 0);
  assert.match(dumpLog(home), /rejected branch/);
});

test("tampered expected branch or host hash cannot widen the allow list", () => {
  const home = makeHome();
  const bin = installDumpMocks(home);
  writeFileSync(join(home, ".openclaw/secrets/platform_database_url"), `${FAKE_URL}\n`);
  const script = patchDumpScript(home);
  const branchTamper = runDump(home, bin, script, { NEON_EXPECTED_BRANCH_ID: OLD_BRANCH });
  assert.equal(branchTamper.status, 1);
  const hostTamper = runDump(home, bin, script, { NEON_EXPECTED_HOST_SHA256: "0".repeat(64) });
  assert.equal(hostTamper.status, 1);
  writeFileSync(join(home, ".openclaw/secrets/neon_expected_branch_id"), `${WORKING_BRANCH}\n`);
  const widened = runDump(home, bin, dumpScript.pathname, { NEON_EXPECTED_HOST_SHA256: sha256Hex(FAKE_HOST) });
  assert.equal(widened.status, 1);
  assert.equal(readdirSync(join(home, ".openclaw/backups/neon")).filter((name) => name.endsWith(".sql.gz")).length, 0);
  assert.match(dumpLog(home), /does not match the pinned allow list|not the allowed direct endpoint/);
});

test("short fingerprint and mismatched primary key are refused", () => {
  const home = makeHome();
  const { fingerprint } = generatePublicKey(home);
  const dumpPath = writeDump(home, "neon-20261222-0315.sql.gz");
  const patched = join(home, ".openclaw/jobs/neon_backup_offsite.py");
  writeFileSync(patched, readFileSync(offsite, "utf8").replaceAll(REQUIRED_FINGERPRINT, fingerprint));
  writeFileSync(join(home, ".openclaw/secrets/neon_backup_gpg_recipient"), `${fingerprint.slice(-16)}\n`);
  const short = runOffsite(home, dumpPath, {}, patched);
  assert.equal(short.status, 1);
  writeFileSync(join(home, ".openclaw/secrets/neon_backup_gpg_recipient"), `${REQUIRED_FINGERPRINT}\n`);
  const mismatch = runOffsite(home, dumpPath);
  assert.equal(mismatch.status, 1);
  assert.match(dumpLog(home), /fingerprint is invalid/);
  assert.match(dumpLog(home), /does not match the required/);
  assert.equal(existsSync(dumpPath), true);
});

test("busy lock exits non-zero and is logged", async () => {
  const home = makeHome();
  const bin = installDumpMocks(home);
  writeFileSync(join(home, ".openclaw/secrets/platform_database_url"), `${FAKE_URL}\n`);
  const lock = join(home, ".openclaw/state/neon-backup-dump.lock");
  writeFileSync(lock, "");
  const holder = spawn("flock", ["-x", lock, "sleep", "8"], { stdio: "ignore" });
  await new Promise((resolve) => setTimeout(resolve, 200));
  try {
    const result = runDump(home, bin, patchDumpScript(home));
    assert.equal(result.status, 1);
    assert.match(dumpLog(home), /previous backup still running/);
    assert.equal(readdirSync(join(home, ".openclaw/backups/neon")).filter((name) => name.endsWith(".sql.gz")).length, 0);
  } finally {
    holder.kill("SIGTERM");
  }
});

test("overall timeout exits non-zero", () => {
  const home = makeHome();
  const bin = installDumpMocks(home, WORKING_BRANCH, 8);
  writeFileSync(join(home, ".openclaw/secrets/platform_database_url"), `${FAKE_URL}\n`);
  const result = runDump(home, bin, patchDumpScript(home, FAKE_HOST, 2));
  assert.equal(result.status, 1);
  assert.match(dumpLog(home), /timed out after 2s/);
});

test("external env vars cannot skip or extend the overall timeout", () => {
  const home = makeHome();
  const bin = installDumpMocks(home, WORKING_BRANCH, 8);
  writeFileSync(join(home, ".openclaw/secrets/platform_database_url"), `${FAKE_URL}\n`);
  const started = Date.now();
  const result = runDump(home, bin, patchDumpScript(home, FAKE_HOST, 2), {
    NEON_BACKUP_UNDER_TIMEOUT: "1",
    NEON_BACKUP_TIMEOUT_SEC: "99999",
  });
  assert.equal(result.status, 1);
  assert.match(dumpLog(home), /timed out after 2s/);
  assert.equal(Date.now() - started < 7000, true);
  assert.equal(readdirSync(join(home, ".openclaw/backups/neon")).filter((name) => name.endsWith(".sql.gz")).length, 0);
});

test("connection override query params and PG env vars are rejected before psql", () => {
  const cases: { url?: string; env?: Record<string, string> }[] = [
    { url: `${FAKE_URL}?host=evil.example` },
    { url: `${FAKE_URL}?hostaddr=1.2.3.4` },
    { url: `postgres://user:secret@${FAKE_HOST},evil.example/neondb` },
    { url: `${FAKE_URL}?application_name=backup` },
    { url: `${FAKE_URL}?service=neon` },
    { url: `${FAKE_URL}?options=endpoint%3Dfoo` },
    { env: { PGHOST: "evil.example" } },
    { env: { PGHOSTADDR: "1.2.3.4" } },
    { env: { PGSERVICE: "neon" } },
  ];
  for (const item of cases) {
    const home = makeHome();
    const bin = installDumpMocks(home);
    writeFileSync(join(home, ".openclaw/secrets/platform_database_url"), `${item.url ?? FAKE_URL}\n`);
    const result = runDump(home, bin, patchDumpScript(home), item.env ?? {});
    assert.equal(result.status, 1, JSON.stringify(item));
    assert.equal(psqlInvoked(home), false, JSON.stringify(item));
    assert.equal(readdirSync(join(home, ".openclaw/backups/neon")).filter((name) => name.endsWith(".sql.gz")).length, 0);
    assert.match(dumpLog(home), /strict pre-connect validation|libpq environment variable is set/);
  }
});

test("multi-@ comma URI and wrong database name are rejected before psql", () => {
  const cases = [
    `postgresql://user:dummy@other.example,unused@${FAKE_HOST}/neondb?sslmode=require`,
    `postgres://user:secret@${FAKE_HOST}/otherdb`,
  ];
  for (const url of cases) {
    const home = makeHome();
    const bin = installDumpMocks(home);
    writeFileSync(join(home, ".openclaw/secrets/platform_database_url"), `${url}\n`);
    const result = runDump(home, bin, patchDumpScript(home));
    assert.equal(result.status, 1, url);
    assert.equal(psqlInvoked(home), false, url);
    assert.equal(readdirSync(join(home, ".openclaw/backups/neon")).filter((name) => name.endsWith(".sql.gz")).length, 0);
    assert.match(dumpLog(home), /strict pre-connect validation/);
  }
});

test("percent-encoded @ in the password is accepted", () => {
  const home = makeHome();
  const bin = installDumpMocks(home);
  writeFileSync(join(home, ".openclaw/secrets/platform_database_url"), `postgres://user:p%40ss@${FAKE_HOST}/neondb\n`);
  const result = runDump(home, bin, patchDumpScript(home));
  assert.equal(result.status, 0, dumpLog(home) + result.stderr);
  assert.equal(psqlInvoked(home), true);
});

test("stale off-site success filename is not treated as this run's success", () => {
  const home = makeHome();
  const bin = installDumpMocks(home);
  writeFileSync(join(home, ".openclaw/secrets/platform_database_url"), `${FAKE_URL}\n`);
  writeFileSync(join(home, ".openclaw/jobs/neon_backup_offsite.py"), `#!/usr/bin/env python3
import json, os, sys
state = os.path.join(os.environ["HOME"], ".openclaw/state/neon-backup-offsite-success.json")
os.makedirs(os.path.dirname(state), exist_ok=True)
payload = {
    "ok_at": "2026-01-01T00:00:00+11:00",
    "file": "neon-20260101-0315.sql.gz",
    "drive_id": "driveTestId01",
    "sha256": "b" * 64,
    "bytes": 34,
}
with open(state, "w", encoding="utf-8") as f:
    json.dump(payload, f)
    f.write("\\n")
sys.exit(0)
`);
  chmodSync(join(home, ".openclaw/jobs/neon_backup_offsite.py"), 0o755);
  const result = runDump(home, bin, patchDumpScript(home));
  assert.equal(result.status, 1);
  assert.match(dumpLog(home), /current dump name/);
  const offsiteState = JSON.parse(readFileSync(join(home, ".openclaw/state/neon-backup-offsite-success.json"), "utf8")) as { file: string };
  assert.equal(offsiteState.file, "neon-20260101-0315.sql.gz");
});

test("same-name local dump is not overwritten", () => {
  const home = makeHome();
  const bin = installDumpMocks(home);
  writeFileSync(join(home, ".openclaw/secrets/platform_database_url"), `${FAKE_URL}\n`);
  const stamp = "20261230-0116";
  writeFileSync(join(bin, "date"), `#!/bin/bash
if [ "$1" = "-Is" ]; then echo "2026-12-30T01:16:00+11:00"; exit 0; fi
if [ "$1" = "+%Y%m%d-%H%M" ]; then echo "${stamp}"; exit 0; fi
exec /bin/date "$@"
`);
  chmodSync(join(bin, "date"), 0o755);
  const existing = writeDump(home, `neon-${stamp}.sql.gz`);
  const before = readFileSync(existing);
  const result = runDump(home, bin, patchDumpScript(home));
  assert.equal(result.status, 1);
  assert.deepEqual(readFileSync(existing), before);
  assert.match(dumpLog(home), /already exists/);
});

test("labelled dumps are accepted, excluded from cleanup, and fail if off-site fails", () => {
  const home = makeHome();
  const bin = installDumpMocks(home);
  writeFileSync(join(home, ".openclaw/secrets/platform_database_url"), `${FAKE_URL}\n`);
  const labelledOld = writeDump(home, "neon-20200101-0315-pre-001.sql.gz");
  const old = new Date("2020-01-01T00:00:00Z");
  utimesSync(labelledOld, old, old);
  const script = patchDumpScript(home);
  const ok = runDump(home, bin, script, {}, ["--label", "pre-002"]);
  assert.equal(ok.status, 0, dumpLog(home) + ok.stderr);
  const names = readdirSync(join(home, ".openclaw/backups/neon"));
  assert.equal(names.some((name) => name.endsWith("-pre-002.sql.gz")), true);
  assert.equal(existsSync(labelledOld), true);

  writeFileSync(join(home, ".openclaw/jobs/neon_backup_offsite.py"), `#!/usr/bin/env python3
import sys
sys.exit(1)
`);
  chmodSync(join(home, ".openclaw/jobs/neon_backup_offsite.py"), 0o755);
  const failed = runDump(home, bin, script, {}, ["--label", "post-002"]);
  assert.equal(failed.status, 1);
  assert.equal(readdirSync(join(home, ".openclaw/backups/neon")).some((name) => name.endsWith("-post-002.sql.gz")), true);
});

test("off-site failure keeps local success state separate from off-site state", () => {
  const home = makeHome();
  const bin = installDumpMocks(home);
  writeFileSync(join(home, ".openclaw/secrets/platform_database_url"), `${FAKE_URL}\n`);
  const previous = {
    ok_at: "2026-01-01T00:00:00+11:00",
    file: "neon-20260101-0315.sql.gz",
    sha256: "a".repeat(64),
    bytes: 12,
  };
  writeFileSync(join(home, ".openclaw/state/neon-backup-offsite-success.json"), `${JSON.stringify(previous)}\n`);
  writeFileSync(join(home, ".openclaw/jobs/neon_backup_offsite.py"), `#!/usr/bin/env python3
import sys
sys.exit(1)
`);
  chmodSync(join(home, ".openclaw/jobs/neon_backup_offsite.py"), 0o755);
  const result = runDump(home, bin, patchDumpScript(home));
  assert.equal(result.status, 1);
  const local = JSON.parse(readFileSync(join(home, ".openclaw/state/neon-backup-local-success.json"), "utf8")) as { sha256: string };
  assert.match(local.sha256, /^[a-f0-9]{64}$/);
  const offsiteState = JSON.parse(readFileSync(join(home, ".openclaw/state/neon-backup-offsite-success.json"), "utf8")) as { ok_at: string };
  assert.equal(offsiteState.ok_at, previous.ok_at);
});

test("retention never drops below the newest 16 unlabelled dumps", () => {
  const home = makeHome();
  const bin = installDumpMocks(home);
  writeFileSync(join(home, ".openclaw/secrets/platform_database_url"), `${FAKE_URL}\n`);
  const old = new Date("2020-01-01T00:00:00Z");
  for (let i = 0; i < 20; i += 1) {
    const day = String(i + 1).padStart(2, "0");
    const path = writeDump(home, `neon-202001${day}-0315.sql.gz`);
    utimesSync(path, old, old);
  }
  const result = runDump(home, bin, patchDumpScript(home));
  assert.equal(result.status, 0, dumpLog(home) + result.stderr);
  const kept = readdirSync(join(home, ".openclaw/backups/neon")).filter((name) => /^neon-\d{8}-\d{4}\.sql\.gz$/.test(name));
  assert.equal(kept.length, 16);
});

test("labelled filename is accepted by the off-site uploader and remote same-name is refused", async () => {
  const home = makeHome();
  const { fingerprint } = generatePublicKey(home);
  const source = readFileSync(offsite, "utf8").replaceAll(REQUIRED_FINGERPRINT, fingerprint);
  const scriptPath = join(home, ".openclaw/jobs/neon_backup_offsite.py");
  writeFileSync(scriptPath, source);
  const dumpPath = writeDump(home, "neon-20261222-0315-pre-007.sql.gz");
  const uploads: string[] = [];
  const server = createServer(async (req: IncomingMessage, res: ServerResponse) => {
    const url = new URL(req.url ?? "/", "http://127.0.0.1");
    if (req.method === "POST" && url.pathname === "/token") {
      await readBody(req);
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify({ access_token: "test-token" }));
      return;
    }
    if (req.method === "GET" && url.pathname === "/files") {
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify({ files: [{ id: "existing", name: "neon-20261222-0315-pre-007.sql.gz.gpg" }] }));
      return;
    }
    if (req.method === "POST" && url.pathname === "/upload") {
      uploads.push("uploaded");
      res.statusCode = 500;
      res.end("no");
      return;
    }
    res.statusCode = 404;
    res.end("no");
  });
  const port = await listen(server);
  try {
    const result = await new Promise<{ status: number | null }>((resolve, reject) => {
      const child = spawn("python3", [scriptPath, dumpPath], {
        env: {
          ...process.env,
          HOME: home,
          NEON_BACKUP_OAUTH_TOKEN_URL: `http://127.0.0.1:${port}/token`,
          NEON_BACKUP_DRIVE_UPLOAD_URL: `http://127.0.0.1:${port}/upload`,
          NEON_BACKUP_DRIVE_API_URL: `http://127.0.0.1:${port}/files`,
        },
      });
      child.on("error", reject);
      child.on("close", (status) => resolve({ status }));
    });
    assert.equal(result.status, 1);
  } finally {
    await new Promise<void>((resolve, reject) => server.close((err) => (err ? reject(err) : resolve())));
  }
  assert.equal(uploads.length, 0);
  assert.match(dumpLog(home), /same name already exists/);
  assert.equal(existsSync(dumpPath), true);
});
