import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync, existsSync, readdirSync } from "node:fs";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawn, spawnSync } from "node:child_process";
import test from "node:test";
import { gzipSync } from "node:zlib";

const offsite = new URL("../openclaw/jobs/neon_backup_offsite.py", import.meta.url);
const dumpScript = new URL("../openclaw/jobs/neon_backup.sh", import.meta.url);
const WORKING_BRANCH = "br-soft-paper-a7pdzxfd";
const FOLDER_ID = "folderTestId01";
const REQUIRED_FINGERPRINT = "C405023B427E2F70A74FDD5EEB6F74479BF577C9";
const ALLOWED_HOST_SHA256 = "67a0ae5c68d8f0a38870fa9a173c2201b09b877f48f1b1708dd11a6b518de03d";
const FAKE_HOST = "ep-backup-test.example.neon.invalid";
const FAKE_URL = `postgres://user:secret@${FAKE_HOST}/neondb`;

type DriveState = {
  uploads: { name: string; body: Buffer; parents: string[] }[];
  failUpload: boolean;
  tamperDownload: boolean;
  wrongSize: boolean;
  existingNames?: string[];
};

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

function extractMultipartFile(body: Buffer, contentType: string): { name: string; parents: string[]; file: Buffer } {
  const match = /boundary=([^;]+)/i.exec(contentType);
  assert.ok(match, "multipart boundary");
  const boundary = Buffer.from(`--${match[1]}`);
  const parts: Buffer[] = [];
  let start = body.indexOf(boundary) + boundary.length;
  while (start < body.length) {
    if (body[start] === 45 && body[start + 1] === 45) break;
    if (body[start] === 13 && body[start + 1] === 10) start += 2;
    const next = body.indexOf(boundary, start);
    const part = body.subarray(start, next === -1 ? body.length : next - 2);
    parts.push(part);
    if (next === -1) break;
    start = next + boundary.length;
  }
  const metaPart = parts[0]?.toString("utf8") ?? "";
  const metaJson = metaPart.slice(metaPart.indexOf("{"));
  const meta = JSON.parse(metaJson) as { name: string; parents: string[] };
  const filePart = parts[1] ?? Buffer.alloc(0);
  const split = filePart.indexOf("\r\n\r\n");
  const file = split === -1 ? filePart : filePart.subarray(split + 4);
  return { name: meta.name, parents: meta.parents, file };
}

async function withDriveMock(state: DriveState, fn: (base: string) => Promise<void>) {
  const files = new Map<string, { name: string; parents: string[]; body: Buffer }>();
  const server = createServer(async (req: IncomingMessage, res: ServerResponse) => {
    const url = new URL(req.url ?? "/", "http://127.0.0.1");
    if (req.method === "POST" && url.pathname === "/token") {
      await readBody(req);
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify({ access_token: "test-token", scope: "drive.file" }));
      return;
    }
    if (req.method === "POST" && url.pathname === "/upload") {
      if (state.failUpload) {
        res.statusCode = 500;
        res.end("no");
        return;
      }
      const body = await readBody(req);
      const parsed = extractMultipartFile(body, String(req.headers["content-type"] ?? ""));
      const id = `file${state.uploads.length + 1}`;
      state.uploads.push({ name: parsed.name, body: parsed.file, parents: parsed.parents });
      files.set(id, { name: parsed.name, parents: parsed.parents, body: parsed.file });
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify({
        id,
        name: parsed.name,
        parents: parsed.parents,
        size: String(parsed.file.length),
        md5Checksum: createHash("md5").update(parsed.file).digest("hex"),
      }));
      return;
    }
    if (req.method === "GET" && url.pathname === "/files") {
      const taken = (state.existingNames ?? []).map((name, index) => ({ id: `existing${index + 1}`, name }));
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify({ files: taken }));
      return;
    }
    const fileMatch = /^\/files\/([^/]+)$/.exec(url.pathname);
    if (req.method === "GET" && fileMatch) {
      const stored = files.get(fileMatch[1]);
      if (!stored) {
        res.statusCode = 404;
        res.end("missing");
        return;
      }
      if (url.searchParams.get("alt") === "media") {
        const payload = state.tamperDownload ? Buffer.concat([stored.body, Buffer.from("x")]) : stored.body;
        res.end(payload);
        return;
      }
      const size = state.wrongSize ? stored.body.length + 1 : stored.body.length;
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify({
        id: fileMatch[1],
        name: stored.name,
        parents: stored.parents,
        size: String(size),
        md5Checksum: createHash("md5").update(stored.body).digest("hex"),
      }));
      return;
    }
    res.statusCode = 404;
    res.end("no");
  });
  const port = await listen(server);
  try {
    await fn(`http://127.0.0.1:${port}`);
  } finally {
    await new Promise<void>((resolve, reject) => server.close((err) => (err ? reject(err) : resolve())));
  }
}

