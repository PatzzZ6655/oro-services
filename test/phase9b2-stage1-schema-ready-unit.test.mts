import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import type { Query } from "@/lib/jobs/queries";
import { createInvoiceSendApproval } from "@/lib/platform/gmail-production/approval";
import { claimInvoiceFamilyBarrier } from "@/lib/platform/gmail-production/family-barrier";
import { claimLegacySmtpFamilySend } from "@/lib/platform/gmail-production/legacy-barrier";
import { enqueueProductionGmailSend } from "@/lib/platform/gmail-production/production-send";
import {
  clearStage1SchemaReadyCache,
  detectStage1SchemaReady,
  detectStage1SchemaStatus,
} from "@/lib/platform/gmail-production/schema-ready";
import { readLiveSendGate } from "@/lib/platform/gmail-production/send-gate";
import { invoiceGmailProductionSendEnabled } from "@/lib/platform/gmail-production/flags";

const STAGE1_TABLES = [
  "invoice_send_family_barrier",
  "invoice_gmail_send_attempt_ledger",
  "invoice_send_approval",
  "invoice_send_attachment",
  "invoice_gmail_send_gate",
  "invoice_published_pdf",
] as const;

const ENABLED = {
  INVOICE_GMAIL_PRODUCTION_SEND_ENABLED: "true",
};

function asQuery(impl: (text: string, params?: unknown[]) => Promise<unknown>): Query {
  return impl as Query;
}

function rowsQuery(rows: unknown): Query {
  return asQuery(async () => rows);
}

test("schema-ready source is uncached, single-statement, and checks all six 068 tables", () => {
  const source = readFileSync(new URL("../src/lib/platform/gmail-production/schema-ready.ts", import.meta.url), "utf8");
  assert.equal(source.includes("WeakMap"), false);
  assert.equal(source.includes("42P01"), false);
  assert.match(source, /SELECT count\(\*\) AS present/);
  assert.match(source, /FROM unnest\(\$1::text\[\]\) AS expected\(name\)/);
  assert.match(source, /WHERE to_regclass\('platform\.' \|\| expected\.name\) IS NOT NULL/);
  for (const table of STAGE1_TABLES) {
    assert.match(source, new RegExp(`"${table}"`));
  }
  assert.equal(STAGE1_TABLES.length, 6);
});

test("detectStage1SchemaStatus issues one unnest/to_regclass statement with all six tables", async () => {
  const calls: Array<{ text: string; params?: unknown[] }> = [];
  const query = asQuery(async (text, params) => {
    calls.push({ text, params });
    return [{ present: 6 }];
  });
  assert.equal(await detectStage1SchemaStatus(query), "ready");
  assert.equal(calls.length, 1);
  assert.match(calls[0]!.text, /SELECT count\(\*\) AS present/);
  assert.match(calls[0]!.text, /unnest\(\$1::text\[\]\)/);
  assert.match(calls[0]!.text, /to_regclass\('platform\.' \|\| expected\.name\)/);
  assert.deepEqual(calls[0]!.params, [[...STAGE1_TABLES]]);
});

test("present counts map to absent, partial, ready, and out-of-range error", async () => {
  assert.equal(await detectStage1SchemaStatus(rowsQuery([{ present: 0 }])), "absent");
  assert.equal(await detectStage1SchemaStatus(rowsQuery([{ present: "0" }])), "absent");
  assert.equal(await detectStage1SchemaStatus(rowsQuery([{ present: 6 }])), "ready");
  assert.equal(await detectStage1SchemaStatus(rowsQuery([{ present: "6" }])), "ready");
  assert.equal(await detectStage1SchemaStatus(rowsQuery([{ present: "06" }])), "ready");
  for (const present of [1, 2, 3, 4, 5, "1", "5"]) {
    assert.equal(await detectStage1SchemaStatus(rowsQuery([{ present }])), "partial");
  }
  assert.equal(await detectStage1SchemaStatus(rowsQuery([{ present: 7 }])), "error");
  assert.equal(await detectStage1SchemaStatus(rowsQuery([{ present: "7" }])), "error");
  assert.equal(await detectStage1SchemaReady(rowsQuery([{ present: 6 }])), true);
  assert.equal(await detectStage1SchemaReady(rowsQuery([{ present: 0 }])), false);
  assert.equal(await detectStage1SchemaReady(rowsQuery([{ present: 5 }])), false);
});

test("malformed query results fail closed as error and never as absent", async () => {
  const malformed: unknown[] = [
    undefined,
    null,
    "",
    "6",
    { present: 0 },
    [],
    [{ present: 0 }, { present: 0 }],
    [null],
    [undefined],
    [{}],
    [{ present: "" }],
    [{ present: null }],
    [{ present: undefined }],
    [{ present: Number.NaN }],
    [{ present: Number.POSITIVE_INFINITY }],
    [{ present: -1 }],
    [{ present: "-1" }],
    [{ present: 1.5 }],
    [{ present: "1.5" }],
    [{ present: " 0" }],
    [{ present: "0 " }],
    [{ present: true }],
    [{ present: BigInt(0) }],
    [{ present: [] }],
    [{ count: 0 }],
  ];
  for (const rows of malformed) {
    const status = await detectStage1SchemaStatus(rowsQuery(rows));
    assert.equal(status, "error", `expected error for ${JSON.stringify(rows, (_key, value) => (typeof value === "bigint" ? `${value}n` : value))}`);
    assert.notEqual(status, "absent");
    assert.equal(await detectStage1SchemaReady(rowsQuery(rows)), false);
  }
});

