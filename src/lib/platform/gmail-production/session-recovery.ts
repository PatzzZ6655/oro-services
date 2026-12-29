/**
 * New controlled synthetic session seeder. CLI-only. Default-OFF.
 * Isolated from TEST_INV_S901/S902 and from real customer invoices.
 * Never un-revokes legacy gates. Never sends email.
 */
import { createHash } from "node:crypto";
import type { Query } from "@/lib/jobs/queries";
import { publishAuthoritativeInvoicePdfs } from "@/lib/platform/gmail-production/source-record";
import { buildStage2cdSessionFixtures, type Stage2cFixture } from "@/lib/platform/gmail-production/synthetic-fixtures";
import { detectStage1SchemaReady, detectStage2cdRecoverySchemaStatus } from "@/lib/platform/gmail-production/schema-ready";
import { leftoverNeverAcceptedQueuedSynthetic } from "@/lib/platform/gmail-production/legacy-queued-void";
import { queryTransactionRunner, runQueryTransaction } from "@/lib/platform/invoices/query-transaction";
import {
  STAGE2C_ORG_ID,
  STAGE2_PROBE_RECIPIENT,
} from "@/lib/platform/invoices/synthetic-isolation";
import { DEFAULT_ORG_ID } from "@/lib/platform/outbox/types";
import { acquireStage2AdvisoryLock, lockLegacyGatesInBusinessOrder } from "@/lib/platform/gmail-production/lock-order";
import { consumeAdmissionReceipt, detectAdmissionSchemaStatus } from "@/lib/platform/gmail-production/admission";

export const STAGE2CD_SESSION_SEED_KIND = "stage2cd-controlled-session-approval";
export const STAGE2CD_SESSION_SEED_LOCK = "stage2cd-controlled-session-seed";
export const MAX_STAGE2CD_SESSION_AUTHORIZATIONS = 2;

export type SessionSeedReceipt = {
  ok: boolean;
  status: "ok" | "rejected";
  wrote: boolean;
  idempotent: boolean;
  reason: string;
  sessionId: string;
  runId: string;
  fixtures: Array<{ invoiceNumber: string; business: string; taxSha256: string; companionSha256: string }>;
  note: string;
};

function empty(reason: string): SessionSeedReceipt {
  return {
    ok: false,
    status: "rejected",
    wrote: false,
    idempotent: false,
    reason,
    sessionId: "",
    runId: "",
    fixtures: [],
    note: "UNAPPROVED — offline ready only",
  };
}

export function planSha256ForSessionFixtures(
  fixtures: Array<{ invoiceNumber: string; taxSha256: string; companionSha256: string }>,
): string {
  return createHash("sha256")
    .update(fixtures.map((fixture) => `${fixture.invoiceNumber}|${fixture.taxSha256}|${fixture.companionSha256}`).sort().join("\n"))
    .digest("hex");
}

