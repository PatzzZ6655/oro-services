import { listCatalogue } from "@/lib/platform/service-catalogue/catalogue";
import { defaultServiceCatalogue } from "@/lib/platform/service-catalogue/seed";
import type { ServiceCatalogueItem, TradeCategory } from "@/lib/platform/service-catalogue/types";
import type { InvoiceEditorCatalogueGroup } from "@/lib/platform/invoices/editor/types";

const GROUP_ORDER: readonly TradeCategory[] = ["plumbing", "specialist_partner", "handyman"];

const GROUP_HEADING: Record<TradeCategory, string> = {
  plumbing: "Plumbing",
  specialist_partner: "Specialist Partner",
  handyman: "Handyman",
};

const GROUP_HINT: Record<TradeCategory, string> = {
  plumbing: "Same-visit plumbing tasks keep each minimum, then add extra on-site time.",
  specialist_partner: "$550–$750 inc GST indicative.",
  handyman: "$80/hr + GST. Consumables $10 or less included.",
};

/**
 * Editor dropdowns list every active trade, independent of the billing entity.
 * Agency invoices can be billed under Emoro Building while picking Plumbing tasks.
 */
export function invoiceEditorCatalogueGroups(
  catalogue: readonly ServiceCatalogueItem[] = defaultServiceCatalogue,
): InvoiceEditorCatalogueGroup[] {
  return GROUP_ORDER.map((tradeCategory) => ({
    tradeCategory,
    heading: GROUP_HEADING[tradeCategory],
    hint: GROUP_HINT[tradeCategory],
    items: listCatalogue(catalogue, { tradeCategory }).map((item) => ({
      serviceId: item.serviceId,
      tradeCategory: item.tradeCategory,
      invoiceWording: item.taxInvoiceWording,
      priceListHint: item.priceListWording,
    })),
  })).filter((group) => group.items.length > 0);
}

export function invoiceEditorServiceIds(
  catalogue: readonly ServiceCatalogueItem[] = defaultServiceCatalogue,
): Set<string> {
  return new Set(listCatalogue(catalogue).map((item) => item.serviceId));
}
