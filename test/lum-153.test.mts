import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { quoteAskGap, quoteDescriptionFromDraft } from "@/lib/jobs-app/quote-draft-text";
import { invoiceDeskDraftKey, invoiceDraftKey } from "@/lib/jobs-app/invoice";

test("an AI draft fills Description with bullets only when there are several items", () => {
  assert.equal(quoteDescriptionFromDraft({ workItems: [{ title: "Tap", desc: "Replace the washer" }] }), "Tap: Replace the washer");
  assert.equal(quoteDescriptionFromDraft({ workItems: [{ title: "Tap", desc: "Washer" }, { title: "Drain", desc: "Clear" }] }), "• Tap: Washer\n• Drain: Clear");
  assert.equal(quoteDescriptionFromDraft({ serviceOverview: "Failed items", workItems: [] }), "Failed items");
  assert.equal(quoteAskGap({ description: "", amount: "300", amountOk: true, createEnabled: true, formal: true }), "text");
  assert.equal(quoteAskGap({ description: "Tap", amount: "300.00", amountOk: true, createEnabled: false, formal: true }), "off");
  assert.notEqual(invoiceDeskDraftKey, invoiceDraftKey);
});

test("desktop list keeps the phone invoice draft separate and Fence can replace an existing doc", () => {
  const desk = readFileSync(new URL("../src/components/jobs/desk-list.tsx", import.meta.url), "utf8");
  assert.equal(desk.includes("invoiceDeskDraftKey"), true);
  assert.equal(desk.includes("hideEmail"), true);
  assert.equal(desk.includes("Fence Approved / Rejected"), true);
  assert.equal(desk.includes("force: true"), false);
  const leave = readFileSync(new URL("../src/components/jobs/leave-screen.tsx", import.meta.url), "utf8");
  assert.equal(leave.includes("liveInvoice={invoiceLive && result.testLeave !== true}"), true);
  const variation = readFileSync(new URL("../src/lib/platform/drive/quote-variation.ts", import.meta.url), "utf8");
  assert.equal(variation.includes("input.force === true && kind === \"fence\""), true);
  assert.equal(variation.includes("files.delete"), false);
});
