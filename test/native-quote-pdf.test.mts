import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { deskInvoiceFromPage, deskMainChoices, deskQuoteFromPage, deskRowsForMain, isDeskTestJob, joinDeskRows, mergeDeskJobs } from "@/lib/jobs-app/desk-list";
import { actionHint } from "@/lib/job-action-hints";
import { nativeQuotePdfEnabled, planQuotePdfReplace, quotePdfLinkProperties } from "@/lib/platform/billing/native-quote-pdf";

test("the quote PDF switch stays off unless it is exactly 1", () => {
  assert.equal(nativeQuotePdfEnabled({}), false);
  assert.equal(nativeQuotePdfEnabled({ PLATFORM_NATIVE_QUOTE_PDF: "yes" }), false);
  assert.equal(nativeQuotePdfEnabled({ PLATFORM_NATIVE_QUOTE_PDF: "1" }), true);
});

test("a TEST quote PDF leaves real files alone, and a real job waits for the switch", () => {
  const testPdf = planQuotePdfReplace({ testJob: true, flagOn: false, quoteId: "TEST_Q_S019", docTitle: "TEST_Q_S019 Example" });
  assert.equal(testPdf.replace, true);
  const realFile = planQuotePdfReplace({ testJob: true, flagOn: true, quoteId: "TEST_Q_S019", docTitle: "EMB_Q_0091 Example" });
  assert.equal(realFile.replace, false);
  assert.match(realFile.message, /real quote file/);
  const locked = planQuotePdfReplace({ testJob: true, flagOn: true, quoteId: "TEST_Q_S002", docTitle: "TEST quote" });
  assert.equal(locked.replace, false);
  const kept = planQuotePdfReplace({ testJob: false, flagOn: true, quoteId: "EMB_Q_0064", docTitle: "EMB_Q_0064" });
  assert.equal(kept.replace, false);
  const realOff = planQuotePdfReplace({ testJob: false, flagOn: false, quoteId: "EMB_Q_0091", docTitle: "EMB_Q_0091" });
  assert.equal(realOff.replace, false);
  const realOn = planQuotePdfReplace({ testJob: false, flagOn: true, quoteId: "EMB_Q_0091", docTitle: "EMB_Q_0091 Example" });
  assert.equal(realOn.replace, true);
});

test("the PDF link is written even when the page read did not list the fields", () => {
  const patch = quotePdfLinkProperties(null, "file-1", "https://drive.google.com/file/d/file-1/view");
  assert.deepEqual(Object.keys(patch), ["PDF ID", "URL (Quote)"]);
  assert.deepEqual(patch["PDF ID"], { rich_text: [{ type: "text", text: { content: "file-1" } }] });
  const filed = quotePdfLinkProperties(
    { "PDF ID": {}, "URL (Quote)": {}, Status: {}, "Issue Date": {} },
    "file-1",
    "https://drive.google.com/file/d/file-1/view",
    { status: "Quote Pending Approve", issueDate: "2026-12-13" },
  );
  assert.equal((filed?.Status as { select?: { name?: string } } | undefined)?.select?.name, "Quote Pending Approve");
  assert.deepEqual(filed?.["Issue Date"], { date: { start: "2026-12-13" } });
  const route = readFileSync(new URL("../src/app/jobs/api/quote/route.ts", import.meta.url), "utf8");
  const refresh = route.slice(route.indexOf('input.mode === "quoteRefresh"'), route.indexOf('input.mode === "quoteSimple"'));
  assert.equal(refresh.includes('status: "Quote Pending Approve"'), true);
  assert.equal(refresh.includes("testJob ? { status:"), false);
  assert.equal(refresh.includes("Quoting"), false);
  assert.equal(refresh.includes("quoteHookUrl"), false);
  assert.equal(refresh.includes("replaceQuotePdf"), true);
});

