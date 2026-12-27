import { readFileSync } from "node:fs";
import { join } from "node:path";
import { PDFDocument, StandardFonts, rgb } from "pdf-lib";
import { invoiceEditorEntity } from "@/lib/platform/invoices/editor/entities";
import { taxInvoiceQrPlan } from "@/lib/platform/invoices/invoice-qr";
import {
  LOGO_PDF_POINTS,
  QR_PDF_POINTS,
  qrFitsUnderLogo,
  renderLocalQrPng,
} from "@/lib/platform/invoices/invoice-qr-image";
import { deriveMoney } from "@/lib/platform/invoices/tokens";
import type { PriceListTokenEnv } from "@/lib/platform/service-catalogue/price-list-token";
import type { InvoiceBusiness, InvoiceKind } from "@/lib/platform/invoices/tokens";
import { stageScheduleFromEx } from "@/lib/platform/billing/invoice-copy";
import { leftoverPlaceholders } from "@/lib/platform/invoices/tokens";

/** Test-only PDF fixture helper. Google Docs remains the authoritative editable Doc → PDF pipeline. */
export const NATIVE_V4_PDF_HELPER_SCOPE = "test-fixture-only";

export type NativeV4PdfModules = {
  notes: boolean;
  recommendation: boolean;
  investigative: boolean;
  qa: boolean;
  additionalOnSiteTime: boolean;
  sameVisitDiscount: boolean;
};

export type NativeV4PdfFixture = {
  business: InvoiceBusiness;
  kind: InvoiceKind;
  customerName: string;
  address: string;
  invoiceNumber: string;
  issueDate: string;
  amountExGst: string;
  workCompleted: string;
  recommendation: string;
  notes: string;
  modules: NativeV4PdfModules;
  /** Synthetic only. Deposit 7 vs 30 is not decided here. */
  dueDays: number;
  longContent?: boolean;
};

export type NativeV4PdfResult = {
  taxInvoicePdf: Uint8Array;
  companionPdf: Uint8Array;
  taxInvoiceFilename: string;
  companionFilename: string;
  termsPayload: string;
  priceListPayload: string | null;
  leftover: string[];
  pageCount: number;
};

const ACCENT = {
  emoro: rgb(130 / 255, 98 / 255, 54 / 255),
  emporo: rgb(69 / 255, 105 / 255, 125 / 255),
} as const;

function logoPath(business: InvoiceBusiness): string {
  return join(process.cwd(), "public/logos", business === "emoro" ? "emoro-building.png" : "emporo-plumbing.png");
}

function moneyLine(label: string, value: string): string {
  return `${label} ${value}`;
}

