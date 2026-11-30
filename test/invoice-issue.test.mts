import assert from "node:assert/strict";
import test from "node:test";
import { productionBranchId, testBranchId } from "@/lib/platform/automations/types";
import { issueDraft } from "@/lib/platform/invoices/issue";
import { exampleIssueJobs, invoiceJobsFromBoard, jobsReadyToInvoice } from "@/lib/platform/invoices/jobs";
import { editAmountPlan, emptyLedger } from "@/lib/platform/invoices/numbering";
import { compareRecentInvoices, compareView, duePolicy, invoiceKindFrom, type RecentInvoice } from "@/lib/platform/invoices/recent";
import type { SampleJob } from "@/lib/platform-jobs/sample";
import { recordShadowInvoice } from "@/lib/platform/invoices/shadow-record";
import type { InvoiceSource } from "@/lib/platform/invoices/tokens";
import type { Query } from "@/lib/jobs/queries";

function listedJob(overrides: Partial<SampleJob>): SampleJob {
  return {
    id: "job",
    business: "emoro",
    address: "1 Test Street",
    tenantName: "No name",
    tenantPhone: "",
    tenantEmail: "",
    notionStatus: "In Progress",
    scan: "in_progress",
    scheduledOn: "",
    pmName: "No agency",
    pmEmail: "",
    amountIncGst: null,
    contactState: "has_contact",
    priority: "",
    rework: false,
    title: "Job",
    description: "Leak",
    completedOn: "",
    departedOn: "",
    keyPickupOn: "",
    keysReturned: false,
    keysReturnedOn: "",
    keyEmailStatus: "",
    neighbourName: "",
    neighbourContacted: "",
    neighbourContactedOn: "",
    quote: null,
    invoice: null,
    warranty: null,
    ...overrides,
  };
}

test("issuing a draft uses the company counter and does not call another system", () => {
  const issued = issueDraft(emptyLedger(), { job: exampleIssueJobs[0]!, kind: "general", amountEx: "1000", who: "Pat", when: "2026-12-01T00:00:00.000Z" });
  assert.equal(issued.ok, true);
  if (!issued.ok) return;
  assert.equal(issued.number, "EMB_INV_0170");
  assert.equal(issued.printed, "EMB_INV_0170");
  assert.equal(issued.external, "none");
  assert.equal(issued.reminderDue, "2027-01-15");
  const plumbing = issueDraft(issued.ledger, { job: { id: "example-emporo", business: "emporo", title: "Example", customer: "Test Client", address: "2 Test St", description: "Leak" }, kind: "deposit", amountEx: "1000", who: "Pat", when: "2026-12-01T00:00:00.000Z" });
  assert.equal(plumbing.ok, true);
  if (!plumbing.ok) return;
  assert.equal(plumbing.number, "EMP_INV_0138");
  assert.equal(plumbing.printed, "EMP_INV_0138_D");
});

test("an unpaid change keeps the number, and a paid or BAS-reported change becomes a credit note", () => {
  const issued = issueDraft(emptyLedger(), { job: exampleIssueJobs[0]!, kind: "final", amountEx: "1000", who: "Pat", when: "2026-12-01T00:00:00.000Z" });
  if (!issued.ok) return;
  const unpaid = editAmountPlan(issued.ledger, { business: "emoro", jobId: issued.number, number: issued.number, newAmount: "1200.00", reason: "Extra", who: "Pat", when: "2026-12-01T01:00:00.000Z", reminderSent: false, issueDate: "2026-12-01" });
  assert.equal(unpaid.plan.version?.revision, 2);
  assert.match(unpaid.plan.reminder, /1200.00/);
  assert.match(unpaid.plan.reminder, /2027-01-15/);
  assert.match(unpaid.plan.reminder, /not called/);
  const paid = { ...unpaid.ledger, versions: unpaid.ledger.versions.map((item) => item.revision === 2 ? { ...item, paid: true } : item) };
  const credited = editAmountPlan(paid, { business: "emoro", jobId: "example-emoro", number: issued.number, newAmount: "900.00", reason: "Paid", who: "Pat", when: "2026-12-01T02:00:00.000Z", reminderSent: false });
  assert.equal(credited.plan.creditNumber, "EMB_CN_0001");
  assert.equal(credited.plan.replacementNumber, "EMB_INV_0171");
  const bas = editAmountPlan(unpaid.ledger, { business: "emoro", jobId: "example-emoro", number: issued.number, newAmount: "800.00", reason: "BAS", who: "Pat", when: "2026-12-01T03:00:00.000Z", reminderSent: false, basReported: true });
  assert.equal(bas.plan.creditNumber, "EMB_CN_0001");
});

