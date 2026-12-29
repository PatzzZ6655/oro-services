import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { newDb } from "./pg-mem-db";
import { sqlStatements, type Query } from "@/lib/jobs/queries";
import { neonPrimaryOn, notionBackupOn } from "@/lib/platform/cutover/flags";
import { backupSkipReason } from "@/lib/platform/cutover/skip";
import { backupKey, enqueueNotionBackup, ensureBackupSchema, listPendingBackups } from "@/lib/platform/cutover/outbox";
import { planBackup, runNotionBackup } from "@/lib/platform/cutover/backup";
import { loadNeonJob, writeNeonJobPatch } from "@/lib/platform/cutover/neon-jobs";
import { nextRealInvoiceNumber } from "@/lib/platform/billing/invoice-number";
import { nextQuoteId } from "@/lib/jobs-app/quote-doc";

const migration = readFileSync(new URL("../db/migrations/046_notion_backup_outbox.sql", import.meta.url), "utf8");

function memoryQuery(): Query {
  const db = newDb({ noAstCoverageCheck: true });
  db.public.none("CREATE SCHEMA IF NOT EXISTS platform");
  let nextId = 1;
  db.public.registerFunction({
    name: "gen_random_uuid",
    returns: "uuid" as never,
    implementation: () => `11111111-1111-4111-8111-${String(nextId++).padStart(12, "0")}`,
    impure: true,
  });
  db.public.none(`CREATE TABLE platform.jobs (
    notion_id text PRIMARY KEY,
    business text NOT NULL,
    title text,
    address text,
    status text,
    status_raw text,
    description text,
    scheduled_at text,
    departed_at text,
    completed_at text,
    key_pickup_on text,
    keys_returned boolean,
    keys_returned_at text,
    key_email_status text,
    neighbour_contacted text,
    contact_party text,
    intro_email_status text,
    email_thread_id text,
    email_msg_id text,
    google_calendar_event_id text,
    notion_created_at timestamptz,
    customer_id text,
    inactive boolean DEFAULT false,
    edited_at timestamptz
  )`);
  db.public.none(`CREATE TABLE platform.contacts (notion_id text PRIMARY KEY, name text, email text)`);
  db.public.none(`CREATE TABLE platform.job_tenants (id text PRIMARY KEY, job_id text, name text, phone text, email text)`);
  for (const statement of sqlStatements(migration)) db.public.none(statement);
  const { Pool } = db.adapters.createPg();
  const pool = new Pool();
  return async (text, params = []) => {
    const result = await pool.query(text, params);
    return result.rows as never[];
  };
}

test("cutover flags stay off unless they are exactly 1, and the live automation flag is not read", () => {
  assert.equal(neonPrimaryOn({}), false);
  assert.equal(neonPrimaryOn({ PLATFORM_NEON_PRIMARY: "true", PLATFORM_AUTOMATION_LIVE: "1" }), false);
  assert.equal(neonPrimaryOn({ PLATFORM_NEON_PRIMARY: "1" }), true);
  assert.equal(notionBackupOn({}), false);
  assert.equal(notionBackupOn({ PLATFORM_NOTION_BACKUP: "1" }), true);
  const flags = readFileSync(new URL("../src/lib/platform/cutover/flags.ts", import.meta.url), "utf8");
  assert.equal(flags.includes("PLATFORM_AUTOMATION_LIVE"), false);
});

test("numbering floors stay in place", () => {
  assert.equal(nextRealInvoiceNumber("emoro", [], 170), "EMB_INV_0200");
  assert.equal(nextRealInvoiceNumber("emporo", [], 138), "EMP_INV_0160");
  assert.equal(nextQuoteId([], "emoro"), "EMB_Q_0090");
  assert.equal(nextQuoteId([], "emporo"), "EMP_Q_0073");
});

test("backup skips locked quotes, invoices, signature files, and the Burgundy Drive job", () => {
  assert.equal(backupSkipReason({ number: "EMB_Q_0064" }, { PLATFORM_TEST_ONLY_JOBS: "0" }), "locked-quote");
  assert.equal(backupSkipReason({ number: "TEST_Q_S002" }, { PLATFORM_TEST_ONLY_JOBS: "0" }), "locked-quote");
  assert.equal(backupSkipReason({ title: "Signature - Emoro" }, { PLATFORM_TEST_ONLY_JOBS: "0" }), "signature");
  assert.equal(backupSkipReason({ title: "TEST LUM-80 depart B" }, { PLATFORM_TEST_ONLY_JOBS: "0" }), "locked-test-visit");
  assert.equal(backupSkipReason({ address: "12 Burgundy Dr" }, { PLATFORM_TEST_ONLY_JOBS: "0" }), "locked-property");
  assert.equal(backupSkipReason({ title: "Sharon White" }, { PLATFORM_TEST_ONLY_JOBS: "0" }), "locked-property");
  assert.equal(backupSkipReason({ number: "EMB_INV_0015" }, { PLATFORM_TEST_ONLY_JOBS: "0" }), "locked-invoice");
  assert.equal(backupSkipReason({ number: "EMB_INV_0069" }, { PLATFORM_TEST_ONLY_JOBS: "0" }), "locked-invoice");
  assert.equal(backupSkipReason({ number: "EMB_INV_0156" }, { PLATFORM_TEST_ONLY_JOBS: "0" }), "locked-invoice");
  assert.equal(backupSkipReason({ title: "Real job", phone: "0411111111" }, { PLATFORM_TEST_ONLY_JOBS: "1" }), "not-test-job");
  assert.equal(backupSkipReason({ title: "TEST tap", phone: "0430016655" }, { PLATFORM_TEST_ONLY_JOBS: "1" }), "");
});

