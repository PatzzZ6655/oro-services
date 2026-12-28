import assert from "node:assert/strict";
import test from "node:test";
import {
  enqueueA9BControlledSend,
  resetA9BRunScopedSendAttempts,
} from "@/lib/platform/billing/a9b-controlled-send";
import { enqueueEmailOutbox } from "@/lib/platform/outbox/enqueue";
import { cancelEmailOutbox, claimDueEmailOutbox, readEmailOutbox } from "@/lib/platform/outbox/store";
import { UNDO_SEND_WINDOW_MS } from "@/lib/platform/outbox/types";
import { openIsolatedPg } from "./isolated-pg";
import { applyA8MockOutboxFixture } from "./a8-pg-fixture";

const SCHEMA_056 = [
  "056_email_outbox_invoice_lifecycle.sql",
  "063_schema_migration_ledger.sql",
  "064_invoice_lifecycle_backfill_audit.sql",
  "066_invoice_lifecycle_atomic_write.sql",
  "065_invoice_lifecycle_backfill.sql",
] as const;

test("HEAD outbox code runs on 056 schema without 067 and 9B-2 fails closed", async () => {
  resetA9BRunScopedSendAttempts();
  const db = await openIsolatedPg({ migrations: [...SCHEMA_056] });
  await applyA8MockOutboxFixture(db);
  try {
    const now = new Date("2026-12-27T11:00:00.000Z");
    const queued = await enqueueEmailOutbox(db.query, {
      business: "emoro",
      channel: "quotation",
      invoiceId: "compat-1",
      idempotencyKey: "compat-1",
      payload: { recipient: "ops@example.invalid" },
    }, now);
    assert.equal(queued.queued, true);
    const read = await readEmailOutbox(db.query, queued.row!.id);
    assert.equal(read?.status, "queued");
    const canceled = await cancelEmailOutbox(db.query, queued.row!.id, now);
    assert.equal(canceled.ok, true);

    const dueRow = await enqueueEmailOutbox(db.query, {
      business: "emoro",
      channel: "quotation",
      invoiceId: "compat-2",
      idempotencyKey: "compat-2",
      payload: { recipient: "ops@example.invalid" },
    }, now);
    const claimed = await claimDueEmailOutbox(db.query, {
      now: new Date(now.getTime() + UNDO_SEND_WINDOW_MS),
      limit: 5,
    });
    assert.equal(claimed.some((row) => row.id === dueRow.row!.id), true);

    const blocked = await enqueueA9BControlledSend({
      query: db.query,
      env: {
        INVOICE_A9B_CONTROLLED_SEND_ENABLED: "true",
        INVOICE_A9B_ALLOWED_RECIPIENT: "zhuyubskl@gmail.com",
      },
      artifact: {} as never,
      invoice: {
        invoiceId: "compat-a9b",
        invoiceNumber: "TEST_INV_COMPAT",
        business: "emoro",
        amountExGstCents: 1,
        amountIncGstCents: 1,
        jobMarker: "synthetic-a9-test",
        isSyntheticTest: true,
      },
      recipient: "zhuyubskl@gmail.com",
      testRunId: "compat",
    });
    assert.equal(blocked.reason, "schema_067_required");
  } finally {
    await db.close();
  }
});
