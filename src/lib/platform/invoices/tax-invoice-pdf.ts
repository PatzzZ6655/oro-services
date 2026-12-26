import { readFileSync } from "node:fs";
import { join } from "node:path";
import fontkit from "@pdf-lib/fontkit";
import { PDFDocument, rgb, type PDFFont, type PDFPage, type RGB } from "pdf-lib";
import { stageScheduleFromEx } from "@/lib/platform/billing/invoice-copy";
import { taxInvoiceQrKeywords, taxInvoiceQrPlan, type TaxInvoiceQrPlan } from "@/lib/platform/invoices/invoice-qr";
import { drawQrCode } from "@/lib/platform/invoices/qr-draw";
import {
  deriveMoney,
  invoiceDueDate,
  printedInvoiceNumber,
  type InvoiceBusiness,
  type InvoiceKind,
} from "@/lib/platform/invoices/tokens";
import type { PriceListTokenEnv } from "@/lib/platform/service-catalogue/price-list-token";

const pageWidth = 595.28;
const pageHeight = 841.89;
const margin = 40;
const contentWidth = pageWidth - margin * 2;
const footerReserve = 96;

const navy = rgb(15 / 255, 23 / 255, 42 / 255);
const ink = rgb(15 / 255, 23 / 255, 42 / 255);
const black = rgb(0, 0, 0);
const slate = rgb(71 / 255, 85 / 255, 105 / 255);
const line = rgb(226 / 255, 232 / 255, 240 / 255);
const wash = rgb(248 / 255, 250 / 255, 252 / 255);
const white = rgb(1, 1, 1);
const ochre = rgb(122 / 255, 91 / 255, 22 / 255);
const ochreWash = rgb(251 / 255, 246 / 255, 234 / 255);
const blue = rgb(30 / 255, 64 / 255, 175 / 255);
const blueWash = rgb(239 / 255, 246 / 255, 255 / 255);

const qrFooterGap = 48;
const qrCaptionSize = 7;
const qrCaptionGap = 10;

/** Header logo draw size used on every Tax Invoice PDF. */
export function taxInvoiceLogoDrawSize(
  business: InvoiceBusiness,
  pixelWidth: number,
  pixelHeight: number,
): { width: number; height: number } {
  const width = business === "emoro" ? 118 : 124;
  return { width, height: (pixelHeight / pixelWidth) * width };
}

/** Each footer QR stays strictly smaller than the header logo on both axes. */
export function taxInvoiceQrDrawSize(logoWidth: number, logoHeight: number): number {
  return Math.min(logoWidth, logoHeight) - 2;
}

function qrCaptionX(labelWidth: number, qrX: number, qrSize: number): number {
  const centered = qrX + (qrSize - labelWidth) / 2;
  const maxX = pageWidth - margin - labelWidth;
  return Math.max(margin, Math.min(centered, maxX));
}

const companies = {
  emoro: {
    brand: "Emoro Building",
    legal: "Emoro Building Pty Ltd",
    abn: "36 695 596 019",
    phone: "0430 016 655",
    email: "info.emoro@orosvc.com",
    account: "659901",
    accent: ochre,
    tint: ochreWash,
    logo: "emoro" as const,
  },
  emporo: {
    brand: "Emporo Plumbing",
    legal: "Emporo Plumbing Pty Ltd",
    abn: "63 695 532 944",
    phone: "0430 016 655",
    email: "info.emporo@orosvc.com",
    account: "659645",
    accent: blue,
    tint: blueWash,
    logo: "emporo" as const,
  },
} as const;

export type TaxInvoicePdfInput = {
  business: InvoiceBusiness;
  kind: InvoiceKind;
  customerName: string;
  address: string;
  invoiceId: string;
  issueDate: string;
  amountExGst: string;
  description?: string;
  notes?: string;
  env?: PriceListTokenEnv;
};

type DrawCtx = {
  doc: PDFDocument;
  page: PDFPage;
  regular: PDFFont;
  semibold: PDFFont;
  y: number;
  accent: RGB;
  tint: RGB;
};

function latin(value: string): string {
  return value.replace(/[^\n\r\t\x20-\x7e\u00a0-\u00ff]/g, "");
}

