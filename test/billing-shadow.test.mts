import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import test from "node:test";
import { classifyJobType } from "@/lib/platform/billing/classify";
import { isShadowEligible } from "@/lib/platform/billing/gate";
import { filterBillingDocs, melbourneStamp, shadowDisplay } from "@/lib/platform/billing/list";
import { depositSplit, fromEx } from "@/lib/platform/billing/money";
import { recordBillingShadow, type BillingShadowInput } from "@/lib/platform/billing/record";
import { proposedJobTypes } from "@/lib/platform/billing/taxonomy";
import { runBillingTee } from "@/lib/platform/billing/tee";
import { invoiceTokensByType, quoteAppPlaceholders, quoteRawStrings } from "@/lib/platform/billing/tokens-contract";
import { productionBranchId, testBranchId } from "@/lib/platform/automations/types";
import { deriveMoney } from "@/lib/platform/invoices/tokens";
import type { Query } from "@/lib/jobs/queries";

const on = { PLATFORM_BILLING_SHADOW: "1" };
const job = { title: "TEST visit", address: "TEST 1 Test Street", phone: "0430016655" };

function shadowDoc(extra: Partial<BillingShadowInput> = {}): BillingShadowInput {
  return {
    kind: "invoice",
    business: "emoro",
    jobId: "job-1",
    job,
    env: on,
    invoiceType: "general",
    sections: { primaryObjective: "First wording" },
    makeHookUsed: true,
    note: "EMB_INV_0001",
    ...extra,
  };
}

function memory() {
  const docs: { id: string; jobId: string; kind: string; invoiceType: string; revision: number; number: string; sections: string; note: string }[] = [];
  const seq = { inv: 1, quote: 1 };
  let installed = true;
  let conflict = false;
  const query = (async (text: string, params: unknown[] = []) => {
    if (text.includes("invoice_sequences")) throw new Error("real counter");
    if (text.includes("to_regclass")) return [{ exists: installed }] as never[];
    if (!installed) throw new Error("platform.billing_docs does not exist");
    const jobId = String(params[1]);
    const kind = String(params[2]);
    const invoiceType = String(params[3] ?? "");
    const key = params[4] === "quote" ? "quote" : "inv";
    const same = docs.filter((row) => row.jobId === jobId && row.kind === kind && row.invoiceType === invoiceType);
    const revision = same.reduce((max, row) => Math.max(max, row.revision), 0) + 1;
    if (conflict || same.some((row) => row.revision === revision)) return [] as never[];
    const allocated = seq[key];
    seq[key] = allocated + 1;
    const id = `doc-${docs.length + 1}`;
    docs.push({
      id,
      jobId,
      kind,
      invoiceType,
      revision,
      number: `${String(params[6])}${String(allocated).padStart(3, "0")}`,
      sections: String(params[9]),
      note: String(params[15]),
    });
    return [{ id }] as never[];
  }) as Query;
  return {
    query,
    docs,
    seq,
    setInstalled(value: boolean) {
      installed = value;
    },
    setConflict(value: boolean) {
      conflict = value;
    },
  };
}

test("the shadow flag is off unless it is exactly 1, and only a test job on the test branch is eligible", () => {
  assert.equal(isShadowEligible({ job, env: {}, branchId: testBranchId }).ok, false);
  assert.equal(isShadowEligible({ job, env: { PLATFORM_BILLING_SHADOW: "0" }, branchId: testBranchId }).ok, false);
  assert.equal(isShadowEligible({ job: { title: "Kitchen tap", address: "9 Hill Court", phone: "0400000000" }, env: on, branchId: testBranchId }).ok, false);
  assert.equal(isShadowEligible({ job, env: on, branchId: productionBranchId }).ok, false);
  assert.equal(isShadowEligible({ job: { address: "TEST 1 Test Street" }, env: on, branchId: testBranchId }).ok, true);
  assert.equal(isShadowEligible({ job: { title: "TEST visit" }, env: on, branchId: testBranchId }).ok, true);
  assert.equal(isShadowEligible({ job: { phone: "0430 016 655" }, env: on, branchId: testBranchId }).ok, true);
});

