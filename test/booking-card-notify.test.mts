import assert from "node:assert/strict";
import test from "node:test";
import {
  bookingAgencyCompanyName,
  bookingGreeting,
  bookingNotificationKeepsPolicy,
  createMemoryBookingCardStore,
  formatBookingWorkLines,
  mintBookingCard,
  planBookingNotification,
  updateBookingCardSlot,
} from "@/lib/platform/bookings/card/index";

const NOW = new Date("2026-12-26T01:00:00.000Z");

const card = {
  business: "emoro" as const,
  tenantFirstName: "Caroline Bennetts",
  tenantEmail: "caroline@example.com",
  pmEmail: "pm@barryplant.example",
  agencyCompanyName: "Barry Plant - Jane Gao",
  propertyAddress: "12 Test Street, Kew",
  propertySuburb: "Kew",
  scheduledStart: "2026-12-28T09:00:00+11:00",
  scheduledEnd: "2026-12-28T10:00:00+11:00",
  timezone: "Australia/Melbourne",
  workItems: ["Replace the mixer tap"],
  firstNotificationSentAt: null as string | null,
};

test("the first booking email goes to the tenant, copies the PM, and keeps the 24-hour notice", () => {
  const planned = planBookingNotification({ card, token: "booking-token-example-value-1234567890123" });
  assert.equal(planned.kind, "first_booking");
  assert.equal(planned.to, "caroline@example.com");
  assert.equal(planned.cc, "pm@barryplant.example");
  assert.equal(planned.dryRun, true);
  assert.equal(planned.liveSend, false);
  assert.match(planned.text, /^Hi Caroline,/);
  assert.equal(planned.text.includes("Bennetts"), false);
  assert.match(planned.text, /Work for Barry Plant:/);
  assert.equal(planned.text.includes("Jane Gao"), false);
  assert.match(planned.text, /at least 24 hours beforehand/);
  assert.match(planned.text, /\/b\/booking-token-example-value-1234567890123/);
  assert.equal(planned.text.includes("Replace the mixer tap"), true);
  assert.equal(planned.text.includes("• "), false);
  assert.equal(bookingNotificationKeepsPolicy(planned.text), true);
});

test("a follow-up booking email goes to the tenant only and never drops the 24-hour notice", () => {
  const planned = planBookingNotification({
    card: { ...card, firstNotificationSentAt: NOW.toISOString() },
    kind: "follow_up",
  });
  assert.equal(planned.kind, "follow_up");
  assert.equal(planned.to, "caroline@example.com");
  assert.equal(planned.cc, "");
  assert.equal(planned.text.includes("pm@barryplant.example"), false);
  assert.match(planned.text, /^Hi Caroline,/);
  assert.match(planned.text, /at least 24 hours beforehand/);
  assert.equal(planned.text.includes("Jane Gao"), false);
});

test("tenant greeting uses a first name and agency naming strips the PM person", () => {
  assert.equal(bookingGreeting("Caroline Bennetts"), "Hi Caroline");
  assert.equal(bookingAgencyCompanyName("Barry Plant - Jane Gao"), "Barry Plant");
  assert.equal(bookingAgencyCompanyName("Barry Plant"), "Barry Plant");
});

test("a single work item has no marker and several items use bullets, never numbers", () => {
  assert.deepEqual(formatBookingWorkLines(["Replace the mixer tap"]), ["Replace the mixer tap"]);
  assert.deepEqual(formatBookingWorkLines(["1. Tap", "2) Lock"]), ["• Tap", "• Lock"]);
  assert.equal(formatBookingWorkLines(["Tap", "Lock", "Toilet"]).every((line) => line.startsWith("• ")), true);
  assert.equal(formatBookingWorkLines(["Tap", "Lock"]).some((line) => /^\d/.test(line)), false);
  const multi = planBookingNotification({
    card: { ...card, workItems: ["Tap", "Lock", "Toilet"] },
  });
  assert.match(multi.text, /• Tap\n• Lock\n• Toilet/);
  assert.equal(/\n\d+[.)]/.test(multi.text), false);
});

test("mint stages a dry-run first booking and a later slot update stages a tenant-only follow-up", async () => {
  const store = createMemoryBookingCardStore();
  const minted = await mintBookingCard({
    business: "emporo",
    jobId: "job-2",
    scheduledStart: "2026-12-28T09:00:00+11:00",
    scheduledEnd: "2026-12-28T10:00:00+11:00",
    tenantEmail: "caroline@example.com",
    tenantFirstName: "Caroline Bennetts",
    pmEmail: "pm@barryplant.example",
    agencyCompanyName: "Barry Plant - Jane Gao",
    propertyAddress: "12 Test Street, Kew",
    workItems: ["Clear the blocked basin waste"],
  }, { store, now: NOW });
  assert.equal(minted.ok, true);
  if (!minted.ok) return;
  assert.equal(minted.value.mail?.kind, "first_booking");
  assert.equal(minted.value.mail?.cc, "pm@barryplant.example");
  assert.equal(minted.value.mail?.liveSend, false);
  assert.equal(minted.value.card.agencyCompanyName, "Barry Plant");
  assert.equal(minted.value.card.tenantFirstName, "Caroline");
  const updated = await updateBookingCardSlot({
    bookingCardId: minted.value.card.id,
    scheduledStart: "2026-12-29T13:00:00+11:00",
    scheduledEnd: "2026-12-29T14:00:00+11:00",
  }, { store, now: NOW });
  assert.equal(updated.ok, true);
  if (!updated.ok) return;
  assert.equal(updated.value.mail.kind, "follow_up");
  assert.equal(updated.value.mail.to, "caroline@example.com");
  assert.equal(updated.value.mail.cc, "");
  assert.equal(updated.value.mail.liveSend, false);
  assert.match(updated.value.mail.text, /at least 24 hours beforehand/);
});
