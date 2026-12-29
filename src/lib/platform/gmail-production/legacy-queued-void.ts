/**
 * Audit-preserving controlled void for never-accepted synthetic queued outbox rows.
 * Never deletes rows, never un-revokes gates, never sends email, never marks retryable.
 */
import type { Query } from "@/lib/jobs/queries";
import { runQueryTransaction } from "@/lib/platform/invoices/query-transaction";
import { detectStage1SchemaReady, detectStage2cdRecoverySchemaStatus } from "@/lib/platform/gmail-production/schema-ready";
import {
  isStage2cdSessionSyntheticNumber,
  isUnifiedSyntheticRecord,
  LEGACY_ABORTED_S901_APPROVAL_ID,
  LEGACY_ABORTED_S901_OUTBOX_ID,
  SQL_SESSION_INVOICE_MATCH,
} from "@/lib/platform/invoices/synthetic-isolation";
import { DEFAULT_ORG_ID } from "@/lib/platform/outbox/types";
import {
  acquireStage2AdvisoryLock,
  lockControlledSessionRow,
  lockLegacyGatesInBusinessOrder,
  lockSessionGatesInBusinessOrder,
} from "@/lib/platform/gmail-production/lock-order";
import { consumeAdmissionReceipt, detectAdmissionSchemaReady, detectAdmissionSchemaStatus } from "@/lib/platform/gmail-production/admission";
import { asEmailOutboxRow } from "@/lib/platform/outbox/row";
import { readInvoiceFamilyBarrier } from "@/lib/platform/gmail-production/family-barrier";

export const LEGACY_QUEUED_VOID_REASON = "stage2cd_legacy_queued_never_accepted";

export type LegacyQueuedVoidResult = {
  ok: boolean;
  voided: boolean;
  idempotent: boolean;
  reason: string;
  outboxId: string;
  invoiceNumber: string;
  status: string;
  retryable: false;
};

const OUTBOX_RETURNING = `
  id::text AS id, org_id, business, job_id, invoice_id, channel, idempotency_key, status,
  scheduled_send_at, canceled_at, claimed_at, claim_token, sent_at, smtp_message_id,
  reconciliation_ref, logical_send_key, provider_message_id, delivered_rfc_message_id,
  transport, revision_key, attempt_count, last_error, payload, created_at, updated_at
`.trim();

function empty(reason: string, extras: Partial<LegacyQueuedVoidResult> = {}): LegacyQueuedVoidResult {
  return {
    ok: false,
    voided: false,
    idempotent: false,
    reason,
    outboxId: extras.outboxId ?? "",
    invoiceNumber: extras.invoiceNumber ?? "",
    status: extras.status ?? "",
    retryable: false,
  };
}

function providerEmpty(value: string | null | undefined): boolean {
  return !(value ?? "").trim();
}

export function neverAcceptedQueuedOutbox(row: {
  status: string;
  attemptCount: number;
  providerMessageId: string;
  sentAt: string | null;
  claimedAt: string | null;
}): { ok: true } | { ok: false; reason: string } {
  if (row.status === "sending" || row.status === "unknown" || row.status === "sent") {
    return { ok: false, reason: "void_status_rejected" };
  }
  if (row.attemptCount > 0) return { ok: false, reason: "void_attempt_count_rejected" };
  if (!providerEmpty(row.providerMessageId)) return { ok: false, reason: "void_provider_message_rejected" };
  if (row.sentAt) return { ok: false, reason: "void_sent_at_rejected" };
  if (row.claimedAt) return { ok: false, reason: "void_claimed_at_rejected" };
  if (row.status !== "queued" && row.status !== "canceled") return { ok: false, reason: "void_status_rejected" };
  return { ok: true };
}