function makeHome(): string {
  const home = mkdtempSync(join(tmpdir(), "neon-offsite-"));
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

function generatePublicKey(home: string): { pubPath: string; fingerprint: string; ownerHome: string } {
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
  assert.match(exported.stdout, /BEGIN PGP PUBLIC KEY BLOCK/);
  assert.doesNotMatch(exported.stdout, /PRIVATE KEY/);
  const pubPath = join(home, ".openclaw/secrets/neon_backup_gpg_public.asc");
  writeFileSync(pubPath, exported.stdout);
  chmodSync(pubPath, 0o600);
  const listed = spawnSync("gpg", ["--batch", "--homedir", ownerHome, "--list-keys", "--with-colons"], { encoding: "utf8" });
  const fpr = listed.stdout.split("\n").find((line) => line.startsWith("fpr:"))?.split(":")[9] ?? "";
  assert.match(fpr, /^[A-F0-9]{40}$/);
  writeFileSync(join(home, ".openclaw/secrets/neon_backup_drive_folder_id"), `${FOLDER_ID}\n`);
  writeFileSync(join(home, ".openclaw/secrets/neon_backup_gpg_recipient"), `${fpr}\n`);
  return { pubPath, fingerprint: fpr, ownerHome };
}

function writeDump(home: string, name = "neon-20261222-0315.sql.gz"): string {
  const dump = Buffer.from("--\n-- PostgreSQL database dump\nCREATE TABLE example (id int);\n-- PostgreSQL database dump complete\n");
  const path = join(home, ".openclaw/backups/neon", name);
  writeFileSync(path, gzipSync(dump));
  chmodSync(path, 0o600);
  return path;
}

function sha256Hex(value: string | Buffer): string {
  return createHash("sha256").update(value).digest("hex");
}

function patchOffsiteScript(home: string, fingerprint: string): string {
  const dest = join(home, ".openclaw/jobs/neon_backup_offsite.py");
  const source = readFileSync(offsite, "utf8");
  assert.match(source, new RegExp(REQUIRED_FINGERPRINT));
  writeFileSync(dest, source.replaceAll(REQUIRED_FINGERPRINT, fingerprint.toUpperCase()));
  chmodSync(dest, 0o755);
  return dest;
}

function patchDumpScript(home: string, host = FAKE_HOST): string {
  const dest = join(home, "neon_backup.sh");
  const source = readFileSync(dumpScript, "utf8");
  assert.match(source, new RegExp(ALLOWED_HOST_SHA256));
  writeFileSync(dest, source.replaceAll(ALLOWED_HOST_SHA256, sha256Hex(host)));
  chmodSync(dest, 0o755);
  return dest;
}

function runOffsite(home: string, dumpPath: string, base: string, extraEnv: Record<string, string> = {}, scriptPath = offsite.pathname) {
  return new Promise<{ status: number | null; stderr: string }>((resolve, reject) => {
    const child = spawn("python3", [scriptPath, dumpPath], {
      env: {
        ...process.env,
        HOME: home,
        NEON_BACKUP_OAUTH_TOKEN_URL: `${base}/token`,
        NEON_BACKUP_DRIVE_UPLOAD_URL: `${base}/upload`,
        NEON_BACKUP_DRIVE_API_URL: `${base}/files`,
        ...extraEnv,
      },
    });
    let stderr = "";
    child.stderr.on("data", (chunk) => {
      stderr += String(chunk);
    });
    child.on("error", reject);
    child.on("close", (status) => resolve({ status, stderr }));
  });
}

function telegramCalls(home: string): string {
  try {
    return readFileSync(join(home, "telegram-calls"), "utf8");
  } catch {
    return "";
  }
}

test("encrypts with the public key and uploads only ciphertext after checksum verify", async () => {
  const home = makeHome();
  const { ownerHome, fingerprint } = generatePublicKey(home);
  const scriptPath = patchOffsiteScript(home, fingerprint);
  const dumpPath = writeDump(home);
  const before = readFileSync(dumpPath);
  const state: DriveState = { uploads: [], failUpload: false, tamperDownload: false, wrongSize: false };
  await withDriveMock(state, async (base) => {
    const result = await runOffsite(home, dumpPath, base, {}, scriptPath);
    assert.equal(result.status, 0, result.stderr + readFileSync(join(home, ".openclaw/state/neon-backup.log"), "utf8"));
  });
  assert.equal(state.uploads.length, 1);
  assert.equal(state.uploads[0].name, "neon-20261222-0315.sql.gz.gpg");
  assert.deepEqual(state.uploads[0].parents, [FOLDER_ID]);
  assert.notEqual(state.uploads[0].body.subarray(0, 2).toString("hex"), "1f8b");
  const decrypted = spawnSync("gpg", ["--batch", "--homedir", ownerHome, "--decrypt"], {
    input: state.uploads[0].body,
  });
  assert.equal(decrypted.status, 0, decrypted.stderr.toString());
  assert.deepEqual(decrypted.stdout, before);
  assert.deepEqual(readFileSync(dumpPath), before);
  assert.equal(existsSync(join(home, ".openclaw/backups/neon/offsite/neon-20261222-0315.sql.gz.gpg")), false);
  const log = readFileSync(join(home, ".openclaw/state/neon-backup.log"), "utf8");
  assert.match(log, /offsite ok:/);
  assert.match(log, /sha256=[a-f0-9]{64}/);
  assert.doesNotMatch(log, /refresh-token|client-secret|folderTestId01/);
  assert.equal(telegramCalls(home), "");
  const offsiteState = JSON.parse(readFileSync(join(home, ".openclaw/state/neon-backup-offsite-success.json"), "utf8")) as {
    drive_id: string;
    sha256: string;
    bytes: number;
  };
  assert.equal(offsiteState.drive_id, "file1");
  assert.equal(offsiteState.sha256, createHash("sha256").update(state.uploads[0].body).digest("hex"));
  assert.equal(offsiteState.bytes, state.uploads[0].body.length);
});

test("missing folder or public key fails closed and keeps the local dump", async () => {
  const home = makeHome();
  generatePublicKey(home);
  const dumpPath = writeDump(home);
  const before = readFileSync(dumpPath);
  const state: DriveState = { uploads: [], failUpload: false, tamperDownload: false, wrongSize: false };
  await withDriveMock(state, async (base) => {
    writeFileSync(join(home, ".openclaw/secrets/neon_backup_drive_folder_id"), "");
    const missingFolder = await runOffsite(home, dumpPath, base);
    writeFileSync(join(home, ".openclaw/secrets/neon_backup_drive_folder_id"), `${FOLDER_ID}\n`);
    const missingKey = await runOffsite(home, dumpPath, base, {
      NEON_BACKUP_GPG_PUBLIC_KEY_FILE: join(home, "missing.asc"),
    });
    assert.equal(missingFolder.status, 1);
    assert.equal(missingKey.status, 1);
  });
  assert.equal(state.uploads.length, 0);
  assert.deepEqual(readFileSync(dumpPath), before);
  const log = readFileSync(join(home, ".openclaw/state/neon-backup.log"), "utf8");
  assert.match(log, /Drive folder config is missing/);
  assert.match(log, /gpg public key config is missing/);
  assert.match(telegramCalls(home), /Local dump was kept/);
});

test("a private key file is refused and nothing is uploaded", async () => {
  const home = makeHome();
  const { ownerHome } = generatePublicKey(home);
  const dumpPath = writeDump(home);
  const secret = spawnSync("gpg", [
    "--batch", "--homedir", ownerHome, "--armor", "--export-secret-keys", "Neon Backup Test",
  ], { encoding: "utf8" });
  assert.equal(secret.status, 0, secret.stderr);
  const privPath = join(home, "private.asc");
  writeFileSync(privPath, secret.stdout);
  const state: DriveState = { uploads: [], failUpload: false, tamperDownload: false, wrongSize: false };
  await withDriveMock(state, async (base) => {
    const result = await runOffsite(home, dumpPath, base, { NEON_BACKUP_GPG_PUBLIC_KEY_FILE: privPath });
    assert.equal(result.status, 1);
  });
  assert.equal(state.uploads.length, 0);
  assert.equal(existsSync(dumpPath), true);
  assert.match(readFileSync(join(home, ".openclaw/state/neon-backup.log"), "utf8"), /private key/);
});

test("upload or checksum failure keeps the local dump and exits non-zero", async () => {
  const home = makeHome();
  const { fingerprint } = generatePublicKey(home);
  const scriptPath = patchOffsiteScript(home, fingerprint);
  const dumpPath = writeDump(home);
  const before = readFileSync(dumpPath);
  const failState: DriveState = { uploads: [], failUpload: true, tamperDownload: false, wrongSize: false };
  await withDriveMock(failState, async (base) => {
    const result = await runOffsite(home, dumpPath, base, {}, scriptPath);
    assert.equal(result.status, 1);
  });
  const sizeState: DriveState = { uploads: [], failUpload: false, tamperDownload: false, wrongSize: true };
  await withDriveMock(sizeState, async (base) => {
    const result = await runOffsite(home, dumpPath, base, {}, scriptPath);
    assert.equal(result.status, 1);
  });
  const hashState: DriveState = { uploads: [], failUpload: false, tamperDownload: true, wrongSize: false };
  await withDriveMock(hashState, async (base) => {
    const result = await runOffsite(home, dumpPath, base, {}, scriptPath);
    assert.equal(result.status, 1);
  });
  assert.deepEqual(readFileSync(dumpPath), before);
  const log = readFileSync(join(home, ".openclaw/state/neon-backup.log"), "utf8");
  assert.match(log, /Drive upload failed/);
  assert.match(log, /uploaded size does not match/);
  assert.match(log, /downloaded checksum does not match|downloaded size does not match/);
  assert.match(telegramCalls(home), /Neon off-site backup failed/);
});

test("neon_backup.sh keeps the local dump when the off-site copy fails", () => {
  const home = makeHome();
  const bin = join(home, "bin");
  mkdirSync(bin, { recursive: true });
  writeFileSync(join(home, ".openclaw/secrets/platform_database_url"), `${FAKE_URL}\n`);
  writeFileSync(join(home, ".openclaw/secrets/neon_expected_branch_id"), `${WORKING_BRANCH}\n`);
  writeFileSync(join(bin, "psql"), `#!/bin/bash
echo "${WORKING_BRANCH}"
`);
  writeFileSync(join(bin, "pg_dump"), `#!/bin/bash
printf '%s\\n' '--' '-- PostgreSQL database dump' 'CREATE TABLE example (id int);' '-- PostgreSQL database dump complete'
`);
  writeFileSync(join(home, ".openclaw/jobs/neon_backup_offsite.py"), `#!/usr/bin/env python3
import sys
sys.exit(1)
`);
  chmodSync(join(bin, "psql"), 0o755);
  chmodSync(join(bin, "pg_dump"), 0o755);
  chmodSync(join(home, ".openclaw/jobs/neon_backup_offsite.py"), 0o755);
  const scriptPath = patchDumpScript(home);
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    HOME: home,
    PATH: `${bin}:${process.env.PATH ?? ""}`,
    NEON_BACKUP_PG_DUMP: join(bin, "pg_dump"),
    NEON_EXPECTED_BRANCH_ID: WORKING_BRANCH,
  };
  for (const key of Object.keys(env)) {
    if (key.startsWith("PG")) delete env[key];
  }
  const result = spawnSync("bash", [scriptPath], {
    env,
    encoding: "utf8",
  });
  assert.equal(result.status, 1, result.stderr);
  const dumps = readdirSync(join(home, ".openclaw/backups/neon")).filter((name) => name.endsWith(".sql.gz"));
  assert.equal(dumps.length, 1);
  const log = readFileSync(join(home, ".openclaw/state/neon-backup.log"), "utf8");
  assert.match(log, /^.* ok: neon-/m);
  assert.match(log, /sha256=[a-f0-9]{64}/);
  assert.match(log, /local dump kept/);
  assert.equal(existsSync(join(home, ".openclaw/state/neon-backup-local-success.json")), true);
  assert.equal(existsSync(join(home, ".openclaw/state/neon-backup-offsite-success.json")), false);
});

