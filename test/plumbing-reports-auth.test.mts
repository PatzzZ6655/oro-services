import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { requireJobsUser } from "@/lib/jobs-app/guard";
import { GET, POST } from "@/app/jobs/api/reports/plumbing/route";
import { POST as polishPost } from "@/app/jobs/api/reports/plumbing/polish/route";

test("the plumbing report API refuses a missing staff session", async () => {
  const denied = await requireJobsUser(new Request("https://oro.example/jobs/api/reports/plumbing", { method: "POST" }));
  assert.equal(denied?.status, 401);
  const body = await denied?.json() as { ok?: boolean; message?: string };
  assert.equal(body.ok, false);
  assert.equal(body.message, "Sign in again.");
});

test("report and polish routes fail closed before any draft work", async () => {
  const report = readFileSync(new URL("../src/app/jobs/api/reports/plumbing/route.ts", import.meta.url), "utf8");
  const polish = readFileSync(new URL("../src/app/jobs/api/reports/plumbing/polish/route.ts", import.meta.url), "utf8");
  const page = readFileSync(new URL("../src/app/jobs/reports/plumbing/page.tsx", import.meta.url), "utf8");
  const nav = readFileSync(new URL("../src/components/jobs/desk-nav.tsx", import.meta.url), "utf8");
  assert.match(report, /requireJobsUser/);
  assert.match(polish, /requireJobsUser/);
  assert.equal(report.indexOf("requireJobsUser") < report.indexOf("handlePlumbingReportPost"), true);
  assert.equal(polish.indexOf("requireJobsUser") < polish.indexOf("handlePlumbingPolishPost"), true);
  assert.equal(report.includes("deliverInvoiceEmail"), false);
  assert.equal(polish.includes("sendGmail"), false);
  assert.equal(report.includes("native-doc-v4"), false);
  assert.match(page, /Authed/);
  assert.match(nav, /\/jobs\/reports\/plumbing/);

  const unauthGet = await GET(new Request("https://oro.example/jobs/api/reports/plumbing"));
  assert.equal(unauthGet.status, 401);
  const unauthPost = await POST(new Request("https://oro.example/jobs/api/reports/plumbing", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ draft: {} }),
  }));
  assert.equal(unauthPost.status, 401);
  const unauthPolish = await polishPost(new Request("https://oro.example/jobs/api/reports/plumbing/polish", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ instruction: "shorten", findingsSummary: "x" }),
  }));
  assert.equal(unauthPolish.status, 401);
});

test("a cross-origin plumbing report request is rejected", async () => {
  const denied = await POST(new Request("https://oro.example/jobs/api/reports/plumbing", {
    method: "POST",
    headers: { origin: "https://evil.example", "content-type": "application/json" },
    body: JSON.stringify({ draft: {} }),
  }));
  assert.equal(denied.status, 403);
});
