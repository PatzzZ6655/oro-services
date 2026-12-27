import {
  a9CopyIdSet,
  resolveA9TrustedCopy,
} from "@/lib/platform/invoices/a9-v4-copy-registry";
import {
  FENCE_TEMPLATE_ID,
  originalInvoiceTemplateIdSet,
  protectedFolderIdSet,
} from "@/lib/platform/invoices/native-v4-ids";
import type { InvoiceBusiness, InvoiceKind } from "@/lib/platform/invoices/tokens";

export type A9CompanionSource = {
  sourceId: string;
  business: InvoiceBusiness;
  kind: InvoiceKind;
  role: "work-summary";
};

/**
 * Independent Work Summary companion sources. These IDs are never Tax Invoice
 * Doc IDs. Tests bind synthetic companion PDFs to these sources.
 */
export const A9_COMPANION_SOURCES: Record<InvoiceBusiness, Record<InvoiceKind, string>> = {
  emoro: {
    general: "a9-companion-emoro-general-work-summary",
    deposit: "a9-companion-emoro-deposit-work-summary",
    stage1: "a9-companion-emoro-stage1-work-summary",
    stage2: "a9-companion-emoro-stage2-work-summary",
    final: "a9-companion-emoro-final-work-summary",
  },
  emporo: {
    general: "a9-companion-emporo-general-work-summary",
    deposit: "a9-companion-emporo-deposit-work-summary",
    stage1: "a9-companion-emporo-stage1-work-summary",
    stage2: "a9-companion-emporo-stage2-work-summary",
    final: "a9-companion-emporo-final-work-summary",
  },
};

export function resolveA9CompanionSource(business: InvoiceBusiness, kind: InvoiceKind): A9CompanionSource {
  const trusted = resolveA9TrustedCopy({ business, kind });
  const sourceId = A9_COMPANION_SOURCES[business][kind];
  assertIndependentCompanionSource(sourceId, trusted.docId);
  return { sourceId, business, kind, role: "work-summary" };
}

export function assertIndependentCompanionSource(companionSource: string, taxInvoiceDocId: string): void {
  const source = companionSource.trim();
  const invoiceId = taxInvoiceDocId.trim();
  if (!source) throw new Error("An independent companion PDF source is required.");
  if (source === invoiceId) {
    throw new Error("Companion PDF source cannot be the Tax Invoice document.");
  }
  if (a9CopyIdSet().has(source) || originalInvoiceTemplateIdSet().has(source) || source === FENCE_TEMPLATE_ID) {
    throw new Error("Companion PDF source cannot be a Tax Invoice document.");
  }
  if (protectedFolderIdSet().has(source)) {
    throw new Error("Companion PDF source cannot be a protected folder.");
  }
}

export function companionSourceIdSet(): ReadonlySet<string> {
  return new Set(
    (["emoro", "emporo"] as const).flatMap((business) =>
      (["general", "deposit", "stage1", "stage2", "final"] as const).map((kind) => A9_COMPANION_SOURCES[business][kind]),
    ),
  );
}