test("a second submit adds a revision and the shadow counters stay separate", async () => {
  const db = memory();
  const first = await recordBillingShadow(shadowDoc(), db.query, testBranchId);
  const second = await recordBillingShadow(shadowDoc({ sections: { primaryObjective: "Second wording" }, note: "EMB_INV_0002" }), db.query, testBranchId);
  const quote = await recordBillingShadow(shadowDoc({ kind: "quote", invoiceType: null, pricingType: "one", sections: { serviceOverview: "Overview" }, note: "Q-0001" }), db.query, testBranchId);
  assert.equal(first.recorded, true);
  assert.equal(second.recorded, true);
  assert.equal(quote.recorded, true);
  assert.equal(db.docs[0]?.revision, 1);
  assert.equal(db.docs[0]?.sections.includes("First wording"), true);
  assert.equal(db.docs[1]?.revision, 2);
  assert.equal(db.docs[0]?.number, "TEST_INV_S001");
  assert.equal(db.docs[1]?.number, "TEST_INV_S002");
  assert.equal(db.docs[2]?.number, "TEST_Q_S001");
  assert.equal(db.seq.inv, 3);
  assert.equal(db.seq.quote, 2);
  db.setConflict(true);
  const again = await recordBillingShadow(shadowDoc({ sections: { primaryObjective: "Should not replace" } }), db.query, testBranchId);
  assert.equal(again.recorded, false);
  assert.equal(again.reason, "already recorded");
  assert.equal(db.docs.length, 3);
  assert.equal(db.docs[0]?.sections.includes("First wording"), true);
  assert.equal(db.seq.inv, 3);
});

test("billing search matches the quote number, job, or address", () => {
  const docs = [
    { number: "TEST_Q_S004", jobId: "job-1", address: "TEST 1 Test Street", sections: { description: "Kitchen tap" } },
    { number: "TEST_Q_S002", jobId: "job-2", address: "9 Hill Court", sections: { description: "Deck" } },
  ];
  assert.equal(filterBillingDocs(docs, "s004")[0]?.jobId, "job-1");
  assert.equal(filterBillingDocs(docs, "hill")[0]?.number, "TEST_Q_S002");
  assert.equal(filterBillingDocs(docs, "job-1")[0]?.number, "TEST_Q_S004");
  assert.equal(filterBillingDocs(docs, "").length, 2);
});

test("a shadow row shows the TEST quote number and the sent or accepted event", () => {
  assert.deepEqual(shadowDisplay({ number: "", note: "TEST_Q_S002", status: "draft", accepted: true, sent: false }), { number: "TEST_Q_S002", status: "accepted" });
  assert.deepEqual(shadowDisplay({ number: "", note: "TEST_Q_S001", status: "draft", accepted: false, sent: true }), { number: "TEST_Q_S001", status: "sent" });
  assert.deepEqual(shadowDisplay({ number: "TEST_Q_S003", note: "email", status: "draft", accepted: false, sent: false }), { number: "TEST_Q_S003", status: "draft" });
});

test("a known TEST quote number is written on insert and does not use a later update", async () => {
  const calls: { text: string; params: unknown[] }[] = [];
  const query = (async (text: string, params: unknown[] = []) => {
    calls.push({ text, params });
    if (text.includes("to_regclass")) return [{ exists: true }] as never[];
    return [{ id: "doc-1" }] as never[];
  }) as Query;
  const saved = await recordBillingShadow(shadowDoc({ kind: "quote", invoiceType: null, pricingType: "one", number: "TEST_Q_S002", note: "TEST_Q_S002" }), query, testBranchId);
  assert.equal(saved.recorded, true);
  const insert = calls.find((call) => call.text.includes("INSERT INTO platform.billing_docs"));
  assert.equal(insert?.params.at(-1), "TEST_Q_S002");
  assert.equal(insert?.text.includes("WHEN $18 <> '' THEN $18"), true);
  assert.equal(insert?.text.includes("SET number ="), false);
});

