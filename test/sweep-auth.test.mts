import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { GET } from "@/app/jobs/api/sweep/route";
import { POST } from "@/app/jobs/api/sweep/scan/route";
import { POST as executePost } from "@/app/jobs/api/sweep/execute/route";

test("unauthenticated GET /jobs/api/sweep returns 401", async () => {
  const unauth = await GET(new Request("https://oro.example/jobs/api/sweep"));
  assert.equal(unauth.status, 401);
  const body = await unauth.json() as { ok?: boolean; message?: string };
  assert.equal(body.ok, false);
  assert.equal(body.message, "Sign in again.");
});

test("unauthenticated POST /jobs/api/sweep/scan returns 401", async () => {
  const unauth = await POST(new Request("https://oro.example/jobs/api/sweep/scan", { method: "POST" }));
  assert.equal(unauth.status, 401);
  const body = await unauth.json() as { ok?: boolean; message?: string };
  assert.equal(body.ok, false);
  assert.equal(body.message, "Sign in again.");
});

test("unauthenticated POST /jobs/api/sweep/execute returns 401", async () => {
  const unauth = await executePost(new Request("https://oro.example/jobs/api/sweep/execute", { method: "POST" }));
  assert.equal(unauth.status, 401);
  const body = await unauth.json() as { ok?: boolean; message?: string };
  assert.equal(body.ok, false);
  assert.equal(body.message, "Sign in again.");
});

test("sweep routes fail closed, stay private, and never write files", () => {
  const get = readFileSync(new URL("../src/app/jobs/api/sweep/route.ts", import.meta.url), "utf8");
  const scan = readFileSync(new URL("../src/app/jobs/api/sweep/scan/route.ts", import.meta.url), "utf8");
  const page = readFileSync(new URL("../src/app/jobs/sweep/page.tsx", import.meta.url), "utf8");
  const nav = readFileSync(new URL("../src/components/jobs/desk-nav.tsx", import.meta.url), "utf8");
  const ui = readFileSync(new URL("../src/components/jobs/sweep-screen.tsx", import.meta.url), "utf8");
  const adapters = readFileSync(new URL("../src/lib/platform/sweep/adapters.ts", import.meta.url), "utf8");
  const migration = readFileSync(new URL("../db/migrations/061_document_sweep_register.sql", import.meta.url), "utf8");
  assert.match(get, /requireJobsUser/);
  assert.equal(get.indexOf("requireJobsUser") < get.indexOf("sweepBootstrap"), true);
  assert.match(get, /no-store, private/);
  assert.match(scan, /requireJobsUser/);
  assert.equal(scan.indexOf("requireJobsUser") < scan.indexOf("runSweepScan"), true);
  assert.match(scan, /no-store, private/);
  assert.match(page, /Authed/);
  assert.match(nav, /\/jobs\/sweep/);
  assert.match(ui, /Read-Only Sweep \(Suggestions Only — Zero Moves \/ Uploads\)/);
  assert.match(ui, /Box Personal/);
  assert.match(ui, /Dropbox Emoro/);
  assert.match(ui, /Dropbox Emporo/);
  assert.match(ui, /OneDrive Study/);
  assert.match(ui, /Platform Job/);
  assert.match(ui, /Manual Review/);
  assert.match(ui, /Sensitive · Manual Confirm Required/);
  assert.match(ui, /Candidate New Version/);
  assert.match(ui, /Exact Duplicate/);
  assert.match(ui, /Preview Copy → Verify → Register \(Dry-Run\)/);
  assert.match(ui, /Confirm sensitive document routing/);
  assert.match(ui, /Execution Audit Ledger/);
  assert.match(adapters, /EXAMINE INBOX/);
  assert.match(adapters, /BODY\.PEEK/);
  assert.equal(adapters.includes("SELECT INBOX"), false);
  assert.equal(adapters.includes("method: \"POST\"") && adapters.includes("upload/drive"), false);
  assert.match(adapters, /method: "GET"/);
  assert.match(migration, /CREATE TABLE IF NOT EXISTS platform.document_sweep_items/);
  assert.equal(/\bDROP TABLE\b/i.test(migration), false);
  assert.equal(migration.includes("This pull request does not apply it to Neon"), true);
});

test("a cross-origin sweep request is rejected", async () => {
  const denied = await GET(new Request("https://oro.example/jobs/api/sweep", {
    headers: { origin: "https://evil.example" },
  }));
  assert.equal(denied.status, 403);
});
