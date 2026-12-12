import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { bookingMail } from "@/lib/job-status/booking-plan";
import { scheduleMailAllowed } from "@/lib/job-status/visit-for";

const inbox = "zhuyubskl@gmail.com";
const phone = "0430016655";

const visit = { id: "visit-2", date: "2026-12-14", time: "09:00", place: "" as const, eventId: "" };

test("a visit defaults to the tenant, a neighbour visit emails only that address, and no email sends nothing", () => {
  const base = {
    action: "add" as const,
    introduced: true,
    notify: true,
    slot: { date: "2026-12-14", time: "09:00" },
    address: "TEST 1 Test Street",
    greeting: "Test",
    tenantEmail: inbox,
    pmEmail: inbox,
    business: "emoro" as const,
    brand: "Emoro Building",
    before: [],
    next: [visit],
  };
  const tenant = bookingMail(base);
  assert.equal(tenant?.to, inbox);
  assert.equal(tenant?.send, true);
  const neighbour = bookingMail({ ...base, audience: "neighbour", neighbourEmail: inbox, mentionTenant: true });
  assert.equal(neighbour?.to, inbox);
  assert.equal(neighbour?.cc, "");
  assert.match(neighbour?.body ?? "", /Test at the property knows about this visit/);
  assert.equal((neighbour?.body ?? "").includes(inbox), false);
  const plain = bookingMail({ ...base, audience: "neighbour", neighbourEmail: inbox, mentionTenant: false });
  assert.equal((plain?.body ?? "").includes("knows about this visit"), false);
  const none = bookingMail({ ...base, audience: "none", notify: true });
  assert.equal(none?.send, false);
  assert.equal(none?.to, "");
  assert.equal(scheduleMailAllowed(phone, inbox), true);
  assert.equal(scheduleMailAllowed(phone, "someone@example.com"), false);
});

test("visit for is one chip row with Skip, and tenants are not written onto a property", () => {
  const panel = readFileSync(new URL("../src/components/jobs/booking-panel.tsx", import.meta.url), "utf8");
  assert.match(panel, /Visit for/);
  assert.match(panel, /Neighbour/);
  assert.match(panel, /No email/);
  assert.match(panel, />\s*Skip\s*</);
  assert.equal(panel.includes("Make"), false);
  assert.equal(panel.includes("Notion"), false);
  const saved = readFileSync(new URL("../src/lib/job-status/booking-apply.ts", import.meta.url), "utf8");
  assert.equal(saved.includes("platform.properties"), false);
  assert.equal(saved.includes("INSERT INTO platform.job_tenants"), false);
});