test("the last 20 invoices are compared, and the production database is refused", async () => {
  const rows: RecentInvoice[] = Array.from({ length: 25 }, (_, index) => {
    const number = `EMB_INV_${String(index + 1).padStart(4, "0")}`;
    const source: InvoiceSource = { business: "emoro", kind: "general", customerName: "Test Client", address: "1 Test Street", invoiceId: number, issueDate: "2026-11-01", amountExGst: index === 20 ? "" : "1000", scopeArea: "" };
    return { source, doc: { id: number, docId: index === 4 ? "" : "doc", docName: number, docText: `${number} Test Client 1 Test Street 1000.00 2026-12-01` } };
  });
  const report = compareRecentInvoices(rows);
  assert.equal(report.compared, 20);
  assert.equal(report.missing, 1);
  assert.deepEqual(invoiceKindFrom("Final", "EMB_INV_0038_F_F"), { kind: "final", base: "EMB_INV_0038" });
  assert.equal(duePolicy("2026-11-01"), "historical");
  assert.equal(duePolicy("2026-11-29"), "current");
  assert.equal(compareView({ compared: 20, matches: 19, rows: [{ id: "EMB_INV_0160", match: false, status: "mismatch", mismatches: ["due date"], exception: "" }] }).headline, "20 张里 19 张一致");
  const listed = jobsReadyToInvoice([
    listedJob({ id: "old", notionStatus: "Mark as Job Finish", scan: "to_invoice", completedOn: "2026-10-01", address: "1 Old St" }),
    listedJob({ id: "paid", notionStatus: "Invoicing", scan: "paid", completedOn: "2026-12-01" }),
    listedJob({ id: "open", notionStatus: "In Progress", scan: "in_progress", scheduledOn: "2026-12-01" }),
    listedJob({ id: "new", notionStatus: "Invoicing", scan: "invoiced", completedOn: "2026-11-20", address: "9 New St", pmName: "Agency", invoice: { number: "EMB_INV_0169", status: "Sent", invoiceType: "General", issueDate: "2026-11-20", dueDate: "2026-12-20", paidDate: "", amountExGst: 450 } }),
  ]);
  assert.deepEqual(listed.map((job) => job.id), ["new", "old"]);
  assert.equal(listed[0]?.customer, "Agency");
  assert.equal(listed[0]?.amountEx, "450.00");
  assert.equal(invoiceJobsFromBoard({ status: "error" })[0]?.id, exampleIssueJobs[0]?.id);
  assert.equal(invoiceJobsFromBoard({ status: "unconfigured" }).length, 1);
  const calls: string[] = [];
  const query: Query = async (text) => {
    calls.push(text);
    return [];
  };
  const refused = await recordShadowInvoice({ number: "EMB_INV_0170", revision: 1, business: "emoro", amount: "1000.00", reason: "Issue", kind: "invoice", jobId: "job", who: "Pat", what: "issue" }, query, productionBranchId);
  assert.equal(refused.recorded, false);
  assert.equal(calls.length, 0);
  const offline = await recordShadowInvoice({ number: "EMB_INV_0170", revision: 1, business: "emoro", amount: "1000.00", reason: "Issue", kind: "invoice", jobId: "job", who: "Pat", what: "issue" }, null, testBranchId);
  assert.match(offline.reason, /not connected/);
  const saved = await recordShadowInvoice({ number: "EMB_INV_0170", revision: 1, business: "emoro", amount: "1000.00", reason: "Issue", kind: "invoice", jobId: "job", who: "Pat", what: "issue" }, query, testBranchId);
  assert.equal(saved.recorded, true);
  assert.equal(calls.some((sql) => sql.includes("INSERT INTO platform.invoice_versions")), true);
  assert.equal(calls.some((sql) => sql.includes("DROP")), false);
});
