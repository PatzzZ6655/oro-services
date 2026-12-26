import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { GET, POST } from "@/app/jobs/api/sweep/execute/route";
import { resetSweepExecutionState } from "@/lib/platform/sweep/executor";
import { resetSweepSnapshot, runSweepScan } from "@/lib/platform/sweep/handle";
import { JOBS_COOKIE, signJobsSession } from "@/lib/jobs-app/session";

test("unauthenticated POST /jobs/api/sweep/execute returns 401", async () => {
  const unauth = await POST(new Request("https://oro.example/jobs/api/sweep/execute", { method: "POST" }));
  assert.equal(unauth.status, 401);
  const body = await unauth.json() as { ok?: boolean; message?: string };
  assert.equal(body.ok, false);
  assert.equal(body.message, "Sign in again.");
  assert.equal(unauth.headers.get("cache-control"), "no-store, private");
});

test("unauthenticated GET /jobs/api/sweep/execute returns 401", async () => {
  const unauth = await GET(new Request("https://oro.example/jobs/api/sweep/execute"));
  assert.equal(unauth.status, 401);
  const body = await unauth.json() as { ok?: boolean; message?: string };
  assert.equal(body.ok, false);
  assert.equal(body.message, "Sign in again.");
});

test("sweep execute route stays staff-gated, private, and dry-run", () => {
  const route = readFileSync(new URL("../src/app/jobs/api/sweep/execute/route.ts", import.meta.url), "utf8");
  const ui = readFileSync(new URL("../src/components/jobs/sweep-screen.tsx", import.meta.url), "utf8");
  const migration = readFileSync(new URL("../db/migrations/062_document_sweep_executions.sql", import.meta.url), "utf8");
  const executor = readFileSync(new URL("../src/lib/platform/sweep/executor.ts", import.meta.url), "utf8");
  assert.match(route, /requireJobsUser/);
  assert.equal(route.indexOf("requireJobsUser") < route.indexOf("runSweepExecute"), true);
  assert.match(route, /sweepExecuteLedgerSnapshot/);
  assert.match(route, /no-store, private/);
  assert.match(ui, /Preview Copy → Verify → Register \(Dry-Run\)/);
  assert.match(ui, /Confirm sensitive document routing/);
  assert.match(ui, /Execution Audit Ledger/);
  assert.match(ui, /SHA-256 verified/);
  assert.match(ui, /mode: \{row.mode\}/);
  assert.match(migration, /CREATE TABLE IF NOT EXISTS platform.document_sweep_executions/);
  assert.match(migration, /idempotency_key text NOT NULL/);
  assert.equal(/\bDROP TABLE\b/i.test(migration), false);
  assert.equal(migration.includes("This pull request does not apply it to Neon"), true);
  assert.match(executor, /dry_run/);
  assert.equal(executor.includes("SWEEP_LIVE_EXECUTION"), true);
});

test("authenticated dry-run execute registers a non-sensitive sample item", async () => {
  process.env.JOBS_SESSION_SECRET = "test-session-secret-value";
  process.env.JOBS_ALLOWED_EMAILS = "pat.z@orosvc.com";
  resetSweepSnapshot();
  resetSweepExecutionState();
  const snapshot = await runSweepScan({});
  const item = snapshot.items.find((row) => row.filename === "Emoro-ASIC-company-registration.pdf");
  assert.ok(item);
  const cookie = `${JOBS_COOKIE}=${encodeURIComponent(await signJobsSession("pat.z@orosvc.com"))}`;
  const response = await POST(new Request("https://oro.example/jobs/api/sweep/execute", {
    method: "POST",
    headers: { cookie, "content-type": "application/json" },
    body: JSON.stringify({ sourceKey: item.sourceKey, mode: "dry_run" }),
  }));
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("cache-control"), "no-store, private");
  const body = await response.json() as {
    ok?: boolean;
    dryRun?: boolean;
    writesExternal?: boolean;
    execution?: { status?: string; verifiedMatch?: boolean; mode?: string };
  };
  assert.equal(body.ok, true);
  assert.equal(body.dryRun, true);
  assert.equal(body.writesExternal, false);
  assert.equal(body.execution?.status, "registered");
  assert.equal(body.execution?.verifiedMatch, true);
  assert.equal(body.execution?.mode, "dry_run");
});
