import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { POST } from "@/app/jobs/api/workbench/sync/route";
import { GET } from "@/app/jobs/api/workbench/route";

test("unauthenticated POST /jobs/api/workbench/sync returns 401", async () => {
  const unauth = await POST(new Request("https://oro.example/jobs/api/workbench/sync", { method: "POST" }));
  assert.equal(unauth.status, 401);
  const body = await unauth.json() as { ok?: boolean; message?: string };
  assert.equal(body.ok, false);
  assert.equal(body.message, "Sign in again.");
});

test("sync and workbench routes stay staff-gated, private, and read-only", () => {
  const sync = readFileSync(new URL("../src/app/jobs/api/workbench/sync/route.ts", import.meta.url), "utf8");
  const get = readFileSync(new URL("../src/app/jobs/api/workbench/route.ts", import.meta.url), "utf8");
  const ui = readFileSync(new URL("../src/components/jobs/workbench-screen.tsx", import.meta.url), "utf8");
  const gmail = readFileSync(new URL("../src/lib/platform/workbench/connectors/gmail-adapter.ts", import.meta.url), "utf8");
  const calendar = readFileSync(new URL("../src/lib/platform/workbench/connectors/calendar-adapter.ts", import.meta.url), "utf8");
  assert.match(sync, /requireJobsUser/);
  assert.equal(sync.indexOf("requireJobsUser") < sync.indexOf("runWorkbenchSync"), true);
  assert.match(sync, /no-store, private/);
  assert.equal(sync.includes("sendGmail"), false);
  assert.match(get, /readPlatformWorkbench|workbenchBootstrap/);
  assert.match(ui, /Refresh Sync \(Read-Only\)/);
  assert.match(ui, /Gmail/);
  assert.match(ui, /Calendar/);
  assert.match(ui, /Platform/);
  assert.match(gmail, /EXAMINE INBOX/);
  assert.match(gmail, /BODY\.PEEK/);
  assert.equal(gmail.includes("SELECT INBOX"), false);
  assert.equal(/\b(insert|patch|delete)\b/i.test(calendar) && calendar.includes("method: \"POST\"") && calendar.includes("events"), false);
  assert.match(calendar, /method: "GET"/);
});

test("unauthenticated GET /jobs/api/workbench still returns 401", async () => {
  const unauth = await GET(new Request("https://oro.example/jobs/api/workbench"));
  assert.equal(unauth.status, 401);
});
