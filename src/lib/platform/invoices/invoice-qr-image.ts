import QRCode from "qrcode";

export const QR_QUIET_ZONE_MODULES = 4;
export const QR_PIXEL_SIZE = 152;
export const QR_PDF_POINTS = 36;
export const LOGO_PDF_POINTS = 48;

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
    color: { dark: "#000000", light: "#FFFFFF" },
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
  return qrPoints > 0 && logoPoints > qrPoints;
}