test("a missing billing table records nothing", async () => {
  const db = memory();
  db.setInstalled(false);
  let inserts = 0;
  const query = (async (text: string) => {
    if (text.includes("INSERT")) inserts += 1;
    return db.query(text);
  }) as Query;
  const saved = await recordBillingShadow(shadowDoc(), query, testBranchId);
  assert.equal(saved.recorded, false);
  assert.equal(saved.reason, "billing tables not installed");
  assert.equal(inserts, 0);
});

test("gst rounding matches the existing tax invoice tokens, including the deposit split", () => {
  for (const amount of ["297.95", "990.00", "1900.00", "14000.00", "0.01", "3333.33"]) {
    const existing = deriveMoney(amount);
    const next = fromEx(Number(amount));
    assert.ok(existing);
    assert.equal(next.ex, existing?.ex);
    assert.equal(next.gst, existing?.gst);
    assert.equal(next.inc, existing?.inc);
    const half = depositSplit(amount);
    assert.equal(half?.halfEx, existing?.halfEx);
    assert.equal(half?.halfGst, existing?.halfGst);
    assert.equal(half?.halfInc, existing?.halfInc);
  }
});

test("documented make strings are still in the invoice and quote sources", () => {
  const tokens = readFileSync(new URL("../src/lib/platform/invoices/tokens.ts", import.meta.url), "utf8");
  const quote = readFileSync(new URL("../src/lib/jobs-app/quote-doc.ts", import.meta.url), "utf8");
  const placeholders = readFileSync(new URL("../src/lib/jobs-app/draft-copy.ts", import.meta.url), "utf8");
  for (const name of Object.values(invoiceTokensByType).flat()) assert.equal(tokens.includes(name), true, name);
  for (const name of ["customer_name", "property_address", "quote_number", "issue_date", "valid_until"]) {
    assert.equal(quoteRawStrings.includes(name as (typeof quoteRawStrings)[number]), true);
    assert.equal(quote.includes(name), true, name);
  }
  assert.equal(quoteRawStrings.length, 8);
  assert.equal(quoteRawStrings.includes("stimated_total"), true);
  assert.equal(quoteRawStrings.includes("Amount_estimate"), true);
  assert.equal(quoteRawStrings.includes("variation_threshold"), true);
  for (const token of quoteAppPlaceholders) {
    const key = token.slice(2, -2);
    assert.equal(placeholders.includes(key), true, token);
  }
});