test("Neon primary reads and writes a job without calling Notion", async () => {
  const query = memoryQuery();
  await query(
    `INSERT INTO platform.jobs (notion_id, business, title, address, status, status_raw, description, contact_party)
     VALUES ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'emoro', 'TEST tap', '1 Test St', 'New', 'New Work Order', 'Leaking tap', 'tenant')`,
  );
  await query(`INSERT INTO platform.job_tenants (id, job_id, name, phone, email) VALUES ('t1', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'Sam', '0430016655', 'sam@example.com')`);
  const job = await loadNeonJob("emoro", "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", query);
  assert.equal(job?.title, "TEST tap");
  assert.equal(job?.contacts[0]?.phone, "0430016655");
  const wrote = await writeNeonJobPatch("aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", { Status: { select: { name: "Quoting" } } }, query);
  assert.equal(wrote, true);
  const again = await loadNeonJob("emoro", "aaaaaaaaaaaa4aaa8aaaaaaaaaaaaaaa", query);
  assert.equal(again?.status, "Quoting");
});

test("an own-database job loads a neighbour and a temporary contact with their real roles", async () => {
  const query = memoryQuery();
  await query(`ALTER TABLE platform.contacts ADD COLUMN IF NOT EXISTS business text`);
  await query(`ALTER TABLE platform.contacts ADD COLUMN IF NOT EXISTS phone text`);
  await query(`ALTER TABLE platform.contacts ADD COLUMN IF NOT EXISTS role text`);
  await query(`CREATE TABLE IF NOT EXISTS platform.job_contacts (job_id text, contact_id text, role text)`);
  const jobId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
  await query(
    `INSERT INTO platform.jobs (notion_id, business, title, address, status, status_raw, description, contact_party)
     VALUES ($1, 'emoro', 'TEST tap', '1 Test St', 'Quoting', 'Quoting', 'quote', 'tenant')`,
    [jobId],
  );
  await query(`INSERT INTO platform.job_tenants (id, job_id, name, phone, email) VALUES ('t1', $1, 'Sam', '0430016655', 'sam@example.com')`, [jobId]);
  await query(`INSERT INTO platform.contacts (notion_id, business, name, phone, email, role) VALUES ('n1', 'emoro', 'Next door', '0411111111', '', 'neighbour')`);
  await query(`INSERT INTO platform.contacts (notion_id, business, name, phone, email, role) VALUES ('o1', 'emoro', 'Friend with keys', '0422222222', '', 'other')`);
  await query(`INSERT INTO platform.job_contacts (job_id, contact_id, role) VALUES ($1, 'n1', 'neighbour')`, [jobId]);
  await query(`INSERT INTO platform.job_contacts (job_id, contact_id, role) VALUES ($1, 'o1', 'other')`, [jobId]);
  const job = await loadNeonJob("emoro", jobId, query);
  assert.equal(job?.contacts.find((contact) => contact.pageId === "t1")?.role, "tenant");
  assert.equal(job?.contacts.find((contact) => contact.pageId === "n1")?.role, "neighbour");
  assert.equal(job?.contacts.find((contact) => contact.pageId === "o1")?.role, "other");
  assert.equal(job?.contacts.find((contact) => contact.pageId === "o1")?.name, "Friend with keys");
});

