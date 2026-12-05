import assert from "node:assert/strict";
import test from "node:test";
import { productionBranchId, testBranchId } from "@/lib/platform/automations/types";
import { hiddenPhone, jobChanges, parallelNotionDiff, savedPanelFields, shownFields } from "@/lib/platform/jobs/edit";
import { applyStoredJobs, importUneditedJobs, recordJobEdit } from "@/lib/platform/jobs/shadow-record";
import type { SampleJob } from "@/lib/platform-jobs/sample";
import type { Query } from "@/lib/jobs/queries";

const raw = {
  status: "Invoicing (final)",
  booked: "2026-12-02T02:00:00.000Z",
  description: "Carpet",
  tenantName: "Vacant*",
  tenantPhone: "0400 000 000",
  tenantEmail: "unknown@gmail.com",
  amount: "1000.00",
  keyCollectDate: "",
  keyCollectTime: "",
  keyReturnDate: "",
  keyReturnTime: "",
  waitingDate: "",
  waitingTime: "",
};

function sample(overrides: Partial<SampleJob> = {}): SampleJob {
  return {
    id: "job",
    business: "emoro",
    address: "6 Maple Gr, MITCHAM",
    tenantName: "Daniel Brunt",
    tenantPhone: "0400 111 222",
    tenantEmail: "daniel@example.com",
    notionStatus: "Invoicing (final)",
    scan: "to_invoice",
    scheduledOn: "2026-12-02",
    scheduledStart: "2026-12-02T02:00:00.000Z",
    scheduledEnd: "2026-12-02T03:00:00.000Z",
    calendarEventId: "event",
    emailThreadId: "thread",
    propertyId: "property",
    pmName: "Agency",
    pmEmail: "pm@example.com",
    amountIncGst: null,
    contactState: "has_contact",
    priority: "Low",
    rework: false,
    title: "Maple",
    description: "Carpet",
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
    invoice: { number: "EMB_INV_0169", status: "Sent", invoiceType: "Final", issueDate: "2026-11-29", dueDate: "2026-12-29", paidDate: "", amountExGst: 450 },
    warranty: null,
    ...overrides,
  };
}

test("placeholders stay hidden, and the Notion compare can be switched off", () => {
  assert.equal(shownFields(raw).tenantName, "");
  assert.equal(hiddenPhone("0400 000 000"), true);
  const changes = jobChanges(raw, { ...shownFields(raw), tenantName: "Daniel", status: "Complete" });
  const lines = parallelNotionDiff(changes, true);
  assert.match(lines.join("\n"), /on the Job, not the Property/);
  assert.equal(parallelNotionDiff(changes, false).length, 0);
  assert.equal(jobChanges(raw, shownFields(raw)).length, 0);
  const panel = savedPanelFields({ ...shownFields(raw), booked: "2026-12-08 10:00", tenantPhone: "0430016655" });
  assert.equal(panel.scheduledOn, "2026-12-08");
  assert.equal(panel.scheduledStart, "2026-12-08 10:00");
  assert.equal(panel.tenantPhone, "0430016655");
  assert.equal(savedPanelFields({ ...shownFields(raw), booked: "" }).scheduledOn, "");
});

test("an edited platform job wins, and the production database is refused", async () => {
  const calls: string[] = [];
  const query: Query = async (text) => {
    calls.push(text);
    return [];
  };
  const imported = await importUneditedJobs([sample()], query, testBranchId);
  assert.equal(imported.ok, true);
  assert.equal(calls.some((sql) => sql.includes("edited_at IS NULL")), true);
  assert.equal(calls.some((sql) => sql.includes("platform.job_tenants") && sql.includes("property_id")), false);
  assert.equal(calls.some((sql) => sql.includes("DROP")), false);
  const shown = applyStoredJobs([sample()], [{ id: "job", status: "Complete", booked: "2026-12-03T02:00:00.000Z", description: "Repaired", tenantName: "Daniel", tenantPhone: "0400111222", tenantEmail: "daniel@example.com", amount: "500.00", address: "6 Maple Gr, MITCHAM", keyCollectDate: "", keyCollectTime: "", keyReturnDate: "", keyReturnTime: "", waitingDate: "", waitingTime: "" }]);
  assert.equal(shown[0]?.notionStatus, "Complete");
  assert.equal(shown[0]?.description, "Repaired");
  const row = {
    jobId: "job",
    business: "emoro" as const,
    who: "Pat",
    what: "状态 Status",
    reason: "Done",
    before: "Invoicing (final)",
    after: "Complete",
    title: "Maple",
    address: "6 Maple Gr, MITCHAM",
    fields: { ...shownFields(raw), status: "Complete" },
    priority: "Low",
    contactState: "has_contact" as const,
    rework: false,
    scheduledEnd: "",
    calendarEventId: "",
    emailThreadId: "thread",
    pmEmail: "pm@example.com",
    propertyId: "",
  };
  calls.length = 0;
  const refused = await recordJobEdit(row, query, productionBranchId);
  assert.equal(refused.recorded, false);
  assert.equal(calls.length, 0);
  const offline = await recordJobEdit(row, null, testBranchId);
  assert.match(offline.reason, /not connected/);
  const saved = await recordJobEdit(row, query, testBranchId);
  assert.equal(saved.recorded, true);
  assert.match(calls.at(-1) ?? "", /before_text/);
});
