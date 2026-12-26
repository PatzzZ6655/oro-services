import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { POST } from "@/app/jobs/api/workbench/intelligence/route";

test("unauthenticated POST /jobs/api/workbench/intelligence returns 401", async () => {
  const unauth = await POST(new Request("https://oro.example/jobs/api/workbench/intelligence", { method: "POST" }));
  assert.equal(unauth.status, 401);
  const body = await unauth.json() as { ok?: boolean; message?: string };
  assert.equal(body.ok, false);
  assert.equal(body.message, "Sign in again.");
  assert.equal(unauth.headers.get("cache-control"), "private, no-store");
});

test("intelligence route stays staff-gated, private, and draft-only", () => {
  const route = readFileSync(new URL("../src/app/jobs/api/workbench/intelligence/route.ts", import.meta.url), "utf8");
  const ui = readFileSync(new URL("../src/components/jobs/workbench-screen.tsx", import.meta.url), "utf8");
  const summarizer = readFileSync(new URL("../src/lib/platform/workbench/intelligence/summarizer.ts", import.meta.url), "utf8");
  assert.match(route, /requireJobsUser/);
  assert.equal(route.indexOf("requireJobsUser") < route.indexOf("runWorkbenchIntelligence"), true);
  assert.match(route, /no-store, private/);
  assert.equal(route.includes("sendGmail"), false);
  assert.equal(route.includes("deliverInvoiceEmail"), false);
  assert.match(ui, /confirmationNeededLabel/);
  assert.match(ui, /needsConfirmation/);
  assert.match(ui, /Suggested next step/);
  assert.match(ui, /Ready for preview approval|preconditionLabel/);
  assert.match(ui, /idempotencyKey/);
  assert.match(summarizer, /GEMINI_API_KEY/);
  assert.match(summarizer, /rules_only/);
});

test("a cross-origin intelligence request is rejected", async () => {
  const denied = await POST(new Request("https://oro.example/jobs/api/workbench/intelligence", {
    method: "POST",
    headers: { origin: "https://evil.example" },
  }));
  assert.equal(denied.status, 403);
});
