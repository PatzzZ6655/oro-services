import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import {
  docListMatchesSearch,
  docListRefreshJob,
  docNumberSearchKey,
  invoiceOutsideSendDetail,
  invoiceOutsideSendPlan,
  invoiceRowFromNotion,
  mergeDocListRows,
  quoteRowFromNotion,
  type BillingDocListRow,
} from "@/lib/jobs-app/doc-list";

test("document number search ignores case, underscores, and leading zeros", () => {
  assert.equal(docNumberSearchKey("EMB_INV_0200"), "embinv200");
  assert.equal(docNumberSearchKey("200"), "200");
  assert.equal(docListMatchesSearch({ number: "EMB_INV_0200", address: "1 Test St", amountInc: "110.00" }, "200"), true);
  assert.equal(docListMatchesSearch({ number: "EMB_INV_0200", address: "1 Test St", amountInc: "110.00" }, "emb_inv_200"), true);
  assert.equal(docListMatchesSearch({ number: "EMB_INV_0200", address: "1 Test St", amountInc: "110.00" }, "test st"), true);
  assert.equal(docListMatchesSearch({ number: "EMB_INV_0200", address: "1 Test St", amountInc: "110.00" }, "test street"), true);
  assert.equal(docListMatchesSearch({ number: "EMB_INV_0200", address: "1 Test St", amountInc: "110.00" }, "110"), true);
  assert.equal(docListMatchesSearch({ number: "EMB_INV_0200", address: "1 Test St", amountInc: "110.00" }, "999"), false);
});

test("legacy Notion rows keep a blank amount, and platform amounts fill a blank", () => {
  const notion = invoiceRowFromNotion({
    id: "inv-page",
    created_time: "2026-12-01T00:00:00.000Z",
    properties: {
      Job: { relation: [{ id: "job-1" }] },
      "Invoice ID": { title: [{ plain_text: "EMB_INV_0200" }] },
      Status: { select: { name: "Draft" } },
      "Invoice Type": { select: { name: "Final" } },
    },
  }, "emoro");
  assert.equal(notion?.amountInc, "");
  const billing: BillingDocListRow = {
    id: "bill-1",
    kind: "invoice",
    business: "emoro",
    jobId: "job-1",
    number: "EMB_INV_0200",
    address: "1 Test St",
    amountInc: "220.00",
    dueOn: "2026-12-20",
    createdAt: "2026-12-02T00:00:00.000Z",
    docId: "doc-1",
    pdfUrl: "https://drive.google.com/file/d/pdf/view",
    invoiceType: "final",
    sent: false,
    paidAt: "",
    status: "Draft",
  };
  const blank = mergeDocListRows(notion ? [notion] : [], []);
  assert.equal(blank[0]?.amountInc, "");
  const filled = mergeDocListRows(notion ? [notion] : [], [billing]);
  assert.equal(filled[0]?.amountInc, "220.00");
  assert.equal(filled[0]?.dueOn, "2026-12-20");
  assert.equal(filled[0]?.docId, "doc-1");
  const quote = quoteRowFromNotion({
    id: "quote-page",
    created_time: "2026-12-03T00:00:00.000Z",
    properties: {
      Job: { relation: [{ id: "job-2" }] },
      "Quote ID": { title: [{ plain_text: "EMB_Q_0100" }] },
      Status: { select: { name: "Draft" } },
    },
  }, "emoro");
  assert.equal(quote?.amountInc, "");
  assert.equal(quote?.chip, "Draft");
});

