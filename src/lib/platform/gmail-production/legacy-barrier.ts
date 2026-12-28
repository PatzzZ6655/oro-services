import type { Query } from "@/lib/jobs/queries";
import { invoiceGmailFamilyBarrierEnabled } from "@/lib/platform/gmail-production/flags";
import { detectStage1SchemaReady } from "@/lib/platform/gmail-production/schema-ready";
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
  env?: Record<string, string | undefined>;
  now?: Date;
}): Promise<{ ok: true; skipped: boolean; row: FamilyBarrierRow | null } | { ok: false; reason: string }> {
  const env = input.env ?? process.env;
  if (!invoiceGmailFamilyBarrierEnabled(env)) return { ok: true, skipped: true, row: null };
  if (!(await detectStage1SchemaReady(input.query))) return { ok: false, reason: "schema_068_required" };
  const claimed = await claimInvoiceFamilyBarrier({
    query: input.query,
    business: input.business,
    invoiceId: input.invoiceId,
    invoiceNumber: input.invoiceNumber,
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
}): Promise<void> {
  await releaseCleanFailedFamilyClaim({
    query: input.query,
    business: input.business,
    familyKey: input.row.familyKey,
    claimToken: input.row.claimToken,
  });
}

export async function markLegacySmtpUnknown(input: {
  query: Query;
  business: string;
  row: FamilyBarrierRow;
  error: string;
  now?: Date;
}): Promise<void> {
  await transitionInvoiceFamilyBarrier({
    query: input.query,
    business: input.business,
    familyKey: input.row.familyKey,
    claimToken: input.row.claimToken,
    state: "unknown",
    lastError: input.error,
    now: input.now,
  });
}
