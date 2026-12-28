/**
 * Production Safe-Entry Seeder library.
 * CLI-only. Zero HTTP write route. Default-OFF. UNAPPROVED — offline ready only.
 * Never infers target identity from a URL substring. Never alters 068.
 */
import { createHash, timingSafeEqual } from "node:crypto";
import type { Query } from "@/lib/jobs/queries";
import { publishAuthoritativeInvoicePdfs, sourceStoreKey } from "@/lib/platform/gmail-production/source-record";
import { buildStage2cFixtures, type Stage2cFixture } from "@/lib/platform/gmail-production/synthetic-fixtures";
import { detectStage1SchemaReady } from "@/lib/platform/gmail-production/schema-ready";
import { runQueryTransaction } from "@/lib/platform/invoices/query-transaction";
import {
  STAGE2C_ORG_ID,
  STAGE2C_PINNED_FIXTURES,
  STAGE2C_SYNTHETIC_INVOICE_NUMBERS,
  STAGE2C_SYNTHETIC_JOB_IDS,
  STAGE2C_SYNTHETIC_NOTION_IDS,
} from "@/lib/platform/invoices/synthetic-isolation";

export const FORBIDDEN_NEON_BRANCH_ID = "br-dry-field-a79cq56f";
export const PRODUCTION_SAFE_ENTRY_LOCK = "stage2c-production-safe-entry";
export const PRODUCTION_SAFE_ENTRY_KIND = "stage2c-production-safe-entry-approval";

export const PRODUCTION_SAFE_ENTRY_TABLES = [
  "jobs",
  "invoices",
  "billing_docs",
  "invoice_lifecycle_review",
  "invoice_published_pdf",
  "invoice_send_attachment",
  "email_outbox",
  "invoice_send_family_barrier",
  "invoice_gmail_send_attempt_ledger",
  "invoice_send_approval",
  "invoice_gmail_send_gate",
  "billing_events",
] as const;

export type ProductionSafeEntryTarget = {
  project: string;
  branch: string;
  endpoint: string;
  database: string;
  role: string;
};

export type ProductionSafeEntryFixturePin = {
  invoice_number: string;
  business: string;
  job_id: string;
  notion_id: string;
  org_id: string;
  tax_sha256: string;
  companion_sha256: string;
};

export type ProductionSafeEntryApproval = {
  kind: string;
  window_start: string;
  window_end: string;
  org_id: string;
  target: ProductionSafeEntryTarget;
  fixtures: ProductionSafeEntryFixturePin[];
};

export type LiveDatabaseIdentity = ProductionSafeEntryTarget & {
  serverAddr: string;
};

export type ProductionSafeEntryReceipt = {
  ok: boolean;
  wrote: boolean;
  idempotent: boolean;
  reason: string;
  approvalSha256: string;
  window: { start: string; end: string } | null;
  target: ProductionSafeEntryTarget | null;
  fixtures: Array<{
    invoiceNumber: string;
    business: string;
    taxSha256: string;
    companionSha256: string;
    idempotent: boolean;
  }>;
  fingerprints: { before: Record<string, string>; after: Record<string, string> } | null;
  note: string;
};

const SECRET_LEAK = /postgres(?:ql)?:\/\/|password|secret|refresh_token|client_secret|Bearer\s+[A-Za-z0-9._-]+/i;
const SHA256_HEX = /^[a-f0-9]{64}$/;

export function sha256Hex(bytes: Uint8Array | string): string {
  return createHash("sha256").update(bytes).digest("hex");
}

export function sha256Equal(left: string, right: string): boolean {
  const a = left.trim().toLowerCase();
  const b = right.trim().toLowerCase();
  if (!SHA256_HEX.test(a) || !SHA256_HEX.test(b)) return false;
  return timingSafeEqual(Buffer.from(a, "hex"), Buffer.from(b, "hex"));
}

export function receiptContainsSecrets(receipt: unknown): boolean {
  return SECRET_LEAK.test(JSON.stringify(receipt));
}