test("mark as sent outside the system sends no email and uses the type sent status", () => {
  const plan = invoiceOutsideSendPlan({ status: "Draft", paidAt: "", sent: false, invoiceType: "final" });
  assert.equal(plan.ok, true);
  assert.equal(plan.emailed, false);
  assert.equal(plan.notionStatus, "Sent (Final Tax Invoice)");
  assert.equal(plan.jobStatus, "Invoicing (final)");
  assert.deepEqual(invoiceOutsideSendDetail("EMB_INV_0200"), { number: "EMB_INV_0200", emailed: false, outside: true });
  assert.equal(invoiceOutsideSendPlan({ status: "Sent (Final Tax Invoice)", paidAt: "", sent: true, invoiceType: "final" }).ok, false);
  const route = readFileSync(new URL("../src/app/jobs/api/invoice/route.ts", import.meta.url), "utf8");
  assert.match(route, /invoiceMarkOutside/);
  assert.match(route, /markInvoiceSentOutside/);
  assert.match(route, /emailed: false/);
  const page = readFileSync(new URL("../src/components/jobs/doc-list.tsx", import.meta.url), "utf8");
  assert.match(page, /Mark as sent \(sent outside system\)/);
  assert.match(page, /deskConfirmAsk/);
  assert.equal(page.includes("quoteSend"), false);
  const quotes = readFileSync(new URL("../src/app/jobs/quotes/page.tsx", import.meta.url), "utf8");
  const invoices = readFileSync(new URL("../src/app/jobs/invoices/page.tsx", import.meta.url), "utf8");
  assert.match(quotes, /Authed/);
  assert.match(invoices, /Authed/);
  const desk = readFileSync(new URL("../src/components/jobs/desk-list.tsx", import.meta.url), "utf8");
  assert.match(desk, /WorkspaceFrame/);
  assert.match(desk, /search.get\("job"\)/);
});

test("desktop quote and invoice lists use Edit and Update, and Update refreshes the PDF without sending", () => {
  const page = readFileSync(new URL("../src/components/jobs/doc-list.tsx", import.meta.url), "utf8");
  assert.equal(page.includes(">Edit doc<"), false);
  assert.equal(page.includes(">Notion<"), false);
  assert.equal(page.includes("row.notionUrl"), false);
  assert.match(page, />Edit<\/a>/);
  assert.match(page, />Update<\/button>/);
  assert.match(page, /deskConfirmAsk\("Update"\)/);
  assert.match(page, /actionHint\("deskUpdate"\)/);
  assert.match(page, /mode: "invoiceRefresh"/);
  assert.match(page, /mode: "quoteRefresh"/);
  assert.match(page, /docs\.google\.com\/document\/d\/\$\{row\.docId\}`\} target="_blank"/);
  assert.equal(page.includes("invoiceSend"), false);
  assert.equal(page.includes("quoteSend"), false);
  assert.equal(page.includes("invoiceReminderSend"), false);
  const invoiceRoute = readFileSync(new URL("../src/app/jobs/api/invoice/route.ts", import.meta.url), "utf8");
  const invoiceRefresh = invoiceRoute.slice(invoiceRoute.indexOf('if (allowed !== "ok")'), invoiceRoute.indexOf('mode === "invoiceContext"'));
  assert.equal(invoiceRefresh.includes("No email was sent."), true);
  assert.equal(invoiceRefresh.includes("sendGmail"), false);
  assert.equal(invoiceRefresh.includes("mode: \"invoiceRefresh\""), true);
  const quoteRoute = readFileSync(new URL("../src/app/jobs/api/quote/route.ts", import.meta.url), "utf8");
  const quoteRefresh = quoteRoute.slice(quoteRoute.indexOf('input.mode === "quoteRefresh"'), quoteRoute.indexOf('input.mode === "quoteSimple"'));
  assert.equal(quoteRefresh.includes("sent: false"), true);
  assert.equal(quoteRefresh.includes("sendGmail"), false);
  assert.deepEqual(docListRefreshJob({ kind: "invoice", title: "TEST_INV_S007", address: "1 Test St", number: "TEST_INV_S007" }), { title: "TEST_INV_S007", address: "1 Test St" });
  assert.deepEqual(docListRefreshJob({ kind: "quote", title: "TEST_Q_S019", address: "1 Test St", number: "TEST_Q_S019" }), { title: "TEST TEST_Q_S019", address: "1 Test St" });
  assert.deepEqual(docListRefreshJob({ kind: "quote", title: "EMB_Q_0091", address: "TEST 97 Invoice Test St", number: "EMB_Q_0091" }), { title: "EMB_Q_0091", address: "TEST 97 Invoice Test St" });
  assert.deepEqual(docListRefreshJob({ kind: "invoice", title: "EMB_INV_0200", address: "1 Hopetoun St", number: "EMB_INV_0200" }), { title: "EMB_INV_0200", address: "1 Hopetoun St" });
});
