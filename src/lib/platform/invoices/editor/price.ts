import { priceVisit } from "@/lib/platform/service-catalogue/pricing";
import type { PriceVisitInput, PriceVisitResult } from "@/lib/platform/service-catalogue/types";
import { materialsCostExGstCents, selectedTrades } from "@/lib/platform/invoices/editor/draft";
import type { InvoiceEditorDraft } from "@/lib/platform/invoices/editor/types";

export function invoiceEditorPriceInput(draft: InvoiceEditorDraft): PriceVisitInput {
  const trades = selectedTrades(draft);
  const input: PriceVisitInput = {
    tasks: draft.serviceIds.map((serviceId) => ({ serviceId })),
  };
  if (trades.plumbing && trades.handyman) {
    input.plumbingOnSiteMinutes = draft.plumbingOnSiteMinutes;
    input.handymanOnSiteMinutes = draft.handymanOnSiteMinutes;
    input.totalOnSiteMinutes = draft.plumbingOnSiteMinutes + draft.handymanOnSiteMinutes;
  } else if (trades.plumbing || trades.handyman) {
    input.totalOnSiteMinutes = draft.totalOnSiteMinutes;
  }
  const materials = materialsCostExGstCents(draft);
  if (materials !== undefined) input.materialsCostExGstCents = materials;
  return input;
}

export function priceInvoiceEditorDraft(draft: InvoiceEditorDraft): {
  pricing: PriceVisitResult | null;
  error: string;
} {
  if (draft.serviceIds.length === 0) {
    return { pricing: null, error: "Select at least one catalogue service." };
  }
  try {
    return { pricing: priceVisit(invoiceEditorPriceInput(draft)), error: "" };
  } catch (reason) {
    const message = reason instanceof Error ? reason.message : "The visit could not be priced.";
    return { pricing: null, error: message };
  }
}
