import { siteUrl } from "@/lib/content";
import { currentPriceListUrl, type PriceListTokenEnv } from "@/lib/platform/service-catalogue/price-list-token";
import type { InvoiceKind } from "@/lib/platform/invoices/tokens";

/** Canonical Terms page for all supported Tax Invoice types. */
export const TERMS_QR_URL = `${siteUrl}/terms`;

/** Rendering inputs only. Never put priceListUrl in PDF metadata, logs, or telemetry. */
export type TaxInvoiceQrPlan = {
  readonly kind: InvoiceKind;
  readonly termsUrl: string;
  readonly priceListUrl: string | null;
  readonly showPriceListQr: boolean;
};

export function invoiceShowsPriceListQr(kind: InvoiceKind): boolean {
  return kind === "general" || kind === "final";
}

/** Fail closed: new Price List QR codes require a valid primary token. */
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
    showPriceListQr: priceListUrl !== null,
  };
}
