import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { invoiceLeavePrompt, listPlaceholder } from "@/lib/jobs-app/invoice";
import { invoiceDueDate, invoiceFiguresFromText, invoiceUpdateAllowed, refreshInvoiceRecord } from "@/lib/platform/billing/invoice-doc";
import { quotePdfFileName, recentInvoiceFolder, recentQuoteFolder, replaceQuotePdf } from "@/lib/platform/drive/quote-pdf";
import type { Query } from "@/lib/jobs/queries";

const pdf = Uint8Array.from([0x25, 0x50, 0x44, 0x46, 0x2d, 0x31, 0x2e, 0x34]);

test("the job page waits for the invoice list before saying none exist", () => {
  assert.equal(listPlaceholder(false, 0), "loading");
  assert.equal(listPlaceholder(true, 0), "empty");
  assert.equal(listPlaceholder(true, 2), "ready");
});

test("a created invoice does not warn when the page closes", () => {
  assert.equal(invoiceLeavePrompt({ step: "ready", docUrl: "https://docs.google.com/document/d/abc", dictation: "note", primaryObjective: "done" }), false);
  assert.equal(invoiceLeavePrompt({ step: "edit", docUrl: "https://docs.google.com/document/d/abc", dictation: "note", primaryObjective: "done" }), false);
  assert.equal(invoiceLeavePrompt({ step: "edit", docUrl: "", dictation: "note", primaryObjective: "done" }), true);
  assert.equal(invoiceLeavePrompt({ step: "type", docUrl: "", dictation: "", primaryObjective: "" }), false);
});

test("invoice figures are read from the Doc and a real number is refused", () => {
  const figures = invoiceFiguresFromText([
    "Invoice TEST_INV_S007",
    "Subtotal ex GST",
    "$200.00",
    "GST (10%)",
    "$20",
    "Total incl GST $220",
    "Due 14/12/2026",
  ].join("\n"));
  assert.deepEqual(figures, {
    invoiceNumber: "TEST_INV_S007",
    amountEx: "200.00",
    gst: "20",
    amountInc: "220",
    dueDate: "2026-12-14",
  });
  assert.equal(invoiceDueDate("Due 7 Dec 2026"), "2026-12-07");
  assert.equal(invoiceDueDate("not a date"), "");
  assert.equal(invoiceUpdateAllowed({ title: "TEST 1 Test Street", address: "TEST 1 Test Street", invoiceNumber: "TEST_INV_S007" }), "ok");
  assert.equal(invoiceUpdateAllowed({ title: "12 Real Street", address: "12 Real Street", invoiceNumber: "" }), "not-test");
  assert.equal(invoiceUpdateAllowed({ title: "TEST 1 Test Street", address: "TEST 1 Test Street", invoiceNumber: "EMB_INV_0012" }), "real-number");
  assert.equal(invoiceUpdateAllowed({ title: "TEST 1 Test Street", address: "TEST 1 Test Street", invoiceNumber: "EMP_INV_0003" }), "real-number");
  assert.equal(invoiceUpdateAllowed({ title: "Kitchen", address: "12 Real Street", phones: ["0430016655"], invoiceNumber: "TEST_CN_S001" }), "ok");
});

test("an invoice PDF uses the Doc title and the invoice Recently folder", async () => {
  const title = "TEST_INV_S007_TEST 1 Test Street_2026-12-07_Emoro Building";
  assert.equal(quotePdfFileName(title), `${title}.pdf`);
  assert.equal(recentInvoiceFolder.emoro, "1u81jkNfWNyEdeXDkmzA8z_CvuS0yi3bf");
  assert.equal(recentInvoiceFolder.emporo, "12eQvuftCSzFrxEUovMq7IKoD8PlTJWbM");
  const calls: { url: string; method: string; body: string }[] = [];
  const fetchImpl: typeof fetch = async (input, init) => {
    const url = String(input);
    const method = init?.method ?? "GET";
    const body = typeof init?.body === "string" ? init.body : init?.body instanceof Uint8Array ? new TextDecoder().decode(init.body) : "";
    calls.push({ url, method, body });
    if (url.includes("/export")) return new Response(pdf, { status: 200 });
    if (url.includes("/drive/v3/files?") && method === "GET") return Response.json({ files: [{ id: "old-pdf", name: `${title}.pdf` }] });
    if (method === "PATCH") return Response.json({ id: "old-pdf" });
    if (url.includes("/upload/")) return Response.json({ id: "new-pdf" });
    return Response.json({}, { status: 404 });
  };
  const replaced = await replaceQuotePdf({
    token: "access",
    docId: "doc-1",
    title,
    business: "emoro",
    folderId: recentInvoiceFolder.emoro,
    fetchImpl,
  });
  assert.equal(replaced.fileId, "new-pdf");
  assert.equal(replaced.fileName, `${title}.pdf`);
  assert.equal(replaced.trashed, 1);
  assert.equal(calls.some((call) => call.method === "DELETE"), false);
  assert.equal(calls.find((call) => call.method === "PATCH")?.body, '{"trashed":true}');
  const upload = calls.find((call) => call.url.includes("/upload/"));
  assert.equal(upload?.body.includes(recentInvoiceFolder.emoro), true);
  assert.equal(upload?.body.includes(recentQuoteFolder.emoro), false);
  assert.equal(calls.findIndex((call) => call.method === "PATCH") < calls.findIndex((call) => call.url.includes("/upload/")), true);
});