export async function voidNeverAcceptedQueuedOutbox(input: {
  query: Query;
  outboxId: string;
  actor: string;
  authorized: boolean;
  reason?: string;
  now?: Date;
  invoiceNumber?: string;
  jobId?: string;
  business?: string;
  approvalSha256?: string;
  windowStart?: string;
  windowEnd?: string;
  codeSha?: string;
  deploymentAnchor?: string;
}): Promise<LegacyQueuedVoidResult> {
  if (input.authorized !== true) return empty("cli_authorization_required");
  if (input.outboxId.trim() !== LEGACY_ABORTED_S901_OUTBOX_ID) return empty("void_outbox_not_pinned");
  const actor = input.actor.trim().toLowerCase();
  if (!actor) return empty("actor_required");
  if (!(await detectStage1SchemaReady(input.query))) return empty("schema_068_required");
  const recoverySchema = await detectStage2cdRecoverySchemaStatus(input.query);
  if (recoverySchema !== "ready") return empty(recoverySchema === "absent" ? "schema_069_required" : "schema_069_partial");
  const admissionStatus = await detectAdmissionSchemaStatus(input.query);
  if (admissionStatus === "partial" || admissionStatus === "error") return empty("schema_070_partial");
  if (admissionStatus === "ready") {
    if (!input.approvalSha256 || !input.windowStart || !input.windowEnd || !input.codeSha || !input.deploymentAnchor) {
      return empty("approval_manifest_required");
    }
  }
  const now = input.now ?? new Date();
  const reason = (input.reason ?? LEGACY_QUEUED_VOID_REASON).trim() || LEGACY_QUEUED_VOID_REASON;

  try {
    return await runQueryTransaction(input.query, async (tx) => {
      await acquireStage2AdvisoryLock(tx);
      await lockLegacyGatesInBusinessOrder(tx);
      const gates = await tx<{ business: string; send_enabled: boolean; revoked: boolean }>(
        `SELECT business, send_enabled, revoked FROM platform.invoice_gmail_send_gate
          WHERE org_id = $1 AND business IN ('emoro', 'emporo')
          ORDER BY business`,
        [DEFAULT_ORG_ID],
      );
      const locked = await tx<Parameters<typeof asEmailOutboxRow>[0]>(
        `SELECT ${OUTBOX_RETURNING} FROM platform.email_outbox WHERE id = $1::uuid FOR UPDATE`,
        [input.outboxId],
      );
      const current = locked[0] ? asEmailOutboxRow(locked[0]) : null;
      if (!current) return empty("missing");
      const invoiceNumber = String(current.payload.invoiceNumber ?? "").trim();
      if (input.invoiceNumber && input.invoiceNumber.trim() !== invoiceNumber) {
        return empty("invoice_mismatch", { outboxId: current.id, invoiceNumber, status: current.status });
      }
      if (input.jobId && (current.jobId ?? "") !== input.jobId.trim()) {
        return empty("job_mismatch", { outboxId: current.id, invoiceNumber, status: current.status });
      }
      if (input.business && current.business !== input.business.trim()) {
        return empty("brand_mismatch", { outboxId: current.id, invoiceNumber, status: current.status });
      }
      if (current.orgId !== DEFAULT_ORG_ID) return empty("org_mismatch", { outboxId: current.id, invoiceNumber, status: current.status });
      if (gates.length !== 2 || gates.some((row) => row.revoked !== true || row.send_enabled === true)) {
        return empty("legacy_gate_not_revoked", { outboxId: current.id, invoiceNumber, status: current.status });
      }
      if (current.payload.productionGmail !== true) {
        return empty("not_production_row", { outboxId: current.id, invoiceNumber, status: current.status });
      }
      if (invoiceNumber !== "TEST_INV_S901" || current.business !== "emoro") {
        return empty("void_legacy_s901_required", { outboxId: current.id, invoiceNumber, status: current.status });
      }
      if (String(current.payload.approvalId ?? "") !== LEGACY_ABORTED_S901_APPROVAL_ID) {
        return empty("void_approval_mismatch", { outboxId: current.id, invoiceNumber, status: current.status });
      }
      if ((current.claimToken ?? "").trim() || (current.smtpMessageId ?? "").trim() || (current.deliveredRfcMessageId ?? "").trim()) {
        return empty("void_send_evidence_present", { outboxId: current.id, invoiceNumber, status: current.status });
      }
      const invoices = await tx<{ inactive: unknown; notion_id: string; business: string; job_id: string }>(
        `SELECT inactive, notion_id, business, job_id FROM platform.invoices WHERE invoice_number = $1 FOR UPDATE`,
        [invoiceNumber],
      );
      const docs = await tx<{ is_test: unknown; job_id: string; business: string; number: string | null }>(
        `SELECT is_test, job_id, business, number FROM platform.billing_docs WHERE id = $1::uuid FOR UPDATE`,
        [current.invoiceId],
      );
      if (invoices.length !== 1 || docs.length !== 1) {
        return empty("synthetic_record_required", { outboxId: current.id, invoiceNumber, status: current.status });
      }
      if (!isUnifiedSyntheticRecord({
        isTest: docs[0]!.is_test,
        inactive: invoices[0]!.inactive,
        invoiceNumber,
        jobId: docs[0]!.job_id,
        notionId: invoices[0]!.notion_id,
        business: invoices[0]!.business,
        orgId: current.orgId,
      })) {
        return empty("synthetic_record_required", { outboxId: current.id, invoiceNumber, status: current.status });
      }
      if (docs[0]!.job_id !== (current.jobId ?? "") || invoices[0]!.job_id !== docs[0]!.job_id) {
        return empty("job_mismatch", { outboxId: current.id, invoiceNumber, status: current.status });
      }
      if (docs[0]!.business !== current.business || invoices[0]!.business !== current.business) {
        return empty("brand_mismatch", { outboxId: current.id, invoiceNumber, status: current.status });
      }
      if ((docs[0]!.number ?? "").trim() !== invoiceNumber) {
        return empty("invoice_mismatch", { outboxId: current.id, invoiceNumber, status: current.status });
      }
      if (current.status === "canceled" && current.canceledAt) {
        const audit = await tx<{ id: string }>(
          `SELECT id::text AS id FROM platform.invoice_gmail_void_audit WHERE outbox_id = $1::uuid`,
          [current.id],
        );
        if (audit.length === 1) {
          return {
            ok: true,
            voided: true,
            idempotent: true,
            reason: "",
            outboxId: current.id,
            invoiceNumber,
            status: "canceled",
            retryable: false,
          };
        }
      }
      const neverAccepted = neverAcceptedQueuedOutbox({
        status: current.status,
        attemptCount: current.attemptCount,
        providerMessageId: current.providerMessageId,
        sentAt: current.sentAt,
        claimedAt: current.claimedAt,
      });
      if (!neverAccepted.ok) {
        return empty(neverAccepted.reason, { outboxId: current.id, invoiceNumber, status: current.status });
      }
      if (current.status !== "queued") {
        return empty("void_status_rejected", { outboxId: current.id, invoiceNumber, status: current.status });
      }
      const barrier = await readInvoiceFamilyBarrier({
        query: tx,
        orgId: current.orgId,
        business: current.business,
        invoiceId: current.invoiceId ?? "",
        invoiceNumber,
        revisionKey: current.revisionKey,
        rootInvoiceId: String(current.payload.rootInvoiceId ?? ""),
      });
      if (!barrier) return empty("family_barrier_missing", { outboxId: current.id, invoiceNumber, status: current.status });
      if (barrier.state !== "claimed") {
        return empty("void_barrier_state_rejected", { outboxId: current.id, invoiceNumber, status: current.status });
      }
      if (!barrier.outboxId || barrier.outboxId !== current.id || barrier.outboxId !== LEGACY_ABORTED_S901_OUTBOX_ID) {
        return empty("family_barrier_mismatch", { outboxId: current.id, invoiceNumber, status: current.status });
      }
      const ledger = await tx<{ n: string | number }>(
        `SELECT count(*)::int AS n FROM platform.invoice_gmail_send_attempt_ledger
          WHERE org_id = $1 AND business = $2 AND family_key = $3`,
        [current.orgId, current.business, barrier.familyKey],
      );
      if (Number(ledger[0]?.n ?? 0) !== 1) {
        return empty("void_attempt_ledger_unclear", { outboxId: current.id, invoiceNumber, status: current.status });
      }
      const started = await tx<{ http_post_started_at: string | Date | null }>(
        `SELECT http_post_started_at FROM platform.invoice_send_family_barrier
          WHERE org_id = $1 AND business = $2 AND family_key = $3 FOR UPDATE`,
        [current.orgId, current.business, barrier.familyKey],
      );
      if (started[0]?.http_post_started_at) {
        return empty("void_http_post_started", { outboxId: current.id, invoiceNumber, status: current.status });
      }
      const updated = await tx<Parameters<typeof asEmailOutboxRow>[0]>(
        `UPDATE platform.email_outbox
            SET status = 'canceled',
                canceled_at = $4,
                last_error = $5,
                payload = payload || $6::jsonb,
                updated_at = $4
          WHERE id = $1::uuid AND org_id = $2 AND business = $3
            AND status = 'queued'
            AND attempt_count = 0
            AND coalesce(provider_message_id, '') = ''
            AND sent_at IS NULL
            AND claimed_at IS NULL
            AND canceled_at IS NULL
          RETURNING ${OUTBOX_RETURNING}`,
        [
          current.id,
          current.orgId,
          current.business,
          now.toISOString(),
          reason,
          JSON.stringify({
            voided: true,
            voidReason: reason,
            voidedAt: now.toISOString(),
            voidedBy: actor,
            retryable: false,
            resendable: false,
            deliveryState: "voided_never_accepted",
          }),
        ],
      );
      if (updated.length !== 1 || !updated[0]) {
        return empty("void_cas_failed", { outboxId: current.id, invoiceNumber, status: current.status });
      }
      const moved = await tx<{ family_key: string }>(
        `UPDATE platform.invoice_send_family_barrier
            SET state = 'canceled',
                last_error = $5,
                updated_at = $6
          WHERE org_id = $1 AND business = $2 AND family_key = $3
            AND claim_token = $4
            AND state = 'claimed'
            AND http_post_started_at IS NULL
          RETURNING family_key`,
        [current.orgId, current.business, barrier.familyKey, barrier.claimToken, reason, now.toISOString()],
      );
      if (moved.length !== 1) {
        throw new Error("void_barrier_cas_failed");
      }
      await tx(
        `INSERT INTO platform.invoice_gmail_void_audit (
           org_id, business, outbox_id, invoice_number, family_key, reason, actor
         ) VALUES ($1, $2, $3::uuid, $4, $5, $6, $7)`,
        [current.orgId, current.business, current.id, invoiceNumber, barrier.familyKey, reason, actor],
      );
      if ((await detectAdmissionSchemaStatus(tx)) === "ready") {
        if (!input.approvalSha256 || !input.windowStart || !input.windowEnd || !input.codeSha || !input.deploymentAnchor) {
          throw new Error("approval_manifest_required");
        }
        const consumed = await consumeAdmissionReceipt({
          query: tx,
          approvalSha256: input.approvalSha256,
          kind: "stage2cd-legacy-queued-void-approval",
          runId: "",
          codeSha: input.codeSha,
          deploymentAnchor: input.deploymentAnchor,
          windowStart: input.windowStart,
          windowEnd: input.windowEnd,
          actor,
        });
        if (!consumed.ok) throw new Error(consumed.reason);
      }
      return {
        ok: true,
        voided: true,
        idempotent: false,
        reason: "",
        outboxId: current.id,
        invoiceNumber,
        status: "canceled",
        retryable: false as const,
      };
    });
  } catch (error) {
    return empty(error instanceof Error ? error.message : "void_failed");
  }
}

