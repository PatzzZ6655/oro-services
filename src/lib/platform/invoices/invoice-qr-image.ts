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
/** Pat approved the denser 37-by-37 module visual balance (QR version 5). */
export const QR_MIN_VISUAL_VERSION = 5;
export const QR_PDF_POINTS = NATIVE_V4_QR_PDF_POINTS;
export const LOGO_PDF_POINTS = NATIVE_V4_LOGO_PDF_POINTS;

export type LocalQrImage = {
  png: Buffer;
  payload: string;
  quietZoneModules: number;
  version: number;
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
export function localQrVisualVersion(payload:string):number {
  assertLocalPayload(payload);
  return Math.max(QR_MIN_VISUAL_VERSION,QRCode.create(payload,{errorCorrectionLevel:"M"}).version);
}

export async function renderLocalQrPng(payload: string, minimumVersion=QR_MIN_VISUAL_VERSION): Promise<LocalQrImage> {
  assertLocalPayload(payload);
  const version=Math.max(minimumVersion,localQrVisualVersion(payload));
  const png = await QRCode.toBuffer(payload, {
    type: "png",
    version,
    errorCorrectionLevel: "M",
    margin: QR_QUIET_ZONE_MODULES,
    width: QR_PIXEL_SIZE,
    color: { dark: NATIVE_V4_QR_DARK, light: NATIVE_V4_QR_LIGHT },
  });
  return {
    png,
    payload,
    version,
    quietZoneModules: QR_QUIET_ZONE_MODULES,
    dark: "#000000",
    light: "#FFFFFF",
  };
}

export function qrFitsUnderLogo(qrPoints = QR_PDF_POINTS, logoPoints = LOGO_PDF_POINTS): boolean {
  return nativeV4QrFitsUnderLogo(qrPoints, logoPoints);
}

/** Keep paired symbols visually equal without substituting either payload. */
export async function renderMatchedInvoiceQrPngs(termsPayload:string, pricePayload:string|null) {
  const version=Math.max(localQrVisualVersion(termsPayload),pricePayload?localQrVisualVersion(pricePayload):QR_MIN_VISUAL_VERSION);
  return {terms:await renderLocalQrPng(termsPayload,version),price:pricePayload?await renderLocalQrPng(pricePayload,version):null};
}
