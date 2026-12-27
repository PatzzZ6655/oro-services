import { bindIsolatedExportedPdf, type IsolatedExportedPdfArtifact } from "@/lib/platform/invoices/native-v4-exported-pdf";
import { defaultNativeV4Modules, renderNativeV4InvoicePdf } from "@/lib/platform/invoices/native-v4-pdf";
import {
  A8_ISOLATED_FOLDER_ID,
  nativeV4MappingFromCopyIds,
  type NativeV4WriteGate,
} from "@/lib/platform/invoices/native-v4-ids";
import type { InvoiceBusiness, InvoiceKind } from "@/lib/platform/invoices/tokens";

export const A8_TEST_COPY_IDS = Array.from({ length: 10 }, (_, index) => `a8-copy-${index + 1}`);
export const A8_TEST_MAPPING = nativeV4MappingFromCopyIds(A8_TEST_COPY_IDS)!;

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

/** Test helper: render fixture PDF bytes, then bind them as an exported artifact. */
export async function exportedPdfFixture(input: {
  business?: InvoiceBusiness;
  kind?: InvoiceKind;
  invoiceNumber: string;
  amountExGst?: string;
  revisionId?: string;
}): Promise<IsolatedExportedPdfArtifact> {
  const business = input.business ?? "emoro";
  const kind = input.kind ?? "general";
  const amountExGst = input.amountExGst ?? "123.45";
  const rendered = await renderNativeV4InvoicePdf({
    business,
    kind,
    customerName: "Test Customer",
    address: "1 Test Street",
    invoiceNumber: input.invoiceNumber,
    issueDate: "2026-12-27",
    amountExGst,
    workCompleted: "Synthetic isolated test work.",
    recommendation: "Monitor the synthetic fixture.",
    notes: "Synthetic notes only.",
    modules: defaultNativeV4Modules(),
    dueDays: 14,
  }, { PRICE_LIST_TOKEN: "a8-synth-primary-token" });
  return bindIsolatedExportedPdf({
    docId: A8_TEST_MAPPING[business][kind],
    revisionId: input.revisionId ?? "rev-live-1",
    business,
    kind,
    invoiceNumber: input.invoiceNumber,
    amountExGst,
    taxInvoicePdf: rendered.taxInvoicePdf,
    companionPdf: rendered.companionPdf,
  });
}