test("an own-database job keeps every linked tenant when job_tenants has only the first", async () => {
  const query = memoryQuery();
  await query(`ALTER TABLE platform.contacts ADD COLUMN IF NOT EXISTS business text`);
  await query(`ALTER TABLE platform.contacts ADD COLUMN IF NOT EXISTS phone text`);
  await query(`ALTER TABLE platform.contacts ADD COLUMN IF NOT EXISTS role text`);
  await query(`CREATE TABLE IF NOT EXISTS platform.job_contacts (job_id text, contact_id text, role text)`);
  const jobId = "43291037f9ca812aa160c198413b3d74";
  await query(
    `INSERT INTO platform.jobs (notion_id, business, title, address, status, status_raw, description, contact_party)
     VALUES ($1, 'emoro', 'TEST Calvin', 'Unit 2/17 Calvin Cr, Doncaster East', 'Quoting', 'Quoting', 'quote for failed items', 'tenant')`,
    [jobId],
  );
  await query(`INSERT INTO platform.job_tenants (id, job_id, name, phone, email) VALUES ('t-marzia', $1, 'Marzia Safarvandi', '+61451091376', 'Marziasafarvandi621@gmail.com')`, [jobId]);
  await query(`INSERT INTO platform.contacts (notion_id, business, name, phone, email, role) VALUES ('c-marzia', 'emoro', 'Marzia Safarvandi', '+61451091376', 'Marziasafarvandi621@gmail.com', 'tenant')`);
  await query(`INSERT INTO platform.contacts (notion_id, business, name, phone, email, role) VALUES ('c-siavash', 'emoro', 'Siavash jafari', '+61452261820', 'Sayan.aa@icloud.com', 'tenant')`);
  await query(`INSERT INTO platform.job_contacts (job_id, contact_id, role) VALUES ($1, 'c-marzia', 'tenant')`, [jobId]);
  await query(`INSERT INTO platform.job_contacts (job_id, contact_id, role) VALUES ($1, 'c-siavash', 'tenant')`, [jobId]);
  const job = await loadNeonJob("emoro", jobId, query);
  const tenants = (job?.contacts ?? []).filter((contact) => contact.role === "tenant");
  assert.equal(tenants.some((contact) => contact.name === "Siavash jafari" && contact.phone === "+61452261820" && contact.email === "Sayan.aa@icloud.com"), true);
  assert.equal(tenants.some((contact) => contact.name === "Marzia Safarvandi"), true);
  const { deskTenantsShown } = await import("@/lib/jobs-app/desk-tenants");
  const shown = deskTenantsShown(job?.contacts ?? []);
  assert.equal(shown.length, 2);
  assert.deepEqual(shown.map((contact) => contact.name).sort(), ["Marzia Safarvandi", "Siavash jafari"]);
});

test("outbox enqueue keeps a later repeat of the same status and a queue failure does not throw", async () => {
  const query = memoryQuery();
  await ensureBackupSchema(query);
  const payload = { properties: { Status: { select: { name: "Quoting" } } }, title: "TEST tap", phone: "0430016655" };
  const first = await enqueueNotionBackup({ kind: "job", notionId: "job-1", payload, subject: { title: "TEST tap", phone: "0430016655" }, query, env: { PLATFORM_TEST_ONLY_JOBS: "1" } });
  const second = await enqueueNotionBackup({ kind: "job", notionId: "job-1", payload, subject: { title: "TEST tap", phone: "0430016655" }, query, env: { PLATFORM_TEST_ONLY_JOBS: "1" } });
  assert.equal(first.queued, true);
  assert.equal(second.queued, true);
  const pending = await listPendingBackups(query);
  assert.equal(pending.length, 2);
  assert.equal(pending[0]?.idempotencyKey.startsWith(backupKey("job", "job-1", payload)), true);
  const broken: Query = async () => {
    throw new Error("database down");
  };
  const failed = await enqueueNotionBackup({ kind: "job", notionId: "job-2", payload, query: broken, env: { PLATFORM_TEST_ONLY_JOBS: "0" } });
  assert.equal(failed.queued, false);
  assert.equal(failed.skipped, "enqueue-failed");
});

test("dry run lists patches and does not call Notion, and a failed patch stays in the outbox", async () => {
  const query = memoryQuery();
  await enqueueNotionBackup({
    kind: "job",
    notionId: "job-1",
    payload: { properties: { Status: { select: { name: "Quoting" } } }, title: "TEST tap", phone: "0430016655" },
    subject: { title: "TEST tap", phone: "0430016655" },
    query,
    env: { PLATFORM_TEST_ONLY_JOBS: "1" },
  });
  let calls = 0;
  const dry = await runNotionBackup({
    query,
    dryRun: true,
    env: { PLATFORM_NOTION_BACKUP: "1", PLATFORM_TEST_ONLY_JOBS: "1" },
    token: "token",
    fetchImpl: async () => {
      calls += 1;
      return new Response("{}", { status: 200 });
    },
  });
  assert.equal(dry.dryRun, true);
  assert.equal(dry.wrote, false);
  assert.equal(calls, 0);
  assert.equal(dry.planned[0]?.action, "patch");
  const failed = await runNotionBackup({
    query,
    dryRun: false,
    env: { PLATFORM_NOTION_BACKUP: "1", PLATFORM_TEST_ONLY_JOBS: "1" },
    token: "token",
    fetchImpl: async () => new Response("no", { status: 502 }),
  });
  assert.equal(failed.failed, 1);
  const pending = await listPendingBackups(query);
  assert.equal(pending[0]?.status, "failed");
  assert.match(pending[0]?.lastError ?? "", /502/);
});

