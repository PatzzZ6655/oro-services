import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { actionHint } from "@/lib/job-action-hints";
import type { Query } from "@/lib/jobs/queries";
import {
  amountSuggestion,
  depositProjectExFromText,
  draftInvoiceFolder,
  fillWritesMoney,
  generalDueDate,
  generalInvoiceFileName,
  generalInvoiceTemplate,
  invoiceCarryBrief,
  invoiceFillRequests,
  invoiceRecordDueDate,
  invoiceTemplateId,
  invoiceTypeChoice,
  nextInvoiceNumber,
  priorStageHint,
  stageScheduleFromEx,
  withoutMoney,
} from "@/lib/platform/billing/invoice-copy";
import { createTestGeneralInvoice } from "@/lib/platform/drive/invoice-template";
import { invoicePhotoOptionLabel } from "@/lib/jobs-app/photo-facts";
import { invoiceDraftTasks } from "@/lib/platform/billing/quote-flow";
import { invoiceModuleDeletes, invoiceModulesOff } from "@/lib/platform/billing/invoice-copy";

const carried = invoiceCarryBrief({
  address: "TEST 1 Test Street, Testville",
  customer: "Test Agency",
  tenants: ["Jean"],
  description: "Leaking tap",
  dictation: "Replaced the kitchen mixer. $220 incl GST.",
  leaveNotes: "Left the area clean.",
  leaveIssues: "",
  outcome: "complete",
  photoNotes: "Kitchen: mixer removed.",
  quoteScope: "Supply and install a kitchen mixer.",
  quoteLines: [{ label: "Kitchen mixer" }],
  amountEx: "$200 ex GST",
});

test("a used TEST invoice number is left alone and the next free number is used", () => {
  assert.equal(nextInvoiceNumber("TEST_INV_S001", ["TEST_INV_S001"], "TEST_INV_S002"), "TEST_INV_S002");
  assert.equal(nextInvoiceNumber("TEST_INV_S003", ["TEST_INV_S001"], "TEST_INV_S002"), "TEST_INV_S003");
  assert.equal(nextInvoiceNumber("EMB_INV_0001", ["TEST_INV_S001"], "TEST_INV_S002"), "TEST_INV_S002");
  assert.equal(nextInvoiceNumber("TEST_INV_S001", ["TEST_INV_S001", "TEST_INV_S002"], "TEST_INV_S002"), "");
  assert.equal(nextInvoiceNumber("", ["TEST_INV_S012"], "", "TEST_INV_S012"), "TEST_INV_S012");
  assert.equal(nextInvoiceNumber("TEST_INV_S020", ["TEST_INV_S011"], "", "TEST_INV_S015"), "TEST_INV_S020");
  assert.equal(nextInvoiceNumber("TEST_INV_S015", ["TEST_INV_S015"], "TEST_INV_S020", "TEST_INV_S015"), "TEST_INV_S015");
  assert.equal(nextInvoiceNumber("EMB_INV_0180", [], "TEST_INV_S020", "TEST_INV_S015"), "TEST_INV_S015");
  assert.equal(invoiceRecordDueDate("deposit", "2026-12-12"), "2027-01-11");
  assert.equal(invoiceRecordDueDate("stage1", "2026-12-12"), "2026-12-19");
  assert.equal(invoiceRecordDueDate("stage2", "2026-12-12"), "2026-12-19");
  assert.equal(invoiceRecordDueDate("general", "2026-12-12"), "2027-01-11");
  assert.equal(invoiceRecordDueDate("final", "2026-12-12"), "2027-01-11");
});

