import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { decideNativeVoucher } from "@/lib/jobs-app/voucher";
import { thankYouVoucherSentence } from "@/lib/jobs-app/sms";
import { leaveSms } from "@/lib/platform/leave/plan";
import { nativeVouchersAllowed, nativeVouchersEnabled, voucherNoteText } from "@/lib/platform/vouchers/plan";
import { notionVoucherBody } from "@/lib/platform/vouchers/run";

const now = new Date("2026-12-09T00:00:00.000Z");

test("the voucher flag is off unless it is exactly 1, and only the test phone is included", () => {
  assert.equal(nativeVouchersEnabled({}), false);
  assert.equal(nativeVouchersEnabled({ PLATFORM_NATIVE_VOUCHERS: "true" }), false);
  assert.equal(nativeVouchersEnabled({ PLATFORM_NATIVE_VOUCHERS: "1" }), true);
  assert.equal(nativeVouchersAllowed(["0411111111"], { PLATFORM_NATIVE_VOUCHERS: "1" }), false);
  assert.equal(nativeVouchersAllowed(["0430016655"], { PLATFORM_NATIVE_VOUCHERS: "1" }), true);
  assert.equal(nativeVouchersAllowed(["0430016655"], {}), false);
  const body = notionVoucherBody({ code: "EMB-787543", business: "emoro", jobId: "42f91037f9ca8100a6aad3485b787543", address: "1 Native St", names: "Sam", phones: "0411111111", issued: "2026-12-09", expiry: "2027-03-09" });
  const properties = (body.properties ?? {}) as Record<string, { title?: { text: { content: string } }[]; number?: number; select?: { name: string }; date?: { start: string } }>;
  assert.equal(properties.Code?.title?.[0]?.text.content, "EMB-787543");
  assert.equal(properties.Value?.number, 60);
  assert.equal(properties.Status?.select?.name, "Active");
  assert.equal(properties.Issued?.date?.start, "2026-12-09");
  assert.equal(properties.Expiry?.date?.start, "2027-03-09");
  const mapped = notionVoucherBody({ code: "EMB-787543", business: "emoro", jobId: "1cabe1cd-39e0-475a-880c-22de0128d77f", address: "1 Native St", names: "Sam", phones: "0411111111", issued: "2026-12-09", expiry: "2027-03-09", jobUrl: "https://www.notion.so/43c91037f9ca816ba7f1d64dd546d191" });
  const mappedProperties = (mapped.properties ?? {}) as Record<string, { url?: string }>;
  assert.equal(mappedProperties["Job URL"]?.url, "https://www.notion.so/43c91037f9ca816ba7f1d64dd546d191");
});

test("an unknown, used, expired, or void voucher is refused, and a different phone only warns", () => {
  const missing = decideNativeVoucher(null, ["+61430016655"], now);
  assert.equal(missing.ok, false);
  if (!missing.ok) assert.match(missing.message, /not found/);
  const used = decideNativeVoucher({ status: "redeemed", expiresAt: null, phone: "+61430016655" }, ["0430016655"], now);
  assert.equal(used.ok, false);
  if (!used.ok) assert.match(used.message, /already used/);
  const voided = decideNativeVoucher({ status: "void", expiresAt: null, phone: "+61430016655" }, ["0430016655"], now);
  assert.equal(voided.ok, false);
  if (!voided.ok) assert.match(voided.message, /voided/);
  const expired = decideNativeVoucher({ status: "issued", expiresAt: "2026-01-01T00:00:00.000Z", phone: "+61430016655" }, ["0430016655"], now);
  assert.equal(expired.ok, false);
  if (!expired.ok) assert.match(expired.message, /expired/);
  const mismatch = decideNativeVoucher({ status: "issued", expiresAt: "2027-03-09T00:00:00.000Z", phone: "+61430016655" }, ["0411111111"], now);
  assert.equal(mismatch.ok, true);
  if (mismatch.ok) assert.match(mismatch.warning, /does not match/);
  const same = decideNativeVoucher({ status: "issued", expiresAt: "2027-03-09T00:00:00.000Z", phone: "0430 016 655" }, ["+61430016655"], now);
  assert.equal(same.ok, true);
  if (same.ok) assert.equal(same.warning, "");
});

test("the Leave SMS sentence is unchanged, and the library note is additive", () => {
  const sentence = thankYouVoucherSentence("EMB-787543", "9 Mar 2027");
  const sms = leaveSms({
    name: "TEST Lumi Contact",
    brand: "Emoro Building",
    address: "99 Native Test St, Testville",
    outcome: "complete",
    voucher: sentence,
  });
  assert.match(sms, /EMB-787543/);
  assert.match(sms, /Hi TEST,/);
  assert.match(voucherNoteText({ code: "EMB-787543", amount: 60, expiresAt: new Date("2027-03-09T23:59:59.000Z"), status: "issued" }), /Voucher EMB-787543 issued/);
  const sql = readFileSync(new URL("../db/migrations/034_platform_vouchers.sql", import.meta.url), "utf8");
  assert.match(sql, /br-soft-paper-a7pdzxfd/);
  assert.match(sql, /never br-dry-field-a79cq56f/);
  assert.match(sql, /CREATE TABLE IF NOT EXISTS platform\.vouchers/);
  assert.match(sql, /code text PRIMARY KEY/);
  assert.match(sql, /redeemed_job_id/);
});