test("a successful backup patches Notion once and a skipped locked row is not patched", async () => {
  const query = memoryQuery();
  await enqueueNotionBackup({
    kind: "job",
    notionId: "job-ok",
    payload: { properties: { Status: { select: { name: "Quoting" } } }, title: "TEST tap", phone: "0430016655" },
    subject: { title: "TEST tap", phone: "0430016655" },
    query,
    env: { PLATFORM_TEST_ONLY_JOBS: "1" },
  });
  await query(
    `INSERT INTO platform.notion_backup_outbox (kind, business, notion_id, idempotency_key, payload, status)
     VALUES ('quote', 'emoro', 'quote-locked', 'locked', '{"properties":{"Status":{"select":{"name":"Sent"}}},"number":"EMB_Q_0064"}'::jsonb, 'pending')`,
  );
  const bodies: string[] = [];
  const result = await runNotionBackup({
    query,
    dryRun: false,
    env: { PLATFORM_NOTION_BACKUP: "1", PLATFORM_TEST_ONLY_JOBS: "0" },
    token: "token",
    fetchImpl: async (_input, init) => {
      bodies.push(String(init?.body ?? ""));
      return new Response("{}", { status: 200 });
    },
  });
  assert.equal(result.done, 1);
  assert.equal(result.skipped, 1);
  assert.equal(bodies.length, 1);
  assert.match(bodies[0] ?? "", /Quoting/);
  assert.equal(planBackup({
    id: "1",
    kind: "quote",
    business: "emoro",
    notionId: "quote-locked",
    idempotencyKey: "locked",
    payload: { properties: { Status: { select: { name: "Sent" } } }, number: "EMB_Q_0064" },
    status: "pending",
    attempts: 0,
    lastError: "",
    createdAt: "2026-12-10T00:00:00.000Z",
  }, { PLATFORM_TEST_ONLY_JOBS: "0" }).action, "skip");
});

test("the backup migration is additive and the cron route stays off Vercel cron", () => {
  assert.match(migration, /platform\.notion_backup_outbox/);
  assert.doesNotMatch(migration, /DROP TABLE|ALTER TABLE|DELETE FROM/);
  assert.equal(/CREATE TABLE[\s\S]*price_index|CREATE TABLE[\s\S]*price_reference_stats/.test(migration), false);
  const route = readFileSync(new URL("../src/app/api/platform/notion-backup/route.ts", import.meta.url), "utf8");
  const vercel = readFileSync(new URL("../vercel.json", import.meta.url), "utf8");
  assert.match(route, /CRON_SECRET/);
  assert.match(route, /dry_run/);
  assert.equal(vercel.includes("notion-backup"), false);
  const warrantyKind = readFileSync(new URL("../db/migrations/050_warranty_backup_kind.sql", import.meta.url), "utf8");
  assert.match(warrantyKind, /warranty/);
  assert.doesNotMatch(warrantyKind, /DROP TABLE|DELETE FROM/);
  const job = readFileSync(new URL("../src/lib/jobs-app/job-record.ts", import.meta.url), "utf8");
  assert.match(job, /neonPrimaryOn/);
  assert.match(job, /enqueueNotionBackup/);
});

test("a post-cutoff job is queued even when the caller omitted the creation time", async () => {
  const query = memoryQuery();
  await query(
    `INSERT INTO platform.jobs (notion_id, business, title, notion_created_at) VALUES ('job-after', 'emoro', 'Kitchen tap', '2026-12-10T01:00:00.000Z')`,
  );
  const queued = await enqueueNotionBackup({
    kind: "job",
    notionId: "job-after",
    payload: { properties: { Status: { select: { name: "Waiting" } } } },
    query,
    env: { PLATFORM_TEST_ONLY_JOBS: "1" },
  });
  assert.equal(queued.queued, true);
  const pending = await listPendingBackups(query);
  assert.equal(pending.length, 1);
});

test("returning to an earlier status queues another backup", async () => {
  const query = memoryQuery();
  const subject = { title: "TEST tap", phone: "0430016655" };
  const env = { PLATFORM_TEST_ONLY_JOBS: "1" };
  await enqueueNotionBackup({ kind: "job", notionId: "job-1", payload: { properties: { Status: { select: { name: "In Progress" } } } }, subject, query, env });
  await enqueueNotionBackup({ kind: "job", notionId: "job-1", payload: { properties: { Status: { select: { name: "Waiting" } } } }, subject, query, env });
  await enqueueNotionBackup({ kind: "job", notionId: "job-1", payload: { properties: { Status: { select: { name: "In Progress" } } } }, subject, query, env });
  const pending = await listPendingBackups(query);
  assert.equal(pending.length, 3);
});

test("failed backups past the retry limit do not hide a newer pending backup", async () => {
  const query = memoryQuery();
  for (let index = 0; index < 20; index += 1) {
    await query(
      `INSERT INTO platform.notion_backup_outbox (kind, business, notion_id, idempotency_key, payload, status, attempts)
       VALUES ('job', 'emoro', $1, $2, '{}'::jsonb, 'failed', 8)`,
      [`old-${index}`, `failed-${index}`],
    );
  }
  await enqueueNotionBackup({
    kind: "job",
    notionId: "job-new",
    payload: { properties: { Status: { select: { name: "Waiting" } } }, title: "TEST tap", phone: "0430016655" },
    subject: { title: "TEST tap", phone: "0430016655" },
    query,
    env: { PLATFORM_TEST_ONLY_JOBS: "1" },
  });
  const pending = await listPendingBackups(query);
  assert.equal(pending.length, 1);
  assert.equal(pending[0]?.notionId, "job-new");
});