test("unticked photo notes stay out, and a ticked note is Additional work", () => {
  assert.equal(
    invoicePhotoOptionLabel({ label: "Ground Floor · Kitchen", before: true, after: true, note: "mixer replaced" }),
    "Ground Floor · Kitchen Before/After mixer replaced",
  );
  const quote = { scope: "Supply and install a kitchen mixer.", lines: [], amount: "200", text: "Supply and install a kitchen mixer." };
  const ticked = invoiceDraftTasks({
    tasks: [{ label: "Attended", text: "Replaced the mixer." }, { label: "Additional work", text: "from the model" }],
    quote,
    selectedPhotoNotes: ["Ground Floor · Kitchen Before/After mixer replaced"],
  });
  assert.equal(ticked[0]?.label, "Price as quoted");
  assert.match(ticked[0]?.text ?? "", /kitchen mixer/);
  assert.match(ticked[0]?.text ?? "", /200 ex GST/);
  assert.equal(ticked.filter((task) => task.label === "Additional work").length, 1);
  assert.equal(ticked.at(-1)?.text, "Ground Floor · Kitchen Before/After mixer replaced");
  const clear = invoiceDraftTasks({
    tasks: [{ label: "Attended", text: "Replaced the mixer." }],
    quote,
    selectedPhotoNotes: [],
  });
  assert.equal(clear.some((task) => task.label === "Additional work"), false);
  assert.equal(clear[0]?.label, "Price as quoted");
  const quiet = invoiceCarryBrief({
    address: "TEST 1 Test Street, Testville",
    customer: "",
    tenants: [],
    description: "",
    dictation: "",
    leaveNotes: "",
    leaveIssues: "",
    outcome: "",
    photoNotes: "",
    quoteScope: "",
    quoteLines: [],
    amountEx: "",
  });
  assert.equal(quiet.brief.includes("Photo notes"), false);
});

test("carried notes keep the work and hold the quoted ex-GST figure back", () => {
  assert.equal(carried.amountEx, "200");
  assert.equal(amountSuggestion(carried.amountEx), "200 ex GST");
  assert.equal(carried.brief.includes("TEST 1 Test Street, Testville"), true);
  assert.equal(carried.brief.includes("Test Agency"), true);
  assert.equal(carried.brief.includes("Jean"), true);
  assert.equal(carried.brief.includes("Left the area clean."), true);
  assert.equal(carried.brief.includes("Kitchen mixer"), true);
  assert.equal(carried.brief.includes("marked complete"), true);
  assert.equal(carried.brief.includes("$220"), false);
  assert.equal(carried.brief.includes("200"), false);
  assert.equal(withoutMoney("200 ex GST and 2 visits"), "and 2 visits");
});

test("a General copy fills the header and the work, and leaves the money tokens", () => {
  assert.equal(generalDueDate("2026-12-07"), "2027-01-06");
  assert.equal(
    generalInvoiceFileName({ number: "TEST_INV_S008", address: "TEST 1 Test Street, Testville", issueDate: "2026-12-07", business: "emoro" }),
    "TEST_INV_S008_TEST 1 Test Street, Testville_2026-12-07_Emoro Building",
  );
  assert.equal(generalInvoiceTemplate.emoro, "1LqJU2VfEnTKiqV46s577DKRezEKwuXxB1kvMrTRURiI");
  assert.equal(generalInvoiceTemplate.emporo, "19FrhDZqbyQVWGYfpfYwCQG7d9S41chupgIce3BXwU0U");
  assert.equal(draftInvoiceFolder.emoro, "1kgX60OtCHr5butGGckJdRgCEREnUKvax");
  assert.equal(draftInvoiceFolder.emporo, "1UiiKRytfOz31cMduyT-4IG5sNjBrxsTd");
  const requests = invoiceFillRequests({
    customerName: "Test Agency",
    address: "TEST 1 Test Street, Testville",
    invoiceNumber: "TEST_INV_S008",
    issueDate: "2026-12-07",
    dueDate: "2027-01-06",
    primaryObjective: "Replaced the kitchen mixer. $200 ex GST.",
    tasks: [{ label: "Mixer", text: "Supply and install." }],
    recommendation: "Monitor the area after rain.",
    notesMode: "remove",
    notesText: "Do not write this.",
    keepRecommendation: true,
  });
  const texts = requests.map((request) => request.replaceAllText.containsText.text);
  assert.equal(texts.includes("customer_name"), true);
  assert.equal(texts.includes("property_address"), true);
  assert.equal(texts.includes("invoice_number"), true);
  assert.equal(texts.includes("invoice_date"), true);
  assert.equal(texts.includes("due_date"), true);
  assert.equal(texts.some((text) => text.startsWith("The existing [item]")), true);
  assert.equal(texts.includes("subtotal_ex_gst"), false);
  assert.equal(texts.includes("gst_amount"), false);
  assert.equal(texts.includes("total_inc_gst"), false);
  assert.equal(texts.includes("labour_amount"), false);
  const objective = requests.find((request) => request.replaceAllText.containsText.text === "Primary Objective");
  assert.equal(objective?.replaceAllText.replaceText.includes("$200"), false);
  assert.equal(objective?.replaceAllText.replaceText.includes("Replaced the kitchen mixer."), true);
  assert.equal(fillWritesMoney(requests), false);
  assert.equal(requests.filter((request) => request.replaceAllText.containsText.text.startsWith("The existing")).length, 1);
});