test("the phone job screen no longer edits quote or invoice PDFs", () => {
  const screen = readFileSync(new URL("../src/components/jobs/job-record-screen.tsx", import.meta.url), "utf8");
  assert.equal(screen.includes('mode: "quoteRefresh"'), false);
  assert.equal(screen.includes('mode: "invoiceRefresh"'), false);
  assert.equal(screen.includes(">Variation<"), true);
  assert.equal(screen.includes("Mark as paid"), false);
  assert.equal(screen.includes('mode: "quoteMarkSent"'), true);
  assert.equal(screen.includes("keyEmail"), true);
  assert.equal(screen.includes(">Tax Invoice<"), true);
  assert.equal(screen.includes("Prepare email"), false);
  assert.equal(screen.includes("Edit doc"), true);
  assert.equal(screen.includes("Import quote from email"), false);
  assert.equal(screen.includes("Prepare reminder"), false);
  const wizard = readFileSync(new URL("../src/components/jobs/invoice-wizard.tsx", import.meta.url), "utf8");
  assert.equal(wizard.includes(">Update<"), false);
  assert.equal(wizard.includes("Prepare email"), true);
  const desk = readFileSync(new URL("../src/components/jobs/desk-list.tsx", import.meta.url), "utf8");
  assert.equal(desk.includes(">Variation<"), true);
  assert.equal(desk.includes("Mark as paid"), true);
  assert.equal(desk.includes("Create formal quote"), true);
  assert.equal(desk.includes("Create Tax Invoice"), true);
  assert.equal(desk.includes("keyEmail"), true);
  assert.equal(desk.includes("min-[1100px]:hidden"), true);
  assert.equal(desk.includes("Import quote from email"), true);
  assert.equal(desk.includes("Reminder preview"), true);
  assert.equal(desk.includes("invoiceReminderSend"), false);
  assert.equal(actionHint("invoiceReminder"), "只预览这封催款信。本系统不从这里发送。");
  assert.equal(/make|notion/i.test(actionHint("quoteImport")), false);
  const hint = actionHint("invoiceUpdate");
  assert.equal(hint.length > 0 && hint.length <= 40, true);
  assert.equal(/make|notion/i.test(hint), false);
  const rows = joinDeskRows(
    [{ jobId: "job-1", business: "emoro", address: "1 Test St", title: "TEST 1 Test St", status: "Quoting" }],
    [{ pageId: "q1", jobId: "job-1", number: "TEST_Q_S019", docId: "doc-q", pdfUrl: "" }],
    [{ pageId: "i1", jobId: "job-1", number: "TEST_INV_S019", docId: "doc-i", pdfUrl: "" }, { pageId: "i2", jobId: "job-1", number: "TEST_INV_S020", docId: "doc-2", pdfUrl: "" }],
  );
  assert.equal(rows[0]?.quote?.number, "TEST_Q_S019");
  assert.equal(rows[0]?.test, true);
  assert.deepEqual(rows[0]?.invoices.map((invoice) => invoice.number), ["TEST_INV_S019", "TEST_INV_S020"]);
  assert.equal(isDeskTestJob("TEST_ TEST 97 Invoice Test St", ""), true);
  assert.equal(isDeskTestJob("Jane_1 Hopetoun St", "1 Hopetoun St, Mitcham"), false);
  const merged = mergeDeskJobs(
    [{ jobId: "real-1", business: "emoro", address: "1 Hopetoun St", title: "Jane", status: "Quoting" }],
    [
      { jobId: "real-1", business: "emoro", address: "1 Hopetoun St", title: "Jane", status: "Quoting" },
      { jobId: "43491037f9ca81fc83fcd126f7ef27f0", business: "emoro", address: "TEST 97 Invoice Test St, Mitcham", title: "TEST_ TEST 97 Invoice Test St", status: "Invoicing (Stage 2)" },
    ],
  );
  assert.equal(merged.length, 2);
  assert.equal(merged[1]?.status, "Invoicing (Stage 2)");
  const route = readFileSync(new URL("../src/app/jobs/api/desk/route.ts", import.meta.url), "utf8");
  const load = readFileSync(new URL("../src/lib/jobs-app/desk-load.ts", import.meta.url), "utf8");
  assert.equal(load.includes("listDeskNotionJobs"), true);
  assert.equal(route.includes("deskListScope"), true);
  assert.equal(load.includes("listNoteJobs"), false);
  assert.equal(load.includes("page < 20"), true);
  const choices = deskMainChoices([{ main: "invoicing" }, { main: "quoting" }]).map((choice) => choice.id);
  assert.deepEqual(choices, ["all", "quoting", "invoicing"]);
  assert.equal(deskRowsForMain([{ main: "invoicing" }, { main: "quoting" }], "all").length, 2);
  assert.equal(deskRowsForMain([{ main: "invoicing" }, { main: "quoting" }], "invoicing").length, 1);
  const quote = deskQuoteFromPage({ id: "page", properties: { Job: { relation: [{ id: "job-1" }] }, "Quote ID": { title: [{ plain_text: "TEST_Q_S019" }] }, "Google Doc ID": { rich_text: [{ plain_text: "doc-q" }] }, "URL (Quote)": { url: "https://drive.google.com/file/d/pdf/view" }, Status: { select: { name: "Draft" } } } });
  assert.equal(quote?.docId, "doc-q");
  assert.equal(quote?.pdfUrl, "https://drive.google.com/file/d/pdf/view");
  const invoice = deskInvoiceFromPage({ id: "inv", properties: { Job: { relation: [{ id: "job-1" }] }, "Invoice ID": { title: [{ plain_text: "TEST_INV_S019" }] }, "Doc ID (General)": { rich_text: [{ plain_text: "doc-i" }] } } });
  assert.equal(invoice?.docId, "doc-i");
});
