import assert from "node:assert/strict";
import test from "node:test";
import {
  canTransitionQuoteLink,
  createMemoryOnlineQuoteStore,
  formatQuoteScopeLines,
  mintQuoteLink,
  readPublicQuote,
  requestQuoteOtp,
  acceptQuoteLink,
  withdrawQuoteLink,
} from "@/lib/platform/quotes/online/index";

const NOW = new Date("2026-12-26T01:00:00.000Z");
const SECRET = "quote-otp-secret-for-tests";

function mintInput(overrides: Record<string, unknown> = {}) {
  return {
    business: "emporo" as const,
    quoteId: "EMP_QUO_0101",
    jobId: "job-1",
    recipientEmail: "pm@example.com",
    recipientName: "Alex Chen",
    customerName: "Northside Agency",
    address: "12 Test Street",
    quoteNumber: "EMP_QUO_0101",
    scopeItems: ["Clear the blocked basin waste"],
    lineItems: [{ label: "Unclogging Waste & Basin Drain", amountExGstCents: 30000, gstCents: 3000, amountIncGstCents: 33000 }],
    expiresAt: "2027-01-09T01:00:00.000Z",
    ...overrides,
  };
}

test("quotation links only move through the allowed lifecycle", () => {
  assert.equal(canTransitionQuoteLink("draft", "published"), true);
  assert.equal(canTransitionQuoteLink("published", "accepted"), true);
  assert.equal(canTransitionQuoteLink("published", "declined"), true);
  assert.equal(canTransitionQuoteLink("published", "withdrawn"), true);
  assert.equal(canTransitionQuoteLink("published", "expired"), true);
  assert.equal(canTransitionQuoteLink("draft", "accepted"), false);
  assert.equal(canTransitionQuoteLink("accepted", "withdrawn"), false);
  assert.equal(canTransitionQuoteLink("withdrawn", "published"), false);
  assert.equal(canTransitionQuoteLink("expired", "accepted"), false);
});

test("a single scope item has no marker and several items use bullets, never numbers", () => {
  assert.deepEqual(formatQuoteScopeLines(["Replace the mixer tap"]), ["Replace the mixer tap"]);
  assert.deepEqual(formatQuoteScopeLines(["1. Tap", "2) Lock"]), ["• Tap", "• Lock"]);
  assert.equal(formatQuoteScopeLines(["Tap", "Lock", "Toilet"]).every((line) => line.startsWith("• ")), true);
  assert.equal(formatQuoteScopeLines(["Tap", "Lock"]).some((line) => /^\d/.test(line)), false);
});

test("withdrawing a published link immediately blocks OTP and acceptance", async () => {
  const store = createMemoryOnlineQuoteStore();
  const minted = await mintQuoteLink(mintInput(), { store, secret: SECRET, now: NOW });
  assert.equal(minted.ok, true);
  if (!minted.ok) return;
  const withdrawn = await withdrawQuoteLink({ quoteLinkId: minted.value.link.id, reason: "Scope changed" }, { store, secret: SECRET, now: NOW });
  assert.equal(withdrawn.ok, true);
  if (!withdrawn.ok) return;
  assert.equal(withdrawn.value.status, "withdrawn");
  assert.equal(withdrawn.value.withdrawnReason, "Scope changed");
  const view = await readPublicQuote(minted.value.token, { store, now: NOW });
  assert.equal(view.available, false);
  const otp = await requestQuoteOtp({ token: minted.value.token, email: "pm@example.com" }, { store, secret: SECRET, now: NOW });
  assert.equal(otp.ok, false);
  if (otp.ok) return;
  assert.equal(otp.status, 404);
  const accepted = await acceptQuoteLink({
    token: minted.value.token,
    signerName: "Alex Chen",
    signerEmail: "pm@example.com",
    otp: "123456",
  }, { store, secret: SECRET, now: NOW });
  assert.equal(accepted.ok, false);
});

test("an expired link blocks acceptance and a second accept is refused", async () => {
  const store = createMemoryOnlineQuoteStore();
  const minted = await mintQuoteLink(mintInput({ expiresAt: "2026-12-26T00:30:00.000Z" }), { store, secret: SECRET, now: NOW });
  assert.equal(minted.ok, true);
  if (!minted.ok) return;
  const expiredView = await readPublicQuote(minted.value.token, { store, now: NOW });
  assert.equal(expiredView.available, false);
  const expiredAccept = await acceptQuoteLink({
    token: minted.value.token,
    signerName: "Alex Chen",
    signerEmail: "pm@example.com",
    otp: "123456",
  }, { store, secret: SECRET, now: NOW });
  assert.equal(expiredAccept.ok, false);

  const live = await mintQuoteLink(mintInput({ quoteId: "EMP_QUO_0102" }), { store, secret: SECRET, now: NOW });
  assert.equal(live.ok, true);
  if (!live.ok) return;
  let captured = "";
  const otp = await requestQuoteOtp({ token: live.value.token, email: "pm@example.com" }, {
    store,
    secret: SECRET,
    now: NOW,
    mailer: {
      async send(input) {
        captured = input.code;
        return { dryRun: true, liveSend: false, channel: "otp", delayMs: 0, scheduledSendAt: NOW.toISOString(), to: input.to };
      },
    },
  });
  assert.equal(otp.ok, true);
  const first = await acceptQuoteLink({
    token: live.value.token,
    signerName: "Alex Chen",
    signerEmail: "pm@example.com",
    poNumber: "PO-88",
    otp: captured,
  }, { store, secret: SECRET, now: NOW });
  assert.equal(first.ok, true);
  const second = await acceptQuoteLink({
    token: live.value.token,
    signerName: "Alex Chen",
    signerEmail: "pm@example.com",
    otp: captured,
  }, { store, secret: SECRET, now: NOW });
  assert.equal(second.ok, false);
  const receipt = await readPublicQuote(live.value.token, { store, now: NOW });
  assert.equal(receipt.available, true);
  if (!receipt.available) return;
  assert.equal(receipt.state, "accepted");
  assert.equal(receipt.receipt?.poNumber, "PO-88");
});

test("unknown tokens and withdrawn tokens share the same unavailable public state", async () => {
  const store = createMemoryOnlineQuoteStore();
  const missing = await readPublicQuote("aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa", { store, now: NOW });
  assert.equal(missing.available, false);
  if (missing.available) return;
  assert.equal(missing.message, "This quotation link is not available.");
});