test("a backup patch replaces a local relation id with the mapped Notion id", async () => {
  const query = memoryQuery();
  await query(`CREATE TABLE IF NOT EXISTS platform.job_edits (id text PRIMARY KEY, job_id text, business text, actor text, action text, reason text, before_text text, after_text text, at timestamptz DEFAULT now())`);
  await query(
    `INSERT INTO platform.job_edits (id, job_id, business, actor, action, reason, before_text, after_text)
     VALUES ('notion-page-id:local-customer', 'local-customer', '', 'platform', 'notion-page-id', '', 'notion-customer', 'notion-customer')`,
  );
  await enqueueNotionBackup({
    kind: "job",
    notionId: "job-rel",
    payload: { properties: { Customer: { relation: [{ id: "local-customer" }] } }, title: "TEST tap", phone: "0430016655" },
    subject: { title: "TEST tap", phone: "0430016655" },
    query,
    env: { PLATFORM_TEST_ONLY_JOBS: "1" },
  });
  const bodies: string[] = [];
  const result = await runNotionBackup({
    query,
    dryRun: false,
    env: { PLATFORM_NOTION_BACKUP: "1", PLATFORM_TEST_ONLY_JOBS: "1" },
    token: "token",
    fetchImpl: async (_input, init) => {
      bodies.push(String(init?.body ?? ""));
      return new Response("{}", { status: 200 });
    },
  });
  assert.equal(result.done, 1);
  assert.match(bodies[0] ?? "", /notion-customer/);
  assert.equal((bodies[0] ?? "").includes("local-customer"), false);
});

test("a voucher relation uses the mapped Notion job and does not send an unmapped local id", async () => {
  const query = memoryQuery();
  await query(`CREATE TABLE IF NOT EXISTS platform.job_edits (id text PRIMARY KEY, job_id text, business text, actor text, action text, reason text, before_text text, after_text text, at timestamptz DEFAULT now())`);
  await query(
    `INSERT INTO platform.job_edits (id, job_id, business, actor, action, reason, before_text, after_text)
     VALUES ('notion-page-id:1cabe1cd-39e0-475a-880c-22de0128d77f', '1cabe1cd-39e0-475a-880c-22de0128d77f', '', 'platform', 'notion-page-id', '', '43c91037-f9ca-816b-a7f1-d64dd546d191', '43c91037-f9ca-816b-a7f1-d64dd546d191')`,
  );
  await enqueueNotionBackup({
    kind: "job",
    notionId: "EMB-TEST",
    payload: {
      create: {
        databaseId: "voucher-db",
        localId: "EMB-TEST",
        properties: { "Job (Emoro)": { relation: [{ id: "1cabe1cd-39e0-475a-880c-22de0128d77f" }] } },
      },
      title: "TEST tap",
      phone: "0430016655",
    },
    subject: { title: "TEST tap", phone: "0430016655" },
    query,
    env: { PLATFORM_TEST_ONLY_JOBS: "1" },
  });
  const bodies: string[] = [];
  const mapped = await runNotionBackup({
    query,
    dryRun: false,
    env: { PLATFORM_NOTION_BACKUP: "1", PLATFORM_TEST_ONLY_JOBS: "1" },
    token: "token",
    fetchImpl: async (_input, init) => {
      bodies.push(String(init?.body ?? ""));
      return new Response(JSON.stringify({ id: "voucher-page" }), { status: 200 });
    },
  });
  assert.equal(mapped.done, 1);
  assert.match(bodies[0] ?? "", /43c91037-f9ca-816b-a7f1-d64dd546d191/);
  assert.equal((bodies[0] ?? "").includes("1cabe1cd-39e0-475a-880c-22de0128d77f"), false);

  const bare = memoryQuery();
  await enqueueNotionBackup({
    kind: "job",
    notionId: "EMB-BARE",
    payload: {
      create: {
        databaseId: "voucher-db",
        localId: "EMB-BARE",
        properties: { "Job (Emoro)": { relation: [{ id: "1cabe1cd-39e0-475a-880c-22de0128d77f" }] } },
      },
      title: "TEST tap",
      phone: "0430016655",
    },
    subject: { title: "TEST tap", phone: "0430016655" },
    query: bare,
    env: { PLATFORM_TEST_ONLY_JOBS: "1" },
  });
  const bareBodies: string[] = [];
  await runNotionBackup({
    query: bare,
    dryRun: false,
    env: { PLATFORM_NOTION_BACKUP: "1", PLATFORM_TEST_ONLY_JOBS: "1" },
    token: "token",
    fetchImpl: async (_input, init) => {
      bareBodies.push(String(init?.body ?? ""));
      return new Response(JSON.stringify({ id: "voucher-page" }), { status: 200 });
    },
  });
  assert.equal((bareBodies[0] ?? "").includes("1cabe1cd-39e0-475a-880c-22de0128d77f"), false);
});

