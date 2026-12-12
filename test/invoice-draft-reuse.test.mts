import assert from "node:assert/strict";
import test from "node:test";

import { invoiceSendState, refreshInvoiceRecord } from "@/lib/platform/billing/invoice-doc";
import { reusableShadowInvoiceNumber } from "@/lib/platform/billing/quote-store";
import { testBranchId } from "@/lib/platform/automations/types";
import { invoiceDraftReuse, invoicePdfReplaceAllowed, previewInvoiceNumber } from "@/lib/platform/invoices/draft-reuse";
import type { Query } from "@/lib/jobs/queries";

const sent = { invoiceNumber: "TEST_INV_S011", invoiceType: "general", docId: "sent-doc", sent: true };

test("a sent invoice is not reused when the same type is created again", () => {
  const plan = invoiceDraftReuse({
    type: "general",
    rows: [sent, { invoiceNumber: "TEST_INV_S014", invoiceType: "deposit", docId: "deposit-doc", sent: true }],
    notion: { number: "TEST_INV_S011", docId: "sent-doc", invoiceType: "general", status: "Draft", pageId: "old-page" },
  });
  assert.equal(plan.reuseNumber, "");
  assert.equal(plan.existingDocId, "");
  assert.equal(plan.pageId, "");
  assert.equal(invoicePdfReplaceAllowed("TEST_INV_S011_TEST 97_2026-12-12_Emoro Building", "TEST_INV_S015"), false);
  assert.equal(invoicePdfReplaceAllowed("TEST_INV_S015_TEST 97_2026-12-12_Emoro Building", "TEST_INV_S015"), true);
});

test("the wizard number is the number that will be issued", () => {
  assert.equal(previewInvoiceNumber({ reuse: "TEST_INV_S015", gap: "TEST_INV_S019", fresh: "TEST_INV_S020" }), "TEST_INV_S015");
  assert.equal(previewInvoiceNumber({ reuse: "", gap: "TEST_INV_S019", fresh: "TEST_INV_S020" }), "TEST_INV_S019");
  assert.equal(previewInvoiceNumber({ reuse: "", gap: "", fresh: "TEST_INV_S020" }), "TEST_INV_S020");
  assert.equal(previewInvoiceNumber({ reuse: "EMB_INV_0180", gap: "", fresh: "EMB_INV_0181" }), "EMB_INV_0180");
  assert.equal(previewInvoiceNumber({ reuse: "", gap: "", fresh: "EMP_INV_0042" }), "EMP_INV_0042");
});

test("an unsent draft of the same type is reused", () => {
  const plan = invoiceDraftReuse({
    type: "deposit",
    rows: [sent, { invoiceNumber: "TEST_INV_S017", invoiceType: "deposit", docId: "draft-doc", sent: false }],
    notion: { number: "TEST_INV_S017", docId: "draft-doc", invoiceType: "deposit", status: "Draft", pageId: "draft-page" },
  });
  assert.equal(plan.reuseNumber, "TEST_INV_S017");
  assert.equal(plan.existingDocId, "draft-doc");
  assert.equal(plan.pageId, "draft-page");
});

test("a new number is stored on its own row and send can read it", async () => {
  const docs = [{ id: "sent-id", number: "TEST_INV_S011", sent: true }];
  const updates: string[] = [];
  const query = (async (sql: string, params?: readonly unknown[]) => {
    if (sql.includes("to_regclass")) return [{ exists: true }];
    if (sql.includes("UPDATE platform.billing_docs")) {
      updates.push(String(params?.[0] ?? ""));
      return [];
    }
    if (sql.includes("INSERT INTO platform.billing_docs")) {
      const number = params?.map(String).find((item) => /^TEST_INV_S\d+$/.test(item)) ?? "";
      if (number) docs.push({ id: "new-id", number, sent: false });
      return [{ id: "new-id" }];
    }
    if (sql.includes("any_sent")) {
      const number = String(params?.[1] ?? "");
      const row = docs.find((item) => item.number === number);
      return row ? [{ id: row.id, number: row.number, note: row.number, sections: {}, any_sent: row.sent, emailed: row.sent }] : [];
    }
    if (sql.includes("SELECT") && sql.includes("number = $2")) {
      const number = String(params?.[1] ?? "");
      const row = docs.find((item) => item.number === number);
      return row ? [{ id: row.id, number: row.number, sections: {} }] : [];
    }
    return [];
  }) as Query;
  const saved = await refreshInvoiceRecord({
    query,
    branchId: testBranchId,
    env: { PLATFORM_BILLING_SHADOW: "1" },
    business: "emoro",
    jobId: "43491037-f9ca-81fc-83fc-d126f7ef27f0",
    title: "TEST 97",
    address: "TEST 97 Invoice Test St",
    docId: "new-doc",
    figures: { invoiceNumber: "TEST_INV_S015", amountEx: "", amountInc: "", gst: "", dueDate: "2027-01-11" },
  });
  assert.equal(saved.created, true);
  assert.equal(saved.invoiceNumber, "TEST_INV_S015");
  assert.deepEqual(updates, []);
  const state = await invoiceSendState({ query, jobId: "43491037-f9ca-81fc-83fc-d126f7ef27f0", number: "TEST_INV_S015" });
  assert.equal(state?.id, "new-id");
  assert.equal(state?.sent, false);
  const old = await invoiceSendState({ query, jobId: "43491037-f9ca-81fc-83fc-d126f7ef27f0", number: "TEST_INV_S011" });
  assert.equal(old?.sent, true);
});

test("a failed create can use the number that was not stored", async () => {
  const query = (async (sql: string) => {
    if (sql.includes("billing_sequences_shadow")) return [{ next: 16 }];
    if (sql.includes("SELECT number")) return [];
    return [];
  }) as Query;
  assert.equal(await reusableShadowInvoiceNumber(query), "TEST_INV_S015");
  const stored = (async (sql: string) => {
    if (sql.includes("billing_sequences_shadow")) return [{ next: 16 }];
    if (sql.includes("SELECT number")) return [{ number: "TEST_INV_S015" }];
    return [];
  }) as Query;
  assert.equal(await reusableShadowInvoiceNumber(stored), "");
});