export const ABORTED_SESSION_QUEUED_VOID_REASON = "stage2cd_aborted_session_queued_never_accepted";
export const STAGE2CD_ABORTED_SESSION_VOID_KIND = "stage2cd-aborted-session-queued-void-approval";

export async function voidAbortedSessionQueuedOutbox(input: {
  query: Query;
  outboxId: string;
  sessionId: string;
  actor: string;
  authorized: boolean;
  invoiceNumber: string;
  jobId: string;
  business: string;
  approvalSha256: string;
  windowStart: string;
  windowEnd: string;
  codeSha: string;
  deploymentAnchor: string;
  now?: Date;
}): Promise<LegacyQueuedVoidResult> {
  if (input.authorized !== true) return empty("cli_authorization_required");
  const actor = input.actor.trim().toLowerCase();
  if (!actor) return empty("actor_required");
  if (!(await detectStage1SchemaReady(input.query))) return empty("schema_068_required");
  const recoverySchema = await detectStage2cdRecoverySchemaStatus(input.query);
  if (recoverySchema !== "ready") return empty(recoverySchema === "absent" ? "schema_069_required" : "schema_069_partial");
  if (!(await detectAdmissionSchemaReady(input.query))) return empty("schema_070_required");
  if (!input.approvalSha256 || !input.windowStart || !input.windowEnd || !input.codeSha || !input.deploymentAnchor) {
    return empty("approval_manifest_required");
  }
  if (!isStage2cdSessionSyntheticNumber(input.invoiceNumber)) return empty("session_invoice_required");
  const now = input.now ?? new Date();
  try {
    return await runQueryTransaction(input.query, async (tx) => {
      await acquireStage2AdvisoryLock(tx);
      await lockControlledSessionRow(tx, input.sessionId);
      await lockLegacyGatesInBusinessOrder(tx);
      await lockSessionGatesInBusinessOrder(tx, input.sessionId);
      const session = await tx<{ status: string; approval_sha256: string }>(
        `SELECT status, approval_sha256 FROM platform.invoice_gmail_controlled_session WHERE session_id = $1::uuid`,
        [input.sessionId],
      );
      if (!session[0]) return empty("session_missing");
      if (session[0].status !== "revoked" && session[0].status !== "closed") {
        return empty("session_not_terminal");
      }
      if (session[0].approval_sha256 === input.approvalSha256.trim().toLowerCase()) {
        return empty("authorization_reuse_rejected");
      }
      const fixture = await tx<{ invoice_number: string; job_id: string; business: string }>(
        `SELECT invoice_number, job_id, business FROM platform.invoice_gmail_session_fixture
          WHERE session_id = $1::uuid AND invoice_number = $2`,
        [input.sessionId, input.invoiceNumber.trim()],
      );
      if (fixture.length !== 1) return empty("session_fixture_missing");
      if (fixture[0]!.job_id !== input.jobId.trim() || fixture[0]!.business !== input.business.trim()) {
        return empty("void_identity_mismatch");
      }
      const gates = await tx<{ send_enabled: boolean; revoked: boolean }>(
        `SELECT send_enabled, revoked FROM platform.invoice_gmail_session_gate WHERE session_id = $1::uuid`,
        [input.sessionId],
      );
      if (gates.length !== 2 || gates.some((row) => row.send_enabled === true || row.revoked !== true)) {
        return empty("session_gate_not_revoked");
      }
      const locked = await tx<Parameters<typeof asEmailOutboxRow>[0]>(
        `SELECT ${OUTBOX_RETURNING} FROM platform.email_outbox WHERE id = $1::uuid FOR UPDATE`,
        [input.outboxId],
      );
      const current = locked[0] ? asEmailOutboxRow(locked[0]) : null;
      if (!current) return empty("missing");
      const invoiceNumber = String(current.payload.invoiceNumber ?? "").trim();
      if (invoiceNumber !== input.invoiceNumber.trim()) return empty("invoice_mismatch", { outboxId: current.id, invoiceNumber, status: current.status });
      if ((current.jobId ?? "") !== input.jobId.trim() || current.business !== input.business.trim()) {
        return empty("void_identity_mismatch", { outboxId: current.id, invoiceNumber, status: current.status });
      }
      const neverAccepted = neverAcceptedQueuedOutbox({
        status: current.status,
        attemptCount: current.attemptCount,
        providerMessageId: current.providerMessageId ?? "",
        sentAt: current.sentAt,
        claimedAt: current.claimedAt,
      });
      if (!neverAccepted.ok) return empty(neverAccepted.reason, { outboxId: current.id, invoiceNumber, status: current.status });
      if (current.status === "canceled" && current.canceledAt) {
        const audit = await tx<{ id: string }>(
          `SELECT id::text AS id FROM platform.invoice_gmail_void_audit WHERE outbox_id = $1::uuid`,
          [current.id],
        );
        if (audit.length === 1) {
          return {
            ok: true, voided: false, idempotent: true, reason: "", outboxId: current.id, invoiceNumber, status: "canceled", retryable: false,
          };
        }
        return empty("void_audit_missing", { outboxId: current.id, invoiceNumber, status: current.status });
      }
      if (current.status !== "queued") return empty("void_status_rejected", { outboxId: current.id, invoiceNumber, status: current.status });
      if ((current.claimToken ?? "").trim() || (current.smtpMessageId ?? "").trim() || (current.deliveredRfcMessageId ?? "").trim()) {
        return empty("void_send_evidence_present", { outboxId: current.id, invoiceNumber, status: current.status });
      }
      const barrier = await readInvoiceFamilyBarrier({
        query: tx,
        orgId: current.orgId,
        business: current.business,
        invoiceId: current.invoiceId ?? "",
        invoiceNumber,
        revisionKey: current.revisionKey,
        rootInvoiceId: String(current.payload.rootInvoiceId ?? ""),
      });
      if (!barrier) return empty("family_barrier_missing", { outboxId: current.id, invoiceNumber, status: current.status });
      if (barrier.state !== "claimed" || barrier.outboxId !== current.id) {
        return empty("void_barrier_state_rejected", { outboxId: current.id, invoiceNumber, status: current.status });
      }
      const started = await tx<{ http_post_started_at: string | Date | null }>(
        `SELECT http_post_started_at FROM platform.invoice_send_family_barrier
          WHERE org_id = $1 AND business = $2 AND family_key = $3 FOR UPDATE`,
        [current.orgId, current.business, barrier.familyKey],
      );
      if (started[0]?.http_post_started_at) return empty("void_http_post_started", { outboxId: current.id, invoiceNumber, status: current.status });
      const updated = await tx<Parameters<typeof asEmailOutboxRow>[0]>(
        `UPDATE platform.email_outbox
            SET status = 'canceled', canceled_at = $4, last_error = $5, payload = payload || $6::jsonb, updated_at = $4
          WHERE id = $1::uuid AND org_id = $2 AND business = $3
            AND status = 'queued' AND attempt_count = 0
            AND coalesce(provider_message_id, '') = '' AND sent_at IS NULL AND claimed_at IS NULL AND canceled_at IS NULL
          RETURNING ${OUTBOX_RETURNING}`,
        [
          current.id, current.orgId, current.business, now.toISOString(), ABORTED_SESSION_QUEUED_VOID_REASON,
          JSON.stringify({
            voided: true,
            voidReason: ABORTED_SESSION_QUEUED_VOID_REASON,
            voidedAt: now.toISOString(),
            voidedBy: actor,
            retryable: false,
            resendable: false,
            deliveryState: "voided_never_accepted",
          }),
        ],
      );
      if (updated.length !== 1) return empty("void_cas_failed", { outboxId: current.id, invoiceNumber, status: current.status });
      const moved = await tx<{ family_key: string }>(
        `UPDATE platform.invoice_send_family_barrier
            SET state = 'canceled', last_error = $5, updated_at = $6
          WHERE org_id = $1 AND business = $2 AND family_key = $3 AND claim_token = $4
            AND state = 'claimed' AND http_post_started_at IS NULL
          RETURNING family_key`,
        [current.orgId, current.business, barrier.familyKey, barrier.claimToken, ABORTED_SESSION_QUEUED_VOID_REASON, now.toISOString()],
      );
      if (moved.length !== 1) throw new Error("void_barrier_cas_failed");
      await tx(
        `INSERT INTO platform.invoice_gmail_void_audit (
           org_id, business, outbox_id, invoice_number, family_key, reason, actor
         ) VALUES ($1, $2, $3::uuid, $4, $5, $6, $7)`,
        [current.orgId, current.business, current.id, invoiceNumber, barrier.familyKey, ABORTED_SESSION_QUEUED_VOID_REASON, actor],
      );
      const consumed = await consumeAdmissionReceipt({
        query: tx,
        approvalSha256: input.approvalSha256.trim().toLowerCase(),
        kind: STAGE2CD_ABORTED_SESSION_VOID_KIND,
        runId: "",
        codeSha: input.codeSha,
        deploymentAnchor: input.deploymentAnchor,
        windowStart: input.windowStart,
        windowEnd: input.windowEnd,
        actor,
      });
      if (!consumed.ok) throw new Error(consumed.reason);
      return {
        ok: true, voided: true, idempotent: false, reason: "", outboxId: current.id, invoiceNumber, status: "canceled", retryable: false as const,
      };
    });
  } catch (error) {
    return empty(error instanceof Error ? error.message : "void_failed");
  }
}

export async function leftoverNeverAcceptedQueuedSynthetic(query: Query): Promise<boolean> {
  const rows = await query<{ n: string | number }>(
    `SELECT count(*)::int AS n
       FROM platform.email_outbox
      WHERE org_id = $1
        AND payload->>'productionGmail' = 'true'
        AND (
          payload->>'invoiceNumber' IN ('TEST_INV_S901', 'TEST_INV_S902')
          OR ${SQL_SESSION_INVOICE_MATCH}
        )
        AND status IN ('queued', 'sending', 'unknown')`,
    [DEFAULT_ORG_ID],
  );
  return Number(rows[0]?.n ?? 0) > 0;
}