test("a newer pending backup is not overwritten by an older failed retry", async () => {
  const query = memoryQuery();
  const subject = { title: "TEST tap", phone: "0430016655" };
  const env = { PLATFORM_TEST_ONLY_JOBS: "1", PLATFORM_NOTION_BACKUP: "1" };
  await enqueueNotionBackup({
    kind: "job",
    notionId: "job-order",
    payload: { properties: { Status: { select: { name: "Waiting" } } } },
    subject,
    query,
    env,
  });
  const first = await runNotionBackup({
    query,
    dryRun: false,
    env,
    token: "token",
    fetchImpl: async () => new Response("no", { status: 502 }),
  });
  assert.equal(first.failed, 1);
  await enqueueNotionBackup({
    kind: "job",
    notionId: "job-order",
    payload: { properties: { Status: { select: { name: "In Progress" } } } },
    subject,
    query,
    env,
  });
  const bodies: string[] = [];
  const second = await runNotionBackup({
    query,
    dryRun: false,
    env,
    token: "token",
    fetchImpl: async (_input, init) => {
      bodies.push(String(init?.body ?? ""));
      return new Response("{}", { status: 200 });
    },
  });
  assert.equal(second.done, 1);
  assert.equal(bodies.length, 1);
  assert.match(bodies[0] ?? "", /In Progress/);
  assert.equal((bodies[0] ?? "").includes("Waiting"), false);
  const leftover = await listPendingBackups(query);
  assert.equal(leftover.length, 0);
});

test("a backup that has failed 8 times stays visible and is not retried", async () => {
  const query = memoryQuery();
  await query(
    `INSERT INTO platform.notion_backup_outbox (kind, business, notion_id, idempotency_key, payload, status, attempts, last_error)
     VALUES ('job', 'emoro', 'job-stuck', 'stuck', '{"properties":{"Status":{"select":{"name":"Waiting"}}},"title":"TEST tap","phone":"0430016655"}'::jsonb, 'failed', 8, 'Notion patch failed (502).')`,
  );
  const pending = await listPendingBackups(query);
  assert.equal(pending.length, 0);
  const result = await runNotionBackup({
    query,
    dryRun: true,
    env: { PLATFORM_NOTION_BACKUP: "1", PLATFORM_TEST_ONLY_JOBS: "1" },
  });
  assert.equal(result.exhausted.length, 1);
  assert.equal(result.exhausted[0]?.notionId, "job-stuck");
  assert.equal(result.exhausted[0]?.attempts, 8);
  const still = await query<{ status: string; attempts: number }>(
    `SELECT status, attempts FROM platform.notion_backup_outbox WHERE notion_id = 'job-stuck'`,
  );
  assert.equal(still[0]?.status, "failed");
  assert.equal(Number(still[0]?.attempts), 8);
});

test("the same backup comment is queued once", async () => {
  const query = memoryQuery();
  const payload = { comment: "Left a note", title: "TEST tap", phone: "0430016655" };
  const subject = { title: "TEST tap", phone: "0430016655" };
  const env = { PLATFORM_TEST_ONLY_JOBS: "1" };
  await enqueueNotionBackup({ kind: "job", notionId: "job-note", payload, subject, query, env });
  await enqueueNotionBackup({ kind: "job", notionId: "job-note", payload, subject, query, env });
  const pending = await listPendingBackups(query);
  assert.equal(pending.length, 1);
});

async function failThenQueue(query: Query, notionId: string, first: Record<string, unknown>, later: Record<string, unknown>) {
  const subject = { title: "TEST tap", phone: "0430016655" };
  const env = { PLATFORM_TEST_ONLY_JOBS: "1", PLATFORM_NOTION_BACKUP: "1" };
  await enqueueNotionBackup({ kind: "job", notionId, payload: first, subject, query, env });
  const failed = await runNotionBackup({
    query,
    dryRun: false,
    env,
    token: "token",
    fetchImpl: async () => new Response("no", { status: 502 }),
  });
  assert.equal(failed.failed, 1);
  await enqueueNotionBackup({ kind: "job", notionId, payload: later, subject, query, env });
  return env;
}

test("a later comment does not discard an earlier failed property update", async () => {
  const query = memoryQuery();
  const env = await failThenQueue(
    query,
    "job-comment-order",
    { properties: { Status: { select: { name: "Waiting" } } } },
    { comment: "Left a note" },
  );
  const calls: string[] = [];
  const result = await runNotionBackup({
    query,
    dryRun: false,
    env,
    token: "token",
    fetchImpl: async (input, init) => {
      calls.push(`${String(input)} ${String(init?.body ?? "")}`);
      return new Response("{}", { status: 200 });
    },
  });
  assert.equal(result.done, 2);
  assert.equal(calls.length, 2);
  assert.match(calls[0] ?? "", /Waiting/);
  assert.match(calls[1] ?? "", /Left a note/);
  const status = await query<{ status: string; last_error: string }>(
    `SELECT status, last_error FROM platform.notion_backup_outbox WHERE notion_id = 'job-comment-order' ORDER BY created_at`,
  );
  assert.equal(status[0]?.status, "done");
  assert.equal(status[1]?.status, "done");
});