test("updating an invoice merges the read figures and leaves the draft wording", async () => {
  const calls: { sql: string; params: unknown[] | undefined }[] = [];
  const query = (async (sql, params) => {
    calls.push({ sql, params });
    if (sql.includes("SELECT")) return [{ id: "11111111-1111-1111-1111-111111111111", number: "TEST_INV_S007", sections: { primaryObjective: "Keep this wording", pdfUrl: "old" } }];
    return [];
  }) as Query;
  const saved = await refreshInvoiceRecord({
    query,
    branchId: "test",
    env: {},
    business: "emoro",
    jobId: "job-1",
    title: "TEST 1 Test Street",
    address: "TEST 1 Test Street",
    docId: "doc-1",
    figures: { invoiceNumber: "TEST_INV_S007", amountEx: "200", amountInc: "220", gst: "20", dueDate: "2026-12-14" },
    pdfId: "new-pdf",
    pdfUrl: "https://drive.google.com/file/d/new-pdf/view",
  });
  assert.equal(saved.updated, true);
  assert.equal(saved.created, false);
  const update = calls.find((call) => call.sql.includes("UPDATE"));
  assert.equal(update?.sql.includes("|| $2::jsonb"), true);
  const patch = JSON.parse(String(update?.params?.[1])) as Record<string, unknown>;
  assert.equal(patch.amountEx, "200");
  assert.equal(patch.docId, "doc-1");
  assert.equal(patch.pdfId, "new-pdf");
  assert.equal("primaryObjective" in patch, false);
});

test("invoice Update reads the Doc, replaces the PDF, and does not write the Doc", () => {
  const route = readFileSync(new URL("../src/app/jobs/api/invoice/route.ts", import.meta.url), "utf8");
  const refresh = route.slice(route.indexOf('mode === "invoiceList"'), route.indexOf('mode === "invoiceContext"'));
  assert.equal(refresh.includes("recentInvoiceFolder"), true);
  assert.equal(refresh.includes("readQuoteDocText"), true);
  assert.equal(refresh.includes("batchUpdate"), false);
  assert.equal(refresh.includes("files.delete"), false);
  assert.equal(refresh.includes("invoiceCreate"), false);
  const screen = readFileSync(new URL("../src/components/jobs/job-record-screen.tsx", import.meta.url), "utf8");
  assert.equal(screen.includes('mode: "invoiceRefresh"'), false);
  assert.equal(screen.includes("sendInvoiceUpdate"), false);
  const invoices = screen.slice(screen.indexOf(">Invoices</h2>"));
  assert.equal(invoices.includes(">Tax Invoice<"), true);
  assert.equal(invoices.includes(">Doc</a>"), false);
  assert.equal(invoices.includes("Prepare email"), false);
  assert.equal(invoices.includes("Edit doc"), true);
  const desk = readFileSync(new URL("../src/components/jobs/desk-list.tsx", import.meta.url), "utf8");
  assert.equal(desk.includes('mode: "invoiceRefresh"'), true);
  assert.equal(desk.includes('mode: "quoteRefresh"'), true);
  assert.equal(desk.includes("Edit doc"), true);
  assert.equal(invoices.includes("setInvoiceOpen(true)"), true);
  assert.equal(screen.includes("fresh"), true);
  assert.equal(screen.includes("Loading invoices"), true);
  assert.equal(screen.includes("mode: \"quoteList\""), true);
  assert.equal(screen.includes("visibilitychange"), true);
  assert.equal(screen.includes("refreshInvoices"), true);
  const template = readFileSync(new URL("../src/lib/platform/drive/invoice-template.ts", import.meta.url), "utf8");
  assert.equal(template.includes("second copy was not made"), false);
  assert.equal(template.includes("nextInvoiceNumber"), true);
  assert.equal(screen.includes("<InvoiceWizard"), true);
  const wizard = readFileSync(new URL("../src/components/jobs/invoice-wizard.tsx", import.meta.url), "utf8");
  assert.equal(wizard.includes("invoiceLeavePrompt"), true);
  assert.equal(wizard.includes(">Update<"), false);
  assert.equal(wizard.includes("Prepare email"), true);
  assert.equal(wizard.includes("Choose a type and Create. That copies the template."), true);
  assert.equal(wizard.includes("Photo notes stay out until you tick them."), true);
  assert.equal(route.includes("selectedPhotoNotes"), true);
  assert.equal(route.includes("attachPhotoFacts"), true);
});
