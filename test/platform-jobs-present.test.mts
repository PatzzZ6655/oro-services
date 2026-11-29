import assert from "node:assert/strict";
import test from "node:test";
import type { MappedContact, MappedInvoice, MappedJob, MappedProperty, MappedQuote } from "@/lib/platform/map";
import { invoiceDueDays, presentBoard, type BoardSource } from "@/lib/platform-jobs/present";

const today = "2026-11-30";

function job(overrides: Partial<MappedJob> & Pick<MappedJob, "notionId" | "status">): MappedJob {
  return {
    business: "emoro",
    title: "Job",
    description: "",
    priority: "",
    contactState: "has_contact",
    propertyId: "",
    customerId: "",
    scheduledAt: "",
    completedAt: "",
    departedAt: "",
    keyPickupOn: "",
    keysReturned: false,
    keysReturnedAt: "",
    keyEmailStatus: "",
    neighbourContacted: "",
    neighbourContactedAt: "",
    rework: false,
    addressUrl: "",
    totalCostIncGst: "",
    createdAt: "",
    contactIds: [],
    address: "1 Street",
    ...overrides,
  };
}

function contact(overrides: Partial<MappedContact> & Pick<MappedContact, "notionId" | "name">): MappedContact {
  return {
    business: "emoro",
    phone: "",
    email: "",
    role: "tenant",
    createdAt: "",
    jobIds: [],
    placeholder: null,
    ...overrides,
  };
}

function invoice(overrides: Partial<MappedInvoice> & Pick<MappedInvoice, "notionId" | "jobId">): MappedInvoice {
  return {
    business: "emoro",
    invoiceNumber: "INV-1",
    propertyId: "",
    customerId: "",
    status: "Sent",
    invoiceType: "Final",
    issueDate: "2026-11-20",
    paidDate: "",
    amountExGst: "800",
    createdAt: "",
    documents: [],
    ...overrides,
  };
}

function emptySource(overrides: Partial<BoardSource> = {}): BoardSource {
  return {
    jobs: [],
    contacts: [],
    customers: [],
    properties: [],
    quotes: [],
    invoices: [],
    warranties: [],
    ...overrides,
  };
}

test("workflow status and invoice money pick the colour", () => {
  assert.equal(invoiceDueDays, 14);
  const read = presentBoard(
    emptySource({
      jobs: [
        job({ notionId: "contacting", status: "Contacting Tenant 1" }),
        job({ notionId: "progress", status: "In Progress (Purchase Material)" }),
        job({ notionId: "scheduled", status: "Time Confirming" }),
        job({ notionId: "quoting-contact", status: "Quoting (Contacting Tenant)" }),
        job({ notionId: "finish", status: "Mark as Job Finish" }),
        job({ notionId: "invoiced", status: "Invoicing" }),
        job({ notionId: "overdue", status: "Invoicing" }),
        job({ notionId: "paid", status: "Invoicing" }),
        job({ notionId: "deposit", status: "In Progress" }),
        job({ notionId: "late-progress", status: "In Progress" }),
        job({ notionId: "unknown", status: "On hold" }),
        job({ notionId: "complete", status: "Complete" }),
      ],
      invoices: [
        invoice({ notionId: "i-open", jobId: "invoiced", issueDate: "2026-11-20", status: "Sent" }),
        invoice({ notionId: "i-late", jobId: "overdue", issueDate: "2026-11-01", status: "Sent", invoiceNumber: "INV-LATE" }),
        invoice({ notionId: "i-paid", jobId: "paid", issueDate: "2026-11-01", paidDate: "2026-11-20", status: "Paid" }),
        invoice({ notionId: "i-deposit", jobId: "deposit", issueDate: "2026-11-01", paidDate: "2026-11-10", status: "Paid" }),
        invoice({ notionId: "i-progress-late", jobId: "late-progress", issueDate: "2026-10-01", status: "Sent", invoiceNumber: "INV-PROGRESS" }),
        invoice({ notionId: "i-complete", jobId: "complete", paidDate: "2026-11-02", status: "Paid", issueDate: "2026-10-01" }),
      ],
    }),
    today,
  );
  const scan = Object.fromEntries(read.jobs.map((row) => [row.id, row.scan]));
  assert.equal(scan.contacting, "contacting_tenant");
  assert.equal(scan.progress, "in_progress");
  assert.equal(scan.scheduled, "scheduled");
  assert.equal(scan["quoting-contact"], "contacting_tenant");
  assert.equal(scan.finish, "to_invoice");
  assert.equal(scan.invoiced, "invoiced");
  assert.equal(scan.overdue, "overdue");
  assert.equal(scan.paid, "paid");
  assert.equal(scan.deposit, "in_progress");
  assert.equal(scan["late-progress"], "overdue");
  assert.equal(scan.unknown, "other");
  assert.equal(scan.complete, "paid");
  assert.deepEqual(read.unmapped, [{ status: "On hold", count: 1 }]);
  assert.equal(read.jobs.find((row) => row.id === "overdue")?.invoice?.number, "INV-LATE");
  assert.equal(read.jobs.find((row) => row.id === "overdue")?.invoice?.dueDate, "2026-11-15");
  assert.equal(read.jobs.find((row) => row.id === "invoiced")?.amountIncGst, 880);
  assert.equal(read.notionCounts.jobs, 12);
  assert.equal(read.jobs.length, 12);
});