test("a later update of a different property does not discard an earlier failed property", async () => {
  const query = memoryQuery();
  const env = await failThenQueue(
    query,
    "job-other-prop",
    { properties: { Status: { select: { name: "Waiting" } } } },
    { properties: { Priority: { select: { name: "High" } } } },
  );
  const bodies: string[] = [];
  const result = await runNotionBackup({
    query,
    dryRun: false,
    env,
    token: "token",
    fetchImpl: async (_input, init) => {
      bodies.push(String(init?.body ?? ""));
      return new Response("{}", { status: 200 });
    },
  });
  assert.equal(result.done, 2);
  assert.equal(bodies.length, 2);
  assert.match(bodies[0] ?? "", /Waiting/);
  assert.match(bodies[1] ?? "", /High/);
});

test("a later update of the same property supersedes the older failed one", async () => {
  const query = memoryQuery();
  const env = await failThenQueue(
    query,
    "job-same-prop",
    { properties: { Status: { select: { name: "Waiting" } } } },
    { properties: { Status: { select: { name: "In Progress" } } } },
  );
  const bodies: string[] = [];
  const result = await runNotionBackup({
    query,
    dryRun: false,
    env,
    token: "token",
    fetchImpl: async (_input, init) => {
      bodies.push(String(init?.body ?? ""));
      return new Response("{}", { status: 200 });
    },
  });
  assert.equal(result.done, 1);
  assert.equal(result.skipped, 1);
  assert.equal(bodies.length, 1);
  assert.match(bodies[0] ?? "", /In Progress/);
  assert.equal((bodies[0] ?? "").includes("Waiting"), false);
  const rows = await query<{ status: string; last_error: string }>(
    `SELECT status, last_error FROM platform.notion_backup_outbox WHERE notion_id = 'job-same-prop' ORDER BY created_at`,
  );
  assert.equal(rows[0]?.status, "skipped");
  assert.equal(rows[0]?.last_error, "superseded");
  assert.equal(rows[1]?.status, "done");
});

test("a later skipped row does not supersede an earlier failed property update", async () => {
  const query = memoryQuery();
  const subject = { title: "TEST tap", phone: "0430016655" };
  const env = { PLATFORM_TEST_ONLY_JOBS: "1", PLATFORM_NOTION_BACKUP: "1" };
  await enqueueNotionBackup({
    kind: "job",
    notionId: "job-skipped-later",
    payload: { properties: { Status: { select: { name: "Waiting" } } } },
    subject,
    query,
    env,
  });
  const failed = await runNotionBackup({
    query,
    dryRun: false,
    env,
    token: "token",
    fetchImpl: async () => new Response("no", { status: 502 }),
  });
  assert.equal(failed.failed, 1);
  await query(
    `INSERT INTO platform.notion_backup_outbox (kind, business, notion_id, idempotency_key, payload, status, last_error, created_at)
     VALUES ('job', 'emoro', 'job-skipped-later', 'later-skipped', '{"properties":{"Status":{"select":{"name":"In Progress"}}},"title":"TEST tap","phone":"0430016655"}'::jsonb, 'skipped', 'locked', now() + interval '1 second')`,
  );
  const bodies: string[] = [];
  const result = await runNotionBackup({
    query,
    dryRun: false,
    env,
    token: "token",
    fetchImpl: async (_input, init) => {
      bodies.push(String(init?.body ?? ""));
      return new Response("{}", { status: 200 });
    },
  });
  assert.equal(result.done, 1);
  assert.equal(bodies.length, 1);
  assert.match(bodies[0] ?? "", /Waiting/);
  const rows = await query<{ status: string }>(
    `SELECT status FROM platform.notion_backup_outbox WHERE notion_id = 'job-skipped-later' ORDER BY created_at`,
  );
  assert.equal(rows[0]?.status, "done");
  assert.equal(rows[1]?.status, "skipped");
});

test("an intro backup stored without hyphens patches the mapped Notion page", async () => {
  const query = memoryQuery();
  await query(`CREATE TABLE IF NOT EXISTS platform.job_edits (id text PRIMARY KEY, job_id text, business text, actor text, action text, reason text, before_text text, after_text text, at timestamptz DEFAULT now())`);
  const localId = "1cabe1cd-39e0-475a-880c-22de0128d77f";
  const notionPage = "43c91037-f9ca-816b-a7f1-d64dd546d191";
  await query(
    `INSERT INTO platform.job_edits (id, job_id, business, actor, action, reason, before_text, after_text)
     VALUES ($1, $2, '', 'platform', 'notion-page-id', '', $3, $3)`,
    [`notion-page-id:${localId}`, localId, notionPage],
  );
  await query(
    `INSERT INTO platform.notion_backup_outbox (kind, business, notion_id, idempotency_key, payload, status, attempts, last_error)
     VALUES ('job', 'emoro', '1cabe1cd39e0475a880c22de0128d77f', 'intro-skip', '{"properties":{"Intro Email status":{"select":{"name":"skipped"}},"Intro Email payload":{"rich_text":[]}},"title":"TEST tap","phone":"0430016655"}'::jsonb, 'failed', 2, 'Notion patch failed (404).')`,
  );
  const urls: string[] = [];
  const result = await runNotionBackup({
    query,
    dryRun: false,
    env: { PLATFORM_NOTION_BACKUP: "1", PLATFORM_TEST_ONLY_JOBS: "1" },
    token: "token",
    fetchImpl: async (input) => {
      urls.push(String(input));
      return new Response("{}", { status: 200 });
    },
  });
  assert.equal(result.done, 1);
  assert.equal(urls.length, 1);
  assert.match(urls[0] ?? "", /43c91037-f9ca-816b-a7f1-d64dd546d191/);
  assert.equal((urls[0] ?? "").includes("1cabe1cd39e0475a880c22de0128d77f"), false);
});

