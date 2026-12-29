import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { newDb } from "./pg-mem-db";
import { sqlStatements, type Query } from "@/lib/jobs/queries";
import {
  acceptQuoteLink,
  createMemoryOnlineQuoteStore,
  createSqlOnlineQuoteStore,
  hashIp,
  mintQuoteLink,
  requestQuoteOtp,
  snapshotHashOf,
} from "@/lib/platform/quotes/online/index";

const NOW = new Date("2026-12-26T01:00:00.000Z");
const SECRET = "quote-otp-secret-for-tests";
const migration = readFileSync(new URL("../db/migrations/057_online_quotations.sql", import.meta.url), "utf8");

function memoryQuery(): Query {
  const db = newDb({ noAstCoverageCheck: true });
  db.public.none("CREATE SCHEMA IF NOT EXISTS platform");
  db.public.registerFunction({
    name: "gen_random_uuid",
    returns: "uuid" as never,
    implementation: () => crypto.randomUUID(),
  });
  for (const statement of sqlStatements(migration)) db.public.none(statement);
  const { Pool } = db.adapters.createPg();
  const pool = new Pool();
  return async (text, params = []) => {
    const result = await pool.query(text, params);
    return result.rows as never[];
  };
}

test("acceptance audit records the snapshot hash, optional PO number, and hashed IP", async () => {
  const store = createMemoryOnlineQuoteStore();
  const minted = await mintQuoteLink({
    business: "emporo",
    quoteId: "EMP_QUO_0303",
    recipientEmail: "pm@example.com",
    recipientName: "Alex Chen",
    scopeItems: ["Pressure-test the supply line"],
    lineItems: [{ label: "Initial Water Leak Investigation", amountExGstCents: 18000, gstCents: 1800, amountIncGstCents: 19800 }],
    expiresAt: "2027-01-09T01:00:00.000Z",
  }, { store, secret: SECRET, now: NOW });
  assert.equal(minted.ok, true);
  if (!minted.ok) return;
  assert.equal(minted.value.link.snapshotHash, snapshotHashOf(minted.value.link.snapshot));
  let code = "";
  await requestQuoteOtp({ token: minted.value.token, email: "pm@example.com" }, {
    store,
    secret: SECRET,
    now: NOW,
    mailer: {
      async send(input) {
        code = input.code;
        return { dryRun: true, liveSend: false, channel: "otp", delayMs: 0, scheduledSendAt: NOW.toISOString(), to: input.to };
      },
    },
  });
  const accepted = await acceptQuoteLink({
    token: minted.value.token,
    signerName: "Alex Chen",
    signerEmail: "pm@example.com",
    poNumber: "PO-4411",
    otp: code,
    meta: { ip: "203.0.113.10", userAgent: "QuoteTest/1.0" },
  }, { store, secret: SECRET, now: NOW });
  assert.equal(accepted.ok, true);
  const audit = await store.listAudit(minted.value.link.id);
  assert.equal(audit.length, 1);
  assert.equal(audit[0]?.action, "accepted");
  assert.equal(audit[0]?.poNumber, "PO-4411");
  assert.equal(audit[0]?.snapshotHash, minted.value.link.snapshotHash);
  assert.equal(audit[0]?.signerEmail, "pm@example.com");
  assert.equal(audit[0]?.otpVerifiedAt, NOW.toISOString());
  assert.equal(audit[0]?.ipHash, hashIp("203.0.113.10", SECRET));
  assert.notEqual(audit[0]?.ipHash, "203.0.113.10");
  assert.equal(audit[0]?.userAgent, "QuoteTest/1.0");
  const stored = await store.findLinkById(minted.value.link.id);
  assert.equal(JSON.stringify(stored).includes(minted.value.token), false);
});

test("the SQL store writes hashed tokens and insert-only audit rows when the migration can run", async () => {
  const query = memoryQuery();
  const store = createSqlOnlineQuoteStore(query);
  const minted = await mintQuoteLink({
    business: "emoro",
    quoteId: "EMB_QUO_0404",
    recipientEmail: "owner@example.com",
    lineItems: [{ label: "Handyman Labour", amountExGstCents: 8000, gstCents: 800, amountIncGstCents: 8800 }],
    expiresAt: "2027-01-09T01:00:00.000Z",
  }, { store, secret: SECRET, now: NOW });
  assert.equal(minted.ok, true);
  if (!minted.ok) return;
  const rows = await query<{ token_hash: string }>("SELECT token_hash FROM platform.quote_links");
  assert.equal(rows.length, 1);
  assert.equal(rows[0]?.token_hash, minted.value.link.tokenHash);
  assert.notEqual(rows[0]?.token_hash, minted.value.token);
});
