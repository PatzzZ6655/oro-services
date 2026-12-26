import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import {
  DUAL_PDF_BUNDLE_MAX_BYTES,
  emptyPlumbingReportDraft,
  parsePlumbingReportDraft,
  planDualPdfEmailBundle,
  taxInvoicePdfFilename,
} from "@/lib/platform/reports/plumbing/index";
import { UNDO_SEND_WINDOW_MS } from "@/lib/platform/outbox/index";
import { handlePlumbingReportBundlePost } from "@/lib/platform/reports/plumbing/handle";

const NOW = new Date("2026-12-26T01:00:00.000Z");

function draft(overrides: Record<string, unknown> = {}) {
  return parsePlumbingReportDraft({
    ...emptyPlumbingReportDraft(NOW),
    jobId: "JOB-1001",
    propertySummary: "12 Test Street, Richmond",
    agencyCompanyName: "Barry Plant",
    findingsSummary: "Moisture was found under the kitchen sink.",
    workCompleted: "Replaced the leaking flexi hose.",
    recommendations: "Monitor the cupboard for 48 hours.",
    inspectionDate: "2026-12-26",
    ...overrides,
  }, NOW);
}

function fakePdf(size: number): Uint8Array {
  const bytes = new Uint8Array(size);
  bytes.set(Buffer.from("%PDF-1.4\n"));
  return bytes;
}

test("a formal plumbing report stages two separate PDF attachments with distinct digests", async () => {
  const current = draft({ selectedModules: ["leak_investigation", "recommendations_compliance"] });
  const bundle = await planDualPdfEmailBundle({
    draft: current,
    invoice: { invoiceNumber: "EMP_INV_0160" },
    recipientEmail: "pm@example.com",
    now: NOW,
  });
  assert.equal(bundle.ok, true);
  if (!bundle.ok) return;
  assert.equal(bundle.attachmentCount, 2);
  assert.equal(bundle.attachments.length, 2);
  assert.equal(bundle.attachments[0]?.role, "tax_invoice_pdf");
  assert.equal(bundle.attachments[1]?.role, "plumbing_report_pdf");
  assert.equal(bundle.attachments[0]?.filename, "EMP_INV_0160_Tax_Invoice.pdf");
  assert.equal(bundle.attachments[1]?.filename, "EMP_RPT_DRAFT_Plumbing_Report.pdf");
  assert.notEqual(bundle.attachments[0]?.filename, bundle.attachments[1]?.filename);
  assert.equal(bundle.attachments[0]?.sha256.length, 64);
  assert.equal(bundle.attachments[1]?.sha256.length, 64);
  assert.notEqual(bundle.attachments[0]?.sha256, bundle.attachments[1]?.sha256);
  assert.equal((bundle.attachments[0]?.byteSize ?? 0) > 0, true);
  assert.equal((bundle.attachments[1]?.byteSize ?? 0) > 0, true);
  assert.equal(bundle.mergeLayouts, false);
  assert.equal(bundle.dryRun, true);
  assert.equal(bundle.liveSend, false);
  assert.equal(bundle.writesDatabase, false);
  assert.equal(bundle.plumbingReportOmittedReason, "");
  assert.equal(bundle.undoWindowMs, UNDO_SEND_WINDOW_MS);
  assert.equal(Date.parse(bundle.scheduledSendAt) - NOW.getTime(), UNDO_SEND_WINDOW_MS);
  assert.equal(bundle.undoOpen, true);
  assert.equal(bundle.outbox.status, "queued");
  assert.equal(bundle.outbox.channel, "plumbing_report_bundle");
});

test("Handyman report_mode none attaches only the Tax Invoice PDF", async () => {
  const current = draft({ trade: "handyman", explicitFormalOverride: false });
  assert.equal(current.reportMode, "none");
  const bundle = await planDualPdfEmailBundle({
    draft: current,
    invoice: { invoiceNumber: "EMP_INV_0161" },
    now: NOW,
  });
  assert.equal(bundle.ok, true);
  if (!bundle.ok) return;
  assert.equal(bundle.attachmentCount, 1);
  assert.equal(bundle.attachments.length, 1);
  assert.equal(bundle.attachments[0]?.role, "tax_invoice_pdf");
  assert.equal(bundle.attachments[0]?.filename, taxInvoicePdfFilename("EMP_INV_0161"));
  assert.match(bundle.plumbingReportOmittedReason, /do not require a formal plumbing report/);
  assert.equal(bundle.outbox.payload.reportMode, "none");
});

test("the bundle fails closed for empty, invalid, or oversized attachments", async () => {
  const current = draft({ selectedModules: ["leak_investigation"] });
  const empty = await planDualPdfEmailBundle({
    draft: current,
    invoicePdfBytes: new Uint8Array(),
    now: NOW,
  });
  assert.equal(empty.ok, false);
  if (empty.ok) return;
  assert.equal(empty.error, "empty_attachment");

  const invalid = await planDualPdfEmailBundle({
    draft: current,
    invoicePdfBytes: Buffer.from("not-a-pdf"),
    now: NOW,
  });
  assert.equal(invalid.ok, false);
  if (invalid.ok) return;
  assert.equal(invalid.error, "invalid_attachment");

  const oversized = await planDualPdfEmailBundle({
    draft: current,
    invoicePdfBytes: fakePdf(DUAL_PDF_BUNDLE_MAX_BYTES),
    reportPdfBytes: fakePdf(2048),
    now: NOW,
  });
  assert.equal(oversized.ok, false);
  if (oversized.ok) return;
  assert.equal(oversized.error, "attachment_too_large");
  assert.equal(DUAL_PDF_BUNDLE_MAX_BYTES, 15 * 1024 * 1024);
});

test("bundle staging stays dry-run and never touches Gmail, Neon, or invoice V4 planners", async () => {
  const handled = await handlePlumbingReportBundlePost({
    draft: draft({ selectedModules: ["recommendations_compliance"] }),
    invoice: { invoiceNumber: "EMP INV/0160" },
  }, NOW);
  assert.equal(handled.status, 200);
  assert.equal(handled.body.ok, true);
  assert.equal(handled.body.dryRun, true);
  assert.equal(handled.body.liveSend, false);
  assert.equal(handled.body.writesDatabase, false);
  const attachments = handled.body.attachments as { filename: string }[];
  assert.equal(attachments[0]?.filename, "EMP_INV_0160_Tax_Invoice.pdf");

  const bundleSource = readFileSync(new URL("../src/lib/platform/reports/plumbing/bundle.ts", import.meta.url), "utf8");
  const routeSource = readFileSync(new URL("../src/app/jobs/api/reports/plumbing/bundle/route.ts", import.meta.url), "utf8");
  assert.equal(bundleSource.includes("enqueueEmailOutbox"), false);
  assert.equal(bundleSource.includes("deliverInvoiceEmail"), false);
  assert.equal(bundleSource.includes("sendGmail"), false);
  assert.equal(bundleSource.includes("native-doc-v4"), false);
  assert.equal(routeSource.includes("requireJobsUser"), true);
  assert.match(bundleSource, /planEmailOutboxEnqueue/);
});
