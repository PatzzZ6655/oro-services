import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import { createServer } from "node:http";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { POST as stagePost } from "@/app/internal/api/platform/stage2cd/route";
import { SESSION_COOKIE, signSession } from "@/lib/auth/session";
import { setGmailRouteTestHooks } from "@/lib/platform/gmail-production/route-test-hooks";
import { runScopedSessionFixtureIdentity } from "@/lib/platform/invoices/synthetic-isolation";
import { openIsolatedPg } from "./isolated-pg";
import { applyA8MockOutboxFixture } from "./a8-pg-fixture";
import { computeMigrationChecksum } from "@/lib/platform/migrations/ledger";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const RUN_ID = "origin-plan-run";

function migrationSql(name: string): string {
  return readFileSync(new URL(`../db/migrations/${name}`, import.meta.url), "utf8");
}

function resolveImport(fromFile: string, spec: string): string | null {
  if (spec.startsWith("node:") || spec === "crypto" || spec === "pg" || spec === "server-only") return spec;
  let resolved = "";
  if (spec.startsWith("@/")) resolved = join(root, "src", spec.slice(2));
  else if (spec.startsWith(".")) resolved = join(dirname(fromFile), spec);
  else return null;
  const candidates = [resolved, `${resolved}.ts`, `${resolved}.tsx`, `${resolved}.mts`, join(resolved, "index.ts")];
  return candidates.find((candidate) => {
    try { readFileSync(candidate); return true; } catch { return false; }
  }) ?? null;
}

function walk(entry: string, seen = new Set<string>()): string[] {
  if (seen.has(entry)) return [];
  seen.add(entry);
  const source = readFileSync(entry, "utf8");
  const files = [entry];
  const specs = [
    ...source.matchAll(/from\s+["']([^"']+)["']/g),
    ...source.matchAll(/import\(\s*["']([^"']+)["']\s*\)/g),
  ].map((match) => match[1]!);
  for (const spec of specs) {
    const found = resolveImport(entry, spec);
    if (!found) continue;
    if (found.startsWith("node:") || found === "crypto" || found === "pg" || found === "server-only") files.push(found);
    else files.push(...walk(found, seen));
  }
  return files;
}

function assertBrowserSafe(entry: string) {
  const files = walk(entry);
  assert.equal(files.some((file) => file.startsWith("node:") || file === "crypto" || file === "pg" || file === "server-only"), false, files.join("\n"));
  assert.equal(files.some((file) => file.endsWith("emporo-only.ts") || file.endsWith("synthetic-isolation.ts")), false, files.join("\n"));
}

async function openPg() {
  const db = await openIsolatedPg();
  await applyA8MockOutboxFixture(db);
  await db.query(migrationSql("068_phase9b2_stage1_production_gmail.sql"));
  await db.query(migrationSql("069_phase9b2_stage2cd_session_recovery.sql"));
  await db.query(migrationSql("070_phase9b2_stage2cd_production_admission.sql"));
  await db.query(
    `INSERT INTO platform.schema_migrations (migration_id, checksum, applied_by, notes)
     VALUES ($1, $2, 'isolated-test', '069'), ($3, $4, 'isolated-test', '070')
     ON CONFLICT (migration_id) DO NOTHING`,
    [
      "069_phase9b2_stage2cd_session_recovery.sql",
      computeMigrationChecksum(readFileSync(new URL("../db/migrations/069_phase9b2_stage2cd_session_recovery.sql", import.meta.url))),
      "070_phase9b2_stage2cd_production_admission.sql",
      computeMigrationChecksum(readFileSync(new URL("../db/migrations/070_phase9b2_stage2cd_production_admission.sql", import.meta.url))),
    ],
  );
  return db;
}

async function seedPlanSession(db: Awaited<ReturnType<typeof openPg>>) {
  const pin = runScopedSessionFixtureIdentity(RUN_ID, "emporo");
  const inserted = await db.query<{ session_id: string }>(
    `INSERT INTO platform.invoice_gmail_controlled_session (session_id, run_id, org_id, status, approval_sha256, created_by)
     VALUES (gen_random_uuid(), $1, 'oro', 'seeded', $2, 'pat.z@orosvc.com')
     RETURNING session_id::text AS session_id`,
    [RUN_ID, "ab".repeat(32)],
  );
  const sessionId = inserted[0]!.session_id;
  await db.query(
    `INSERT INTO platform.invoice_gmail_session_fixture (
       session_id, invoice_number, business, job_id, notion_id, tax_pdf_sha256, companion_pdf_sha256
     ) VALUES ($1::uuid, $2, 'emporo', $3, $4, $5, $5)`,
    [sessionId, pin.invoiceNumber, pin.jobId, pin.notionId, "cd".repeat(32)],
  );
  return { sessionId, pin };
}

function stageRequest(url: string, cookie: string | null, origin: string | null, sessionId: string): Request {
  const headers: Record<string, string> = { "content-type": "application/json" };
  if (cookie) headers.cookie = `${SESSION_COOKIE}=${cookie}`;
  if (origin) headers.origin = origin;
  return new Request(url, {
    method: "POST",
    headers,
    body: JSON.stringify({ mode: "session_plan", sessionId }),
  });
}

test("browser import graphs have no server or node modules", () => {
  assertBrowserSafe(join(root, "src/lib/platform/gmail-production/deterministic-runner.ts"));
  assertBrowserSafe(join(root, "src/components/internal/stage2cd-owner-flow.tsx"));
});

