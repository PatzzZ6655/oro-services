import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import fontkit from "@pdf-lib/fontkit";
import { PDFDocument, rgb, type PDFFont, type PDFPage, type RGB } from "pdf-lib";
import { bookingTimezoneAbbreviation } from "@/lib/platform/bookings/card/time";
import { melbourneDateTime } from "@/lib/platform/calendar/zone";
import { formatAuDate } from "@/lib/reports/dates";
import { formatFindingBlock } from "@/lib/platform/reports/plumbing/format";
import { STANDARD_INSPECTION_LIMITATIONS } from "@/lib/platform/reports/plumbing/modules";
import { buildDualPdfReadyPayload } from "@/lib/platform/reports/plumbing/payload";
import { HANDYMAN_NO_FORMAL_REPORT_NOTICE } from "@/lib/platform/reports/plumbing/policy";
import {
  SPECIALIST_LEAK_RANGE_LABEL,
  type DualPdfReadyPayload,
  type PlumbingReportDraft,
  type PlumbingReportPrintable,
} from "@/lib/platform/reports/plumbing/types";

const PAGE_WIDTH = 595.28;
const PAGE_HEIGHT = 841.89;
const MARGIN = 48;
const CONTENT_WIDTH = PAGE_WIDTH - MARGIN * 2;
const FOOTER_TOP = 40;

const black = rgb(0, 0, 0);
const emporoBlue = rgb(30 / 255, 64 / 255, 175 / 255);
const emoroOchre = rgb(196 / 255, 163 / 255, 90 / 255);
const grey = rgb(82 / 255, 82 / 255, 91 / 255);
const greyLine = rgb(212 / 255, 212 / 255, 216 / 255);
const greyFill = rgb(244 / 255, 244 / 255, 245 / 255);

export const FORMAL_REPORT_PDF_REQUIRED = "formal_report_required";

export type PlumbingReportPdfSuccess = {
  ok: true;
  bytes: Uint8Array;
  filename: string;
  sha256: string;
  byteSize: number;
  pageCount: number;
  contentType: "application/pdf";
};

export type PlumbingReportPdfFailure = {
  ok: false;
  status: 422;
  error: typeof FORMAL_REPORT_PDF_REQUIRED;
  message: string;
};

export type PlumbingReportPdfResult = PlumbingReportPdfSuccess | PlumbingReportPdfFailure;

