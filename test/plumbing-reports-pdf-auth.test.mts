import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { POST as pdfPost } from "@/app/jobs/api/reports/plumbing/pdf/route";
import { POST as bundlePost } from "@/app/jobs/api/reports/plumbing/bundle/route";

test("unauthenticated plumbing report PDF and bundle requests return 401", async () => {
  const pdf = await pdfPost(new Request("https://oro.example/jobs/api/reports/plumbing/pdf", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ draft: {} }),
  }));
  assert.equal(pdf.status, 401);
  const pdfBody = await pdf.json() as { ok?: boolean; message?: string };
  assert.equal(pdfBody.ok, false);
  assert.equal(pdfBody.message, "Sign in again.");

  const bundle = await bundlePost(new Request("https://oro.example/jobs/api/reports/plumbing/bundle", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ draft: {} }),
  }));
  assert.equal(bundle.status, 401);
  const bundleBody = await bundle.json() as { ok?: boolean; message?: string };
  assert.equal(bundleBody.ok, false);
  assert.equal(bundleBody.message, "Sign in again.");
});

test("PDF and bundle routes fail closed before any render or staging work", async () => {
  const pdf = readFileSync(new URL("../src/app/jobs/api/reports/plumbing/pdf/route.ts", import.meta.url), "utf8");
  const bundle = readFileSync(new URL("../src/app/jobs/api/reports/plumbing/bundle/route.ts", import.meta.url), "utf8");
  const ui = readFileSync(new URL("../src/components/jobs/plumbing-report-builder.tsx", import.meta.url), "utf8");
  assert.match(pdf, /requireJobsUser/);
  assert.match(bundle, /requireJobsUser/);
  assert.equal(pdf.indexOf("requireJobsUser") < pdf.indexOf("handlePlumbingReportPdfPost"), true);
  assert.equal(bundle.indexOf("requireJobsUser") < bundle.indexOf("handlePlumbingReportBundlePost"), true);
  assert.match(pdf, /application\/pdf/);
  assert.match(pdf, /Cache-Control|cache-control/);
  assert.match(pdf, /no-store, private/);
  assert.equal(pdf.includes("deliverInvoiceEmail"), false);
  assert.equal(bundle.includes("sendGmail"), false);
  assert.equal(pdf.includes("native-doc-v4"), false);
  assert.match(ui, /Download Report PDF/);
  assert.match(ui, /Preview Dual-PDF Email Bundle \(Dry-Run\)/);
});

test("a cross-origin plumbing PDF request is rejected", async () => {
  const denied = await pdfPost(new Request("https://oro.example/jobs/api/reports/plumbing/pdf", {
    method: "POST",
    headers: { origin: "https://evil.example", "content-type": "application/json" },
    body: JSON.stringify({ draft: {} }),
  }));
  assert.equal(denied.status, 403);
});
