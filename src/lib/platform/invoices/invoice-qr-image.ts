import QRCode from "qrcode";
import {
  NATIVE_V4_LOGO_PDF_POINTS,
  NATIVE_V4_QR_DARK,
  NATIVE_V4_QR_LIGHT,
  NATIVE_V4_QR_PDF_POINTS,
  NATIVE_V4_QR_PIXEL_SIZE,
  NATIVE_V4_QR_QUIET_ZONE_MODULES,
  nativeV4QrFitsUnderLogo,
} from "@/lib/platform/invoices/native-v4-spec";

export const QR_QUIET_ZONE_MODULES = NATIVE_V4_QR_QUIET_ZONE_MODULES;
export const QR_PIXEL_SIZE = NATIVE_V4_QR_PIXEL_SIZE;
export const QR_PDF_POINTS = NATIVE_V4_QR_PDF_POINTS;
export const LOGO_PDF_POINTS = NATIVE_V4_LOGO_PDF_POINTS;

export type LocalQrImage = {
  png: Buffer;
  payload: string;
  quietZoneModules: number;
  dark: "#000000";
  light: "#FFFFFF";
};

function assertLocalPayload(payload: string): void {
  const value = payload.trim();
  if (!value) throw new Error("A verified QR payload is required.");
  if (/^https?:\/\/(?:api\.)?qrserver\.com\//i.test(value) || /chart\.googleapis\.com\/chart\?.*cht=qr/i.test(value)) {
    throw new Error("QR images must be generated locally.");
  }
}

/** Local pure-black QR PNG. Never logs the payload or a tokenized URL. */
export async function renderLocalQrPng(payload: string): Promise<LocalQrImage> {
  assertLocalPayload(payload);
  const png = await QRCode.toBuffer(payload, {
    type: "png",
    errorCorrectionLevel: "M",
    margin: QR_QUIET_ZONE_MODULES,
    width: QR_PIXEL_SIZE,
    color: { dark: NATIVE_V4_QR_DARK, light: NATIVE_V4_QR_LIGHT },
  });
  return {
    png,
    payload,
    quietZoneModules: QR_QUIET_ZONE_MODULES,
    dark: "#000000",
    light: "#FFFFFF",
  };
}

export function qrFitsUnderLogo(qrPoints = QR_PDF_POINTS, logoPoints = LOGO_PDF_POINTS): boolean {
  return nativeV4QrFitsUnderLogo(qrPoints, logoPoints);
}