test("neon_backup.sh reads the expected branch id from config", () => {
  const home = makeHome();
  const bin = join(home, "bin");
  mkdirSync(bin, { recursive: true });
  writeFileSync(join(home, ".openclaw/secrets/platform_database_url"), `${FAKE_URL}\n`);
  writeFileSync(join(home, ".openclaw/secrets/neon_expected_branch_id"), "br-other-branch\n");
  writeFileSync(join(bin, "psql"), `#!/bin/bash
echo "${WORKING_BRANCH}"
`);
  writeFileSync(join(bin, "pg_dump"), `#!/bin/bash
echo dumped
`);
  chmodSync(join(bin, "psql"), 0o755);
  chmodSync(join(bin, "pg_dump"), 0o755);
  const scriptPath = patchDumpScript(home);
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    HOME: home,
    PATH: `${bin}:${process.env.PATH ?? ""}`,
    NEON_BACKUP_PG_DUMP: join(bin, "pg_dump"),
  };
  for (const key of Object.keys(env)) {
    if (key.startsWith("PG")) delete env[key];
  }
  const result = spawnSync("bash", [scriptPath], {
    env,
    encoding: "utf8",
  });
  assert.equal(result.status, 1);
  const dumps = existsSync(join(home, ".openclaw/backups/neon"))
    ? readdirSync(join(home, ".openclaw/backups/neon")).filter((name) => name.endsWith(".sql.gz"))
    : [];
  assert.equal(dumps.length, 0);
  assert.match(readFileSync(join(home, ".openclaw/state/neon-backup.log"), "utf8"), /does not match the pinned allow list/);
});
