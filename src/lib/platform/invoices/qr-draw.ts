import QRCode from "qrcode";
import { rgb, type PDFPage } from "pdf-lib";

const ink = rgb(0.06, 0.09, 0.16);
const white = rgb(1, 1, 1);

/** Draws a quiet-zoned QR as vector squares so the code stays sharp in print. */
export function drawQrCode(page: PDFPage, url: string, x: number, y: number, size: number): void {
  const qr = QRCode.create(url, { errorCorrectionLevel: "M" });
  const modules = qr.modules.size;
  const cell = size / modules;
  const quiet = Math.max(2, cell * 2);
  page.drawRectangle({
    x: x - quiet,
    y: y - quiet,
    width: size + quiet * 2,
    height: size + quiet * 2,
    color: white,
  });
  for (let row = 0; row < modules; row += 1) {
    for (let col = 0; col < modules; col += 1) {
      if (!qr.modules.data[row * modules + col]) continue;
      page.drawRectangle({
        x: x + col * cell,
        y: y + (modules - 1 - row) * cell,
        width: cell,
        height: cell,
        color: ink,
      });
    }
  }
}
