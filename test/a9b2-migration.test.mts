import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { openIsolatedPg } from "./isolated-pg";

const up = readFileSync(new URL("../db/migrations/067_a9b2_gmail_anti_duplication.sql", import.meta.url), "utf8");
const down = readFileSync(new URL("../db/rollbacks/067_a9b2_gmail_anti_duplication.sql", import.meta.url), "utf8");

async function columnNames(db: Awaited<ReturnType<typeof openIsolatedPg>>): Promise<string[]> {
  const rows = await db.query<{ column_name: string }>(
    `SELECT column_name
       FROM information_schema.columns
      WHERE table_schema = 'platform' AND table_name = 'email_outbox'
      ORDER BY column_name`,
  );
  return rows.map((row) => row.column_name);
}

async function tableExists(db: Awaited<ReturnType<typeof openIsolatedPg>>, name: string): Promise<boolean> {
  const rows = await db.query<{ present: boolean }>(
    `SELECT EXISTS (
       SELECT 1 FROM information_schema.tables
        WHERE table_schema = 'platform' AND table_name = $1
     ) AS present`,
    [name],
  );
  return rows[0]?.present === true;
}

test("067 migration is additive, reversible, and never targets Neon", () => {
  assert.match(up, /never auto-run on production/);
  assert.match(up, /does not apply it to Neon/);
  assert.match(up, /provider_message_id/);
  assert.match(up, /delivered_rfc_message_id/);
  assert.match(up, /logical_send_key/);
  assert.match(up, /email_send_attempt_ledger/);
  assert.match(up, /email_outbox_logical_send_active/);
  assert.match(down, /Local isolated PostgreSQL only/);
  assert.match(down, /Never run against Neon or production/);
});

test("local isolated PostgreSQL applies 067, rolls it back, and re-applies cleanly", async () => {
  const db = await openIsolatedPg({
    migrations: ["056_email_outbox_invoice_lifecycle.sql"],
  });
  try {
    const before = await columnNames(db);
    assert.equal(before.includes("provider_message_id"), false);
    await db.query(up);
    const applied = await columnNames(db);
    for (const column of ["logical_send_key", "provider_message_id", "delivered_rfc_message_id", "transport", "revision_key"]) {
      assert.equal(applied.includes(column), true, column);
    }
    assert.equal(await tableExists(db, "email_send_attempt_ledger"), true);
    assert.equal(await tableExists(db, "email_send_revision_auth"), true);
    const revisionColumns = await db.query<{ column_name: string }>(
      `SELECT column_name FROM information_schema.columns
        WHERE table_schema = 'platform' AND table_name = 'email_send_revision_auth'`,
    );
    for (const column of [
      "approved_live_revision_id",
      "approved_tax_pdf_sha256",
      "approved_companion_pdf_sha256",
      "approved_recipient",
      "consumed_at",
      "consumed_by_outbox_id",
    ]) {
      assert.equal(revisionColumns.some((row) => row.column_name === column), true, column);
    }

    await db.query(down);
    const rolled = await columnNames(db);
    assert.equal(rolled.includes("provider_message_id"), false);
    assert.equal(rolled.includes("logical_send_key"), false);
    assert.equal(await tableExists(db, "email_send_attempt_ledger"), false);

    await db.query(up);
    const reapplied = await columnNames(db);
    assert.equal(reapplied.includes("delivered_rfc_message_id"), true);
    assert.equal(await tableExists(db, "email_send_attempt_ledger"), true);

    await db.query(
      `INSERT INTO platform.email_outbox (
         business, channel, idempotency_key, status, scheduled_send_at, reconciliation_ref, logical_send_key
       ) VALUES ('emoro', 'tax_invoice', 'k1', 'queued', now(), 'oro-outbox:1', 'logical-1')`,
    );
    await assert.rejects(
      () => db.query(`UPDATE platform.email_outbox SET reconciliation_ref = 'changed' WHERE idempotency_key = 'k1'`),
    );
    await db.query(
      `INSERT INTO platform.email_send_attempt_ledger (
         org_id, business, logical_send_key, outbox_id, claim_token, attempt_no, transport
       ) SELECT 'oro', 'emoro', 'logical-1', id, 'claim-1', 1, 'smtp_465' FROM platform.email_outbox WHERE idempotency_key = 'k1'`,
    );
    await assert.rejects(
      () => db.query(`UPDATE platform.email_send_attempt_ledger SET attempt_no = 9`),
    );
  } finally {
    await db.close();
  }
});
