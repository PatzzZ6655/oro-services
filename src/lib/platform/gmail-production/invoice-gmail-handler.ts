import { drawingsJson } from "@/lib/draw/http";
import type { Query } from "@/lib/jobs/queries";
import type { StaffSession } from "@/lib/auth/session";
import { bindOwnerActor } from "@/lib/platform/gmail-production/auth";
import { readInvoiceSendApproval, revokeInvoiceSendApproval } from "@/lib/platform/gmail-production/approval";
import {
  invoiceGmailProductionApprovalEnabled,
  invoiceGmailProductionReconcileEnabled,
  invoiceGmailProductionSendEnabled,
  invoiceGmailProductionStage2ProbeEnabled,
  invoiceGmailProductionStage2ProbeFlagsClean,
  invoiceGmailProductionStage2bProbeOnly,
  invoiceGmailProductionLegacyVoidEnabled,
} from "@/lib/platform/gmail-production/flags";
import { bodySha256 } from "@/lib/platform/gmail-production/mime";
import {
  cancelProductionGmailSend,
  dispatchProductionGmailSend,
  enqueueProductionGmailSend,
  probeProductionGmailReadiness,
  recoverUnknownProductionSend,
  type ProductionSendTransport,
} from "@/lib/platform/gmail-production/production-send";
import { createProductionGmailReconcileClient, PRODUCTION_GMAIL_RECONCILE_BUDGET_MS } from "@/lib/platform/gmail-production/reconcile-client";
import { createProductionGmailStage2ProbeClient } from "@/lib/platform/gmail-production/stage2-probe-client";
import { closeLiveSendGate, writeLiveSendGate } from "@/lib/platform/gmail-production/send-gate";
import { closeSessionSendGate, finalizeControlledSession, readSessionIdForInvoice, writeSessionSendGate } from "@/lib/platform/gmail-production/session-gate";
import { isStage2cdSessionSyntheticNumber } from "@/lib/platform/invoices/synthetic-isolation";
import { voidNeverAcceptedQueuedOutbox } from "@/lib/platform/gmail-production/legacy-queued-void";
import { loadAuthoritativeInvoiceRecord, loadAuthoritativeInvoiceSource } from "@/lib/platform/gmail-production/source-record";
import { readEmailOutbox } from "@/lib/platform/outbox/store";
import type { GmailReconcileClient } from "@/lib/platform/outbox/gmail-reconcile";
import { APPROVAL_WINDOW_MS, createStage2SyntheticApprovalAtomically } from "@/lib/platform/gmail-production/send-window";
import { resolveControlledSyntheticFixtures } from "@/lib/platform/gmail-production/synthetic-fixtures";
import { readDbClock } from "@/lib/platform/gmail-production/send-window";
import { isUnifiedSyntheticRecord } from "@/lib/platform/invoices/synthetic-isolation";
import { DEFAULT_ORG_ID } from "@/lib/platform/outbox/types";
import { staffRole } from "@/lib/auth/session";
import { createHash } from "node:crypto";
import { readDeploymentAnchor } from "@/lib/platform/gmail-production/admission";
import { readExecutingCodeSha } from "@/lib/platform/gmail-production/production-safe-entry";

function disabled(mode: string): Response {
  return drawingsJson({ ok: false, mode, sent: false, reason: "disabled", message: "Production Gmail is off. Nothing was sent." }, 403);
}

function clientPayloadPresent(input: Record<string, unknown>): boolean {
  return input.taxInvoicePdfBase64 !== undefined
    || input.companionPdfBase64 !== undefined
    || input.text !== undefined
    || input.invoiceVersion !== undefined
    || input.scheduledSendAt !== undefined
    || input.from !== undefined
    || input.to !== undefined
    || input.taxPdfSha256 !== undefined;
}

function explicitOrgId(body: Record<string, unknown>): string {
  return typeof body.orgId === "string" ? body.orgId.trim() : typeof body.org_id === "string" ? body.org_id.trim() : "";
}

function explicitBusiness(body: Record<string, unknown>): string {
  return typeof body.business === "string" ? body.business.trim() : "";
}

