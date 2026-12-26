import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { requireJobsUser } from "@/lib/jobs-app/guard";
import { GET } from "@/app/jobs/api/workbench/route";

test("the workbench API refuses a missing staff session", async () => {
  const denied = await requireJobsUser(new Request("https://oro.example/jobs/api/workbench"));
  assert.equal(denied?.status, 401);
  const body = await denied?.json() as { ok?: boolean; message?: string };
  assert.equal(body.ok, false);
  assert.equal(body.message, "Sign in again.");
});

test("unauthenticated GET /jobs/api/workbench returns 401", async () => {
  const unauth = await GET(new Request("https://oro.example/jobs/api/workbench"));
  assert.equal(unauth.status, 401);
  const body = await unauth.json() as { ok?: boolean; message?: string };
  assert.equal(body.ok, false);
  assert.equal(body.message, "Sign in again.");
});

test("workbench routes fail closed and stay dry-run", () => {
  const route = readFileSync(new URL("../src/app/jobs/api/workbench/route.ts", import.meta.url), "utf8");
  const page = readFileSync(new URL("../src/app/jobs/workbench/page.tsx", import.meta.url), "utf8");
  const nav = readFileSync(new URL("../src/components/jobs/desk-nav.tsx", import.meta.url), "utf8");
  const ui = readFileSync(new URL("../src/components/jobs/workbench-screen.tsx", import.meta.url), "utf8");
  assert.match(route, /requireJobsUser/);
  assert.equal(route.indexOf("requireJobsUser") < route.indexOf("workbenchBootstrap"), true);
  assert.match(route, /no-store, private/);
  assert.equal(route.includes("sendGmail"), false);
  assert.equal(route.includes("deliverInvoiceEmail"), false);
  assert.equal(route.includes("native-doc-v4"), false);
  assert.match(page, /Authed/);
  assert.match(nav, /\/jobs\/workbench/);
  assert.match(ui, /Tracker/);
  assert.match(ui, /To review/);
  assert.match(ui, /Activity/);
  assert.match(ui, /Dry-run preview/);
  assert.match(ui, /Booking Unverified|bookingBadgeLabel/);
  assert.match(ui, /Refresh Sync \(Read-Only\)/);
});

test("a cross-origin workbench request is rejected", async () => {
  const denied = await GET(new Request("https://oro.example/jobs/api/workbench", {
    headers: { origin: "https://evil.example" },
  }));
  assert.equal(denied.status, 403);
});
