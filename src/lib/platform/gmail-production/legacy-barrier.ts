import type { Query } from "@/lib/jobs/queries";
import { invoiceGmailProductionSendEnabled } from "@/lib/platform/gmail-production/flags";
import { detectStage1SchemaStatus } from "@/lib/platform/gmail-production/schema-ready";
import {
  claimInvoiceFamilyBarrier,
  releaseCleanFailedFamilyClaim,
  transitionInvoiceFamilyBarrier,
  type FamilyBarrierRow,
} from "@/lib/platform/gmail-production/family-barrier";

export async function claimLegacySmtpFamilySend(input: {
  query: Query;
  business: string;
  invoiceId: string;
  invoiceNumber: string;
  rootInvoiceId?: string;
  env?: Record<string, string | undefined>;
  now?: Date;
}): Promise<{ ok: true; skipped: boolean; row: FamilyBarrierRow | null } | { ok: false; reason: string }> {
  const env = input.env ?? process.env;
  const status = await detectStage1SchemaStatus(input.query);
  if (status === "absent" && !invoiceGmailProductionSendEnabled(env)) {
    return { ok: true, skipped: true, row: null };
  }
  if (status !== "ready") return { ok: false, reason: status === "absent" ? "schema_068_required" : `schema_068_${status}` };
  if (!input.rootInvoiceId?.trim()) return { ok: false, reason: "root_invoice_required" };
  const claimed = await claimInvoiceFamilyBarrier({
    query: input.query,
    business: input.business,
    invoiceId: input.invoiceId,
    invoiceNumber: input.invoiceNumber,
    rootInvoiceId: input.rootInvoiceId,
    path: "legacy_smtp",
    now: input.now,
  });
  if (!claimed.ok) return { ok: false, reason: claimed.reason };
  await transitionInvoiceFamilyBarrier({
    query: input.query,
    business: input.business,
    familyKey: claimed.row.familyKey,
    claimToken: claimed.row.claimToken,
    state: "in_flight",
    now: input.now,
  });
  return { ok: true, skipped: false, row: claimed.row };
}

export async function completeLegacySmtpFamilySend(input: {
  query: Query;
  business: string;
  row: FamilyBarrierRow;
  persistInvoiceSent: () => Promise<void>;
  now?: Date;
}): Promise<{ ok: true } | { ok: false; reason: string }> {
  try {
    await input.persistInvoiceSent();
  } catch {
    await transitionInvoiceFamilyBarrier({
      query: input.query,
      business: input.business,
      familyKey: input.row.familyKey,
      claimToken: input.row.claimToken,
      state: "post_send_db_failed",
      lastError: "mark_invoice_sent_failed",
      now: input.now,
    });
    return { ok: false, reason: "post_send_db_failed" };
  }
  const updated = await transitionInvoiceFamilyBarrier({
    query: input.query,
    business: input.business,
    familyKey: input.row.familyKey,
    claimToken: input.row.claimToken,
    state: "legacy_sent",
    now: input.now,
  });
  if (!updated) {
    await transitionInvoiceFamilyBarrier({
      query: input.query,
      business: input.business,
      familyKey: input.row.familyKey,
      claimToken: input.row.claimToken,
      state: "post_send_db_failed",
      lastError: "barrier_complete_failed",
      now: input.now,
    }).catch(() => null);
    return { ok: false, reason: "post_send_db_failed" };
  }
  return { ok: true };
}

export async function failLegacySmtpFamilySend(input: {
  query: Query;
  business: string;
  row: FamilyBarrierRow;
  uncertain?: boolean;
  now?: Date;
}): Promise<void> {
  if (input.uncertain) {
    await transitionInvoiceFamilyBarrier({
      query: input.query,
      business: input.business,
      familyKey: input.row.familyKey,
      claimToken: input.row.claimToken,
      state: "unknown",
      lastError: "smtp_uncertain",
      now: input.now,
    });
    return;
  }
  await releaseCleanFailedFamilyClaim({
    query: input.query,
    business: input.business,
    familyKey: input.row.familyKey,
    claimToken: input.row.claimToken,
  });
}
