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
import { nativeV4BrandSpec, verifyNativeV4BrandIdentity, sha256Bytes } from "@/lib/platform/invoices/native-v4-brand";
import type { PriceListTokenEnv } from "@/lib/platform/service-catalogue/price-list-token";
import type { InvoiceBusiness, InvoiceKind } from "@/lib/platform/invoices/tokens";

export type NativeV4LiveSnapshot = NativeInvoiceSnapshot & {
  parentFolderId: string;
  logoBytes: Uint8Array;
  accentHex: string;
};

export type NativeV4DocAdapter = {
  read(documentId: string): Promise<NativeV4LiveSnapshot>;
  batchUpdate(documentId: string, requests: readonly Record<string, unknown>[], revisionId: string): Promise<void>;
};

export type NativeV4QrImages = {
  termsUri: string;
  priceListUri?: string;
};

function assertLiveIdentity(
  snapshot: NativeV4LiveSnapshot,
  input: { sourceDocumentId: string; copyDocumentId: string; gate: NativeV4WriteGate },
): void {
  if (snapshot.documentId !== input.copyDocumentId) {
    throw new Error("V4 readback identity did not match the mapped copy.");
  }
  assertNativeV4WriteTarget({
    sourceDocumentId: input.sourceDocumentId,
    copyDocumentId: snapshot.documentId,
    revisionId: snapshot.revisionId,
    liveParentFolderId: snapshot.parentFolderId,
    gate: { ...input.gate, copyParentFolderId: snapshot.parentFolderId },
  });
}

/**
 * Isolated V4 copy executor. Never writes originals, Fence, or protected folders.
 * Each batch requires a fresh revision and a live identity readback.
 */
export async function executeNativeV4Copy(input: {
  sourceDocumentId: string;
  copyDocumentId: string;
  business: InvoiceBusiness;
  kind: InvoiceKind;
  gate: NativeV4WriteGate;
  adapter: NativeV4DocAdapter;
  expectedLogoSha256: string;
  images: NativeV4QrImages;
  env?: PriceListTokenEnv;
}): Promise<{ revisionId: string; batches: number }> {
  if (input.gate.business !== input.business || input.gate.kind !== input.kind) {
    throw new Error("V4 writes require the matching brand and kind gate.");
  }
  const first = await input.adapter.read(input.copyDocumentId);
  assertLiveIdentity(first, input);
  verifyNativeV4BrandIdentity(first, nativeV4BrandSpec(input.business, input.expectedLogoSha256));
  if (sha256Bytes(first.logoBytes) !== input.expectedLogoSha256) {
    throw new Error("Invoice logo identity could not be verified.");
  }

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
    assertLiveIdentity(readback, input);
    verifyNativeV4BrandIdentity(readback, nativeV4BrandSpec(input.business, input.expectedLogoSha256));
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
