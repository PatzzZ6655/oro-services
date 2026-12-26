import assert from "node:assert/strict";
import test from "node:test";
import {
  filterTrackerJobs,
  groupTrackerCards,
  hidePlaceholderTenant,
  isUrgentJob,
  sortTrackerCards,
  toTrackerJobCard,
} from "@/lib/platform/workbench/job-facade";
import type { JobCoreRecord } from "@/lib/platform/workbench/types";

function job(patch: Partial<JobCoreRecord> & Pick<JobCoreRecord, "jobId" | "business" | "status">): JobCoreRecord {
  return {
    address: "12 River St, Richmond VIC 3121",
    tenantName: "Alysha McKinnon",
    tenantPhone: "0412 345 678",
    updatedAt: "2026-12-26T00:30:00.000Z",
    ...patch,
  };
}

test("placeholder tenants hide name, phone, and the SMS helper", () => {
  assert.equal(hidePlaceholderTenant("Unknown", "0412 345 678"), true);
  assert.equal(hidePlaceholderTenant("Unknow", "0412 345 678"), true);
  assert.equal(hidePlaceholderTenant("Vacant", "0412 345 678"), true);
  assert.equal(hidePlaceholderTenant("Gareth Boyle", "0400 000 000"), true);

  const unknown = toTrackerJobCard(job({ jobId: "u1", business: "emoro", status: "Quoting", tenantName: "Unknown", tenantPhone: "0412 345 678" }));
  assert.equal(unknown.hideTenant, true);
  assert.equal(unknown.tenantFirstName, "");
  assert.equal(unknown.tenantPhone, "");
  assert.equal(unknown.smsHref, "");

  const vacant = toTrackerJobCard(job({ jobId: "v1", business: "emporo", status: "Contacting Tenant 1", tenantName: "Vacant", tenantPhone: "0411 111 111" }));
  assert.equal(vacant.hideTenant, true);
  assert.equal(vacant.smsHref, "");

  const real = toTrackerJobCard(job({ jobId: "r1", business: "emoro", status: "In Progress" }));
  assert.equal(real.hideTenant, false);
  assert.equal(real.tenantFirstName, "Alysha");
  assert.match(real.tenantPhone, /412/);
  assert.match(real.smsHref, /sms\?to=/);
});

test("tracker cards use company and status colours, short maps addresses, and pin urgent jobs", () => {
  const emoro = toTrackerJobCard(job({
    jobId: "e1",
    business: "emoro",
    status: "In Progress",
    priority: "Urgent safety",
    bookingConfirmed: true,
    calendarEventId: "cal-1",
    scheduled: "2026-12-26T09:00:00+11:00",
  }));
  const quoting = toTrackerJobCard(job({ jobId: "e2", business: "emoro", status: "Quoting", address: "8 Bridge Rd, Richmond VIC 3121" }));
  const contacting = toTrackerJobCard(job({ jobId: "p1", business: "emporo", status: "Contacting Tenant 1", address: "44 Church St, Hawthorn VIC 3122" }));

  assert.equal(emoro.companyTone, "ochre");
  assert.equal(contacting.companyTone, "blue");
  assert.match(emoro.statusTone, /violet/);
  assert.match(quoting.statusTone, /sky/);
  assert.match(contacting.statusTone, /amber/);
  assert.equal(emoro.addressDisplay.includes("VIC"), false);
  assert.equal(emoro.addressDisplay.includes("3121"), false);
  assert.match(emoro.mapsHref, /google.com\/maps/);
  assert.equal(emoro.urgent, true);
  assert.equal(isUrgentJob({ priority: "Urgent safety", status: "In Progress" }), true);
  assert.equal(emoro.invoiceHref, "/jobs/invoices/editor");
  assert.equal(emoro.reportHref, "/jobs/reports/plumbing");
  assert.match(emoro.lastUpdatedLabel, /AEDT|AEST/);

  const sorted = sortTrackerCards([quoting, contacting, emoro]);
  assert.equal(sorted[0]?.jobId, "e1");

  const grouped = groupTrackerCards(sorted);
  assert.equal(grouped.some((group) => group.business === "emoro" && group.statusMain === "in_progress"), true);
  assert.equal(grouped.some((group) => group.business === "emporo" && group.statusMain === "contacting"), true);

  const active = filterTrackerJobs([
    job({ jobId: "open", business: "emoro", status: "In Progress" }),
    job({ jobId: "done", business: "emoro", status: "Complete" }),
  ], "all");
  assert.deepEqual(active.map((row) => row.jobId), ["open"]);
});
