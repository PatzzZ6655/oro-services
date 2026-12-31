import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { amountFromDocumentText, quotedAmountExFromDocument } from "@/lib/jobs-app/doc-amount";
import { deskPanelWork, readableJobHeading } from "@/lib/jobs-app/desk-list";
import { contactsPreviewText } from "@/lib/job-action-hints";
import { amountShown, invoiceMoneySummary } from "@/lib/jobs-app/notion-money";

test("document totals are read and placeholders stay missing", () => {
  assert.equal(amountFromDocumentText("TOTAL (incl. GST) — AMOUNT DUE: $ 404.58\nSubtotal (excl. GST): $ 367.80").amountInc, "404.58");
  assert.equal(amountFromDocumentText("Project Total (Incl. GST):\n$11,244.20\nDeposit Total (Incl. GST) — AMOUNT DUE NOW:\n$ 5,622.10").amountInc, "5622.10");
  assert.equal(amountFromDocumentText("Stage 1\n$ 4,875\nTOTAL\n$ 9,750\nAMOUNT DUE THIS STAGE:\n$ 4,875").amountInc, "4875.00");
  assert.equal(amountFromDocumentText("Project Total (excl. GST): $ 10,222\nBALANCE DUE (incl. GST) — AMOUNT DUE NOW: $ 5622.10").amountInc, "5622.10");
  assert.equal(amountFromDocumentText("ESTIMATED TOTAL (incl. GST): $286").amountInc, "286.00");
  assert.equal(amountFromDocumentText("Window Covering Upgrade (3 windows)    $ 480 (Inc. GST)").amountInc, "480.00");
  assert.equal(quotedAmountExFromDocument("480.00"), "436.36");
  assert.equal(amountFromDocumentText("TOTAL (incl. GST) — AMOUNT DUE: $ total_inc_gst").amountInc, "");
  assert.match(amountFromDocumentText("Estimated Total: $1,710 (Inc. GST)\nEstimated Total: $2,090 (Inc. GST)").note, /inc GST/);
  assert.match(amountFromDocumentText("Estimated Total: $18,200– $18,700  (Inc. GST)\nEstimated Total: $19,800– $21,200  (Inc. GST)").note, /18,200\.00.*21,200\.00/);
  assert.equal(amountShown("", "300"), "$300.00 ex GST");
  assert.equal(amountShown(""), "Amount missing");
});

test("money summary leaves missing amounts out of the totals", () => {
  const summary = invoiceMoneySummary([
    { chip: "Sent", paidAt: "", amountInc: "110.00" },
    { chip: "Overdue", paidAt: "", amountInc: "220.00" },
    { chip: "Paid", paidAt: "2026-12-01", amountInc: "50.00" },
    { chip: "Sent", paidAt: "", amountInc: "" },
  ]);
  assert.equal(summary.unpaid, "$330.00");
  assert.equal(summary.overdue, "$220.00");
  assert.equal(summary.missing, 1);
});

test("job headings and contact results are readable", () => {
  assert.equal(readableJobHeading("10 Example Avenue, Sampleville", "Rear fence", "Example Contact_ 10 Example Avenue, Sampleville _Rear fence"), "10 Example Avenue, Sampleville · Rear fence");
  assert.equal(readableJobHeading("Unit 2/17 Fictional Crescent, Testville", "quote for failed items Created by ORO Jobs from a screenshot - please verify", "Example Contact_ Unit 2/17 Fictional Crescent, Testville _quote for failed items"), "Unit 2/17 Fictional Crescent, Testville · quote for failed items");
  assert.equal(deskPanelWork("Unit 2/17 Fictional Crescent, Testville", "quote for failed items Created by ORO Jobs from a screenshot - please verify", "Example Contact_ Unit 2/17 Fictional Crescent, Testville _quote for failed items"), "");
  assert.equal(deskPanelWork("12 Tap Example Street", "Tap", "12 Tap Example Street"), "Tap");
  assert.equal(deskPanelWork("8 Fictional Street", "1. Tap\n2. Lock", "8 Fictional Street"), "");
  assert.equal(readableJobHeading("8 Fictional Street", "1. Tap\n2. Lock", "8 Fictional Street").includes("Tap"), true);
  assert.equal(readableJobHeading("8 Fictional Street", "1. Tap\n2. Lock", "8 Fictional Street").includes("Lock"), true);
  assert.equal(deskPanelWork("12 Tap Example Street", "Tap", "12 Tap Example Street"), "Tap");
  assert.equal(contactsPreviewText({ outcome: "no-phone", duplicate: "email", duplicateWhere: "both" }), "No mobile, email already saved");
  assert.equal(contactsPreviewText({ outcome: "duplicate", duplicate: "both", duplicateWhere: "google" }), "Duplicate, same phone and email in Google");
});

test("office pages share navigation and keep secondary actions available", () => {
  const nav = readFileSync(new URL("../src/components/jobs/desk-nav.tsx", import.meta.url), "utf8");
  const home = readFileSync(new URL("../src/components/jobs/home-screen.tsx", import.meta.url), "utf8");
  const calendar = readFileSync(new URL("../src/components/jobs/calendar-screen.tsx", import.meta.url), "utf8");
  const contacts = readFileSync(new URL("../src/app/jobs/contacts/page.tsx", import.meta.url), "utf8");
  const docs = readFileSync(new URL("../src/components/jobs/doc-list.tsx", import.meta.url), "utf8");
  assert.match(nav, /Calendar/);
  assert.match(home, /More actions/);
  assert.match(home, />Call</);
  assert.doesNotMatch(home, /Money owed|\/jobs\/api\/docs/i);
  assert.match(docs, /invoiceMoneySummary\(rows\)/);
  assert.match(docs, /fill: true/);
  const docsRoute = readFileSync(new URL("../src/app/jobs/api/docs/route.ts", import.meta.url), "utf8");
  const reader = readFileSync(new URL("../src/lib/jobs-app/doc-amount-read.ts", import.meta.url), "utf8");
  assert.match(docsRoute, /applyStoredDocumentAmounts/);
  assert.match(docsRoute, /input.fill === true/);
  assert.match(docsRoute, /remaining: remainingDocumentAmountReads\(rows\)/);
  assert.match(docs, /amountFillHint/);
  assert.match(reader, /driveFullAccessToken/);
  assert.equal(reader.includes("GOOGLE_DRIVE_READONLY_REFRESH_TOKEN"), false);
  assert.equal(reader.includes("driveAuthUrl"), false);
  const grant = readFileSync(new URL("../src/lib/platform/drive/token.ts", import.meta.url), "utf8");
  assert.match(grant, /DATABASE_URL/);
  assert.match(grant, /testBranchId/);
  assert.match(grant, /productionBranchId/);
  assert.match(calendar, /current="calendar"/);
  assert.match(calendar, /Hours −/);
  assert.ok(contacts.includes('redirect("/jobs/list")'));
  assert.match(docs, /Undo paid/);
  assert.match(docs, /deskConfirmAsk\("Mark as paid"\)/);
  assert.equal(docs.includes("New job"), false);
});
