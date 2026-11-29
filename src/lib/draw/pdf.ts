import { PDFDocument, StandardFonts, rgb } from "pdf-lib";
import type { GlueRow, MaterialRow } from "@/lib/draw/materials";

const a3Landscape: [number, number] = [1190.55, 841.89];

export async function buildDrawingPdf(input: {
  png: Uint8Array;
  company: string;
  purpose: string;
  address: string;
  job: string;
  drawnBy: string;
  date: string;
  floor: string;
  northDeg: number;
  scaleLabel: string;
  rows: readonly MaterialRow[];
  glue: readonly GlueRow[];
}): Promise<Uint8Array> {
  const pdf = await PDFDocument.create();
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  const bold = await pdf.embedFont(StandardFonts.HelveticaBold);
  const page = pdf.addPage(a3Landscape);
  const width = page.getWidth();
  const height = page.getHeight();
  const margin = 28;
  const block = 92;
  page.drawRectangle({ x: 0, y: 0, width, height, color: rgb(1, 1, 1) });
  if (input.png.length > 8) {
    const image = await pdf.embedPng(input.png);
    const boxWidth = width - margin * 2;
    const boxHeight = height - margin * 2 - block;
    const scale = Math.min(boxWidth / image.width, boxHeight / image.height);
    const drawnWidth = image.width * scale;
    const drawnHeight = image.height * scale;
    page.drawImage(image, {
      x: margin + (boxWidth - drawnWidth) / 2,
      y: margin + block + (boxHeight - drawnHeight) / 2,
      width: drawnWidth,
      height: drawnHeight,
    });
  }
  page.drawRectangle({ x: margin, y: margin, width: width - margin * 2, height: block - 8, borderColor: rgb(0.06, 0.09, 0.16), borderWidth: 1 });
  const title = `${input.company} — ${input.purpose}`;
  page.drawText(title, { x: margin + 10, y: margin + block - 26, size: 14, font: bold, color: rgb(0.06, 0.09, 0.16) });
  const lines = [
    `Address: ${input.address || "—"}    Job: ${input.job || "—"}`,
    `Drawn by: ${input.drawnBy || "—"}    Date: ${input.date || "—"}    Sheet: ${input.floor}`,
    `North: ${input.northDeg}°    Scale: ${input.scaleLabel}`,
  ];
  lines.forEach((line, index) => {
    page.drawText(line.slice(0, 160), { x: margin + 10, y: margin + 40 - index * 14, size: 10, font, color: rgb(0.12, 0.16, 0.22) });
  });
  const list = pdf.addPage(a3Landscape);
  list.drawText("Material list", { x: margin, y: height - 48, size: 18, font: bold, color: rgb(0.06, 0.09, 0.16) });
  list.drawText("New work. Pipe is rounded up to 6 m lengths. Solvent is an estimate, not a code allowance.", {
    x: margin,
    y: height - 68,
    size: 10,
    font,
    color: rgb(0.3, 0.35, 0.4),
  });
  let y = height - 100;
  list.drawText("Service", { x: margin, y, size: 10, font: bold });
  list.drawText("Size", { x: margin + 140, y, size: 10, font: bold });
  list.drawText("Material", { x: margin + 220, y, size: 10, font: bold });
  list.drawText("Metres", { x: margin + 400, y, size: 10, font: bold });
  list.drawText("6 m lengths", { x: margin + 500, y, size: 10, font: bold });
  y -= 8;
  list.drawLine({ start: { x: margin, y }, end: { x: width - margin, y }, thickness: 0.6, color: rgb(0.7, 0.74, 0.78) });
  for (const row of input.rows) {
    y -= 18;
    if (y < 60) break;
    list.drawText(row.serviceLabel, { x: margin, y, size: 10, font });
    list.drawText(`${row.sizeMm} mm`, { x: margin + 140, y, size: 10, font });
    list.drawText(row.material, { x: margin + 220, y, size: 10, font });
    list.drawText(row.metres.toFixed(2), { x: margin + 400, y, size: 10, font });
    list.drawText(String(row.lengths), { x: margin + 500, y, size: 10, font });
  }
  for (const tin of input.glue) {
    y -= 18;
    if (y < 48) break;
    list.drawText(`${tin.serviceLabel}: ${tin.tins} × ${tin.label}`, { x: margin, y, size: 10, font });
  }
  if (input.rows.length === 0) {
    list.drawText("No new pipe yet.", { x: margin, y: y - 18, size: 10, font });
  }
  return pdf.save();
}