test("thrown DB errors including 42P01 fail closed as error and never as absent", async () => {
  const errors: unknown[] = [
    Object.assign(new Error('relation "platform.invoice_send_family_barrier" does not exist'), { code: "42P01" }),
    Object.assign(new Error("connection lost"), { code: "57P01" }),
    Object.assign(new Error("undefined table"), { code: "42P01" }),
    new Error("lookup failed"),
    "42P01",
    null,
  ];
  for (const error of errors) {
    const query = asQuery(async () => {
      throw error;
    });
    const status = await detectStage1SchemaStatus(query);
    assert.equal(status, "error");
    assert.notEqual(status, "absent");
    assert.equal(await detectStage1SchemaReady(query), false);
  }
});

test("the same Query instance is re-read on every call with no stale cache", async () => {
  let present: unknown = 0;
  const query = asQuery(async () => [{ present }]);
  assert.equal(await detectStage1SchemaStatus(query), "absent");
  present = 6;
  assert.equal(await detectStage1SchemaStatus(query), "ready");
  present = 0;
  assert.equal(await detectStage1SchemaStatus(query), "absent");
  present = 6;
  assert.equal(await detectStage1SchemaStatus(query), "ready");
  present = 5;
  assert.equal(await detectStage1SchemaStatus(query), "partial");
  present = "";
  assert.equal(await detectStage1SchemaStatus(query), "error");
  clearStage1SchemaReadyCache(query);
  present = 6;
  assert.equal(await detectStage1SchemaStatus(query), "ready");
});

test("legacy SMTP and Gmail send gates fail closed on partial, error, and malformed schema reads", async () => {
  const smtp = {
    business: "emoro",
    invoiceId: "inv-unit",
    invoiceNumber: "EMB_INV_UNIT",
    rootInvoiceId: "inv-unit",
  };

  const absent = await claimLegacySmtpFamilySend({ query: rowsQuery([{ present: 0 }]), ...smtp, env: {} });
  assert.equal(absent.ok, true);
  if (absent.ok) assert.equal(absent.skipped, true);

  const absentWithSendOn = await claimLegacySmtpFamilySend({
    query: rowsQuery([{ present: 0 }]),
    ...smtp,
    env: ENABLED,
  });
  assert.equal(absentWithSendOn.ok, false);
  if (!absentWithSendOn.ok) assert.equal(absentWithSendOn.reason, "schema_068_required");

  for (const present of [1, 5, "3"]) {
    const blocked = await claimLegacySmtpFamilySend({ query: rowsQuery([{ present }]), ...smtp, env: {} });
    assert.equal(blocked.ok, false);
    if (!blocked.ok) assert.equal(blocked.reason, "schema_068_partial");
  }

  const malformedSmtp = await claimLegacySmtpFamilySend({ query: rowsQuery([{ present: "" }]), ...smtp, env: {} });
  assert.equal(malformedSmtp.ok, false);
  if (!malformedSmtp.ok) assert.equal(malformedSmtp.reason, "schema_068_error");

  const thrown = asQuery(async () => {
    throw Object.assign(new Error('relation "platform.invoice_send_family_barrier" does not exist'), { code: "42P01" });
  });
  const thrownSmtp = await claimLegacySmtpFamilySend({ query: thrown, ...smtp, env: {} });
  assert.equal(thrownSmtp.ok, false);
  if (!thrownSmtp.ok) assert.equal(thrownSmtp.reason, "schema_068_error");

  const gmailOff = await enqueueProductionGmailSend({
    query: rowsQuery([{ present: 6 }]),
    approvalId: "00000000-0000-4000-8000-000000000001",
    actorEmail: "pat.z@orosvc.com",
    jobId: "job-unit",
    env: {},
  });
  assert.equal(gmailOff.reason, "production_send_off");
  assert.equal(gmailOff.sent, false);
  assert.equal(invoiceGmailProductionSendEnabled({}), false);

  for (const rows of [[{ present: 0 }], [{ present: 5 }], [{ present: "" }], [], [{ present: null }]]) {
    const blocked = await enqueueProductionGmailSend({
      query: rowsQuery(rows),
      approvalId: "00000000-0000-4000-8000-000000000001",
      actorEmail: "pat.z@orosvc.com",
      jobId: "job-unit",
      env: ENABLED,
    });
    assert.equal(blocked.ok, false);
    assert.equal(blocked.sent, false);
    assert.equal(blocked.blocked, true);
  }

  const family = await claimInvoiceFamilyBarrier({
    query: rowsQuery([{ present: 5 }]),
    business: "emoro",
    invoiceId: "inv-unit",
    invoiceNumber: "EMB_INV_UNIT",
    path: "gmail_api_https",
  });
  assert.equal(family.ok, false);
  if (!family.ok) assert.equal(family.reason, "schema_068_required");

  const approval = await createInvoiceSendApproval({
    query: rowsQuery([{ present: 5 }]),
    business: "emoro",
    invoiceId: "inv-unit",
    invoiceNumber: "EMB_INV_UNIT",
    invoiceVersion: "1",
    taxPdfSha256: "a".repeat(64),
    companionPdfSha256: "b".repeat(64),
    fromHeader: "Emoro Building <info.emoro@orosvc.com>",
    toHeader: "zhuyubskl@gmail.com",
    subject: "Tax Invoice",
    bodySha256: "c".repeat(64),
    expiresAt: new Date(Date.now() + 60_000),
    authorizedBy: "pat.z@orosvc.com",
  });
  assert.equal(approval.ok, false);
  if (!approval.ok) assert.equal(approval.reason, "schema_068_required");

  const gate = await readLiveSendGate({ query: rowsQuery([{ present: 5 }]), business: "emoro" });
  assert.equal(gate.sendEnabled, false);
  assert.equal(gate.revoked, true);
});
