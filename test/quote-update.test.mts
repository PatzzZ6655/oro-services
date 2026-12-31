import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { shadowDisplay } from "@/lib/platform/billing/list";
import { quoteRecordSections } from "@/lib/platform/billing/quote-store";

test("billing shadow and the job page use the acceptance event, not the draft column", () => {
  const shown = shadowDisplay({ number: "", note: "TEST_Q_S002", status: "draft", accepted: true, sent: false });
  assert.equal(shown.number, "TEST_Q_S002");
  assert.equal(shown.status, "accepted");
});

test("Update copies the Doc figures and leaves the stored total sentence alone", () => {
  const saved = quoteRecordSections({
    notes: ["Total: $550.00 including GST.", "Access through the side gate."],
    emailText: "Total: $550.00 including GST.",
    pdfUrl: "https://drive.google.com/file/d/old/view",
  }, {
    scope: "Supply and install a kitchen mixer tap.",
    amountEx: "600",
    amountInc: "660",
    depositInc: "275",
    finalInc: "275",
    pdfId: "new-pdf",
    pdfUrl: "https://drive.google.com/file/d/new-pdf/view",
  });
  assert.deepEqual(saved.notes, ["Total: $550.00 including GST.", "Access through the side gate."]);
  assert.equal(saved.emailText, "Total: $550.00 including GST.");
  assert.equal(saved.amountEx, "600");
  assert.equal(saved.amountInc, "660");
  assert.equal(saved.depositInc, "275");
  assert.equal(saved.finalInc, "275");
  assert.equal(saved.pdfUrl, "https://drive.google.com/file/d/new-pdf/view");
});

test("formal Update does not write amounts or sentences back to the Doc", () => {
  const route = readFileSync(new URL("../src/app/jobs/api/quote/route.ts", import.meta.url), "utf8");
  const start = route.indexOf('input.mode === "quoteRefresh"');
  const end = route.indexOf('input.mode === "quoteSimple"');
  const refresh = route.slice(start, end);
  assert.equal(start > 0 && end > start, true);
  assert.equal(refresh.includes("batchUpdate"), false);
  assert.equal(refresh.includes("applyQuoteDocRequests"), false);
  assert.equal(refresh.includes("quoteDepositFinalRequests"), false);
  assert.equal(refresh.includes("depositFinalDecision"), false);
  assert.equal(refresh.includes("replaceDerivedTotals"), false);
  assert.equal(refresh.includes("priceLine"), false);
  assert.equal(refresh.includes("emptyBulletRequests"), false);
  assert.equal(refresh.includes("quoteLayoutRepairRequests"), false);
  assert.equal(refresh.includes("quoteLeftoverPlaceholderRequests"), false);
  assert.equal(refresh.includes("replaceQuotePdf"), true);
});

test("an explicitly refreshed multi-option PDF retains existing recorded amounts rather than selecting an option",()=>{
  const saved=quoteRecordSections({amountEx:"500",amountInc:"550",depositInc:"275",finalInc:"275"},
    {scope:"Synthetic alternatives",amountEx:"100",amountInc:"110",depositInc:"55",finalInc:"55",pdfId:"new-pdf",pdfUrl:"https://example.invalid/new-pdf",preserveAmounts:true});
  assert.equal(saved.amountEx,"500");assert.equal(saved.amountInc,"550");
  assert.equal(saved.depositInc,"275");assert.equal(saved.finalInc,"275");assert.equal(saved.pdfId,"new-pdf");
});

test("Neon-only Create and Update use authoritative pointer transactions, not the retired Notion backup",()=>{
 const route=readFileSync(new URL("../src/app/jobs/api/quote/route.ts",import.meta.url),"utf8");
 const refresh=route.slice(route.indexOf('input.mode === "quoteRefresh"'),route.indexOf('input.mode === "quoteSimple"'));
 assert.match(refresh,/createVerifiedNativeQuotePdf/);
 assert.ok(refresh.indexOf("prepareExplicitQuoteAmount") < refresh.indexOf("createVerifiedNativeQuotePdf"));
 assert.ok(refresh.indexOf("commitExplicitQuoteAmount") < refresh.indexOf("fileQuoteFromDoc"));
 assert.match(route,/if\(neonOnlyOn\(\)\)\{[\s\S]*?saveNativeQuoteDraftDoc/);
});