function closeOnlyRequested(body: Record<string, unknown>): boolean {
  if (body.sendEnabled === true || body.enabled === true) return false;
  return body.sendEnabled === false || body.enabled === false || body.closeOnly === true;
}

export async function handleInvoiceGmailRequest(input: {
  session: StaffSession;
  body: Record<string, unknown>;
  query: Query;
  env?: Record<string, string | undefined>;
  transport?: ProductionSendTransport;
  gmail?: GmailReconcileClient;
  now?: Date;
}): Promise<Response> {
  const env = input.env ?? process.env;
  const body = input.body;
  const mode = typeof body.mode === "string" ? body.mode : "";
  const jobId = typeof body.jobId === "string" ? body.jobId.trim() : "";
  const invoiceNumber = typeof body.invoiceNumber === "string" ? body.invoiceNumber.trim() : "";
  const stage2bOnly = invoiceGmailProductionStage2bProbeOnly(env);

  if (mode === "probe") {
    if (!invoiceGmailProductionStage2ProbeEnabled(env)) return disabled(mode);
    if (!invoiceGmailProductionStage2ProbeFlagsClean(env)) {
      return drawingsJson({ ok: false, mode, sent: false, reason: "stage2_probe_flags_must_stay_off" }, 403);
    }
    const owner = bindOwnerActor({
      session: input.session,
      record: {
        orgId: "oro",
        business: "emoro",
        invoiceId: "probe",
        invoiceNumber: "TEST_INV_S1",
        notionId: "",
        rootInvoiceId: "probe",
        liveVersion: "1",
      },
    });
    if (!owner.ok) return drawingsJson({ ok: false, message: "This request is not authorized." }, owner.status);
    const probed = await probeProductionGmailReadiness({
      query: input.query,
      gmail: input.gmail ?? createProductionGmailStage2ProbeClient({ env }),
      probeMessageId: typeof body.probeMessageId === "string" ? body.probeMessageId : "",
      env,
    });
    return drawingsJson(probed, probed.overallOk ? 200 : 403);
  }

  if (mode === "gate") {
    if (!input.session?.email || staffRole(input.session.email) !== "owner") {
      return drawingsJson({ ok: false, message: "This request is not authorized." }, input.session?.email ? 403 : 401);
    }
    const orgId = explicitOrgId(body);
    const business = explicitBusiness(body);
    if (!orgId || !business) {
      return drawingsJson({ ok: false, reason: "org_business_required", message: "Explicit org_id and business are required." }, 400);
    }
    if (orgId !== DEFAULT_ORG_ID) {
      return drawingsJson({ ok: false, reason: "org_mismatch" }, 403);
    }
    if (business !== "emoro" && business !== "emporo") {
      return drawingsJson({ ok: false, reason: "brand_mismatch" }, 403);
    }
    if (closeOnlyRequested(body)) {
      const sessionId = typeof body.sessionId === "string" ? body.sessionId.trim() : typeof body.session_id === "string" ? body.session_id.trim() : "";
      if (sessionId) {
        const closedSession = await closeSessionSendGate({
          query: input.query,
          sessionId,
          orgId,
          business,
          updatedBy: input.session.email,
        });
        if (closedSession.ok) {
          const remaining = await input.query<{ n: string | number }>(
            `SELECT count(*)::int AS n FROM platform.invoice_gmail_session_gate
              WHERE session_id = $1::uuid AND (revoked IS NOT TRUE OR send_enabled IS TRUE)`,
            [sessionId],
          );
          if (Number(remaining[0]?.n ?? 1) === 0) {
            await finalizeControlledSession({
              query: input.query,
              sessionId,
              status: "closed",
              reason: "brand_gates_closed",
            });
          }
        }
        return drawingsJson({
          ok: closedSession.ok,
          sendEnabled: false,
          revoked: true,
          closeOnly: true,
          sessionId,
          orgId,
          business,
          jobId: jobId || undefined,
          invoiceNumber: invoiceNumber || undefined,
          reason: closedSession.ok ? "" : closedSession.reason,
        }, closedSession.ok ? 200 : 409);
      }
      const closed = await closeLiveSendGate({
        query: input.query,
        orgId,
        business,
        updatedBy: input.session.email,
      });
      return drawingsJson({ ok: closed.ok, sendEnabled: false, revoked: true, closeOnly: true, reason: closed.ok ? "" : closed.reason }, closed.ok ? 200 : 409);
    }
    if (stage2bOnly || !invoiceGmailProductionSendEnabled(env)) return disabled(mode);
    if (body.sendEnabled !== true && body.enabled !== true) {
      return drawingsJson({ ok: false, reason: "gate_enable_rejected" }, 403);
    }
    if (!jobId || !invoiceNumber) {
      return drawingsJson({ ok: false, message: "Choose the job and invoice." }, 400);
    }
    const loadedGate = await loadAuthoritativeInvoiceRecord({ query: input.query, jobId, invoiceNumber });
    if (!loadedGate.ok) {
      const status = loadedGate.reason === "ambiguous_invoice_lookup" ? 409 : 404;
      return drawingsJson({ ok: false, reason: loadedGate.reason, message: "The invoice record could not be read." }, status);
    }
    const boundGate = bindOwnerActor({
      session: input.session,
      record: loadedGate.record,
      clientOrgId: orgId,
      clientBusiness: business,
      clientApproved: body.approved,
    });
    if (!boundGate.ok) return drawingsJson({ ok: false, message: "This request is not authorized." }, boundGate.status);
    if (!isUnifiedSyntheticRecord({
      isTest: loadedGate.record.isSynthetic,
      inactive: loadedGate.record.inactive,
      invoiceNumber: loadedGate.record.invoiceNumber,
      jobId: loadedGate.record.jobId,
      notionId: loadedGate.record.notionId,
      business: loadedGate.record.business,
      orgId: boundGate.actor.orgId,
    })) {
      return drawingsJson({ ok: false, reason: "synthetic_record_required" }, 409);
    }
    const deadlineRaw = typeof body.sessionDeadline === "string" ? body.sessionDeadline : typeof body.session_deadline === "string" ? body.session_deadline : "";
    const sessionDeadline = deadlineRaw ? new Date(deadlineRaw) : null;
    if (!sessionDeadline || !Number.isFinite(sessionDeadline.getTime())) {
      return drawingsJson({ ok: false, reason: "session_deadline_required" }, 400);
    }
    const sessionId = typeof body.sessionId === "string" ? body.sessionId.trim() : typeof body.session_id === "string" ? body.session_id.trim() : "";
    if (isStage2cdSessionSyntheticNumber(loadedGate.record.invoiceNumber)) {
      if (!sessionId) return drawingsJson({ ok: false, reason: "session_id_required" }, 400);
      const boundSession = await readSessionIdForInvoice(input.query, loadedGate.record.invoiceNumber);
      if (boundSession) {
        const { assertEmporoOnlyBrandAllowed } = await import("@/lib/platform/gmail-production/emporo-only");
        const brandAllowed = await assertEmporoOnlyBrandAllowed({
          query: input.query,
          sessionId: boundSession,
          business: loadedGate.record.business,
        });
        if (!brandAllowed.ok) return drawingsJson({ ok: false, reason: brandAllowed.reason }, 409);
      }
      if (!boundSession || boundSession !== sessionId) {
        return drawingsJson({ ok: false, reason: "session_id_mismatch" }, 409);
      }
      const openedSession = await writeSessionSendGate({
        query: input.query,
        sessionId,
        orgId: boundGate.actor.orgId,
        business: boundGate.record.business,
        sendEnabled: true,
        revoked: false,
        updatedBy: boundGate.actor.email,
        sessionDeadline,
        now: input.now,
      });
      if (!openedSession.ok) return drawingsJson({ ok: false, reason: openedSession.reason }, 409);
      return drawingsJson({
        ok: true,
        sendEnabled: true,
        revoked: false,
        sessionId,
        orgId: boundGate.actor.orgId,
        business: boundGate.record.business,
        jobId,
        invoiceNumber,
        sessionDeadline: sessionDeadline.toISOString(),
        dbNow: (await readDbClock(input.query)).toISOString(),
      });
    }
    const opened = await writeLiveSendGate({
      query: input.query,
      orgId: boundGate.actor.orgId,
      business: boundGate.record.business,
      sendEnabled: true,
      revoked: false,
      updatedBy: boundGate.actor.email,
      sessionDeadline,
    });
    if (!opened.ok) return drawingsJson({ ok: false, reason: opened.reason }, 409);
    return drawingsJson({
      ok: true,
      sendEnabled: true,
      revoked: false,
      orgId: boundGate.actor.orgId,
      business: boundGate.record.business,
      jobId,
      invoiceNumber,
      sessionDeadline: sessionDeadline.toISOString(),
      dbNow: (await readDbClock(input.query)).toISOString(),
    });
  }

  if (stage2bOnly) {
    return drawingsJson({
      ok: false,
      mode,
      sent: false,
      reason: "stage2b_probe_only",
      message: "Stage 2B is read-only. Nothing was sent.",
    }, 403);
  }

  if (!jobId || !invoiceNumber) {
    return drawingsJson({ ok: false, message: "Choose the job and invoice." }, 400);
  }
  const loaded = await loadAuthoritativeInvoiceRecord({ query: input.query, jobId, invoiceNumber });
  if (!loaded.ok) {
    const status = loaded.reason === "ambiguous_invoice_lookup" ? 409 : 404;
    return drawingsJson({ ok: false, reason: loaded.reason, message: "The invoice record could not be read." }, status);
  }
  const bound = bindOwnerActor({
    session: input.session,
    record: loaded.record,
    clientOrgId: body.orgId,
    clientBusiness: body.business,
    clientApproved: body.approved,
  });
  if (!bound.ok) return drawingsJson({ ok: false, message: "This request is not authorized." }, bound.status);
  if (isStage2cdSessionSyntheticNumber(loaded.record.invoiceNumber)) {
    const requestedSession = typeof body.sessionId === "string" ? body.sessionId.trim() : typeof body.session_id === "string" ? body.session_id.trim() : "";
    const boundSession = await readSessionIdForInvoice(input.query, loaded.record.invoiceNumber);
    if (!requestedSession) return drawingsJson({ ok: false, reason: "session_id_required" }, 400);
    if (!boundSession || boundSession !== requestedSession) {
      return drawingsJson({ ok: false, reason: "session_id_mismatch" }, 409);
    }
    const { assertEmporoOnlyBrandAllowed } = await import("@/lib/platform/gmail-production/emporo-only");
    const brandAllowed = await assertEmporoOnlyBrandAllowed({
      query: input.query,
      sessionId: boundSession,
      business: loaded.record.business,
    });
    if (!brandAllowed.ok) return drawingsJson({ ok: false, reason: brandAllowed.reason }, 409);
    if (mode === "approve") {
      const { assertReadableSessionMode, strictReconcileGuard } = await import("@/lib/platform/gmail-production/emporo-only");
      const sessionMode = await assertReadableSessionMode(input.query, boundSession);
      if (!sessionMode.ok) return drawingsJson({ ok: false, reason: sessionMode.reason }, 409);
      if (sessionMode.mode === "emporo_only" && !strictReconcileGuard(env).ok) {
        return drawingsJson({ ok: false, reason: "strict_reconcile_guard_failed" }, 409);
      }
    }
  }

  if (mode === "approve") {
    if (!invoiceGmailProductionApprovalEnabled(env)) return disabled(mode);
    if (clientPayloadPresent(body)) {
      return drawingsJson({ ok: false, reason: "client_payload_rejected", message: "Client PDFs, text, and versions are rejected." }, 400);
    }
    const source = await loadAuthoritativeInvoiceSource({
      query: input.query,
      jobId,
      invoiceNumber,
      env,
    });
    if (!source.ok) return drawingsJson({ ok: false, reason: source.reason }, 409);
    const fixtures = await resolveControlledSyntheticFixtures({
      query: input.query,
      invoiceNumber: source.source.invoiceNumber,
    });
    const pinned = fixtures.find((fixture) => fixture.invoiceNumber === source.source.invoiceNumber);
    if (!pinned) return drawingsJson({ ok: false, reason: "synthetic_fixture_not_pinned" }, 409);
    const dbNow = input.now ?? await readDbClock(input.query);
    const expiresAt = new Date(dbNow.getTime() + APPROVAL_WINDOW_MS);
    const created = await createStage2SyntheticApprovalAtomically({
      query: input.query,
      orgId: bound.actor.orgId,
      business: source.source.business,
      invoiceId: source.source.invoiceId,
      invoiceNumber: source.source.invoiceNumber,
      invoiceVersion: source.source.liveVersion,
      rootInvoiceId: source.source.rootInvoiceId,
      taxPdfSha256: source.source.taxSha256,
      companionPdfSha256: source.source.companionSha256,
      expectedTaxSha256: pinned.taxSha256,
      expectedCompanionSha256: pinned.companionSha256,
      fromHeader: source.source.fromHeader,
      toHeader: source.source.recipient,
      subject: source.source.subject,
      bodySha256: bodySha256(source.source.bodyText),
      bodyText: source.source.bodyText,
      sendMode: source.source.sendMode,
      notionId: source.source.notionId,
      expiresAt,
      authorizedBy: bound.actor.email,
    });
    return drawingsJson({
      ok: created.ok,
      approvalId: created.ok ? created.approval.id : "",
      expiresAt: created.ok ? created.approval.expiresAt : "",
      orgId: bound.actor.orgId,
      business: source.source.business,
      jobId,
      invoiceNumber,
      sessionId: typeof body.sessionId === "string" ? body.sessionId.trim() : "",
      dbNow: dbNow.toISOString(),
      reason: created.ok ? "" : created.reason,
    }, created.ok ? 200 : 409);
  }

  if (mode === "enqueue") {
    if (!invoiceGmailProductionSendEnabled(env)) return disabled(mode);
    if (clientPayloadPresent(body)) return drawingsJson({ ok: false, reason: "client_payload_rejected" }, 400);
    const approval = await readInvoiceSendApproval(input.query, typeof body.approvalId === "string" ? body.approvalId : "");
    if (!approval || approval.invoiceId !== bound.record.invoiceId || approval.business !== bound.record.business) {
      return drawingsJson({ ok: false, reason: "ownership_mismatch" }, 403);
    }
    const queued = await enqueueProductionGmailSend({
      query: input.query,
      approvalId: approval.id,
      actorEmail: bound.actor.email,
      jobId,
      env,
      now: input.now,
    });
    return drawingsJson({
      ...queued,
      orgId: bound.actor.orgId,
      business: bound.record.business,
      jobId,
      invoiceNumber,
      approvalId: approval.id,
      outboxId: queued.row?.id ?? "",
      sessionId: typeof body.sessionId === "string" ? body.sessionId.trim() : "",
      dbNow: (input.now ?? await readDbClock(input.query)).toISOString(),
    }, queued.ok ? 200 : 409);
  }

  if (mode === "session_close") {
    if (!input.session?.email || staffRole(input.session.email) !== "owner") {
      return drawingsJson({ ok: false, message: "This request is not authorized." }, input.session?.email ? 403 : 401);
    }
    const sessionId = typeof body.sessionId === "string" ? body.sessionId.trim() : "";
    if (!sessionId) return drawingsJson({ ok: false, reason: "session_id_required" }, 400);
    const { assertSessionCloseOutboxesSent } = await import("@/lib/platform/gmail-production/emporo-only");
    const complete = await assertSessionCloseOutboxesSent(input.query, sessionId);
    if (!complete.ok) return drawingsJson({ ok: false, sessionId, status: "", reason: complete.reason }, 409);
    const closed = await finalizeControlledSession({
      query: input.query,
      sessionId,
      status: "closed",
      reason: "runner_session_close",
    });
    return drawingsJson({ ok: closed.ok, sessionId, status: closed.ok ? "closed" : "", reason: closed.ok ? "" : closed.reason }, closed.ok ? 200 : 409);
  }

  if (mode === "authorize_controlled_send") {
    if ((env.STAGE2CD_CONTROLLED_SEND_AUTH_ENABLED ?? "").trim() !== "true") return disabled(mode);
    if (!input.session?.email || staffRole(input.session.email) !== "owner") {
      return drawingsJson({ ok: false, message: "This request is not authorized." }, input.session?.email ? 403 : 401);
    }
    const manifestRaw = typeof body.approvalManifest === "string" ? body.approvalManifest : "";
    const approvalSha256 = typeof body.approvalSha256 === "string" ? body.approvalSha256.trim().toLowerCase() : "";
    const sessionId = typeof body.sessionId === "string" ? body.sessionId.trim() : "";
    if (!manifestRaw || !approvalSha256 || !sessionId) return drawingsJson({ ok: false, reason: "approval_manifest_required" }, 400);
    const { authorizeOwnerSend } = await import("@/lib/platform/gmail-production/owner-flow");
    const authorized = await authorizeOwnerSend({
      query: input.query,
      actor: input.session.email,
      templateRaw: manifestRaw,
      approvalSha256,
      sessionId,
      env,
    });
    return drawingsJson(authorized, authorized.ok ? 200 : authorized.reason === "disabled" ? 403 : 409);
  }

  if (mode === "void_legacy_queued") {
    if (!invoiceGmailProductionLegacyVoidEnabled(env)) return disabled(mode);
    if (!input.session?.email || staffRole(input.session.email) !== "owner") {
      return drawingsJson({ ok: false, message: "This request is not authorized." }, input.session?.email ? 403 : 401);
    }
    const manifestRaw = typeof body.approvalManifest === "string" ? body.approvalManifest : "";
    const approvalSha256 = typeof body.approvalSha256 === "string" ? body.approvalSha256.trim().toLowerCase() : "";
    if (!manifestRaw || !/^[a-f0-9]{64}$/.test(approvalSha256)) {
      return drawingsJson({ ok: false, reason: "approval_manifest_required" }, 400);
    }
    const manifestBytes = Buffer.from(manifestRaw, "utf8");
    const manifestSha = createHash("sha256").update(manifestBytes).digest("hex");
    if (manifestSha !== approvalSha256) return drawingsJson({ ok: false, reason: "approval_sha256_mismatch" }, 409);
    const { assertPinnedApproval } = await import("@/lib/platform/gmail-production/owner-flow");
    const pinned = assertPinnedApproval(manifestRaw, env);
    if (!pinned.ok) return drawingsJson({ ok: false, reason: pinned.reason }, 409);
    let manifest: Record<string, unknown>;
    try {
      manifest = JSON.parse(manifestRaw) as Record<string, unknown>;
    } catch {
      return drawingsJson({ ok: false, reason: "approval_manifest_invalid" }, 400);
    }
    const windowStart = typeof manifest.window_start === "string" ? manifest.window_start : "";
    const windowEnd = typeof manifest.window_end === "string" ? manifest.window_end : "";
    const codeSha = typeof manifest.code_sha === "string" ? manifest.code_sha.trim().toLowerCase() : "";
    const deploymentAnchor = typeof manifest.deployment_anchor === "string" ? manifest.deployment_anchor.trim() : "";
    if (manifest.kind !== "stage2cd-legacy-queued-void-approval") {
      return drawingsJson({ ok: false, reason: "approval_kind_mismatch" }, 409);
    }
    if (String(manifest.recipient ?? "").trim().toLowerCase() !== "zhuyubskl@gmail.com") {
      return drawingsJson({ ok: false, reason: "synthetic_recipient_required" }, 409);
    }
    if (!windowStart || !windowEnd || !codeSha || !deploymentAnchor) {
      return drawingsJson({ ok: false, reason: "approval_window_required" }, 409);
    }
    const expectedAnchor = readDeploymentAnchor(env);
    if (!expectedAnchor || deploymentAnchor !== expectedAnchor) {
      return drawingsJson({ ok: false, reason: "deployment_anchor_mismatch" }, 409);
    }
    const { productionRuntime, readRuntimeCodeSha, runtimeIdentityMismatch } = await import("@/lib/platform/gmail-production/admission");
    const identityMismatch = runtimeIdentityMismatch(env);
    if (identityMismatch) return drawingsJson({ ok: false, reason: identityMismatch }, 409);
    const expectedCodeSha = (productionRuntime(env) ? readRuntimeCodeSha(env) : (readRuntimeCodeSha(env) || readExecutingCodeSha() || "")).trim().toLowerCase();
    if (!/^[a-f0-9]{40}$/.test(expectedCodeSha) || codeSha !== expectedCodeSha) {
      return drawingsJson({ ok: false, reason: "approval_code_sha_mismatch" }, 409);
    }
    const outboxId = typeof body.outboxId === "string" ? body.outboxId : "";
    if ((typeof manifest.outbox_id === "string" ? manifest.outbox_id.trim() : "") !== outboxId) {
      return drawingsJson({ ok: false, reason: "outbox_id_mismatch" }, 409);
    }
    if ((typeof manifest.invoice_number === "string" ? manifest.invoice_number.trim() : "") !== invoiceNumber) {
      return drawingsJson({ ok: false, reason: "invoice_mismatch" }, 409);
    }
    if ((typeof manifest.job_id === "string" ? manifest.job_id.trim() : "") !== jobId) {
      return drawingsJson({ ok: false, reason: "job_mismatch" }, 409);
    }
    if ((typeof manifest.business === "string" ? manifest.business.trim() : "") !== bound.record.business) {
      return drawingsJson({ ok: false, reason: "brand_mismatch" }, 409);
    }
    const target = manifest.target && typeof manifest.target === "object" ? manifest.target as Record<string, unknown> : null;
    const planSha256 = typeof manifest.plan_sha256 === "string" ? manifest.plan_sha256.trim().toLowerCase() : "";
    if (!target || !planSha256 || !/^[a-f0-9]{64}$/.test(planSha256)) {
      return drawingsJson({ ok: false, reason: "approval_target_incomplete" }, 409);
    }
    if (String(manifest.org_id ?? "").trim() !== "oro") {
      return drawingsJson({ ok: false, reason: "org_mismatch" }, 409);
    }
    const { readLiveDatabaseIdentity, assertApprovedDatabaseIdentity, endpointFromHostname, PRODUCTION_SAFE_ENTRY_TARGET } = await import("@/lib/platform/gmail-production/production-safe-entry");
    const live = await readLiveDatabaseIdentity(input.query);
    const productionIdentity = (env.VERCEL_ENV ?? "").trim() === "production" || Boolean(live.project || live.branch || live.endpointId);
    const approved = {
      project: String(target.project ?? "").trim(),
      branch: String(target.branch ?? "").trim(),
      endpoint: String(target.endpoint ?? "").trim(),
      database: String(target.database ?? "").trim(),
      role: String(target.role ?? "").trim(),
    };
    if (!approved.project || !approved.branch || !approved.endpoint || !approved.database || !approved.role) {
      return drawingsJson({ ok: false, reason: "approval_target_incomplete" }, 409);
    }
    const identity = assertApprovedDatabaseIdentity({
      live,
      approved,
      mode: productionIdentity ? "production" : "isolated",
      mappedEndpoint: productionIdentity ? PRODUCTION_SAFE_ENTRY_TARGET.endpoint : endpointFromHostname(live.endpoint),
    });
    if (!identity.ok) return drawingsJson({ ok: false, reason: identity.reason }, 409);
    const expectedPlan = createHash("sha256").update(`${outboxId}|${invoiceNumber}|${jobId}|${bound.record.business}|oro`).digest("hex");
    if (planSha256 !== expectedPlan) return drawingsJson({ ok: false, reason: "approval_plan_sha256_mismatch" }, 409);
    const voided = await voidNeverAcceptedQueuedOutbox({
      query: input.query,
      outboxId,
      actor: bound.actor.email,
      authorized: body.authorized === true,
      reason: typeof body.reason === "string" ? body.reason : undefined,
      now: input.now,
      invoiceNumber,
      jobId,
      business: bound.record.business,
      approvalSha256,
      windowStart,
      windowEnd,
      codeSha,
      deploymentAnchor,
    });
    return drawingsJson(voided, voided.ok ? 200 : 409);
  }

  if (mode === "cancel" || mode === "revoke") {
    if (!invoiceGmailProductionApprovalEnabled(env) && !invoiceGmailProductionSendEnabled(env)) return disabled(mode);
    const approvalId = typeof body.approvalId === "string" ? body.approvalId : "";
    const outboxId = typeof body.outboxId === "string" ? body.outboxId : "";
    if (outboxId) {
      const row = await readEmailOutbox(input.query, outboxId);
      if (!row || row.invoiceId !== bound.record.invoiceId || row.business !== bound.record.business) {
        return drawingsJson({ ok: false, reason: "ownership_mismatch" }, 403);
      }
      const canceled = await cancelProductionGmailSend({
        query: input.query,
        outboxId,
        actorEmail: bound.actor.email,
        business: bound.record.business,
        invoiceId: bound.record.invoiceId,
        now: input.now,
      });
      return drawingsJson(canceled, canceled.ok ? 200 : 409);
    }
    const approval = approvalId ? await readInvoiceSendApproval(input.query, approvalId) : null;
    if (!approval || approval.invoiceId !== bound.record.invoiceId || approval.business !== bound.record.business) {
      return drawingsJson({ ok: false, reason: "ownership_mismatch" }, 403);
    }
    const revoked = await revokeInvoiceSendApproval({ query: input.query, approvalId, now: input.now });
    return drawingsJson({ ok: revoked, revoked }, revoked ? 200 : 409);
  }

  if (mode === "send" || mode === "dispatch") {
    if (!invoiceGmailProductionSendEnabled(env)) return disabled(mode);
    if (clientPayloadPresent(body)) return drawingsJson({ ok: false, reason: "client_payload_rejected" }, 400);
    const sent = await dispatchProductionGmailSend({
      query: input.query,
      outboxId: typeof body.outboxId === "string" ? body.outboxId : "",
      approvalId: typeof body.approvalId === "string" ? body.approvalId : "",
      actorEmail: bound.actor.email,
      orgId: bound.actor.orgId,
      business: bound.record.business,
      invoiceId: bound.record.invoiceId,
      rootInvoiceId: bound.record.rootInvoiceId,
      jobId,
      env,
      now: input.now,
      transport: input.transport,
      gmail: input.gmail,
    });
    if (sent.reason === "ownership_mismatch" || sent.reason === "approval_owner_mismatch") {
      return drawingsJson({ ok: false, reason: sent.reason }, 403);
    }
    return drawingsJson({
      ...sent,
      orgId: bound.actor.orgId,
      business: bound.record.business,
      jobId,
      invoiceNumber,
      outboxId: sent.row?.id ?? (typeof body.outboxId === "string" ? body.outboxId : ""),
      approvalId: typeof body.approvalId === "string" ? body.approvalId : "",
      sessionId: typeof body.sessionId === "string" ? body.sessionId.trim() : "",
      dbNow: (input.now ?? await readDbClock(input.query)).toISOString(),
    }, sent.ok ? 200 : 409);
  }

  if (mode === "reconcile") {
    if (!invoiceGmailProductionReconcileEnabled(env)) return disabled(mode);
    const outboxId = typeof body.outboxId === "string" ? body.outboxId : "";
    const row = outboxId ? await readEmailOutbox(input.query, outboxId) : null;
    if (!row || row.invoiceId !== bound.record.invoiceId || row.business !== bound.record.business) {
      return drawingsJson({ ok: false, reason: "ownership_mismatch" }, 403);
    }
    const deadlineMs = Date.now() + PRODUCTION_GMAIL_RECONCILE_BUDGET_MS;
    const recovered = await recoverUnknownProductionSend({
      query: input.query,
      outboxId,
      gmail: input.gmail ?? createProductionGmailReconcileClient({ env, deadlineMs }),
      actorEmail: bound.actor.email,
      business: bound.record.business,
      invoiceId: bound.record.invoiceId,
      env,
      now: input.now,
      deadlineMs,
    });
    return drawingsJson({
      ...recovered,
      orgId: bound.actor.orgId,
      business: bound.record.business,
      jobId,
      invoiceNumber,
      outboxId,
      sessionId: typeof body.sessionId === "string" ? body.sessionId.trim() : "",
      dbNow: (input.now ?? await readDbClock(input.query)).toISOString(),
    }, recovered.ok ? 200 : 409);
  }

  return drawingsJson({ ok: false, message: "That request was not valid." }, 400);
}