test("each proposed job type matches one fake description, and an unknown description does not", () => {
  const samples: Record<string, string> = {
    "plumbing-hot-water": "Install a hot water unit",
    "plumbing-blocked-drain": "Clear a blocked drain",
    "plumbing-toilet": "Replace the toilet cistern",
    "plumbing-tap": "Change the kitchen mixer",
    "plumbing-leak": "A pipe is leaking",
    "plumbing-gas": "Service the gas cooktop",
    "building-roof": "Repair the roof gutter",
    "building-deck": "Oil the deck",
    "building-fence": "Straighten the fence",
    "building-plaster": "Patch the plaster",
    "building-paint": "Interior painting",
    "building-door": "Adjust the door",
    "building-general": "A general repair",
  };
  for (const type of proposedJobTypes) {
    const found = classifyJobType(samples[type.id] ?? "", proposedJobTypes);
    assert.equal(found.jobTypeId, type.id, type.id);
    assert.equal(found.matched.length > 0, true);
  }
  assert.equal(classifyJobType("Hot water is leaking", proposedJobTypes).jobTypeId, "plumbing-hot-water");
  assert.deepEqual(classifyJobType("Weekly garden visit", proposedJobTypes), { jobTypeId: null, matched: [] });
  const sql = readFileSync(new URL("../db/migrations/025_platform_billing.sql", import.meta.url), "utf8");
  assert.match(sql, /taxonomy awaiting Pat's approval/);
  assert.equal(/\bALTER TABLE\b/i.test(sql), false);
  for (const type of proposedJobTypes) {
    assert.equal(sql.includes(`'${type.id}'`), true);
    assert.match(sql, new RegExp(`'${type.id}'[\\s\\S]*'proposed'`));
  }
  const migrate = readFileSync(new URL("../src/lib/platform/parallel/migrate.ts", import.meta.url), "utf8");
  assert.equal(migrate.includes("025_platform_billing"), false);
});

test("a tee does not change the response, and it does not touch the database when it is off or not a test job", async () => {
  let calls = 0;
  const query = (async () => {
    calls += 1;
    return [];
  }) as Query;
  await runBillingTee({
    env: {},
    job,
    branchId: testBranchId,
    query,
    doc: { kind: "invoice", business: "emoro", jobId: "job-1", sections: {}, makeHookUsed: true },
  });
  await runBillingTee({
    env: on,
    job: { title: "Kitchen tap", address: "9 Hill Court", phone: "0400000000" },
    branchId: testBranchId,
    query,
    doc: { kind: "invoice", business: "emoro", jobId: "job-1", sections: {}, makeHookUsed: true },
  });
  assert.equal(calls, 0);
  const body = { ok: true, status: "created", invoiceNumber: "EMB_INV_0001", message: "Word draft is ready." };
  const heard: string[] = [];
  const original = console.error;
  console.error = (line?: unknown) => {
    heard.push(String(line ?? ""));
  };
  const deliver = (flag: string) => {
    const response = body;
    void runBillingTee({
      env: { PLATFORM_BILLING_SHADOW: flag },
      job,
      branchId: testBranchId,
      query: (async () => {
        throw new Error("payload 0430016655");
      }) as Query,
      doc: { kind: "invoice", business: "emoro", jobId: "job-1", sections: { primaryObjective: "TEST" }, makeHookUsed: true, note: body.invoiceNumber },
    });
    return response;
  };
  try {
    const off = deliver("0");
    const live = deliver("1");
    assert.equal(JSON.stringify(off), JSON.stringify(live));
    assert.deepEqual(off, body);
    await new Promise((resolve) => setTimeout(resolve, 20));
    assert.equal(heard.includes("billing shadow Error"), true);
    assert.equal(heard.some((line) => line.includes("0430016655")), false);
  } finally {
    console.error = original;
  }
});

test("billing code does not call make, notion, drive, or quickbooks", () => {
  const dir = new URL("../src/lib/platform/billing/", import.meta.url);
  const files = readdirSync(dir).filter((name) => name.endsWith(".ts"));
  assert.equal(files.length > 0, true);
  for (const name of files) {
    const text = readFileSync(new URL(name, dir), "utf8");
    assert.equal(text.includes("PLATFORM_AUTOMATION_LIVE"), false, name);
    assert.equal(text.includes("invoice_sequences"), false, name);
    assert.equal(/api\.notion\.com|make\.com|quickbooks/i.test(text), false, name);
    if (/googleapis/i.test(text)) {
      assert.match(text, /export/);
      assert.match(text, /application\/pdf/);
      assert.equal(/\/upload|\/trash|\/permissions/.test(text), false, name);
    }
    assert.equal(text.includes("@/lib/jobs-app/webhooks"), false, name);
  }
  const record = readFileSync(new URL("../src/lib/platform/billing/record.ts", import.meta.url), "utf8");
  assert.match(record, /ON CONFLICT/);
  assert.match(record, /billing_sequences_shadow/);
  assert.match(record, /FROM seed/);
  assert.equal(/SET sections/i.test(record), false);
  assert.equal(/\bDELETE\b/i.test(record), false);
  assert.equal(melbourneStamp("2026-12-06T11:45:00.000Z"), "Sun 6 Dec 2026, 10:45 pm");
});