function paragraph(start: number, end: number, text: string) {
  return { startIndex: start, endIndex: end, paragraph: { elements: [{ textRun: { content: `${text}\n` } }] } };
}

function docTable(start: number, end: number, rows: string[][]) {
  let cursor = start + 1;
  return {
    startIndex: start,
    endIndex: end,
    table: {
      tableRows: rows.map((cells) => ({
        tableCells: cells.map((text) => {
          const item = paragraph(cursor, cursor + text.length + 1, text);
          cursor += text.length + 2;
          return { content: [item] };
        }),
      })),
    },
  };
}

test("unticked modules are removed from the copy and the fixed rows stay", () => {
  const doc = {
    body: {
      content: [
        docTable(20, 80, [
          ["Primary Objective"],
          ["Tasks Completed"],
          ["Recommendation"],
          ["The existing [item] is [worn / deteriorated / damaged] and will eventually require [repair / replacement]."],
        ]),
        docTable(100, 220, [
          ["Description", "Amount (AUD)"],
          ["Labour", "$ {{labour_amount}}"],
          ["Materials", "$ {{materials_amount}}"],
          ["Call-out Fee", "$ {{callout_fee}}"],
          ["Other / Variation: {{variation_desc}}", "$ {{variation_amount}}"],
          ["Less: Call-out Fee Deduction (if proceeding)", "-$ {{callout_deduction}}"],
          ["Subtotal (excl. GST):", "$ subtotal_ex_gst"],
          ["Less: Deposit Previously Paid (Excl. GST):", "–$ {{deposit_paid_ex_gst}}"],
          ["Balance Due (Excl. GST):", "$ {{balance_ex_gst}}"],
          ["GST (10%):", "$ gst_amount"],
          ["TOTAL (incl. GST) — AMOUNT DUE:", "$ total_inc_gst"],
        ]),
        docTable(230, 260, [["QUALITY ASSURANCE"], ["Compliance: Works completed in accordance with relevant Australian Standards."]]),
        docTable(270, 320, [["NOTES"], ["All work is subject to our standard terms (see QR code below)."], ["INVESTIGATIVE REPAIRS"], ["Some faults, such as leaks, require monitoring."]]),
        docTable(330, 360, [["PAYMENT TERMS"], ["Please arrange payment by the due date."]]),
      ],
    },
  };
  const edits = invoiceModuleDeletes(doc, invoiceModulesOff);
  const rows = edits.flatMap((edit) => "deleteTableRow" in edit ? [edit.deleteTableRow.tableCellLocation.rowIndex] : []);
  assert.deepEqual(rows.sort((left, right) => left - right), [2, 3, 4, 5]);
  assert.equal(rows.includes(7), false);
  assert.equal(rows.includes(8), false);
  const ranges = edits.flatMap((edit) => "deleteContentRange" in edit ? [edit.deleteContentRange.range] : []);
  assert.equal(ranges.some((range) => range.startIndex === 230 && range.endIndex === 260), true);
  assert.equal(ranges.some((range) => range.startIndex === 270 && range.endIndex === 320), true);
  assert.equal(ranges.some((range) => range.startIndex === 330), false);
  assert.equal(ranges.some((range) => range.startIndex === 20), false);
  const kept = invoiceModuleDeletes(doc, { ...invoiceModulesOff, recommendation: true, materials: true, callout: true, variation: true, deduction: true, qa: true, notesTerms: true, investigative: true });
  assert.equal(kept.length, 0);
});