test("backup replay strips time_zone from a Scheduled Date that already has an offset", async () => {
  const query = memoryQuery();
  await enqueueNotionBackup({
    kind: "job",
    notionId: "job-date",
    payload: {
      properties: {
        "Scheduled Date": {
          date: { start: "2026-12-21T17:00:00+11:00", end: "2026-12-21T18:00:00.000+11:00", time_zone: "Australia/Melbourne" },
        },
      },
      title: "TEST tap",
      phone: "0430016655",
    },
    subject: { title: "TEST tap", phone: "0430016655" },
    query,
    env: { PLATFORM_TEST_ONLY_JOBS: "1" },
  });
  const bodies: string[] = [];
  const result = await runNotionBackup({
    query,
    dryRun: false,
    env: { PLATFORM_NOTION_BACKUP: "1", PLATFORM_TEST_ONLY_JOBS: "1" },
    token: "token",
    fetchImpl: async (_input, init) => {
      bodies.push(String(init?.body ?? ""));
      return new Response("{}", { status: 200 });
    },
  });
  assert.equal(result.done, 1);
  assert.equal(bodies.length, 1);
  assert.match(bodies[0] ?? "", /2026-12-21T17:00:00\+11:00/);
  assert.equal((bodies[0] ?? "").includes("time_zone"), false);
});

test("an exhausted Scheduled Date 400 is retried after the illegal time_zone is removed", async () => {
  const query = memoryQuery();
  await query(
    `INSERT INTO platform.notion_backup_outbox (kind, business, notion_id, idempotency_key, payload, status, attempts, last_error)
     VALUES ('job', 'emoro', 'job-mitcham', 'date-400', '{"properties":{"Scheduled Date":{"date":{"start":"2026-12-21T17:00:00+11:00","end":"2026-12-21T18:00:00.000+11:00","time_zone":"Australia/Melbourne"}}},"title":"TEST tap","phone":"0430016655"}'::jsonb, 'failed', 8, 'Notion patch failed (400).')`,
  );
  const bodies: string[] = [];
  const result = await runNotionBackup({
    query,
    dryRun: false,
    env: { PLATFORM_NOTION_BACKUP: "1", PLATFORM_TEST_ONLY_JOBS: "1" },
    token: "token",
    fetchImpl: async (_input, init) => {
      bodies.push(String(init?.body ?? ""));
      return new Response("{}", { status: 200 });
    },
  });
  assert.equal(result.done, 1);
  assert.equal(result.exhausted.length, 0);
  assert.equal((bodies[0] ?? "").includes("time_zone"), false);
  const stored = await query<{ status: string }>(
    `SELECT status FROM platform.notion_backup_outbox WHERE notion_id = 'job-mitcham'`,
  );
  assert.equal(stored[0]?.status, "done");
});

test("a native record with no Notion page is skipped instead of exhausting on 404", async () => {
  const query = memoryQuery();
  const localId = "1cabe1cd-39e0-475a-880c-22de0128d77f";
  await query(
    `INSERT INTO platform.notion_backup_outbox (kind, business, notion_id, idempotency_key, payload, status, attempts, last_error)
     VALUES ('job', 'emoro', $1, 'native-404', '{"properties":{"Status":{"select":{"name":"Waiting"}}},"title":"TEST tap","phone":"0430016655"}'::jsonb, 'pending', 0, '')`,
    [localId],
  );
  let calls = 0;
  const result = await runNotionBackup({
    query,
    dryRun: false,
    env: { PLATFORM_NOTION_BACKUP: "1", PLATFORM_TEST_ONLY_JOBS: "1" },
    token: "token",
    fetchImpl: async () => {
      calls += 1;
      return new Response("missing", { status: 404 });
    },
  });
  assert.equal(calls, 0);
  assert.equal(result.skipped, 1);
  assert.equal(result.exhausted.length, 0);
  const stored = await query<{ status: string; last_error: string }>(
    `SELECT status, last_error FROM platform.notion_backup_outbox WHERE notion_id = $1`,
    [localId],
  );
  assert.equal(stored[0]?.status, "skipped");
  assert.equal(stored[0]?.last_error, "no-notion-page");
});

