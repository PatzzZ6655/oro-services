import assert from "node:assert/strict";
import test from "node:test";
import {
  createMemoryBookingCardStore,
  mintBookingCard,
  readPublicBookingCard,
  reviewBookingReschedule,
  submitBookingReschedule,
} from "@/lib/platform/bookings/card/index";

const NOW = new Date("2026-12-26T01:00:00.000Z");

async function mintCard() {
  const store = createMemoryBookingCardStore();
  const minted = await mintBookingCard({
    business: "emoro",
    jobId: "job-3",
    scheduledStart: "2026-12-28T09:00:00+11:00",
    scheduledEnd: "2026-12-28T10:00:00+11:00",
    tenantEmail: "caroline@example.com",
    tenantFirstName: "Caroline",
    pmEmail: "pm@barryplant.example",
    agencyCompanyName: "Barry Plant",
    propertyAddress: "12 Test Street, Kew",
    workItems: ["Replace the mixer tap"],
  }, { store, now: NOW });
  assert.equal(minted.ok, true);
  if (!minted.ok) throw new Error("mint failed");
  return { store, minted: minted.value };
}

test("a tenant reschedule request stays pending and does not overwrite the booked slot", async () => {
  const { store, minted } = await mintCard();
  const submitted = await submitBookingReschedule({
    token: minted.token,
    slots: [
      { start: "2026-12-29T09:00:00+11:00", end: "2026-12-29T10:00:00+11:00" },
      { start: "2026-12-30T13:00:00+11:00", end: "2026-12-30T14:00:00+11:00" },
    ],
    reason: "Family appointment",
  }, { store, now: NOW });
  assert.equal(submitted.ok, true);
  if (!submitted.ok) return;
  assert.equal(submitted.value.view.available, true);
  if (!submitted.value.view.available) return;
  assert.equal(submitted.value.view.state, "reschedule_requested");
  assert.equal(submitted.value.view.scheduledStart, minted.card.scheduledStart);
  assert.equal(submitted.value.view.scheduledEnd, minted.card.scheduledEnd);
  assert.equal(submitted.value.view.canRequestReschedule, false);
  assert.equal(submitted.value.view.pendingRequest?.reason, "Family appointment");
  const stored = await store.findCardById(minted.card.id);
  assert.equal(stored?.scheduledStart, minted.card.scheduledStart);
  assert.equal(stored?.status, "reschedule_requested");
});

test("a second pending reschedule request is refused", async () => {
  const { store, minted } = await mintCard();
  const first = await submitBookingReschedule({
    token: minted.token,
    slots: [{ start: "2026-12-29T09:00:00+11:00", end: "2026-12-29T10:00:00+11:00" }],
  }, { store, now: NOW });
  assert.equal(first.ok, true);
  const second = await submitBookingReschedule({
    token: minted.token,
    slots: [{ start: "2026-12-30T09:00:00+11:00", end: "2026-12-30T10:00:00+11:00" }],
  }, { store, now: NOW });
  assert.equal(second.ok, false);
  if (second.ok) return;
  assert.equal(second.status, 409);
});

test("staff approval updates the slot and marks the card rescheduled", async () => {
  const { store, minted } = await mintCard();
  const submitted = await submitBookingReschedule({
    token: minted.token,
    slots: [{ start: "2026-12-29T11:00:00+11:00", end: "2026-12-29T12:00:00+11:00" }],
  }, { store, now: NOW });
  assert.equal(submitted.ok, true);
  const reviewed = await reviewBookingReschedule({
    bookingCardId: minted.card.id,
    decision: "approve",
    scheduledStart: "2026-12-29T11:00:00+11:00",
    scheduledEnd: "2026-12-29T12:00:00+11:00",
    actorEmail: "pat@orosvc.com",
  }, { store, now: NOW });
  assert.equal(reviewed.ok, true);
  if (!reviewed.ok) return;
  assert.equal(reviewed.value.card.status, "rescheduled");
  assert.equal(reviewed.value.card.scheduledStart, "2026-12-29T00:00:00.000Z");
  assert.equal(reviewed.value.request.status, "approved");
  assert.equal(reviewed.value.mail.kind, "follow_up");
  assert.equal(reviewed.value.mail.cc, "");
  const view = await readPublicBookingCard(minted.token, { store, now: NOW });
  assert.equal(view.available, true);
  if (!view.available) return;
  assert.equal(view.state, "rescheduled");
  assert.equal(view.canRequestReschedule, true);
});

test("staff decline restores confirmed and keeps the original slot", async () => {
  const { store, minted } = await mintCard();
  await submitBookingReschedule({
    token: minted.token,
    slots: [{ start: "2026-12-29T11:00:00+11:00", end: "2026-12-29T12:00:00+11:00" }],
  }, { store, now: NOW });
  const reviewed = await reviewBookingReschedule({
    bookingCardId: minted.card.id,
    decision: "decline",
    decisionNote: "That window is already booked.",
    actorEmail: "pat@orosvc.com",
  }, { store, now: NOW });
  assert.equal(reviewed.ok, true);
  if (!reviewed.ok) return;
  assert.equal(reviewed.value.card.status, "confirmed");
  assert.equal(reviewed.value.card.scheduledStart, minted.card.scheduledStart);
  assert.equal(reviewed.value.request.status, "declined");
  assert.equal(reviewed.value.mail.cc, "");
});

test("completed and cancelled cards block a tenant reschedule request", async () => {
  const { store, minted } = await mintCard();
  const completed = await store.findCardById(minted.card.id);
  assert.ok(completed);
  await store.updateCard({ ...completed!, status: "completed", updatedAt: NOW.toISOString() });
  const blockedComplete = await submitBookingReschedule({
    token: minted.token,
    slots: [{ start: "2026-12-29T11:00:00+11:00", end: "2026-12-29T12:00:00+11:00" }],
  }, { store, now: NOW });
  assert.equal(blockedComplete.ok, false);

  const again = await mintCard();
  const cancelled = await again.store.findCardById(again.minted.card.id);
  await again.store.updateCard({ ...cancelled!, status: "cancelled", updatedAt: NOW.toISOString() });
  const blockedCancel = await submitBookingReschedule({
    token: again.minted.token,
    slots: [{ start: "2026-12-29T11:00:00+11:00", end: "2026-12-29T12:00:00+11:00" }],
  }, { store: again.store, now: NOW });
  assert.equal(blockedCancel.ok, false);
  if (blockedCancel.ok) return;
  assert.equal(blockedCancel.status, 404);
});