function emptyReceipt(reason: string, approvalSha256 = ""): ProductionSafeEntryReceipt {
  return {
    ok: false,
    wrote: false,
    idempotent: false,
    reason,
    approvalSha256,
    window: null,
    target: null,
    fixtures: [],
    fingerprints: null,
    note: "UNAPPROVED — offline ready only",
  };
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : null;
}

function requiredText(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

export function parseProductionSafeEntryApproval(raw: unknown): { ok: true; approval: ProductionSafeEntryApproval } | { ok: false; reason: string } {
  const root = asRecord(raw);
  if (!root) return { ok: false, reason: "approval_manifest_invalid" };
  const targetRaw = asRecord(root.target);
  if (!targetRaw) return { ok: false, reason: "approval_target_required" };
  const fixturesRaw = Array.isArray(root.fixtures) ? root.fixtures : null;
  if (!fixturesRaw || fixturesRaw.length !== 2) return { ok: false, reason: "approval_fixtures_required" };
  const fixtures: ProductionSafeEntryFixturePin[] = [];
  for (const item of fixturesRaw) {
    const row = asRecord(item);
    if (!row) return { ok: false, reason: "approval_fixtures_required" };
    fixtures.push({
      invoice_number: requiredText(row.invoice_number),
      business: requiredText(row.business),
      job_id: requiredText(row.job_id),
      notion_id: requiredText(row.notion_id),
      org_id: requiredText(row.org_id),
      tax_sha256: requiredText(row.tax_sha256).toLowerCase(),
      companion_sha256: requiredText(row.companion_sha256).toLowerCase(),
    });
  }
  const approval: ProductionSafeEntryApproval = {
    kind: requiredText(root.kind),
    window_start: requiredText(root.window_start),
    window_end: requiredText(root.window_end),
    org_id: requiredText(root.org_id),
    target: {
      project: requiredText(targetRaw.project),
      branch: requiredText(targetRaw.branch),
      endpoint: requiredText(targetRaw.endpoint),
      database: requiredText(targetRaw.database),
      role: requiredText(targetRaw.role),
    },
    fixtures,
  };
  if (approval.kind !== PRODUCTION_SAFE_ENTRY_KIND) return { ok: false, reason: "approval_kind_mismatch" };
  if (approval.org_id !== STAGE2C_ORG_ID) return { ok: false, reason: "org_mismatch" };
  if (!approval.window_start || !approval.window_end) return { ok: false, reason: "approval_window_required" };
  if (!Number.isFinite(Date.parse(approval.window_start)) || !Number.isFinite(Date.parse(approval.window_end))) {
    return { ok: false, reason: "approval_window_malformed" };
  }
  if (Date.parse(approval.window_end) <= Date.parse(approval.window_start)) {
    return { ok: false, reason: "approval_window_malformed" };
  }
  if (typeof targetRaw.project !== "string" || typeof targetRaw.branch !== "string") {
    return { ok: false, reason: "approval_target_incomplete" };
  }
  for (const key of ["endpoint", "database", "role"] as const) {
    if (!approval.target[key]) return { ok: false, reason: "approval_target_incomplete" };
  }
  if (approval.target.branch === FORBIDDEN_NEON_BRANCH_ID) return { ok: false, reason: "forbidden_branch_rejected" };
  const pinned = new Map(STAGE2C_PINNED_FIXTURES.map((fixture) => [fixture.invoiceNumber, fixture]));
  for (const fixture of fixtures) {
    const expected = pinned.get(fixture.invoice_number as typeof STAGE2C_SYNTHETIC_INVOICE_NUMBERS[number]);
    if (!expected) return { ok: false, reason: "approval_fixture_not_pinned" };
    if (fixture.business !== expected.business || fixture.job_id !== expected.jobId || fixture.notion_id !== expected.notionId || fixture.org_id !== expected.orgId) {
      return { ok: false, reason: "approval_fixture_identity_mismatch" };
    }
    if (!SHA256_HEX.test(fixture.tax_sha256) || !SHA256_HEX.test(fixture.companion_sha256)) {
      return { ok: false, reason: "approval_fixture_hash_malformed" };
    }
  }
  if (new Set(fixtures.map((fixture) => fixture.invoice_number)).size !== 2) {
    return { ok: false, reason: "approval_fixtures_required" };
  }
  return { ok: true, approval };
}

export function verifyApprovalManifestBytes(input: {
  bytes: Uint8Array;
  expectedSha256: string;
}): { ok: true; sha256: string; approval: ProductionSafeEntryApproval } | { ok: false; reason: string; sha256: string } {
  const sha256 = sha256Hex(input.bytes);
  if (!sha256Equal(sha256, input.expectedSha256)) {
    return { ok: false, reason: "approval_sha256_mismatch", sha256 };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(Buffer.from(input.bytes).toString("utf8"));
  } catch {
    return { ok: false, reason: "approval_manifest_invalid", sha256 };
  }
  const approval = parseProductionSafeEntryApproval(parsed);
  if (!approval.ok) return { ok: false, reason: approval.reason, sha256 };
  return { ok: true, sha256, approval: approval.approval };
}

export async function readLiveDatabaseIdentity(query: Query): Promise<LiveDatabaseIdentity> {
  const rows = await query<{
    database: string;
    role: string;
    server_addr: string | null;
    project: string | null;
    branch: string | null;
    endpoint_id: string | null;
  }>(
    `SELECT current_database() AS database,
            current_user AS role,
            inet_server_addr()::text AS server_addr,
            current_setting('neon.project_id', true) AS project,
            current_setting('neon.branch_id', true) AS branch,
            current_setting('neon.endpoint_id', true) AS endpoint_id`,
  );
  const row = rows[0];
  if (!row) throw new Error("database_identity_unavailable");
  const serverAddr = (row.server_addr ?? "").trim();
  const endpointId = (row.endpoint_id ?? "").trim();
  return {
    project: (row.project ?? "").trim(),
    branch: (row.branch ?? "").trim(),
    endpoint: endpointId || serverAddr || "local",
    database: (row.database ?? "").trim(),
    role: (row.role ?? "").trim(),
    serverAddr,
  };
}

export function assertApprovedDatabaseIdentity(input: {
  live: LiveDatabaseIdentity;
  approved: ProductionSafeEntryTarget;
}): { ok: true } | { ok: false; reason: string } {
  if (input.live.branch === FORBIDDEN_NEON_BRANCH_ID || input.approved.branch === FORBIDDEN_NEON_BRANCH_ID) {
    return { ok: false, reason: "forbidden_branch_rejected" };
  }
  if (input.live.project !== input.approved.project) return { ok: false, reason: "database_identity_mismatch" };
  if (input.live.branch !== input.approved.branch) return { ok: false, reason: "database_identity_mismatch" };
  if (input.live.endpoint !== input.approved.endpoint) return { ok: false, reason: "database_identity_mismatch" };
  if (input.live.database !== input.approved.database) return { ok: false, reason: "database_identity_mismatch" };
  if (input.live.role !== input.approved.role) return { ok: false, reason: "database_identity_mismatch" };
  return { ok: true };
}

export async function readDbClock(query: Query): Promise<Date> {
  const rows = await query<{ now: string | Date }>(`SELECT clock_timestamp() AS now`);
  const value = rows[0]?.now;
  if (value instanceof Date) return value;
  const parsed = Date.parse(String(value ?? ""));
  if (!Number.isFinite(parsed)) throw new Error("db_clock_unavailable");
  return new Date(parsed);
}

export function assertApprovalWindowOpen(input: {
  now: Date;
  windowStart: string;
  windowEnd: string;
}): { ok: true } | { ok: false; reason: string } {
  const start = Date.parse(input.windowStart);
  const end = Date.parse(input.windowEnd);
  if (!Number.isFinite(start) || !Number.isFinite(end)) return { ok: false, reason: "approval_window_malformed" };
  if (input.now.getTime() < start) return { ok: false, reason: "approval_window_not_open" };
  if (input.now.getTime() > end) return { ok: false, reason: "approval_window_expired" };
  return { ok: true };
}

function tableExcludeSql(table: string): string {
  if (table === "jobs") {
    return `WHERE notion_id NOT IN ('${STAGE2C_SYNTHETIC_JOB_IDS.join("','")}')`;
  }
  if (table === "invoices") {
    return `WHERE invoice_number NOT IN ('${STAGE2C_SYNTHETIC_INVOICE_NUMBERS.join("','")}')`;
  }
  if (table === "billing_docs") {
    return `WHERE coalesce(number, '') NOT IN ('${STAGE2C_SYNTHETIC_INVOICE_NUMBERS.join("','")}')`;
  }
  if (table === "invoice_lifecycle_review") {
    return `WHERE notion_id NOT IN ('${STAGE2C_SYNTHETIC_NOTION_IDS.join("','")}')`;
  }
  if (table === "invoice_published_pdf") {
    return `WHERE invoice_number NOT IN ('${STAGE2C_SYNTHETIC_INVOICE_NUMBERS.join("','")}')`;
  }
  if (table === "invoice_send_attachment") {
    return `WHERE store_key NOT IN (SELECT 'source:' || id::text FROM platform.billing_docs WHERE number IN ('${STAGE2C_SYNTHETIC_INVOICE_NUMBERS.join("','")}'))`;
  }
  return "";
}

export async function fingerprintProductionTables(query: Query): Promise<Record<string, string>> {
  const fingerprints: Record<string, string> = {};
  for (const table of PRODUCTION_SAFE_ENTRY_TABLES) {
    const rows = await query<{ fp: string }>(
      `SELECT md5(coalesce(string_agg(md5(to_jsonb(t)::text), '' ORDER BY md5(to_jsonb(t)::text)), '')) AS fp
         FROM platform.${table} t ${tableExcludeSql(table)}`,
    );
    fingerprints[table] = rows[0]?.fp ?? "";
  }
  return fingerprints;
}

export function fingerprintsMatch(before: Record<string, string>, after: Record<string, string>): boolean {
  return PRODUCTION_SAFE_ENTRY_TABLES.every((table) => before[table] === after[table] && Boolean(before[table]));
}

async function jobsInactiveColumnPresent(query: Query): Promise<boolean> {
  const rows = await query<{ present: boolean }>(
    `SELECT EXISTS (
       SELECT 1 FROM information_schema.columns
        WHERE table_schema = 'platform' AND table_name = 'jobs' AND column_name = 'inactive'
     ) AS present`,
  );
  return rows[0]?.present === true;
}

type ExistingFixtureState = {
  complete: boolean;
  conflict: boolean;
  reason: string;
};

async function inspectExistingFixture(query: Query, fixture: Stage2cFixture, pin: ProductionSafeEntryFixturePin): Promise<ExistingFixtureState> {
  const jobs = await query<{ notion_id: string; business: string; inactive: boolean | null; status: string | null }>(
    `SELECT notion_id, business, inactive, status FROM platform.jobs WHERE notion_id = $1`,
    [fixture.jobId],
  );
  const invoices = await query<{ notion_id: string; inactive: boolean | null; business: string; job_id: string; invoice_number: string }>(
    `SELECT notion_id, inactive, business, job_id, invoice_number FROM platform.invoices WHERE invoice_number = $1 OR notion_id = $2`,
    [fixture.invoiceNumber, fixture.notionId],
  );
  const docs = await query<{ id: string; is_test: unknown; job_id: string; business: string; revision: number | string | null; number: string | null }>(
    `SELECT id::text AS id, is_test, job_id, business, revision, number FROM platform.billing_docs WHERE number = $1 OR job_id = $2`,
    [fixture.invoiceNumber, fixture.jobId],
  );
  const anyPresent = jobs.length > 0 || invoices.length > 0 || docs.length > 0;
  if (!anyPresent) return { complete: false, conflict: false, reason: "" };

  const job = jobs[0];
  const invoice = invoices.find((row) => row.invoice_number === fixture.invoiceNumber);
  const doc = docs.find((row) => row.number === fixture.invoiceNumber);
  if (jobs.length !== 1 || !invoice || !doc || invoices.length !== 1 || docs.filter((row) => row.number === fixture.invoiceNumber).length !== 1) {
    return { complete: false, conflict: true, reason: "partial_or_conflicting_record" };
  }
  if (invoice.inactive !== true || doc.is_test !== true) {
    return { complete: false, conflict: true, reason: "real_record_collision" };
  }
  const published = await query<{ live_version: string; tax_pdf_sha256: string; companion_pdf_sha256: string; business: string }>(
    `SELECT live_version, tax_pdf_sha256, companion_pdf_sha256, business FROM platform.invoice_published_pdf WHERE invoice_id = $1`,
    [doc.id],
  );
  const attachments = await query<{ kind: string; sha256: string }>(
    `SELECT kind, sha256 FROM platform.invoice_send_attachment WHERE store_key = $1`,
    [sourceStoreKey(doc.id)],
  );
  const tax = attachments.find((row) => row.kind === "tax_invoice");
  const companion = attachments.find((row) => row.kind === "companion");
  const revision = Number(doc.revision);
  const matches = job?.business === fixture.business
    && job?.inactive === true
    && job?.status === "Cancelled"
    && invoice.business === fixture.business
    && invoice.job_id === fixture.jobId
    && invoice.notion_id === fixture.notionId
    && invoice.invoice_number === fixture.invoiceNumber
    && doc.business === fixture.business
    && doc.job_id === fixture.jobId
    && revision === 1
    && published[0]?.business === fixture.business
    && published[0]?.live_version === "1"
    && published[0]?.tax_pdf_sha256 === pin.tax_sha256
    && published[0]?.companion_pdf_sha256 === pin.companion_sha256
    && tax?.sha256 === pin.tax_sha256
    && companion?.sha256 === pin.companion_sha256
    && fixture.taxSha256 === pin.tax_sha256
    && fixture.companionSha256 === pin.companion_sha256;
  if (!matches) return { complete: false, conflict: true, reason: "pinned_field_mismatch" };
  return { complete: true, conflict: false, reason: "" };
}

async function assertSyntheticIsolation(query: Query): Promise<{ ok: true } | { ok: false; reason: string }> {
  for (const pin of STAGE2C_PINNED_FIXTURES) {
    const jobs = await query<{ inactive: boolean | null; status: string | null; business: string }>(
      `SELECT inactive, status, business FROM platform.jobs WHERE notion_id = $1`,
      [pin.jobId],
    );
    const invoices = await query<{ inactive: boolean | null; business: string; job_id: string; notion_id: string }>(
      `SELECT inactive, business, job_id, notion_id FROM platform.invoices WHERE invoice_number = $1`,
      [pin.invoiceNumber],
    );
    const docs = await query<{ is_test: unknown; business: string; job_id: string; revision: number | string | null }>(
      `SELECT is_test, business, job_id, revision FROM platform.billing_docs WHERE number = $1`,
      [pin.invoiceNumber],
    );
    if (jobs.length !== 1 || invoices.length !== 1 || docs.length !== 1) {
      return { ok: false, reason: "synthetic_isolation_failed" };
    }
    if (jobs[0]?.inactive !== true || jobs[0]?.status !== "Cancelled" || jobs[0]?.business !== pin.business) {
      return { ok: false, reason: "synthetic_isolation_failed" };
    }
    if (invoices[0]?.inactive !== true || invoices[0]?.business !== pin.business || invoices[0]?.job_id !== pin.jobId || invoices[0]?.notion_id !== pin.notionId) {
      return { ok: false, reason: "synthetic_isolation_failed" };
    }
    if (docs[0]?.is_test !== true || docs[0]?.business !== pin.business || docs[0]?.job_id !== pin.jobId || Number(docs[0]?.revision) !== 1) {
      return { ok: false, reason: "synthetic_isolation_failed" };
    }
  }
  return { ok: true };
}

async function insertFixture(query: Query, fixture: Stage2cFixture): Promise<void> {
  await query(
    `INSERT INTO platform.jobs (notion_id, business, title, contact_state, status, inactive)
     VALUES ($1, $2, $3, 'has_contact', 'Cancelled', true)`,
    [fixture.jobId, fixture.business, `STAGE2C SYNTHETIC ${fixture.invoiceNumber}`],
  );
  const inserted = await query<{ id: string }>(
    `INSERT INTO platform.billing_docs (
       kind, business, job_id, is_test, shadow, number, suffix, revision, status, invoice_type,
       make_hook_used, created_by, note, sections
     ) VALUES ('invoice', $1, $2, true, false, $3, '', 1, 'issued', 'general', false, 'stage2c-production-safe-entry', $3, '{}'::jsonb)
     RETURNING id::text AS id`,
    [fixture.business, fixture.jobId, fixture.invoiceNumber],
  );
  const invoiceId = inserted[0]?.id;
  if (!invoiceId) throw new Error("billing_doc_insert_failed");
  await query(
    `INSERT INTO platform.invoices (
       notion_id, business, invoice_number, job_id, status, invoice_type, amount_ex_gst, document_status, delivery_status, inactive
     ) VALUES ($1, $2, $3, $4, 'Draft', 'general', 100.00, 'draft', 'not_sent', true)`,
    [fixture.notionId, fixture.business, fixture.invoiceNumber, fixture.jobId],
  );
  await query(
    `INSERT INTO platform.invoice_lifecycle_review (notion_id, review_state, lifecycle_version, legacy_status_seen)
     VALUES ($1, 'auto_mapped', 1, 'Draft')`,
    [fixture.notionId],
  );
  const published = await publishAuthoritativeInvoicePdfs({
    query,
    business: fixture.business,
    invoiceId,
    invoiceNumber: fixture.invoiceNumber,
    liveVersion: "1",
    taxPdf: fixture.taxPdf,
    companionPdf: fixture.companionPdf,
  });
  if (!published.ok) throw new Error(published.reason);
  if (published.taxSha256 !== fixture.taxSha256 || published.companionSha256 !== fixture.companionSha256) {
    throw new Error("published_hash_mismatch");
  }
}

export async function runProductionSafeEntrySeed(input: {
  query: Query;
  approvalBytes: Uint8Array;
  approvalSha256: string;
  authorized: boolean;
  faultAfterFirstWrite?: boolean;
}): Promise<ProductionSafeEntryReceipt> {
  if (input.authorized !== true) return emptyReceipt("cli_authorization_required");
  const verified = verifyApprovalManifestBytes({
    bytes: input.approvalBytes,
    expectedSha256: input.approvalSha256,
  });
  if (!verified.ok) return emptyReceipt(verified.reason, verified.sha256);

  const fixtures = await buildStage2cFixtures();
  for (const pin of verified.approval.fixtures) {
    const built = fixtures.find((fixture) => fixture.invoiceNumber === pin.invoice_number);
    if (!built) return emptyReceipt("fixture_not_pinned", verified.sha256);
    if (built.taxSha256 !== pin.tax_sha256 || built.companionSha256 !== pin.companion_sha256) {
      return emptyReceipt("fixture_hash_mismatch", verified.sha256);
    }
  }

  if (!(await detectStage1SchemaReady(input.query))) return emptyReceipt("stage1_schema_absent", verified.sha256);
  if (!(await jobsInactiveColumnPresent(input.query))) return emptyReceipt("jobs_inactive_column_absent", verified.sha256);

  let live: LiveDatabaseIdentity;
  try {
    live = await readLiveDatabaseIdentity(input.query);
  } catch {
    return emptyReceipt("database_identity_unavailable", verified.sha256);
  }
  const identity = assertApprovedDatabaseIdentity({ live, approved: verified.approval.target });
  if (!identity.ok) return emptyReceipt(identity.reason, verified.sha256);

  let now: Date;
  try {
    now = await readDbClock(input.query);
  } catch {
    return emptyReceipt("db_clock_unavailable", verified.sha256);
  }
  const window = assertApprovalWindowOpen({
    now,
    windowStart: verified.approval.window_start,
    windowEnd: verified.approval.window_end,
  });
  if (!window.ok) return emptyReceipt(window.reason, verified.sha256);

  const beforePreflight = await fingerprintProductionTables(input.query);

  try {
    const result = await runQueryTransaction(input.query, async (tx) => {
      await tx(`SELECT pg_advisory_xact_lock(hashtext($1))`, [PRODUCTION_SAFE_ENTRY_LOCK]);
      const lockedLive = await readLiveDatabaseIdentity(tx);
      const lockedIdentity = assertApprovedDatabaseIdentity({ live: lockedLive, approved: verified.approval.target });
      if (!lockedIdentity.ok) throw new Error(lockedIdentity.reason);
      const lockedNow = await readDbClock(tx);
      const lockedWindow = assertApprovalWindowOpen({
        now: lockedNow,
        windowStart: verified.approval.window_start,
        windowEnd: verified.approval.window_end,
      });
      if (!lockedWindow.ok) throw new Error(lockedWindow.reason);

      const before = await fingerprintProductionTables(tx);
      if (PRODUCTION_SAFE_ENTRY_TABLES.some((table) => beforePreflight[table] !== before[table])) {
        throw new Error("preflight_fingerprint_raced");
      }

      const inspections = [];
      for (const fixture of fixtures) {
        const pin = verified.approval.fixtures.find((item) => item.invoice_number === fixture.invoiceNumber)!;
        inspections.push({ fixture, pin, state: await inspectExistingFixture(tx, fixture, pin) });
      }
      if (inspections.some((item) => item.state.conflict)) {
        throw new Error(inspections.find((item) => item.state.conflict)?.state.reason || "partial_or_conflicting_record");
      }
      const completeCount = inspections.filter((item) => item.state.complete).length;
      if (completeCount === 1) throw new Error("partial_or_conflicting_record");

      const written = [];
      if (completeCount === 2) {
        written.push(...inspections.map((item) => ({
          invoiceNumber: item.fixture.invoiceNumber,
          business: item.fixture.business,
          taxSha256: item.fixture.taxSha256,
          companionSha256: item.fixture.companionSha256,
          idempotent: true,
        })));
      } else {
        let writes = 0;
        for (const item of inspections) {
          await insertFixture(tx, item.fixture);
          writes += 1;
          if (input.faultAfterFirstWrite === true && writes === 1) throw new Error("injected_seed_fault");
          written.push({
            invoiceNumber: item.fixture.invoiceNumber,
            business: item.fixture.business,
            taxSha256: item.fixture.taxSha256,
            companionSha256: item.fixture.companionSha256,
            idempotent: false,
          });
        }
      }

      const isolation = await assertSyntheticIsolation(tx);
      if (!isolation.ok) throw new Error(isolation.reason);
      const after = await fingerprintProductionTables(tx);
      if (!PRODUCTION_SAFE_ENTRY_TABLES.every((table) => before[table] === after[table])) {
        throw new Error("real_row_fingerprint_drift");
      }
      return { before, after, written, idempotent: completeCount === 2 };
    });

    const receipt: ProductionSafeEntryReceipt = {
      ok: true,
      wrote: result.idempotent ? false : true,
      idempotent: result.idempotent,
      reason: "",
      approvalSha256: verified.sha256,
      window: { start: verified.approval.window_start, end: verified.approval.window_end },
      target: { ...verified.approval.target },
      fixtures: result.written,
      fingerprints: { before: result.before, after: result.after },
      note: "UNAPPROVED — offline ready only",
    };
    if (receiptContainsSecrets(receipt)) return emptyReceipt("receipt_secret_leak", verified.sha256);
    return receipt;
  } catch (error) {
    const reason = error instanceof Error ? error.message : "seed_failed";
    return emptyReceipt(reason, verified.sha256);
  }
}