export function sha256PdfBytes(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

export function isPdfBytes(bytes: Uint8Array): boolean {
  if (bytes.byteLength < 8) return false;
  return Buffer.from(bytes.subarray(0, 5)).toString("latin1") === "%PDF-";
}

export function sanitizePdfFilename(stem: string, suffix: string): string {
  const cleaned = stem
    .normalize("NFKD")
    .replace(/[^\w.-]+/g, "_")
    .replace(/_+/g, "_")
    .replace(/^[._-]+|[._-]+$/g, "")
    .slice(0, 80);
  const safeStem = cleaned || "document";
  const safeSuffix = suffix.replace(/[^\w.-]+/g, "_").replace(/^_+|_+$/g, "") || "file";
  return `${safeStem}_${safeSuffix}.pdf`;
}

export function plumbingReportPdfFilename(reportNumber: string): string {
  return sanitizePdfFilename(reportNumber, "Plumbing_Report");
}

export function taxInvoicePdfFilename(invoiceNumber: string): string {
  return sanitizePdfFilename(invoiceNumber, "Tax_Invoice");
}

/** Melbourne calendar date with AEDT or AEST for the inspection day. */
export function melbourneInspectionDateLabel(inspectionDate: string): string {
  const day = inspectionDate.slice(0, 10);
  const formatted = formatAuDate(day);
  const instant = melbourneDateTime(day, "12:00");
  const zone = bookingTimezoneAbbreviation(instant);
  return `${formatted} (${zone})`;
}

function readAsset(file: "regular" | "semibold" | "emoro" | "emporo"): Uint8Array {
  if (file === "regular") return new Uint8Array(readFileSync(join(process.cwd(), "assets/fonts/Inter-Regular.ttf")));
  if (file === "semibold") return new Uint8Array(readFileSync(join(process.cwd(), "assets/fonts/Inter-SemiBold.ttf")));
  if (file === "emoro") return new Uint8Array(readFileSync(join(process.cwd(), "public/logos/emoro-building.png")));
  return new Uint8Array(readFileSync(join(process.cwd(), "public/logos/emporo-plumbing.png")));
}

function wrap(text: string, font: PDFFont, size: number, width: number): string[] {
  const paragraphs = text.split("\n");
  const lines: string[] = [];
  for (const paragraph of paragraphs) {
    const words = paragraph.split(/\s+/).filter(Boolean);
    if (words.length === 0) {
      lines.push("");
      continue;
    }
    let current = "";
    for (const word of words) {
      const next = current ? `${current} ${word}` : word;
      if (font.widthOfTextAtSize(next, size) <= width) {
        current = next;
        continue;
      }
      if (current) lines.push(current);
      if (font.widthOfTextAtSize(word, size) <= width) {
        current = word;
        continue;
      }
      let chunk = "";
      for (const char of word) {
        const trial = chunk + char;
        if (font.widthOfTextAtSize(trial, size) > width && chunk) {
          lines.push(chunk);
          chunk = char;
        } else {
          chunk = trial;
        }
      }
      current = chunk;
    }
    if (current) lines.push(current);
  }
  return lines.length > 0 ? lines : [""];
}

function refuseFormalPdf(): PlumbingReportPdfFailure {
  return {
    ok: false,
    status: 422,
    error: FORMAL_REPORT_PDF_REQUIRED,
    message: HANDYMAN_NO_FORMAL_REPORT_NOTICE,
  };
}

/**
 * Branded A4 Plumbing Report PDF from the Phase 3A printable preview.
 * Tax Invoice layouts stay untouched. Handyman `report_mode === "none"` fails closed.
 */
export async function renderPlumbingReportPdf(
  draftOrPreview: PlumbingReportDraft | DualPdfReadyPayload,
): Promise<PlumbingReportPdfResult> {
  const preview = "report" in draftOrPreview && "locked" in draftOrPreview
    ? draftOrPreview
    : buildDualPdfReadyPayload(draftOrPreview);
  if (preview.report.reportMode === "none" || preview.locked.reportMode === "none") {
    return refuseFormalPdf();
  }
  return renderFormalPlumbingReportPdf(preview.report);
}

export async function renderFormalPlumbingReportPdf(report: PlumbingReportPrintable): Promise<PlumbingReportPdfResult> {
  if (report.reportMode === "none") return refuseFormalPdf();

  const doc = await PDFDocument.create();
  doc.registerFontkit(fontkit);
  const regular = await doc.embedFont(readAsset("regular"), { subset: true });
  const semibold = await doc.embedFont(readAsset("semibold"), { subset: true });
  const logo = await doc.embedPng(readAsset(report.entity.business === "emoro" ? "emoro" : "emporo"));
  const accent = report.entity.business === "emoro" ? emoroOchre : emporoBlue;
  const filename = plumbingReportPdfFilename(report.reportNumber);

  doc.setTitle(`${report.reportNumber} Plumbing Report`);
  doc.setAuthor(report.entity.legalName);
  doc.setSubject("Plumbing Inspection Report");
  doc.setCreator("ORO Services");
  const stamped = new Date("2026-01-01T00:00:00.000Z");
  doc.setCreationDate(stamped);
  doc.setModificationDate(stamped);

  let page = doc.addPage([PAGE_WIDTH, PAGE_HEIGHT]);
  let y = PAGE_HEIGHT - MARGIN;

  const paintHeader = (target: PDFPage, compact: boolean): number => {
    if (compact) {
      target.drawText(report.entity.tradingName, { x: MARGIN, y: PAGE_HEIGHT - 32, size: 9, font: semibold, color: black });
      target.drawText(report.reportNumber, {
        x: PAGE_WIDTH - MARGIN - semibold.widthOfTextAtSize(report.reportNumber, 9),
        y: PAGE_HEIGHT - 32,
        size: 9,
        font: semibold,
        color: grey,
      });
      target.drawLine({
        start: { x: MARGIN, y: PAGE_HEIGHT - 40 },
        end: { x: PAGE_WIDTH - MARGIN, y: PAGE_HEIGHT - 40 },
        thickness: 1.25,
        color: accent,
      });
      return PAGE_HEIGHT - 58;
    }

    const logoWidth = report.entity.business === "emoro" ? 132 : 148;
    const logoHeight = (logo.height / logo.width) * logoWidth;
    const logoBottom = PAGE_HEIGHT - 28 - logoHeight;
    target.drawImage(logo, { x: MARGIN, y: logoBottom, width: logoWidth, height: logoHeight });

    const metaX = MARGIN + logoWidth + 16;
    let metaY = PAGE_HEIGHT - 36;
    target.drawText(report.entity.legalName, { x: metaX, y: metaY, size: 11, font: semibold, color: black });
    metaY -= 14;
    target.drawText(`ABN ${report.entity.abn}`, { x: metaX, y: metaY, size: 9, font: regular, color: grey });
    metaY -= 12;
    target.drawText(report.entity.email, { x: metaX, y: metaY, size: 9, font: regular, color: grey });
    metaY -= 12;
    target.drawText(report.entity.phone, { x: metaX, y: metaY, size: 9, font: regular, color: grey });

    const ruleY = Math.min(logoBottom, metaY) - 12;
    target.drawLine({
      start: { x: MARGIN, y: ruleY },
      end: { x: PAGE_WIDTH - MARGIN, y: ruleY },
      thickness: 1.5,
      color: accent,
    });
    return ruleY - 22;
  };

  const paintFooter = (target: PDFPage, pageNumber: number, pageCount: number) => {
    target.drawLine({
      start: { x: MARGIN, y: 32 },
      end: { x: PAGE_WIDTH - MARGIN, y: 32 },
      thickness: 0.6,
      color: greyLine,
    });
    target.drawText("Non-invasive inspection report", { x: MARGIN, y: 20, size: 8, font: regular, color: grey });
    const label = `Page ${pageNumber} of ${pageCount}`;
    target.drawText(label, {
      x: PAGE_WIDTH - MARGIN - regular.widthOfTextAtSize(label, 8),
      y: 20,
      size: 8,
      font: regular,
      color: grey,
    });
  };

  const newPage = () => {
    page = doc.addPage([PAGE_WIDTH, PAGE_HEIGHT]);
    y = paintHeader(page, true);
  };

  const ensure = (height: number) => {
    if (y - height < FOOTER_TOP) newPage();
  };

  const drawLines = (value: string, size: number, font: PDFFont, color: RGB, gap = 4, indent = 0) => {
    for (const row of wrap(value, font, size, CONTENT_WIDTH - indent)) {
      ensure(size + 4);
      page.drawText(row || " ", { x: MARGIN + indent, y, size, font, color });
      y -= size + 3;
    }
    y -= gap;
  };

  const heading = (value: string) => {
    ensure(26);
    y -= 6;
    page.drawText(value, { x: MARGIN, y, size: 12, font: semibold, color: accent });
    y -= 8;
    page.drawLine({
      start: { x: MARGIN, y },
      end: { x: PAGE_WIDTH - MARGIN, y },
      thickness: 0.6,
      color: greyLine,
    });
    y -= 14;
  };

  const pair = (label: string, value: string) => {
    ensure(28);
    page.drawText(label, { x: MARGIN, y, size: 8, font: regular, color: grey });
    y -= 12;
    drawLines(value || "—", 11, semibold, black, 6);
  };

  y = paintHeader(page, false);
  page.drawText(report.title, { x: MARGIN, y, size: 16, font: semibold, color: black });
  y -= 22;

  page.drawRectangle({
    x: MARGIN,
    y: y - 78,
    width: CONTENT_WIDTH,
    height: 86,
    color: greyFill,
  });
  const boxTop = y - 8;
  page.drawText("Report No", { x: MARGIN + 10, y: boxTop, size: 8, font: regular, color: grey });
  page.drawText(report.reportNumber, { x: MARGIN + 10, y: boxTop - 13, size: 11, font: semibold, color: black });
  page.drawText("Inspection date", { x: MARGIN + 250, y: boxTop, size: 8, font: regular, color: grey });
  page.drawText(melbourneInspectionDateLabel(report.inspectionDate), {
    x: MARGIN + 250,
    y: boxTop - 13,
    size: 11,
    font: semibold,
    color: black,
  });
  page.drawText("Job", { x: MARGIN + 10, y: boxTop - 34, size: 8, font: regular, color: grey });
  page.drawText(report.jobId || "—", { x: MARGIN + 10, y: boxTop - 47, size: 11, font: semibold, color: black });
  page.drawText("Agency", { x: MARGIN + 250, y: boxTop - 34, size: 8, font: regular, color: grey });
  page.drawText(report.agencyCompanyName || "—", { x: MARGIN + 250, y: boxTop - 47, size: 11, font: semibold, color: black });
  page.drawText("Trade", { x: MARGIN + 10, y: boxTop - 66, size: 8, font: regular, color: grey });
  page.drawText(report.trade === "handyman" ? "Handyman" : "Plumbing", {
    x: MARGIN + 48,
    y: boxTop - 66,
    size: 10,
    font: regular,
    color: black,
  });
  y -= 98;

  heading("Property summary");
  drawLines(report.propertySummary || "Property summary not recorded.", 11, regular, black, 8);

  if (report.findingsSummary) {
    heading("Findings summary");
    drawLines(formatFindingBlock(report.findingsSummary), 11, regular, black, 8);
  }

  for (const section of report.sections) {
    if (section.moduleId === "specialist_partner_referral") continue;
    heading(section.title);
    for (const field of section.fields) {
      pair(field.label, field.formatted || field.value);
    }
  }

  if (report.specialistReferral.included) {
    heading("Specialist leak detection referral");
    drawLines(formatFindingBlock(report.specialistReferral.wording), 11, regular, black, 4);
    pair("Indicative range", report.specialistReferral.rangeLabel || SPECIALIST_LEAK_RANGE_LABEL);
  }

  if (report.workCompleted) {
    heading("Work completed");
    drawLines(formatFindingBlock(report.workCompleted), 11, regular, black, 8);
  }

  if (report.recommendations) {
    heading("Recommendations");
    drawLines(formatFindingBlock(report.recommendations), 11, regular, black, 8);
  }

  const captionedPhotos = report.photos.filter((photo) => photo.caption || photo.evidenceNote);
  if (captionedPhotos.length > 0) {
    heading("Photo evidence");
    const captions = captionedPhotos.map((photo, index) => {
      const caption = photo.caption || `Photo ${index + 1}`;
      return photo.evidenceNote ? `${caption} — ${photo.evidenceNote}` : caption;
    });
    drawLines(formatFindingBlock(captions.join("\n")), 11, regular, black, 8);
  }

  if (!report.selectedModules.includes("recommendations_compliance")) {
    heading("Inspection limitations");
    drawLines(report.limitations || STANDARD_INSPECTION_LIMITATIONS, 10, regular, grey, 6);
  }

  const pages = doc.getPages();
  pages.forEach((target, index) => paintFooter(target, index + 1, pages.length));

  const bytes = await doc.save();
  if (!isPdfBytes(bytes)) {
    throw new Error("The plumbing report PDF renderer produced invalid bytes.");
  }
  return {
    ok: true,
    bytes,
    filename,
    sha256: sha256PdfBytes(bytes),
    byteSize: bytes.byteLength,
    pageCount: pages.length,
    contentType: "application/pdf",
  };
}