test("Create copies the General template into Draft and does not edit the original", async () => {
  const calls: { url: string; method: string; body: string }[] = [];
  const fetchImpl: typeof fetch = async (input, init) => {
    const url = String(input);
    const method = init?.method ?? "GET";
    const body = typeof init?.body === "string" ? init.body : "";
    calls.push({ url, method, body });
    if (url.includes("/copy")) return Response.json({ id: "copied-doc", name: "TEST_INV_S008_TEST 1 Test Street, Testville_2026-12-07_Emoro Building" });
    if (url.includes("/documents/copied-doc") && !url.includes(":batchUpdate")) return Response.json({ body: { content: [] } });
    if (url.includes(":batchUpdate")) return Response.json({ ok: true });
    return Response.json({}, { status: 404 });
  };
  const query = (async () => []) as Query;
  const created = await createTestGeneralInvoice({
    business: "emoro",
    jobId: "job-1",
    title: "TEST 1 Test Street, Testville",
    address: "TEST 1 Test Street, Testville",
    customerName: "Test Agency",
    invoiceNumber: "TEST_INV_S008",
    type: "general",
    primaryObjective: "Replaced the kitchen mixer.",
    tasks: [{ label: "Mixer", text: "Supply and install." }],
    recommendation: "",
    notesMode: "remove",
    notesText: "",
    amountEx: "200",
    token: "access",
    query,
    branchId: "br-soft-paper-a7pdzxfd",
    env: {},
    fetchImpl,
    now: new Date("2026-12-07T00:00:00Z"),
  });
  assert.equal(created.status, 200);
  assert.equal(created.body.docUrl, "https://docs.google.com/document/d/copied-doc");
  assert.equal(created.body.amountSuggestion, "200 ex GST");
  const copy = calls.find((call) => call.url.includes("/copy"));
  assert.equal(copy?.method, "POST");
  assert.equal(copy?.url.includes(generalInvoiceTemplate.emoro), true);
  assert.equal(copy?.body.includes(draftInvoiceFolder.emoro), true);
  assert.equal(copy?.body.includes(generalInvoiceTemplate.emoro), false);
  assert.equal(calls.some((call) => call.method === "PATCH"), false);
  const write = calls.find((call) => call.url.includes(":batchUpdate"));
  assert.equal(write?.url.includes("copied-doc"), true);
  assert.equal(write?.url.includes(generalInvoiceTemplate.emoro), false);
  assert.equal(write?.body.includes("subtotal_ex_gst"), false);
  assert.equal(calls.filter((call) => call.url.includes(":batchUpdate")).length, 1);

  calls.length = 0;
  const refused = await createTestGeneralInvoice({
    business: "emoro",
    jobId: "job-1",
    title: "TEST",
    address: "TEST",
    customerName: "",
    invoiceNumber: "EMB_INV_0012",
    type: "general",
    primaryObjective: "",
    tasks: [],
    recommendation: "",
    notesMode: "remove",
    notesText: "",
    amountEx: "",
    token: "access",
    query,
    branchId: "br-soft-paper-a7pdzxfd",
    env: {},
    fetchImpl,
  });
  assert.equal(refused.status, 403);
  assert.equal(calls.length, 0);

  calls.length = 0;
  const deposit = await createTestGeneralInvoice({
    business: "emporo",
    jobId: "job-1",
    title: "TEST",
    address: "TEST",
    customerName: "Test Agency",
    invoiceNumber: "TEST_INV_S008",
    type: "deposit",
    primaryObjective: "",
    tasks: [],
    recommendation: "",
    notesMode: "remove",
    notesText: "",
    scopeArea: "bathroom",
    amountEx: "400",
    token: "access",
    query,
    branchId: "br-soft-paper-a7pdzxfd",
    env: {},
    fetchImpl,
    now: new Date("2026-12-07T00:00:00Z"),
  });
  assert.equal(deposit.body.status, "created");
  const depositCopy = calls.find((call) => call.url.includes("/copy"));
  assert.equal(depositCopy?.url.includes(invoiceTemplateId("emporo", "deposit")), true);
  assert.equal(depositCopy?.url.includes(generalInvoiceTemplate.emporo), false);
  assert.equal(depositCopy?.body.includes("\"parents\":[\"1UiiKRytfOz31cMduyT-4IG5sNjBrxsTd\"]") || depositCopy?.body.includes(draftInvoiceFolder.emporo), true);
  const depositWrite = calls.find((call) => call.url.includes(":batchUpdate"));
  assert.equal(depositWrite?.body.includes("project_total_excl"), false);
  assert.equal(depositWrite?.body.includes("deposit_excl"), false);
  assert.equal(depositWrite?.body.includes("{{scope_area}}"), true);

  calls.length = 0;
  const missing = await createTestGeneralInvoice({
    business: "emoro",
    jobId: "job-1",
    title: "TEST",
    address: "TEST",
    customerName: "",
    invoiceNumber: "TEST_INV_S008",
    type: "fence",
    primaryObjective: "",
    tasks: [],
    recommendation: "",
    notesMode: "remove",
    notesText: "",
    amountEx: "",
    token: "access",
    query,
    branchId: "br-soft-paper-a7pdzxfd",
    env: {},
    fetchImpl,
  });
  assert.equal(missing.body.status, "skipped");
  assert.match(String(missing.body.message), /not found/);
  assert.equal(calls.length, 0);
});