function dueDate(issueDate: string, days: number): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(issueDate);
  if (!match) return "";
  const date = new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3])));
  date.setUTCDate(date.getUTCDate() + days);
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${date.getUTCFullYear()}-${pad(date.getUTCMonth() + 1)}-${pad(date.getUTCDate())}`;
}

function wrap(text: string, width: number): string[] {
  const words = text.split(/\s+/).filter(Boolean);
  const lines: string[] = [];
  let current = "";
  for (const word of words) {
    const next = current ? `${current} ${word}` : word;
    if (next.length > width) {
      if (current) lines.push(current);
      current = word;
    } else current = next;
  }
  if (current) lines.push(current);
  return lines.length ? lines : [""];
}

export function nativeV4PdfFilenames(invoiceNumber: string): { taxInvoice: string; companion: string } {
  const base = invoiceNumber.trim() || "tax-invoice";
  return {
    taxInvoice: `${base}_Tax-Invoice.pdf`,
    companion: `${base}_Work-Summary.pdf`,
  };
}

export async function renderNativeV4InvoicePdf(
  fixture: NativeV4PdfFixture,
  env: PriceListTokenEnv = {},
): Promise<NativeV4PdfResult> {
  if (!qrFitsUnderLogo()) throw new Error("QR size must stay smaller than the logo.");
  const money = deriveMoney(fixture.amountExGst);
  if (!money) throw new Error("A verified ex-GST amount is required.");
  const entity = invoiceEditorEntity(fixture.business);
  const plan = taxInvoiceQrPlan(fixture.kind, env);
  const terms = await renderLocalQrPng(plan.termsUrl);
  const price = plan.showPriceListQr && plan.priceListUrl ? await renderLocalQrPng(plan.priceListUrl) : null;
  const names = nativeV4PdfFilenames(fixture.invoiceNumber);

  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const bold = await doc.embedFont(StandardFonts.HelveticaBold);
  const logo = await doc.embedPng(readFileSync(logoPath(fixture.business)));
  const termsImage = await doc.embedPng(terms.png);
  const priceImage = price ? await doc.embedPng(price.png) : null;
  const black = rgb(0, 0, 0);
  const gray = rgb(0.83, 0.83, 0.83);

  const lines: string[] = [
    entity.legalName,
    `ABN: ${entity.abn}`,
    fixture.kind === "deposit" ? "DEPOSIT INVOICE" : "TAX INVOICE",
    fixture.invoiceNumber,
    `Customer: ${fixture.customerName}`,
    `Address: ${fixture.address}`,
    `Issue date: ${fixture.issueDate}`,
    `Due date: ${dueDate(fixture.issueDate, fixture.dueDays)}`,
    fixture.workCompleted,
  ];
  if (fixture.modules.recommendation && fixture.recommendation.trim()) {
    lines.push("Recommendation", fixture.recommendation);
  }
  if (fixture.modules.qa) lines.push("QUALITY ASSURANCE");
  if (fixture.modules.notes && fixture.notes.trim()) lines.push("NOTES", fixture.notes);
  if (fixture.modules.investigative) lines.push("INVESTIGATIVE REPAIRS");
  if (fixture.modules.additionalOnSiteTime) lines.push("Additional On-Site Time");
  if (fixture.modules.sameVisitDiscount) lines.push("Same-Visit Combined Work Discount");
  if (fixture.kind === "deposit") {
    lines.push(moneyLine("Project Total (Excl. GST):", money.ex));
    lines.push(moneyLine("Deposit (Excl. GST):", money.halfEx));
    lines.push(moneyLine("GST (10%):", money.halfGst));
    lines.push(moneyLine("Deposit (Incl. GST):", money.halfInc));
    lines.push(moneyLine("Balance (Incl. GST):", money.halfInc));
  } else if (fixture.kind === "stage1" || fixture.kind === "stage2") {
    const stage = stageScheduleFromEx(fixture.amountExGst, fixture.kind, { deposit: true, stage1: fixture.kind === "stage2" });
    if (stage) {
      lines.push(moneyLine("Project Total (Excl. GST):", stage.project.ex));
      lines.push(moneyLine("GST (10%):", stage.project.gst));
      lines.push(moneyLine("Total (Incl. GST):", stage.project.inc));
      lines.push(moneyLine("Amount due now:", stage.dueNowInc));
    }
  } else {
    lines.push(moneyLine("Subtotal (excl. GST):", money.ex));
    lines.push(moneyLine("GST (10%):", money.gst));
    lines.push(moneyLine("Total (incl. GST):", money.inc));
    if (fixture.kind === "final") {
      lines.push(moneyLine("Deposit already paid:", money.halfInc));
      lines.push(moneyLine("Balance due:", money.halfInc));
    }
  }
  if (fixture.longContent) {
    for (let index = 0; index < 40; index += 1) {
      lines.push(`Long content line ${index + 1} for pagination.`);
    }
  }

  const pagesNeeded: string[][] = [[]];
  for (const line of lines.flatMap((item) => wrap(item, 78))) {
    const current = pagesNeeded.at(-1)!;
    if (current.length >= 28) pagesNeeded.push([line]);
    else current.push(line);
  }

  for (const [pageIndex, pageLines] of pagesNeeded.entries()) {
    const page = doc.addPage([595.28, 841.89]);
    const logoWidth = LOGO_PDF_POINTS * (logo.width / logo.height);
    page.drawImage(logo, { x: 40, y: 780, width: logoWidth, height: LOGO_PDF_POINTS });
    page.drawLine({
      start: { x: 40, y: 770 },
      end: { x: 555, y: 770 },
      thickness: 1.5,
      color: ACCENT[fixture.business],
    });
    let y = 750;
    for (const line of pageLines) {
      page.drawText(line, { x: 40, y, size: 10, font: line === entity.legalName ? bold : font, color: black });
      y -= 14;
    }
    if (pageIndex === pagesNeeded.length - 1) {
      page.drawLine({ start: { x: 40, y: 168 }, end: { x: 555, y: 168 }, thickness: 0.5, color: gray });
      page.drawText("Payment details", { x: 40, y: 150, size: 10, font: bold, color: black });
      page.drawText(`Account Name: ${entity.legalName}`, { x: 40, y: 134, size: 10, font, color: black });
      page.drawText("BSB: 000-000", { x: 40, y: 120, size: 10, font, color: black });
      page.drawText("Account Number: 000000", { x: 40, y: 106, size: 10, font, color: black });
      const qrY = 108;
      let qrX = 500;
      if (priceImage) {
        page.drawImage(priceImage, { x: qrX - 90, y: qrY, width: QR_PDF_POINTS, height: QR_PDF_POINTS });
        page.drawText("Price List", { x: qrX - 90, y: qrY - 12, size: 8, font: bold, color: black });
      }
      page.drawImage(termsImage, { x: qrX, y: qrY, width: QR_PDF_POINTS, height: QR_PDF_POINTS });
      page.drawText("Terms", { x: qrX + 4, y: qrY - 12, size: 8, font: bold, color: black });
    }
  }

  const taxInvoicePdf = await doc.save();
  const companion = await PDFDocument.create();
  const companionPage = companion.addPage([595.28, 841.89]);
  const companionFont = await companion.embedFont(StandardFonts.Helvetica);
  companionPage.drawText("Work summary", { x: 40, y: 780, size: 14, font: companionFont, color: black });
  companionPage.drawText(fixture.workCompleted, { x: 40, y: 756, size: 10, font: companionFont, color: black });
  const companionPdf = await companion.save();

  const extracted = [
    entity.legalName,
    entity.abn,
    fixture.customerName,
    money.ex,
    money.gst,
    money.inc,
    ...lines,
  ].join("\n");

  return {
    taxInvoicePdf,
    companionPdf,
    taxInvoiceFilename: names.taxInvoice,
    companionFilename: names.companion,
    termsPayload: plan.termsUrl,
    priceListPayload: plan.priceListUrl,
    leftover: leftoverPlaceholders(extracted),
    pageCount: pagesNeeded.length,
  };
}

export function defaultNativeV4Modules(): NativeV4PdfModules {
  return {
    notes: true,
    recommendation: true,
    investigative: true,
    qa: true,
    additionalOnSiteTime: true,
    sameVisitDiscount: true,
  };
}
