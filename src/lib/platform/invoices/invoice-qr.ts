import { siteUrl } from "@/lib/content";
import { currentPriceListUrl, type PriceListTokenEnv } from "@/lib/platform/service-catalogue/price-list-token";
import type { InvoiceKind } from "@/lib/platform/invoices/tokens";

/** Canonical Terms page already encoded in the General and Final Tax Invoice QR codes. */
export const TERMS_QR_URL = `${siteUrl}/terms`;

export type TaxInvoiceQrPlan = {
  kind: InvoiceKind;
  termsUrl: string;
  priceListUrl: string | null;
  showPriceListQr: boolean;
};

/**
 * Standard rate-card invoices show the Price List QR beside Terms.
 * Deposit and Stage invoices are progress claims, so they keep Terms only.
 */
export function invoiceShowsPriceListQr(kind: InvoiceKind): boolean {
  return kind === "general" || kind === "final";
}

/** Fail-closed: a missing or invalid PRICE_LIST_TOKEN omits the Price List QR. */
export function taxInvoiceQrPlan(
  kind: InvoiceKind,
  env: PriceListTokenEnv = process.env,
  origin: string = siteUrl,
): TaxInvoiceQrPlan {
  const priceListUrl = invoiceShowsPriceListQr(kind) ? currentPriceListUrl(env, origin) : null;
  return {
    kind,
    termsUrl: TERMS_QR_URL,
    priceListUrl,
    showPriceListQr: Boolean(priceListUrl),
  };
}

export function taxInvoiceQrKeywords(plan: TaxInvoiceQrPlan): string[] {
  return [
    `oro-terms-qr:${plan.termsUrl}`,
    plan.priceListUrl ? `oro-price-list-qr:${plan.priceListUrl}` : "oro-price-list-qr:omitted",
  ];
}