test("each invoice type copies its own template and leaves the money tokens", () => {
  assert.equal(invoiceTemplateId("emoro", "deposit"), "1edNrMt3jONP0bP1BlZFfjnVSd_Wug6tuULLLw20-N-U");
  assert.equal(invoiceTemplateId("emoro", "stage1"), "1F9Sptc3dFBDDhVOwy6-HzLVnXXx7cFiI1sl4F101TDU");
  assert.equal(invoiceTemplateId("emoro", "stage2"), "1aG7FFShkONxCqHjn5p_96w-qO6W-JzkAJKYt1Ha7w-8");
  assert.equal(invoiceTemplateId("emoro", "final"), "1H1y1axDGKBd7YI14ys8vRiDhuuh67GuF6xORPrEtJX4");
  assert.equal(invoiceTemplateId("emporo", "deposit"), "1KMuRBBFq1hMaJOsIXljVymfZALabFfXYDRq39gIXwmI");
  assert.equal(invoiceTemplateId("emporo", "stage1"), "1POgTFzoVl2yBpww23iAYZUl5ze0T90VOXnS9SZ6-tV4");
  assert.equal(invoiceTemplateId("emporo", "stage2"), "1h0PLjjgpS9cHBHkdZDOyLqv-C1I6HGsSDOm_iUrQgiA");
  assert.equal(invoiceTemplateId("emporo", "final"), "1jZt4U4RCFtwjvpJS08UWIgaEJ78xSobLdvDk0MAtIrw");
  assert.equal(invoiceTypeChoice("deposit", null).available, false);
  assert.match(invoiceTypeChoice("stage1", { id: "x", name: "General Tax Invoice" }).note, /not found/);
  assert.equal(invoiceTypeChoice("stage2", { id: "1aG7FFShkONxCqHjn5p_96w-qO6W-JzkAJKYt1Ha7w-8", name: "Emoro Stage 2 Payment_Tax Invoice" }).available, true);
  const deposit = invoiceFillRequests({
    customerName: "Test Agency",
    address: "TEST 1 Test Street",
    invoiceNumber: "TEST_INV_S008",
    issueDate: "2026-12-07",
    dueDate: "2027-01-06",
    primaryObjective: "Mobilise the bathroom.",
    tasks: [],
    recommendation: "",
    notesMode: "remove",
    notesText: "",
    kind: "deposit",
    business: "emoro",
    scopeArea: "bathroom",
  });
  const depositText = deposit.map((request) => `${request.replaceAllText.containsText.text}=${request.replaceAllText.replaceText}`);
  assert.equal(depositText.some((line) => line.startsWith("client_name=")), true);
  assert.equal(depositText.some((line) => line.startsWith("invoice_no=TEST_INV_S008")), true);
  assert.equal(depositText.some((line) => line.includes("TEST_INV_S008_D")), false);
  assert.equal(depositText.some((line) => line.startsWith("{{scope_area}}=bathroom")), true);
  assert.equal(depositText.some((line) => line.startsWith("deposit_due_date=")), true);
  assert.equal(deposit.some((request) => /project_total|deposit_excl|gst_on_deposit|balance_incl/.test(request.replaceAllText.containsText.text)), false);
  const stage = invoiceFillRequests({
    customerName: "Test Agency",
    address: "TEST 1 Test Street",
    invoiceNumber: "TEST_INV_S008",
    issueDate: "2026-12-07",
    dueDate: "2026-12-14",
    primaryObjective: "Rough-in complete.",
    tasks: [],
    recommendation: "",
    notesMode: "remove",
    notesText: "",
    kind: "stage1",
    business: "emoro",
  });
  const stageNames = stage.map((request) => request.replaceAllText.containsText.text);
  assert.equal(stageNames.includes("due_date"), false);
  assert.equal(stageNames.includes("{{job_description}}"), true);
  const cleared = stage.find((request) => request.replaceAllText.containsText.text === "{{stage1_ex_gst}}");
  assert.equal(cleared?.replaceAllText.replaceText, "");
  const dueNow = stage.find((request) => request.replaceAllText.containsText.text === "{{amount_due_now_inc_gst}}");
  assert.equal(dueNow?.replaceAllText.replaceText, "");
  assert.equal(stage.filter((request) => /\{\{stage[1-4]_/.test(request.replaceAllText.containsText.text)).length, 16);
  assert.equal(fillWritesMoney(stage), false);
  assert.deepEqual(priorStageHint([{ number: "TEST_INV_S001", type: "deposit" }, { number: "TEST_INV_S002", type: "general" }, { number: "TEST_INV_S003", type: "stage1" }]), ["Deposit TEST_INV_S001", "Stage 1 TEST_INV_S003"]);
});

test("a stage copy fills 30/30/30/10 from the quote total, and stays blank without one", () => {
  assert.equal(stageScheduleFromEx("", "stage1", { deposit: false, stage1: false }), null);
  assert.equal(depositProjectExFromText("Project Total (Excl. GST): $ project_total_excl"), "");
  assert.equal(depositProjectExFromText("Project Total (Excl. GST): $ 9,750"), "9750");
  const schedule = stageScheduleFromEx("9750", "stage1", { deposit: true, stage1: false });
  assert.ok(schedule);
  assert.equal(schedule.rows[0]?.status, "Paid");
  assert.equal(schedule.rows[0]?.ex, "2,925.00");
  assert.equal(schedule.rows[0]?.gst, "292.50");
  assert.equal(schedule.rows[0]?.inc, "3,217.50");
  assert.equal(schedule.rows[1]?.status, "Due Now");
  assert.equal(schedule.rows[2]?.status, "Pending");
  assert.equal(schedule.rows[3]?.ex, "975.00");
  assert.equal(schedule.rows[3]?.inc, "1,072.50");
  assert.equal(schedule.project.ex, "9,750.00");
  assert.equal(schedule.project.inc, "10,725.00");
  assert.equal(schedule.dueNowInc, "3,217.50");
  const filled = invoiceFillRequests({
    customerName: "Test Agency",
    address: "TEST 97 Invoice Test St, Mitcham",
    invoiceNumber: "TEST_INV_S028",
    issueDate: "2026-12-13",
    dueDate: "2026-12-20",
    primaryObjective: "Rough-in complete.",
    tasks: [],
    recommendation: "",
    notesMode: "remove",
    notesText: "",
    kind: "stage2",
    business: "emoro",
    stage: stageScheduleFromEx("9750", "stage2", { deposit: true, stage1: true }),
  });
  const value = (token: string) => filled.find((request) => request.replaceAllText.containsText.text === token)?.replaceAllText.replaceText;
  assert.equal(value("{{stage1_status}}"), "Paid");
  assert.equal(value("{{stage2_status}}"), "Paid");
  assert.equal(value("{{stage3_status}}"), "Due Now");
  assert.equal(value("{{stage4_status}}"), "Pending");
  assert.equal(value("{{amount_due_now_inc_gst}}"), "3,217.50");
  assert.equal(value("project_total_ex_gst"), "9,750.00");
  assert.equal(value("{{stage1_ex_gst}}")?.includes("$"), false);
  const hint = actionHint("stageAmounts");
  assert.equal(hint.length > 0 && hint.length <= 40, true);
  assert.equal(/make|notion/i.test(hint), false);
  const wizard = readFileSync(new URL("../src/components/jobs/invoice-wizard.tsx", import.meta.url), "utf8");
  assert.equal(wizard.includes('id="stageAmounts"'), true);
  assert.equal(wizard.includes("stageAmountsReady"), true);
});