test("tenant, agency, address, and amount come from the linked records", () => {
  const tenant: MappedContact = contact({ notionId: "t1", name: "Maya Chen", phone: "0400111201", email: "maya@example.com", role: "tenant" });
  const customer: MappedContact = contact({ notionId: "c1", name: "Harbour Property Group", email: "jobs@example.com", role: "customer" });
  const property: MappedProperty = { notionId: "p1", business: "emoro", address: "14 Docker Street, Richmond VIC 3121", createdAt: "" };
  const quote: MappedQuote = {
    notionId: "q1",
    business: "emoro",
    quoteNumber: "Q-1",
    jobId: "pending",
    propertyId: "",
    customerId: "",
    status: "Approved",
    pricingType: "",
    selectedOption: "",
    issueDate: "2026-11-01",
    quotedAmountExGst: "100",
    optionAMin: "",
    optionAMax: "",
    optionBMin: "",
    optionBMax: "",
    note: "",
    createdAt: "",
    documents: [],
  };
  const read = presentBoard(
    emptySource({
      jobs: [
        job({ notionId: "named", status: "Contacting Tenant 0", contactIds: ["t1"], customerId: "c1", address: "", propertyId: "p1", contactState: "has_contact" }),
        job({ notionId: "pending", status: "Contacting Tenant 0", contactState: "contact_pending", totalCostIncGst: "" }),
        job({ notionId: "vacant", status: "Job Key Appointing", contactState: "vacant_key_pickup", business: "emporo" }),
        job({ notionId: "cost", status: "Quoting", totalCostIncGst: "120.50", address: "9 Road" }),
      ],
      contacts: [tenant],
      customers: [customer],
      properties: [property],
      quotes: [quote],
    }),
    today,
  );
  const named = read.jobs.find((row) => row.id === "named");
  assert.equal(named?.tenantName, "Maya Chen");
  assert.equal(named?.tenantPhone, "0400111201");
  assert.equal(named?.pmName, "Harbour Property Group");
  assert.equal(named?.address, "14 Docker Street, Richmond VIC 3121");
  assert.equal(read.jobs.find((row) => row.id === "pending")?.tenantName, "Unknown");
  assert.equal(read.jobs.find((row) => row.id === "pending")?.amountIncGst, 110);
  assert.equal(read.jobs.find((row) => row.id === "vacant")?.tenantName, "Vacant");
  assert.equal(read.jobs.find((row) => row.id === "vacant")?.contactState, "vacant_key_pickup");
  assert.equal(read.jobs.find((row) => row.id === "cost")?.amountIncGst, 120.5);
  assert.equal(read.jobCounts.emoro, 3);
  assert.equal(read.jobCounts.emporo, 1);
  assert.equal(read.contactCounts.contact_pending, 1);
  assert.equal(read.contactCounts.vacant_key_pickup, 1);
});