async function insertSessionFixture(query: Query, fixture: Stage2cFixture): Promise<void> {
  await query(
    `INSERT INTO platform.jobs (notion_id, business, title, contact_state, status, inactive)
     VALUES ($1, $2, $3, 'has_contact', 'Cancelled', true)`,
    [fixture.jobId, fixture.business, `STAGE2CD SESSION ${fixture.invoiceNumber}`],
  );
  const inserted = await query<{ id: string }>(
    `INSERT INTO platform.billing_docs (
       kind, business, job_id, is_test, shadow, number, suffix, revision, status, invoice_type,
       make_hook_used, created_by, note, sections
     ) VALUES ('invoice', $1, $2, true, false, $3, '', 1, 'issued', 'general', false, 'stage2cd-session-recovery', $3, '{}'::jsonb)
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

export async function runControlledSessionSeed(input: {
  query: Query;
  authorized: boolean;
  runId: string;
  actor: string;
  approvalSha256: string;
  expectedPlanSha256: string;
  sessionId?: string;
  approvalBytes?: Uint8Array;
  windowStart?: string;
  windowEnd?: string;
  codeSha?: string;
  deploymentAnchor?: string;
  sendMode?: "dual_brand" | "emporo_only";
}): Promise<SessionSeedReceipt> {
  if (!input.approvalBytes) return empty("approval_bytes_required");
  const rawSha = createHash("sha256").update(input.approvalBytes).digest("hex");
  if (rawSha !== input.approvalSha256.trim().toLowerCase()) return empty("approval_sha256_mismatch");
  if (input.authorized !== true) return empty("cli_authorization_required");
  const runId = input.runId.trim();
  const actor = input.actor.trim().toLowerCase();
  if (!runId) return empty("run_id_required");
  if (!actor) return empty("actor_required");
  if (!/^[a-f0-9]{64}$/.test(input.approvalSha256.trim().toLowerCase())) return empty("approval_sha256_required");
  if (!(await detectStage1SchemaReady(input.query))) return empty("schema_068_required");
  const recoverySchema = await detectStage2cdRecoverySchemaStatus(input.query);
  if (recoverySchema !== "ready") return empty(recoverySchema === "absent" ? "schema_069_required" : "schema_069_partial");
  if (!queryTransactionRunner(input.query)) return empty("seed_failed");
  const admissionStatus = await detectAdmissionSchemaStatus(input.query);
  if (admissionStatus === "partial" || admissionStatus === "error") return empty("schema_070_partial");
  if (admissionStatus === "ready") {
    if (!input.windowStart || !input.windowEnd || !input.codeSha || !input.deploymentAnchor) {
      return empty("approval_window_required");
    }
  }

  const sendMode = input.sendMode === "emporo_only" ? "emporo_only" : "dual_brand";
  const fixtures = await buildStage2cdSessionFixtures(runId, sendMode);
  const plan = planSha256ForSessionFixtures(fixtures);
  if (plan !== input.expectedPlanSha256.trim().toLowerCase()) return empty("approval_plan_sha256_mismatch");

  const legacyGates = await input.query<{ business: string; send_enabled: boolean; revoked: boolean }>(
    `SELECT business, send_enabled, revoked FROM platform.invoice_gmail_send_gate
      WHERE org_id = $1 AND business IN ('emoro', 'emporo')`,
    [DEFAULT_ORG_ID],
  );
  if (legacyGates.length !== 2 || legacyGates.some((row) => row.send_enabled === true || row.revoked !== true)) {
    return empty("legacy_gate_not_revoked");
  }

  try {
    return await runQueryTransaction(input.query, async (tx) => {
      await acquireStage2AdvisoryLock(tx);
      await lockLegacyGatesInBusinessOrder(tx);
      if (await leftoverNeverAcceptedQueuedSynthetic(tx)) throw new Error("legacy_queued_void_required");
      const existingRun = await tx<{ session_id: string; status: string; approval_sha256: string }>(
        `SELECT session_id::text AS session_id, status, approval_sha256 FROM platform.invoice_gmail_controlled_session WHERE run_id = $1`,
        [runId],
      );
      if (existingRun[0]) {
        if (existingRun[0].approval_sha256 !== input.approvalSha256.trim().toLowerCase()) {
          throw new Error("approval_sha256_mismatch");
        }
        if (existingRun[0].status === "revoked" || existingRun[0].status === "closed") {
          throw new Error("session_lockback_immutable");
        }
        return {
          ok: true,
          status: "ok" as const,
          wrote: false,
          idempotent: true,
          reason: "",
          sessionId: existingRun[0].session_id,
          runId,
          fixtures: fixtures.map((fixture) => ({
            invoiceNumber: fixture.invoiceNumber,
            business: fixture.business,
            taxSha256: fixture.taxSha256,
            companionSha256: fixture.companionSha256,
          })),
          note: "UNAPPROVED — offline ready only",
        };
      }
      const active = await tx<{ session_id: string }>(
        `SELECT session_id::text AS session_id FROM platform.invoice_gmail_controlled_session
          WHERE org_id = $1 AND status IN ('seeded', 'open')`,
        [STAGE2C_ORG_ID],
      );
      if (active.length > 0) throw new Error("session_already_active");

      if (input.windowStart && input.windowEnd && input.codeSha && input.deploymentAnchor) {
        const consumed = await consumeAdmissionReceipt({
          query: tx,
          approvalSha256: input.approvalSha256.trim().toLowerCase(),
          kind: STAGE2CD_SESSION_SEED_KIND,
          runId,
          codeSha: input.codeSha,
          deploymentAnchor: input.deploymentAnchor,
          windowStart: input.windowStart,
          windowEnd: input.windowEnd,
          actor,
        });
        if (!consumed.ok) throw new Error(consumed.reason);
      }
      const inserted = await tx<{ session_id: string }>(
        `INSERT INTO platform.invoice_gmail_controlled_session (
           session_id, run_id, org_id, status, approval_sha256, created_by, window_start, window_end, code_sha, deployment_anchor
         ) VALUES (COALESCE($1::uuid, gen_random_uuid()), $2, $3, 'seeded', $4, $5, $6::timestamptz, $7::timestamptz, $8, $9)
         RETURNING session_id::text AS session_id`,
        [
          input.sessionId ?? null,
          runId,
          STAGE2C_ORG_ID,
          input.approvalSha256.trim().toLowerCase(),
          actor,
          input.windowStart ?? null,
          input.windowEnd ?? null,
          input.codeSha ?? "",
          input.deploymentAnchor ?? "",
        ],
      );
      const sessionId = inserted[0]?.session_id;
      if (!sessionId) throw new Error("session_insert_failed");

      for (const brand of ["emoro", "emporo"] as const) {
        const emoroLocked = sendMode === "emporo_only" && brand === "emoro";
        await tx(
          `INSERT INTO platform.invoice_gmail_session_gate (
             session_id, org_id, business, send_enabled, revoked, updated_at, updated_by
           ) VALUES ($1::uuid, $2, $3, false, $5, clock_timestamp(), $4)`,
          [sessionId, STAGE2C_ORG_ID, brand, actor, emoroLocked],
        );
      }

      for (const fixture of fixtures) {
        if (!fixture.invoiceNumber.startsWith("TEST_INV_R") || !fixture.jobId.startsWith("stage2cd-")) {
          throw new Error("fixture_not_pinned");
        }
        const collision = await tx<{ n: string | number }>(
          `SELECT count(*)::int AS n FROM platform.invoices WHERE invoice_number = $1 OR notion_id = $2`,
          [fixture.invoiceNumber, fixture.notionId],
        );
        if (Number(collision[0]?.n ?? 0) > 0) throw new Error("partial_or_conflicting_record");
        await insertSessionFixture(tx, fixture);
        await tx(
          `INSERT INTO platform.invoice_gmail_session_fixture (
             session_id, invoice_number, business, job_id, notion_id, tax_pdf_sha256, companion_pdf_sha256
           ) VALUES ($1::uuid, $2, $3, $4, $5, $6, $7)`,
          [sessionId, fixture.invoiceNumber, fixture.business, fixture.jobId, fixture.notionId, fixture.taxSha256, fixture.companionSha256],
        );
      }

      if (STAGE2_PROBE_RECIPIENT !== "zhuyubskl@gmail.com") throw new Error("synthetic_recipient_required");
      return {
        ok: true,
        status: "ok" as const,
        wrote: true,
        idempotent: false,
        reason: "",
        sessionId,
        runId,
        fixtures: fixtures.map((fixture) => ({
          invoiceNumber: fixture.invoiceNumber,
          business: fixture.business,
          taxSha256: fixture.taxSha256,
          companionSha256: fixture.companionSha256,
        })),
        note: "UNAPPROVED — offline ready only",
      };
    });
  } catch (error) {
    return empty(error instanceof Error ? error.message : "seed_failed");
  }
}