test("session_plan accepts a matching origin on a seeded session and rejects foreign or missing auth", async () => {
  const db = await openPg();
  process.env.STAGE2CD_ROUTE_TEST_HOOKS = "1";
  process.env.PLATFORM_DATABASE_URL = db.url;
  process.env.INTERNAL_SESSION_SECRET = "stage2cd-route-test-secret";
  process.env.INTERNAL_ALLOWED_EMAILS = "pat.z@orosvc.com";
  process.env.GOOGLE_CLIENT_ID = "stage2cd-route-test-client";
  process.env.GOOGLE_CLIENT_SECRET = "stage2cd-route-test-google";
  setGmailRouteTestHooks({ query: db.query });
  try {
    const { sessionId, pin } = await seedPlanSession(db);
    const cookie = await signSession("pat.z@orosvc.com", "Pat");
    const url = "http://localhost/internal/api/platform/stage2cd";
    const missing = await stagePost(stageRequest(url, cookie, null, sessionId));
    assert.equal(missing.status, 403);
    assert.equal((await missing.json() as { reason?: string }).reason, "origin_required");

    const foreign = await stagePost(stageRequest(url, cookie, "https://evil.example", sessionId));
    assert.equal(foreign.status, 403);

    const anonymous = await stagePost(stageRequest(url, null, "http://localhost", sessionId));
    assert.equal(anonymous.status, 401);

    const accepted = await stagePost(stageRequest(url, cookie, "http://localhost", sessionId));
    const body = await accepted.json() as { ok?: boolean; brands?: Array<{ business: string; jobId: string; invoiceNumber: string }> };
    assert.equal(accepted.status, 200, JSON.stringify(body));
    assert.equal(body.ok, true);
    assert.equal(body.brands?.length, 1);
    assert.equal(body.brands?.[0]?.business, "emporo");
    assert.equal(body.brands?.[0]?.jobId, pin.jobId);
    assert.equal(body.brands?.[0]?.invoiceNumber, pin.invoiceNumber);
  } finally {
    setGmailRouteTestHooks(null);
    await db.close();
  }
});

test("CLI session_plan call sends the local server origin to the real route", async () => {
  const db = await openPg();
  process.env.STAGE2CD_ROUTE_TEST_HOOKS = "1";
  process.env.PLATFORM_DATABASE_URL = db.url;
  process.env.INTERNAL_SESSION_SECRET = "stage2cd-route-test-secret";
  process.env.INTERNAL_ALLOWED_EMAILS = "pat.z@orosvc.com";
  process.env.GOOGLE_CLIENT_ID = "stage2cd-route-test-client";
  process.env.GOOGLE_CLIENT_SECRET = "stage2cd-route-test-google";
  setGmailRouteTestHooks({ query: db.query });
  const { sessionId } = await seedPlanSession(db);
  const cookie = await signSession("pat.z@orosvc.com", "Pat");
  let seenOrigin = "";
  let routeStatus = 0;
  const server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (chunk) => chunks.push(chunk as Buffer));
    req.on("end", () => {
      void (async () => {
        const raw = Buffer.concat(chunks).toString("utf8");
        const body = raw ? JSON.parse(raw) as { mode?: string } : {};
        if (body.mode === "session_plan") {
          seenOrigin = String(req.headers.origin ?? "");
          const address = server.address();
          const port = typeof address === "object" && address ? address.port : 0;
          const forwarded = await stagePost(new Request(`http://127.0.0.1:${port}/internal/api/platform/stage2cd`, {
            method: "POST",
            headers: {
              "content-type": "application/json",
              cookie: String(req.headers.cookie ?? ""),
              ...(req.headers.origin ? { origin: String(req.headers.origin) } : {}),
            },
            body: raw,
          }));
          routeStatus = forwarded.status;
          res.writeHead(forwarded.status, { "content-type": "application/json" });
          res.end(await forwarded.text());
          return;
        }
        res.writeHead(409, { "content-type": "application/json" });
        res.end(JSON.stringify({ ok: false, reason: "stopped_after_session_plan" }));
      })();
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  const port = typeof address === "object" && address ? address.port : 0;
  const child = spawn(process.execPath, [
    "--disable-warning=MODULE_TYPELESS_PACKAGE_JSON",
    "--experimental-strip-types",
    "--import",
    "./test/register.mjs",
    "scripts/stage2cd-deterministic-runner.mts",
    "--run",
    "--authorize-stage2cd-deterministic-runner",
    "--session-id",
    sessionId,
    "--run-id",
    RUN_ID,
    "--brands",
    "emporo",
  ], {
    env: {
      ...process.env,
      STAGE2CD_BASE_URL: `http://127.0.0.1:${port}`,
      STAGE2CD_OWNER_SESSION_COOKIE: cookie,
      STAGE2CD_DEPLOYMENT_ID: "dpl_test_ready",
    },
  });
  const status = await new Promise<number>((resolve) => child.on("exit", (code) => resolve(code ?? 1)));
  await new Promise<void>((resolve) => server.close(() => resolve()));
  setGmailRouteTestHooks(null);
  await db.close();
  assert.equal(seenOrigin, `http://127.0.0.1:${port}`);
  assert.equal(routeStatus, 200);
  assert.notEqual(status, 0);
});
