import assert from "node:assert/strict";
import test from "node:test";
import type { Query } from "@/lib/jobs/queries";
import {
  amountSuggestion,
  draftInvoiceFolder,
  fillWritesMoney,
  generalDueDate,
  generalInvoiceFileName,
  generalInvoiceTemplate,
  invoiceCarryBrief,
  invoiceFillRequests,
  withoutMoney,
} from "@/lib/platform/billing/invoice-copy";
import { createTestGeneralInvoice } from "@/lib/platform/drive/invoice-template";
import { invoicePhotoOptionLabel } from "@/lib/jobs-app/photo-facts";
import { invoiceDraftTasks } from "@/lib/platform/billing/quote-flow";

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
    recommendation: "",
    notesMode: "remove",
    notesText: "Do not write this.",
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

test("Create copies the General template into Draft and does not edit the original", async () => {
  const calls: { url: string; method: string; body: string }[] = [];
  const fetchImpl: typeof fetch = async (input, init) => {
    const url = String(input);
    const method = init?.method ?? "GET";
    const body = typeof init?.body === "string" ? init.body : "";
    calls.push({ url, method, body });
    if (url.includes("/copy")) return Response.json({ id: "copied-doc", name: "TEST_INV_S008_TEST 1 Test Street, Testville_2026-12-07_Emoro Building" });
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

  const other = await createTestGeneralInvoice({
    business: "emporo",
    jobId: "job-1",
    title: "TEST",
    address: "TEST",
    customerName: "",
    invoiceNumber: "TEST_INV_S008",
    type: "deposit",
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
  assert.equal(other.body.status, "skipped");
  assert.equal(calls.length, 0);
});
