import assert from "node:assert/strict";
import test from "node:test";
import { chaseDue, chaseWaitMs, emergencyChaseWaitMs, nextStepView } from "@/lib/job-status/chase";
import { bookingMail } from "@/lib/job-status/booking-plan";
import { situationNotionProperties, situationPlan } from "@/lib/jobs-app/situation";
import { exactStatus } from "@/lib/job-status/edit";

const now = new Date("2026-12-06T01:00:00.000Z");
const twoHoursAgo = new Date(now.getTime() - emergencyChaseWaitMs).toISOString();
const justUnder = new Date(now.getTime() - emergencyChaseWaitMs + 60_000).toISOString();

test("each new-job situation maps onto an existing status or leaves the status alone", () => {
  const tenant = situationPlan("tenant", false, true);
  assert.equal(tenant.contactParty, "tenant");
  assert.equal(tenant.status, "");
  assert.equal(tenant.next, "intro");
  assert.equal(tenant.skipIntro, false);
  const noEmail = situationPlan("tenant", false, false);
  assert.equal(noEmail.next, "schedule");
  assert.equal(noEmail.skipIntro, true);
  const vacant = situationPlan("vacant", false, true);
  assert.equal(vacant.status, "Job Key Appointing");
  assert.equal(exactStatus("emoro", vacant.status), "Job Key Appointing");
  assert.equal(exactStatus("emporo", vacant.status), "Job Key Appointing");
  assert.equal(vacant.chase, "none");
  assert.equal(vacant.next, "schedule");
  const landlord = situationPlan("landlord", false, true);
  assert.equal(landlord.contactParty, "landlord");
  assert.equal(landlord.notionParty, "Landlord");
  assert.equal(landlord.status, "");
  assert.equal(landlord.next, "intro");
  const emergency = situationPlan("tenant", true, true);
  assert.equal(emergency.emergency, true);
  assert.equal(emergency.skipIntro, true);
  assert.equal(emergency.chase, "emergency");
  assert.equal(emergency.next, "schedule");
  assert.equal(situationPlan("vacant", true, false).chase, "none");
  const notion = situationNotionProperties(vacant);
  assert.equal((notion.Status as { select: { name: string } }).select.name, "Job Key Appointing");
  assert.equal((notion["Contact Party"] as { select: { name: string } }).select.name, "Tenant");
});

test("an emergency chase is due after two hours and the third step is a draft to the PM", () => {
  assert.equal(chaseDue(twoHoursAgo, "Contacting Tenant 0", "Contacting Tenant 0", now, emergencyChaseWaitMs), true);
  assert.equal(chaseDue(justUnder, "Contacting Tenant 0", "Contacting Tenant 0", now, emergencyChaseWaitMs), false);
  assert.equal(chaseDue(twoHoursAgo, "Contacting Tenant 0", "Contacting Tenant 0", now, chaseWaitMs), false);
  const view = nextStepView({
    jobId: "job-1",
    step: 2,
    statusSnapshot: "Contacting Tenant 0",
    phone: "0430016655",
    tenantName: "Ada",
    address: "1 Test Street",
    brand: "Emoro Building",
    pmEmail: "pm@example.com",
    threadId: "",
    subject: "",
    emergency: true,
  });
  assert.equal(view.kind, "email");
  if (view.kind === "email") {
    assert.equal(view.draft.sends, false);
    assert.equal(view.draft.to, "pm@example.com");
    assert.equal(view.draft.cc, "");
    assert.match(view.draft.body, /emergency at 1 Test Street/);
  }
});

test("an emergency booking email goes to the property manager", () => {
  const mail = bookingMail({
    action: "book",
    introduced: false,
    notify: false,
    slot: { date: "2026-12-08", time: "08:00" },
    address: "1 Test Street",
    greeting: "Ada",
    tenantEmail: "",
    pmEmail: "pm@example.com",
    emergency: true,
    business: "emoro",
    brand: "Emoro Building",
    before: [],
    next: [{ id: "visit-1", date: "2026-12-08", time: "08:00", place: "", eventId: "" }],
  });
  assert.equal(mail?.to, "pm@example.com");
  assert.equal(mail?.send, false);
});