function moneyLabel(value: string): string {
  const cents = Math.round(Number(value.replace(/,/g, "")) * 100);
  if (!Number.isFinite(cents)) return value;
  const sign = cents < 0 ? "-" : "";
  const abs = Math.abs(cents);
  return `${sign}$${Math.floor(abs / 100).toLocaleString("en-AU")}.${String(abs % 100).padStart(2, "0")}`;
}

function addDays(issueDate: string, days: number): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(issueDate.trim());
  if (!match) return "";
  const date = new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3])));
  date.setUTCDate(date.getUTCDate() + days);
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${date.getUTCFullYear()}-${pad(date.getUTCMonth() + 1)}-${pad(date.getUTCDate())}`;
}

function wrap(text: string, font: PDFFont, size: number, width: number): string[] {
  const words = latin(text).split(/\s+/).filter(Boolean);
  if (words.length === 0) return [""];
  const lines: string[] = [];
  let current = "";
  for (const word of words) {
    const next = current ? `${current} ${word}` : word;
    if (font.widthOfTextAtSize(next, size) <= width) {
      current = next;
      continue;
    }
    if (current) lines.push(current);
    current = word;
  }
  if (current) lines.push(current);
  return lines;
}

function readAsset(file: "regular" | "semibold" | "emoro" | "emporo"): Uint8Array {
  if (file === "regular") return new Uint8Array(readFileSync(join(process.cwd(), "assets/fonts/Inter-Regular.ttf")));
  if (file === "semibold") return new Uint8Array(readFileSync(join(process.cwd(), "assets/fonts/Inter-SemiBold.ttf")));
  if (file === "emoro") return new Uint8Array(readFileSync(join(process.cwd(), "public/logos/emoro-building.png")));
  return new Uint8Array(readFileSync(join(process.cwd(), "public/logos/emporo-plumbing.png")));
}

function titleFor(kind: InvoiceKind): { title: string; subtitle: string } {
  if (kind === "deposit") return { title: "DEPOSIT INVOICE", subtitle: "TAX INVOICE FOR DEPOSIT STAGE" };
  if (kind === "final") return { title: "TAX INVOICE", subtitle: "FINAL PAYMENT — BALANCE DUE" };
  if (kind === "stage1" || kind === "stage2") return { title: "TAX INVOICE", subtitle: "STAGED PAYMENT SCHEDULE" };
  return { title: "TAX INVOICE", subtitle: "" };
}

function dueDateFor(kind: InvoiceKind, issueDate: string): string {
  if (kind === "deposit" || kind === "stage1" || kind === "stage2") return addDays(issueDate, 7);
  return invoiceDueDate(issueDate, "current") ?? "";
}

function paymentTermsLabel(kind: InvoiceKind): string {
  if (kind === "deposit" || kind === "stage1" || kind === "stage2") return "7 days from invoice date";
  return "30 days from invoice date";
}

function ensureSpace(ctx: DrawCtx, needed: number): void {
  if (ctx.y - needed >= footerReserve) return;
  ctx.page = ctx.doc.addPage([pageWidth, pageHeight]);
  ctx.y = pageHeight - margin;
}

function drawText(ctx: DrawCtx, text: string, x: number, size: number, font: PDFFont, color: RGB = ink): void {
  ctx.page.drawText(latin(text), { x, y: ctx.y, size, font, color });
}

function drawWrapped(ctx: DrawCtx, text: string, size: number, font: PDFFont, color: RGB, width: number, gap = 3): void {
  for (const row of wrap(text, font, size, width)) {
    ensureSpace(ctx, size + gap);
    drawText(ctx, row, margin, size, font, color);
    ctx.y -= size + gap;
  }
}

function sectionHeading(ctx: DrawCtx, label: string): void {
  ensureSpace(ctx, 22);
  ctx.y -= 8;
  drawText(ctx, label, margin, 9, ctx.semibold, ctx.accent);
  ctx.y -= 14;
}

function drawQrFooter(
  page: PDFPage,
  fonts: { regular: PDFFont; semibold: PDFFont },
  plan: TaxInvoiceQrPlan,
  accent: RGB,
  qrSize: number,
): void {
  const termsX = pageWidth - margin - qrSize;
  const qrY = 30;
  page.drawLine({
    start: { x: margin, y: footerReserve - 10 },
    end: { x: pageWidth - margin, y: footerReserve - 10 },
    thickness: 0.8,
    color: accent,
  });
  const termsLabel = "Terms & Conditions";
  const termsWidth = fonts.semibold.widthOfTextAtSize(termsLabel, qrCaptionSize);
  const termsLabelX = qrCaptionX(termsWidth, termsX, qrSize);
  if (plan.priceListUrl) {
    const priceX = termsX - qrFooterGap - qrSize;
    drawQrCode(page, plan.priceListUrl, priceX, qrY, qrSize);
    const priceLabel = "Price List";
    const priceWidth = fonts.semibold.widthOfTextAtSize(priceLabel, qrCaptionSize);
    let priceLabelX = qrCaptionX(priceWidth, priceX, qrSize);
    if (priceLabelX + priceWidth + qrCaptionGap > termsLabelX) {
      priceLabelX = Math.max(margin, termsLabelX - qrCaptionGap - priceWidth);
    }
    page.drawText(priceLabel, {
      x: priceLabelX,
      y: 20,
      size: qrCaptionSize,
      font: fonts.semibold,
      color: black,
    });
  }
  drawQrCode(page, plan.termsUrl, termsX, qrY, qrSize);
  page.drawText(termsLabel, {
    x: termsLabelX,
    y: 20,
    size: qrCaptionSize,
    font: fonts.semibold,
    color: black,
  });
}

function amountRow(ctx: DrawCtx, label: string, amount: string, bold = false): void {
  ensureSpace(ctx, 16);
  const font = bold ? ctx.semibold : ctx.regular;
  drawText(ctx, label, margin, 9, font, ink);
  const value = moneyLabel(amount);
  const width = font.widthOfTextAtSize(value, 9);
  ctx.page.drawText(value, { x: pageWidth - margin - width, y: ctx.y, size: 9, font, color: ink });
  ctx.y -= 14;
}

function dueBar(ctx: DrawCtx, label: string, amount: string): void {
  ensureSpace(ctx, 36);
  ctx.y -= 4;
  const barY = ctx.y - 16;
  ctx.page.drawRectangle({ x: margin, y: barY, width: contentWidth, height: 24, color: navy });
  ctx.page.drawText(latin(label), { x: margin + 10, y: barY + 8, size: 9, font: ctx.semibold, color: white });
  const value = moneyLabel(amount);
  const width = ctx.semibold.widthOfTextAtSize(value, 9);
  ctx.page.drawText(value, { x: pageWidth - margin - 10 - width, y: barY + 8, size: 9, font: ctx.semibold, color: white });
  ctx.y = barY - 14;
}

/** Native Tax Invoice PDF for every company and invoice kind, with the unified QR footer. */
export async function renderTaxInvoicePdf(input: TaxInvoicePdfInput): Promise<Uint8Array> {
  const money = deriveMoney(input.amountExGst);
  if (!money) throw new Error("A Tax Invoice PDF needs an ex-GST amount.");
  const company = companies[input.business];
  const printed = printedInvoiceNumber(input.invoiceId, input.kind);
  const due = dueDateFor(input.kind, input.issueDate);
  const plan = taxInvoiceQrPlan(input.kind, input.env ?? process.env);
  const heading = titleFor(input.kind);

  const doc = await PDFDocument.create();
  doc.registerFontkit(fontkit);
  doc.setTitle(`${printed} ${company.brand}`);
  doc.setSubject("Tax Invoice");
  doc.setKeywords(taxInvoiceQrKeywords(plan));
  const regular = await doc.embedFont(readAsset("regular"), { subset: true });
  const semibold = await doc.embedFont(readAsset("semibold"), { subset: true });
  const logo = await doc.embedPng(readAsset(company.logo));
  const { width: logoWidth, height: logoHeight } = taxInvoiceLogoDrawSize(input.business, logo.width, logo.height);
  const qrSize = taxInvoiceQrDrawSize(logoWidth, logoHeight);

  const ctx: DrawCtx = {
    doc,
    page: doc.addPage([pageWidth, pageHeight]),
    regular,
    semibold,
    y: pageHeight - 36,
    accent: company.accent,
    tint: company.tint,
  };

  ctx.page.drawImage(logo, { x: margin, y: ctx.y - logoHeight + 8, width: logoWidth, height: logoHeight });
  const titleWidth = semibold.widthOfTextAtSize(heading.title, 16);
  ctx.page.drawText(heading.title, { x: pageWidth - margin - titleWidth, y: ctx.y - 4, size: 16, font: semibold, color: navy });
  if (heading.subtitle) {
    const subWidth = regular.widthOfTextAtSize(heading.subtitle, 8);
    ctx.page.drawText(heading.subtitle, { x: pageWidth - margin - subWidth, y: ctx.y - 18, size: 8, font: regular, color: slate });
  }
  ctx.y -= Math.max(logoHeight, 28) + 10;
  const meta = `ABN: ${company.abn}  |  Phone: ${company.phone}  |  Email: ${company.email}`;
  const metaWidth = regular.widthOfTextAtSize(latin(meta), 8);
  drawText(ctx, meta, (pageWidth - metaWidth) / 2, 8, regular, slate);
  ctx.y -= 10;
  ctx.page.drawLine({ start: { x: margin, y: ctx.y }, end: { x: pageWidth - margin, y: ctx.y }, thickness: 1.1, color: navy });
  ctx.y -= 16;

  ctx.page.drawRectangle({ x: margin, y: ctx.y - 62, width: contentWidth, height: 74, color: wash });
  drawText(ctx, "INVOICE TO", margin + 10, 8, semibold, slate);
  ctx.page.drawText("INVOICE DETAILS", { x: margin + contentWidth / 2, y: ctx.y, size: 8, font: semibold, color: slate });
  ctx.y -= 14;
  drawText(ctx, input.customerName || "Customer", margin + 10, 10, semibold, ink);
  ctx.page.drawText(`Invoice No: ${printed}`, { x: margin + contentWidth / 2, y: ctx.y, size: 9, font: regular, color: ink });
  ctx.y -= 13;
  drawText(ctx, `Property Address: ${input.address || "No address"}`, margin + 10, 8, regular, ink);
  ctx.page.drawText(`Invoice Date: ${input.issueDate}`, { x: margin + contentWidth / 2, y: ctx.y, size: 9, font: regular, color: ink });
  ctx.y -= 13;
  ctx.page.drawText(`Due Date: ${due}`, { x: margin + contentWidth / 2, y: ctx.y, size: 9, font: regular, color: ink });
  ctx.y -= 13;
  ctx.page.drawText(`Payment Terms: ${paymentTermsLabel(input.kind)}`, {
    x: margin + contentWidth / 2,
    y: ctx.y,
    size: 9,
    font: regular,
    color: ink,
  });
  ctx.y -= 22;

  const description = (input.description ?? "").trim() || "Works as described for this attendance.";

  if (input.kind === "deposit") {
    sectionHeading(ctx, "SCHEDULING HOLD NOTE");
    drawWrapped(
      ctx,
      `Prompt payment is required to secure the allocated team slot for ${input.address || "this property"} and finalize materials procurement.`,
      8,
      regular,
      ink,
      contentWidth,
    );
    sectionHeading(ctx, "PRIMARY OBJECTIVE (DEPOSIT STAGE)");
    drawWrapped(ctx, description, 8, regular, ink, contentWidth);
    sectionHeading(ctx, "DEPOSIT");
    amountRow(ctx, "Project Total (Excl. GST)", money.ex);
    amountRow(ctx, "Project Total (Incl. GST)", money.inc);
    amountRow(ctx, "Deposit Amount Requested (Excl. GST)", money.halfEx);
    amountRow(ctx, "GST on Deposit", money.halfGst);
    dueBar(ctx, "DEPOSIT TOTAL (incl. GST) — AMOUNT DUE NOW", money.halfInc);
  } else if (input.kind === "stage1" || input.kind === "stage2") {
    sectionHeading(ctx, "PROJECT SCOPE");
    drawWrapped(ctx, description, 8, regular, ink, contentWidth);
    sectionHeading(ctx, "PAYMENT SCHEDULE");
    drawWrapped(
      ctx,
      "This project is invoiced in four stages. Each stage becomes payable when its milestone is reached. This invoice is for the stage marked below.",
      8,
      regular,
      ink,
      contentWidth,
    );
    const schedule = stageScheduleFromEx(money.ex, input.kind, { deposit: true, stage1: input.kind === "stage2" });
    const labels = [
      ["Deposit", "On acceptance, before commencement", "30%"],
      ["Stage 1 — Rough-in", "On completion of waterproofing", "30%"],
      ["Stage 2 — Fit-off", "On completion of tiling & fit-off", "30%"],
      ["Final", "On practical completion", "10%"],
    ] as const;
    if (schedule) {
      schedule.rows.forEach((row, index) => {
        const [name, milestone, percent] = labels[index]!;
        ensureSpace(ctx, 22);
        drawText(ctx, `${name}  ${percent}`, margin, 8, semibold, ink);
        const status = row.status;
        const statusWidth = regular.widthOfTextAtSize(status, 8);
        ctx.page.drawText(status, { x: pageWidth - margin - statusWidth, y: ctx.y, size: 8, font: regular, color: slate });
        ctx.y -= 11;
        drawText(ctx, `${milestone}   ${moneyLabel(row.ex)} ex GST   ${moneyLabel(row.inc)} inc GST`, margin, 8, regular, slate);
        ctx.y -= 14;
      });
      amountRow(ctx, "Project total (excl. GST)", schedule.project.ex, true);
      dueBar(ctx, "AMOUNT DUE THIS STAGE", schedule.dueNowInc);
    }
  } else if (input.kind === "final") {
    sectionHeading(ctx, "WORK COMPLETED");
    drawWrapped(ctx, description, 8, regular, ink, contentWidth);
    sectionHeading(ctx, "AMOUNTS");
    amountRow(ctx, "Subtotal (excl. GST)", money.ex);
    amountRow(ctx, "Less: Deposit Previously Paid (Excl. GST)", money.halfEx);
    amountRow(ctx, "Balance Due (Excl. GST)", money.halfEx);
    amountRow(ctx, "GST on Balance (10%)", money.halfGst);
    dueBar(ctx, "BALANCE DUE (incl. GST) — AMOUNT DUE NOW", money.halfInc);
  } else {
    sectionHeading(ctx, "WORK COMPLETED");
    drawWrapped(ctx, description, 8, regular, ink, contentWidth);
    sectionHeading(ctx, "AMOUNTS");
    amountRow(ctx, "Subtotal (excl. GST)", money.ex);
    amountRow(ctx, "GST (10%)", money.gst);
    dueBar(ctx, "TOTAL (incl. GST) — AMOUNT DUE", money.inc);
  }

  if (input.kind === "general" || input.kind === "final") {
    sectionHeading(ctx, "QUALITY ASSURANCE");
    drawWrapped(
      ctx,
      "Compliance: Works completed in accordance with relevant Australian Standards, using certified materials appropriate for long-term durability and site compatibility.",
      8,
      regular,
      ink,
      contentWidth,
    );
  }

  sectionHeading(ctx, "NOTES");
  if (input.notes?.trim()) drawWrapped(ctx, input.notes.trim(), 8, regular, ink, contentWidth);
  drawWrapped(ctx, "All work is subject to our standard terms (see QR code below).", 8, regular, ink, contentWidth);

  if (ctx.y - 132 < footerReserve) {
    ctx.page = ctx.doc.addPage([pageWidth, pageHeight]);
    ctx.y = pageHeight - margin;
  }
  sectionHeading(ctx, "PAYMENT TERMS");
  const boxTop = ctx.y + 10;
  ctx.page.drawRectangle({ x: margin, y: boxTop - 82, width: contentWidth, height: 82, color: ctx.tint });
  ctx.y = boxTop - 16;
  for (const row of wrap(
    `Please arrange payment by the due date. Include the invoice number (${printed}) as your payment reference.`,
    regular,
    8,
    contentWidth - 16,
  )) {
    drawText(ctx, row, margin + 8, 8, regular, ink);
    ctx.y -= 11;
  }
  drawText(ctx, `Account Name: ${company.legal}`, margin + 8, 8, regular, ink);
  ctx.y -= 12;
  drawText(ctx, "BSB: 033-070", margin + 8, 8, regular, ink);
  ctx.y -= 12;
  drawText(ctx, `Account Number: ${company.account}`, margin + 8, 8, regular, ink);
  ctx.y -= 18;

  for (const page of doc.getPages()) {
    drawQrFooter(page, { regular, semibold }, plan, company.accent, qrSize);
  }

  return doc.save();
}
