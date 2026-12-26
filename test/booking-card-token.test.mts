import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import {
  BOOKING_TOKEN_BYTES,
  createMemoryBookingCardStore,
  hashBookingToken,
  isBookingTokenShape,
  mintBookingCard,
  mintBookingToken,
  bookingTokenHashesEqual,
  bookingTokenLookupHash,
  readPublicBookingCard,
  revokeBookingCard,
} from "@/lib/platform/bookings/card/index";

const migration = readFileSync(new URL("../db/migrations/058_booking_cards.sql", import.meta.url), "utf8");
const NOW = new Date("2026-12-26T01:00:00.000Z");

test("minted booking tokens are high-entropy, URL-safe, and stored only as SHA-256 hashes", () => {
  const token = mintBookingToken();
  assert.equal(BOOKING_TOKEN_BYTES >= 32, true);
  assert.equal(isBookingTokenShape(token), true);
  assert.equal(token.length >= 43, true);
  assert.match(token, /^[A-Za-z0-9_-]+$/);
  const hash = hashBookingToken(token);
  assert.match(hash, /^[0-9a-f]{64}$/);
  assert.notEqual(hash, token);
  assert.equal(bookingTokenLookupHash(token), hash);
  assert.equal(bookingTokenHashesEqual(hash, hashBookingToken(token)), true);
  assert.notEqual(mintBookingToken(), token);
});

test("token lookup fails closed on missing, short, or tampered values", () => {
  const token = mintBookingToken();
  assert.equal(bookingTokenLookupHash(""), null);
  assert.equal(bookingTokenLookupHash(null), null);
  assert.equal(bookingTokenLookupHash("short"), null);
  assert.equal(bookingTokenLookupHash(`${token}!`), null);
  assert.equal(bookingTokenLookupHash(token.slice(0, 20)), null);
  const tampered = `${token.slice(0, -1)}${token.endsWith("A") ? "B" : "A"}`;
  assert.notEqual(hashBookingToken(tampered), hashBookingToken(token));
  assert.equal(bookingTokenHashesEqual(hashBookingToken(tampered), hashBookingToken(token)), false);
});

test("revoked and unknown booking cards share the same unavailable public state", async () => {
  const store = createMemoryBookingCardStore();
  const minted = await mintBookingCard({
    business: "emoro",
    jobId: "job-1",
    scheduledStart: "2026-12-28T09:00:00+11:00",
    scheduledEnd: "2026-12-28T10:00:00+11:00",
    tenantEmail: "caroline@example.com",
    tenantFirstName: "Caroline Bennetts",
    agencyCompanyName: "Barry Plant - Jane Gao",
    propertyAddress: "12 Test Street, Kew",
    workItems: ["Replace the mixer tap"],
  }, { store, now: NOW });
  assert.equal(minted.ok, true);
  if (!minted.ok) return;
  assert.equal(minted.value.card.tokenHash, hashBookingToken(minted.value.token));
  assert.equal(JSON.stringify(minted.value.card).includes(minted.value.token), false);
  const live = await readPublicBookingCard(minted.value.token, { store, now: NOW });
  assert.equal(live.available, true);
  const revoked = await revokeBookingCard({ bookingCardId: minted.value.card.id }, { store, now: NOW });
  assert.equal(revoked.ok, true);
  const hidden = await readPublicBookingCard(minted.value.token, { store, now: NOW });
  const missing = await readPublicBookingCard("aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa", { store, now: NOW });
  assert.equal(hidden.available, false);
  assert.equal(missing.available, false);
  if (hidden.available || missing.available) return;
  assert.equal(hidden.message, "This booking card is not available.");
  assert.equal(missing.message, hidden.message);
});

test("the booking card migration is additive, hashed, and never applied to production", () => {
  assert.match(migration, /CREATE TABLE IF NOT EXISTS platform\.booking_cards/);
  assert.match(migration, /CREATE TABLE IF NOT EXISTS platform\.booking_reschedule_requests/);
  assert.match(migration, /org_id text NOT NULL DEFAULT 'oro'/);
  assert.match(migration, /legal_entity_id text NOT NULL CHECK \(legal_entity_id IN \('emoro', 'emporo'\)\)/);
  assert.match(migration, /business text NOT NULL CHECK \(business IN \('emoro', 'emporo'\)\)/);
  assert.match(migration, /token_hash text NOT NULL/);
  assert.match(migration, /timezone text NOT NULL DEFAULT 'Australia\/Melbourne'/);
  assert.match(migration, /status IN \('confirmed', 'reschedule_requested', 'rescheduled', 'completed', 'cancelled'\)/);
  assert.match(migration, /status IN \('pending', 'approved', 'declined', 'superseded'\)/);
  assert.match(migration, /never production/);
  assert.match(migration, /does not apply it to Neon/);
  assert.doesNotMatch(migration, /DROP TABLE|DELETE FROM|TRUNCATE|ALTER TABLE/);
  assert.doesNotMatch(migration, /token text NOT NULL/);
  assert.doesNotMatch(migration, /tenant_id text/);
});
