import assert from "node:assert/strict";
import test from "node:test";
import { scheduledSendAt } from "@/lib/platform/outbox/schedule";
import {
  QUOTE_OTP_MAX_ATTEMPTS,
  QUOTE_OTP_TTL_MS,
  acceptQuoteLink,
  createDryRunQuoteOtpMailer,
  createMemoryOnlineQuoteStore,
  hashQuoteOtp,
  mintQuoteLink,
  mintQuoteOtpCode,
  quoteOtpMailDelayMs,
  requestQuoteOtp,
  verifyQuoteOtpCode,
} from "@/lib/platform/quotes/online/index";

const NOW = new Date("2026-12-26T01:00:00.000Z");
const SECRET = "quote-otp-secret-for-tests";

async function published() {
  const store = createMemoryOnlineQuoteStore();
  const minted = await mintQuoteLink({
    business: "emoro",
    quoteId: "EMB_QUO_0202",
    recipientEmail: "owner@example.com",
    recipientName: "Sam Lee",
    scopeItems: ["Adjust the laundry door", "Replace the latch"],
    lineItems: [{ label: "Handyman Labour", amountExGstCents: 8000, gstCents: 800, amountIncGstCents: 8800 }],
    expiresAt: "2027-01-09T01:00:00.000Z",
  }, { store, secret: SECRET, now: NOW });
  assert.equal(minted.ok, true);
  if (!minted.ok) throw new Error("mint failed");
  return { store, token: minted.value.token, link: minted.value.link };
}

function capturingMailer(bucket: { code: string; delayMs: number; scheduledSendAt: string }) {
  return {
    async send(input: { to: string; code: string; now: Date }) {
      const planned = await createDryRunQuoteOtpMailer().send({
        to: input.to,
        code: input.code,
        business: "emoro",
        quoteLinkId: "link",
        now: input.now,
      });
      bucket.code = input.code;
      bucket.delayMs = planned.delayMs;
      bucket.scheduledSendAt = planned.scheduledSendAt;
      return planned;
    },
  };
}

test("OTP codes are 6 digits and stored as salted HMAC hashes", () => {
  const code = mintQuoteOtpCode();
  assert.match(code, /^\d{6}$/);
  const hash = hashQuoteOtp(code, SECRET);
  assert.equal(hash.includes(code), false);
  assert.equal(verifyQuoteOtpCode(code, hash, SECRET), true);
  assert.equal(verifyQuoteOtpCode("000000", hash, SECRET), code === "000000");
  assert.equal(verifyQuoteOtpCode(code, hash, "other-secret-value"), false);
});

test("a valid OTP succeeds once and replay fails", async () => {
  const { store, token } = await published();
  const bucket = { code: "", delayMs: -1, scheduledSendAt: "" };
  const requested = await requestQuoteOtp({ token, email: "owner@example.com" }, {
    store,
    secret: SECRET,
    now: NOW,
    mailer: capturingMailer(bucket),
  });
  assert.equal(requested.ok, true);
  if (!requested.ok) return;
  assert.equal(requested.value.mail.delayMs, 0);
  assert.equal(requested.value.mail.dryRun, true);
  assert.equal(requested.value.mail.liveSend, false);
  const accepted = await acceptQuoteLink({
    token,
    signerName: "Sam Lee",
    signerEmail: "owner@example.com",
    otp: bucket.code,
  }, { store, secret: SECRET, now: NOW });
  assert.equal(accepted.ok, true);
  const replay = await acceptQuoteLink({
    token,
    signerName: "Sam Lee",
    signerEmail: "owner@example.com",
    otp: bucket.code,
  }, { store, secret: SECRET, now: NOW });
  assert.equal(replay.ok, false);
});

test("a wrong OTP increments attempts and locks out at the maximum", async () => {
  const { store, token, link } = await published();
  const bucket = { code: "", delayMs: -1, scheduledSendAt: "" };
  await requestQuoteOtp({ token, email: "owner@example.com" }, {
    store,
    secret: SECRET,
    now: NOW,
    mailer: capturingMailer(bucket),
  });
  for (let attempt = 1; attempt <= QUOTE_OTP_MAX_ATTEMPTS; attempt += 1) {
    const wrong = await acceptQuoteLink({
      token,
      signerName: "Sam Lee",
      signerEmail: "owner@example.com",
      otp: "000000" === bucket.code ? "111111" : "000000",
    }, { store, secret: SECRET, now: NOW });
    assert.equal(wrong.ok, false);
    if (wrong.ok) return;
    if (attempt < QUOTE_OTP_MAX_ATTEMPTS) assert.equal(wrong.status, 400);
    else assert.equal(wrong.status, 429);
  }
  const challenge = await store.latestOtp(link.id, "owner@example.com");
  assert.equal(challenge?.attempts, QUOTE_OTP_MAX_ATTEMPTS);
  const locked = await acceptQuoteLink({
    token,
    signerName: "Sam Lee",
    signerEmail: "owner@example.com",
    otp: bucket.code,
  }, { store, secret: SECRET, now: NOW });
  assert.equal(locked.ok, false);
  if (locked.ok) return;
  assert.equal(locked.status, 429);
});

test("an expired OTP fails and a resend inside the cooldown is refused", async () => {
  const { store, token } = await published();
  const bucket = { code: "", delayMs: -1, scheduledSendAt: "" };
  await requestQuoteOtp({ token, email: "owner@example.com" }, {
    store,
    secret: SECRET,
    now: NOW,
    mailer: capturingMailer(bucket),
  });
  const soon = await requestQuoteOtp({ token, email: "owner@example.com" }, {
    store,
    secret: SECRET,
    now: new Date(NOW.getTime() + 10_000),
    mailer: capturingMailer(bucket),
  });
  assert.equal(soon.ok, false);
  if (soon.ok) return;
  assert.equal(soon.status, 429);
  const expired = await acceptQuoteLink({
    token,
    signerName: "Sam Lee",
    signerEmail: "owner@example.com",
    otp: bucket.code,
  }, { store, secret: SECRET, now: new Date(NOW.getTime() + QUOTE_OTP_TTL_MS + 1) });
  assert.equal(expired.ok, false);
});

test("OTP delivery uses the outbox immediate-bypass path with 0 delay", async () => {
  const mail = await createDryRunQuoteOtpMailer().send({
    to: "owner@example.com",
    code: "123456",
    business: "emoro",
    quoteLinkId: "link-1",
    now: NOW,
  });
  assert.equal(mail.channel, "otp");
  assert.equal(mail.delayMs, 0);
  assert.equal(mail.dryRun, true);
  assert.equal(mail.liveSend, false);
  assert.equal(mail.scheduledSendAt, NOW.toISOString());
  assert.equal(scheduledSendAt(NOW, "otp").getTime(), NOW.getTime());
  assert.equal(quoteOtpMailDelayMs(NOW, mail.scheduledSendAt), 0);
  assert.notEqual(scheduledSendAt(NOW, "quotation").getTime(), NOW.getTime());
});
