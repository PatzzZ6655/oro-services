import {
  nativeV4CopyBatch,
  planNativeV4BankColumns,
  planNativeV4PriceListQr,
  planNativeV4Spacing,
  planNativeV4Style,
  planNativeV4TermsQr,
  type NativeInvoiceSnapshot,
} from "@/lib/platform/invoices/native-doc-v4";
import { taxInvoiceQrPlan } from "@/lib/platform/invoices/invoice-qr";
import { assertNativeV4WriteTarget, type NativeV4WriteGate } from "@/lib/platform/invoices/native-v4-ids";
import {
  verifyNativeV4BrandIdentity,
  type NativeV4BrandEvidence,
  type NativeV4BrandSpec,
} from "@/lib/platform/invoices/native-v4-brand";
import type { PriceListTokenEnv } from "@/lib/platform/service-catalogue/price-list-token";
import type { InvoiceBusiness, InvoiceKind } from "@/lib/platform/invoices/tokens";

export type NativeV4DocAdapter = {
  read(documentId: string): Promise<NativeInvoiceSnapshot & { parentFolderId: string }>;
  batchUpdate(documentId: string, requests: readonly Record<string, unknown>[], revisionId: string): Promise<void>;
};

export type NativeV4QrImages = {
  termsUri: string;
  priceListUri?: string;
};

/**
 * Isolated V4 copy executor. Never writes originals, Fence, or Make folders.
 * Each batch requires a fresh revision and a readback.
 */
export async function executeNativeV4Copy(input: {
  sourceDocumentId: string;
  copyDocumentId: string;
  business: InvoiceBusiness;
  kind: InvoiceKind;
  gate: NativeV4WriteGate;
  adapter: NativeV4DocAdapter;
  brand: NativeV4BrandSpec;
  evidence: NativeV4BrandEvidence;
  images: NativeV4QrImages;
  env?: PriceListTokenEnv;
}): Promise<{ revisionId: string; batches: number }> {
  const first = await input.adapter.read(input.copyDocumentId);
  assertNativeV4WriteTarget({
    sourceDocumentId: input.sourceDocumentId,
    copyDocumentId: first.documentId,
    revisionId: first.revisionId,
    gate: { ...input.gate, copyParentFolderId: first.parentFolderId },
  });
  verifyNativeV4BrandIdentity(first, input.brand, input.evidence);

  let snapshot = first;
  let batches = 0;
  const apply = async (requests: readonly Record<string, unknown>[]) => {
    if (requests.length === 0) return;
    const batch = nativeV4CopyBatch(input.sourceDocumentId, snapshot, requests, {
      ...input.gate,
      copyParentFolderId: snapshot.parentFolderId,
    });
    await input.adapter.batchUpdate(batch.documentId, batch.requests, batch.writeControl.requiredRevisionId);
    const readback = await input.adapter.read(input.copyDocumentId);
    if (!readback.revisionId || readback.revisionId === snapshot.revisionId) {
      throw new Error("A fresh revision is required after each V4 batch.");
    }
    snapshot = readback;
    batches += 1;
  };

  await apply(planNativeV4Style(snapshot, input.business));
  await apply(planNativeV4BankColumns(snapshot, input.business, input.kind));
  await apply(planNativeV4TermsQr(snapshot, input.business, input.kind, input.images.termsUri));
  const plan = taxInvoiceQrPlan(input.kind, input.env ?? {});
  await apply(planNativeV4PriceListQr(snapshot, input.business, plan, input.images.priceListUri));
  await apply(planNativeV4Spacing(snapshot, input.business, input.kind));
  return { revisionId: snapshot.revisionId, batches };
}
