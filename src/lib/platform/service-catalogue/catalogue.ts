import { defaultServiceCatalogue } from "@/lib/platform/service-catalogue/seed";
import type {
  CatalogueFilter,
  DocumentKind,
  ServiceCatalogueItem,
} from "@/lib/platform/service-catalogue/types";

export function listCatalogue(
  catalogue: readonly ServiceCatalogueItem[] = defaultServiceCatalogue,
  filter: CatalogueFilter = {},
): ServiceCatalogueItem[] {
  return catalogue
    .filter((item) => (filter.includeInactive ? true : item.active))
    .filter((item) => (filter.orgId ? item.orgId === filter.orgId : true))
    .filter((item) => (filter.business ? item.business === filter.business : true))
    .filter((item) => (filter.tradeCategory ? item.tradeCategory === filter.tradeCategory : true))
    .slice()
    .sort((a, b) => a.sortOrder - b.sortOrder || a.serviceId.localeCompare(b.serviceId));
}

export function getService(
  serviceId: string,
  catalogue: readonly ServiceCatalogueItem[] = defaultServiceCatalogue,
): ServiceCatalogueItem | null {
  return catalogue.find((item) => item.serviceId === serviceId) ?? null;
}

export function requireService(
  serviceId: string,
  catalogue: readonly ServiceCatalogueItem[] = defaultServiceCatalogue,
): ServiceCatalogueItem {
  const item = getService(serviceId, catalogue);
  if (!item) throw new Error(`Unknown service_id: ${serviceId}`);
  if (!item.active) throw new Error(`Inactive service_id: ${serviceId}`);
  return item;
}

export function lookupWording(
  serviceId: string,
  document: DocumentKind,
  catalogue: readonly ServiceCatalogueItem[] = defaultServiceCatalogue,
): string {
  const item = requireService(serviceId, catalogue);
  if (document === "price_list") return item.priceListWording;
  if (document === "quotation") return item.quotationWording;
  return item.taxInvoiceWording;
}

export function wordingByDocument(
  serviceId: string,
  catalogue: readonly ServiceCatalogueItem[] = defaultServiceCatalogue,
): Record<DocumentKind, string> {
  return {
    price_list: lookupWording(serviceId, "price_list", catalogue),
    quotation: lookupWording(serviceId, "quotation", catalogue),
    tax_invoice: lookupWording(serviceId, "tax_invoice", catalogue),
  };
}
