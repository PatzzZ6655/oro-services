import { bindIsolatedExportedPdf, type IsolatedExportedPdfArtifact } from "@/lib/platform/invoices/native-v4-exported-pdf";
import {
  createTrustedIsolatedExportRegistry,
  type IsolatedLiveRevisionReader,
  type TrustedIsolatedExportRecord,
  type TrustedIsolatedExportRegistry,
} from "@/lib/platform/invoices/native-v4-export-registry";
import { defaultNativeV4Modules, renderNativeV4InvoicePdf } from "@/lib/platform/invoices/native-v4-pdf";
import {
  A8_ISOLATED_FOLDER_ID,
  A8_V4_KINDS,
  nativeV4MappingFromCopyIds,
  type NativeV4WriteGate,
} from "@/lib/platform/invoices/native-v4-ids";
import type { InvoiceBusiness, InvoiceKind } from "@/lib/platform/invoices/tokens";

export const A8_TEST_COPY_IDS = Array.from({ length: 10 }, (_, index) => `a8-copy-${index + 1}`);
export const A8_TEST_MAPPING = nativeV4MappingFromCopyIds(A8_TEST_COPY_IDS)!;
const BRANDS = ["emoro", "emporo"] as const;

export function a8TestGate(business: InvoiceBusiness, kind: InvoiceKind): NativeV4WriteGate {
  return {
    mapping: A8_TEST_MAPPING,
    isolatedFolderId: A8_ISOLATED_FOLDER_ID,
    copyParentFolderId: A8_ISOLATED_FOLDER_ID,
    business,
    kind,
  };
}

export function a8TestEnv(): Record<string, string> {
  return {
    INVOICE_A8_OUTBOX_ENABLED: "1",
    A8_V4_TEST_FOLDER_ID: A8_ISOLATED_FOLDER_ID,
    A8_V4_TEST_COPY_IDS: A8_TEST_COPY_IDS.join(","),
  };
}

async function renderBound(input: {
  business: InvoiceBusiness;
  kind: InvoiceKind;
  invoiceNumber: string;
  amountExGst: string;
  revisionId: string;
}): Promise<IsolatedExportedPdfArtifact> {
  const rendered = await renderNativeV4InvoicePdf({
    business: input.business,
    kind: input.kind,
    customerName: "Test Customer",
    address: "1 Test Street",
    invoiceNumber: input.invoiceNumber,
    issueDate: "2026-12-27",
    amountExGst: input.amountExGst,
    workCompleted: "Synthetic isolated test work.",
    recommendation: "Monitor the synthetic fixture.",
    notes: "Synthetic notes only.",
    modules: defaultNativeV4Modules(),
    dueDays: 14,
  }, { PRICE_LIST_TOKEN: "a8-synth-primary-token" });
  return bindIsolatedExportedPdf({
    docId: A8_TEST_MAPPING[input.business][input.kind],
    revisionId: input.revisionId,
    business: input.business,
    kind: input.kind,
    invoiceNumber: input.invoiceNumber,
    amountExGst: input.amountExGst,
    taxInvoicePdf: rendered.taxInvoicePdf,
    companionPdf: rendered.companionPdf,
  });
}

function recordFromArtifact(artifact: IsolatedExportedPdfArtifact, parentFolderId = A8_ISOLATED_FOLDER_ID): TrustedIsolatedExportRecord {
  return {
    docId: artifact.docId,
    revisionId: artifact.revisionId,
    business: artifact.business,
    kind: artifact.kind,
    parentFolderId,
    invoiceNumber: artifact.invoiceNumber,
    amountExGst: artifact.amountExGst,
    gstAmount: artifact.gstAmount,
    totalIncGst: artifact.totalIncGst,
    taxInvoiceSha256: artifact.taxInvoiceSha256,
    companionSha256: artifact.companionSha256,
  };
}

export type A8TrustedExportContext = {
  artifact: IsolatedExportedPdfArtifact;
  registry: TrustedIsolatedExportRegistry;
  liveReader: IsolatedLiveRevisionReader;
};

/** Test helper: render fixture PDF bytes, then bind them as an exported artifact. */
export async function exportedPdfFixture(input: {
  business?: InvoiceBusiness;
  kind?: InvoiceKind;
  invoiceNumber: string;
  amountExGst?: string;
  revisionId?: string;
}): Promise<IsolatedExportedPdfArtifact> {
  return renderBound({
    business: input.business ?? "emoro",
    kind: input.kind ?? "general",
    invoiceNumber: input.invoiceNumber,
    amountExGst: input.amountExGst ?? "123.45",
    revisionId: input.revisionId ?? "rev-live-1",
  });
}

export async function a8TrustedExportContext(input: {
  business?: InvoiceBusiness;
  kind?: InvoiceKind;
  invoiceNumber: string;
  amountExGst?: string;
  revisionId?: string;
  parentFolderId?: string;
  liveParentFolderId?: string;
  liveBusiness?: InvoiceBusiness;
  liveKind?: InvoiceKind;
  liveRevisionId?: string;
} = { invoiceNumber: "TEST_INV_S801" }): Promise<A8TrustedExportContext> {
  const business = input.business ?? "emoro";
  const kind = input.kind ?? "general";
  const invoiceNumber = input.invoiceNumber;
  const amountExGst = input.amountExGst ?? "123.45";
  const revisionId = input.revisionId ?? "rev-live-1";
  const records: TrustedIsolatedExportRecord[] = [];
  let artifact: IsolatedExportedPdfArtifact | null = null;
  for (const brand of BRANDS) {
    for (const itemKind of A8_V4_KINDS) {
      const bound = await renderBound({
        business: brand,
        kind: itemKind,
        invoiceNumber: brand === business && itemKind === kind ? invoiceNumber : `${brand}-${itemKind}`,
        amountExGst: brand === business && itemKind === kind ? amountExGst : "123.45",
        revisionId,
      });
      records.push(recordFromArtifact(bound, input.parentFolderId ?? A8_ISOLATED_FOLDER_ID));
      if (brand === business && itemKind === kind) artifact = bound;
    }
  }
  if (!artifact) throw new Error("Trusted export fixture was not created.");
  const registry = createTrustedIsolatedExportRegistry(records);
  const liveReader: IsolatedLiveRevisionReader = {
    read(docId: string) {
      const record = registry.get(docId);
      if (!record) return null;
      return {
        docId: record.docId,
        revisionId: input.liveRevisionId ?? record.revisionId,
        parentFolderId: input.liveParentFolderId ?? record.parentFolderId,
        business: input.liveBusiness ?? record.business,
        kind: input.liveKind ?? record.kind,
      };
    },
  };
  return { artifact, registry, liveReader };
}
