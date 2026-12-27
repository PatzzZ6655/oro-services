import type { InvoiceBusiness } from "@/lib/platform/invoices/tokens";

/**
 * Single authoritative A8 V4 brand and QR spec.
 * Planner, verifier, PDF fixture, and tests must import these values.
 */
export const NATIVE_V4_ACCENT_HEX = {
  emoro: "#826236",
  emporo: "#45697D",
} as const satisfies Record<InvoiceBusiness, string>;

export const NATIVE_V4_QR_LABEL_TERMS = "Terms";
export const NATIVE_V4_QR_LABEL_PRICE_LIST = "Price List";
export const NATIVE_V4_QR_DARK = "#000000";
export const NATIVE_V4_QR_LIGHT = "#FFFFFF";
export const NATIVE_V4_QR_QUIET_ZONE_MODULES = 4;
/** 72pt = 25.4mm including the 4-module quiet zone. */
export const NATIVE_V4_QR_PDF_POINTS = 72;
export const NATIVE_V4_QR_MM = 25.4;
/** Actual company logo render height. Must stay strictly larger than the QR. */
export const NATIVE_V4_LOGO_PDF_POINTS = 96;
export const NATIVE_V4_QR_PIXEL_SIZE = 256;

export function nativeV4AccentHex(business: InvoiceBusiness): string {
  return NATIVE_V4_ACCENT_HEX[business];
}

export function nativeV4AccentRgb(business: InvoiceBusiness): { red: number; green: number; blue: number } {
  const hex = nativeV4AccentHex(business).replace("#", "");
  return {
    red: Number.parseInt(hex.slice(0, 2), 16) / 255,
    green: Number.parseInt(hex.slice(2, 4), 16) / 255,
    blue: Number.parseInt(hex.slice(4, 6), 16) / 255,
  };
}

export function nativeV4QrFitsUnderLogo(
  qrPoints = NATIVE_V4_QR_PDF_POINTS,
  logoPoints = NATIVE_V4_LOGO_PDF_POINTS,
): boolean {
  return qrPoints === NATIVE_V4_QR_PDF_POINTS && logoPoints > qrPoints;
}
