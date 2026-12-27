import { invoiceDueDate } from "@/lib/platform/invoices/tokens";
import { invoiceShowsPriceListQr, taxInvoiceQrPlan } from "@/lib/platform/invoices/invoice-qr";
import type { PriceListTokenEnv } from "@/lib/platform/service-catalogue/price-list-token";
import { invoiceEditorEntity } from "@/lib/platform/invoices/editor/entities";
import { invoiceEditorKindLabel } from "@/lib/platform/invoices/editor/draft";
import { priceInvoiceEditorDraft } from "@/lib/platform/invoices/editor/price";
import type {
  InvoiceEditorDraft,
  InvoiceEditorLockedFields,
  InvoiceEditorPreview,
  InvoiceEditorQrIndicator,
} from "@/lib/platform/invoices/editor/types";

export function invoiceEditorQrIndicator(
  kind: InvoiceEditorDraft["kind"],
  env: PriceListTokenEnv = process.env,
): InvoiceEditorQrIndicator {
  const eligible = invoiceShowsPriceListQr(kind);
  const plan = taxInvoiceQrPlan(kind, env);
  if (plan.termsUrl !== "https://www.orosvc.com/terms") {
    throw new Error("Canonical Terms URL is required.");
  }
  let label = "Price List QR is omitted on Deposit and Stage invoices.";
  if (eligible && plan.showPriceListQr) {
    label = "Price List QR is included on this General or Final invoice.";
  } else if (eligible) {
    label = "Price List QR is eligible on General and Final invoices, and stays off until a Price List token is configured.";
  }
  return {
    kind,
    termsQr: true,
    priceListEligible: eligible,
    priceListQrReady: plan.showPriceListQr,
    label,
  };
}

function materialsCustomerLabel(previewLines: InvoiceEditorPreview["pricing"]): string {
  const line = previewLines?.lines.find((item) => item.kind === "consumables" || item.kind === "materials");
  return line?.label ?? "";
}

export function lockedInvoiceEditorFields(
  draft: InvoiceEditorDraft,
  pricing: InvoiceEditorPreview["pricing"],
): InvoiceEditorLockedFields {
  const entity = invoiceEditorEntity(draft.billingEntity);
  return {
    billingEntity: draft.billingEntity,
    legalName: entity.legalName,
    abn: entity.abn,
    bank: { ...entity.bank },
    invoiceNumber: draft.invoiceNumber,
    recipientEmail: draft.recipientEmail,
    lines: pricing?.lines.map((line) => ({ ...line })) ?? [],
    subtotalExGstCents: pricing?.subtotalExGstCents ?? 0,
    gstCents: pricing?.gstCents ?? 0,
    totalIncGstCents: pricing?.totalIncGstCents ?? 0,
  };
}

export function buildInvoiceEditorPreview(
  draft: InvoiceEditorDraft,
  env: PriceListTokenEnv = process.env,
): InvoiceEditorPreview {
  const priced = priceInvoiceEditorDraft(draft);
  const entity = invoiceEditorEntity(draft.billingEntity);
  const dueDate = invoiceDueDate(draft.issueDate, "current") ?? "";
  return {
    draftOnly: true,
    liveSend: false,
    writesDatabase: false,
    entity,
    kind: draft.kind,
    kindLabel: invoiceEditorKindLabel(draft.kind),
    invoiceNumber: draft.invoiceNumber,
    issueDate: draft.issueDate,
    dueDate,
    customerName: draft.customerName,
    address: draft.address,
    recipientEmail: draft.recipientEmail,
    workCompleted: draft.workCompleted,
    recommendation: draft.recommendation,
    pricing: priced.pricing,
    pricingError: priced.error,
    materialsCustomerLabel: materialsCustomerLabel(priced.pricing),
    qr: invoiceEditorQrIndicator(draft.kind, env),
    locked: lockedInvoiceEditorFields(draft, priced.pricing),
  };
}
