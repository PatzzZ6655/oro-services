import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import fontkit from "@pdf-lib/fontkit";
import { PDFDocument, rgb, type PDFFont, type PDFPage, type RGB } from "pdf-lib";
import type { BoundReportPhoto } from "@/lib/jobs-app/photo-drive";
import { bookingTimezoneAbbreviation } from "@/lib/platform/bookings/card/time";
import { melbourneDateTime } from "@/lib/platform/calendar/zone";
import { formatAuDate } from "@/lib/reports/dates";
import { formatFindingBlock } from "@/lib/platform/reports/plumbing/format";
import { locationGroup,locationLabel,locationMeasurements } from "@/lib/platform/reports/plumbing/locations";
import { isChecklistField } from "@/lib/platform/reports/plumbing/checklist";
import { technicalReportNotes } from "@/lib/platform/reports/plumbing/report-notes";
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
const darkInk = rgb(13 / 255, 41 / 255, 73 / 255);
const statusLabel = {
  observed: "Recorded / observed",
  satisfactory: "Satisfactory", issue_noted: "Issue noted", rectified: "Rectified",
  not_tested: "Not tested", not_accessed: "Not accessed", not_applicable: "Not applicable",
} as const;
const priorityLabel={routine:"Routine",urgent:"Urgent",critical:"Critical"} as const;
const outcomeLabel = {
  rectified: "Rectified at attendance", further_action: "Further action required",
  inconclusive: "Investigation inconclusive", not_assessed: "Outcome not recorded",
} as const;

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

export function plumbingReportPdfFilename(reportNumber: string, trade: "plumbing"|"handyman" = "plumbing"): string {
  return sanitizePdfFilename(reportNumber, trade==="handyman"?"Maintenance_Report":"Plumbing_Report");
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
  evidence: readonly BoundReportPhoto[] = [],
): Promise<PlumbingReportPdfResult> {
  const preview = "report" in draftOrPreview && "locked" in draftOrPreview
    ? draftOrPreview
    : buildDualPdfReadyPayload(draftOrPreview);
  if (preview.report.reportMode === "none" || preview.locked.reportMode === "none") {
    return refuseFormalPdf();
  }
  return renderFormalPlumbingReportPdf(preview.report,evidence);
}

export async function renderFormalPlumbingReportPdf(report: PlumbingReportPrintable, evidence: readonly BoundReportPhoto[] = []): Promise<PlumbingReportPdfResult> {
  if (report.reportMode === "none") return refuseFormalPdf();

  const selected=report.photos.flatMap(photo=>photo.fileId?[photo.fileId]:[]);
  if(selected.length!==evidence.length||new Set(selected).size!==selected.length||selected.some((id,index)=>evidence[index]?.fileId!==id)) throw new Error("Verified job photo evidence is required.");
  const doc = await PDFDocument.create();
  doc.registerFontkit(fontkit);
  const regular = await doc.embedFont(readAsset("regular"), { subset: true });
  const semibold = await doc.embedFont(readAsset("semibold"), { subset: true });
  const logo = await doc.embedPng(readAsset(report.entity.business === "emoro" ? "emoro" : "emporo"));
  const accent = report.entity.business === "emoro" ? emoroOchre : emporoBlue;
  const filename = plumbingReportPdfFilename(report.reportNumber,report.trade);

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

  const metadataRow=(left:{label:string;value:string},right:{label:string;value:string})=>{
    const col=(CONTENT_WIDTH-18)/2, leftLines=wrap(left.value||"Not recorded",regular,10.5,col-12),rightLines=wrap(right.value||"Not recorded",regular,10.5,col-12);
    const height=Math.max(leftLines.length,rightLines.length)*14+34;ensure(height);
    page.drawRectangle({x:MARGIN,y:y-height+7,width:CONTENT_WIDTH,height,color:greyFill});
    for(const [index,item] of [left,right].entries()){
      const x=MARGIN+10+index*(col+18);
      page.drawText(item.label.toUpperCase(),{x,y:y-5,size:8,font:semibold,color:grey});
      for(const [i,row] of (index?rightLines:leftLines).entries())page.drawText(row,{x,y:y-20-i*14,size:10.5,font:regular,color:black});
    }
    y-=height+6;
  };
  const tableHeader=(left:string,right:string)=>{
    ensure(39);page.drawRectangle({x:MARGIN,y:y-23,width:CONTENT_WIDTH,height:30,color:darkInk});
    page.drawText(left,{x:MARGIN+9,y:y-10,size:9,font:semibold,color:rgb(1,1,1)});
    page.drawText(right,{x:MARGIN+204,y:y-10,size:9,font:semibold,color:rgb(1,1,1)});
    y-=32;
  };
  const tableRow=(label:string,value:string,alternate:boolean,status?:keyof typeof statusLabel)=>{
    const labelLines=wrap(label,semibold,10.3,183),lines=wrap(value,regular,10.3,CONTENT_WIDTH-214);
    const n=Math.max(labelLines.length,lines.length);
    let lineIndex=0;
    while(lineIndex<n){
      ensure(47);
      const count=Math.min(n-lineIndex,Math.max(1,Math.floor((y-FOOTER_TOP-25)/15)));
      const height=count*15+22;
      if(alternate)page.drawRectangle({x:MARGIN,y:y-height+7,width:CONTENT_WIDTH,height,color:greyFill});
      if(status)page.drawRectangle({x:MARGIN,y:y-height+7,width:2,height,color:status==="rectified"||status==="satisfactory"?rgb(.13,.42,.30):status==="issue_noted"?rgb(.64,.36,.10):greyLine});
      for(let i=0;i<count;i++){
        const pos=y-i*15-5;
        if(labelLines[lineIndex+i])page.drawText(labelLines[lineIndex+i],{x:MARGIN+9,y:pos,size:10.3,font:semibold,color:black});
        if(lines[lineIndex+i])page.drawText(lines[lineIndex+i],{x:MARGIN+204,y:pos,size:10.3,font:regular,color:black});
      }
      line({start:{x:MARGIN,y:y-height+7},end:{x:PAGE_WIDTH-MARGIN,y:y-height+7},thickness:.5,color:greyLine});
      y-=height;lineIndex+=count;
      if(lineIndex<n)newPage();
    }
  };
  // Draw table rule through the actual PDFPage API; no mutable layout state in data model.
  function line(options:Parameters<PDFPage["drawLine"]>[0]){page.drawLine(options)}
  y = paintHeader(page, false);
  if (report.reportLayout === "detailed") {
    const cover = await doc.embedJpg(new Uint8Array(readFileSync(join(process.cwd(),"assets/reports","melbourne-cover.jpg"))));
    const bandTop = PAGE_HEIGHT - 115, photoHeight = 300, bandBottom = bandTop-photoHeight;
    page.drawImage(cover,{x:0,y:bandBottom,width:PAGE_WIDTH,height:photoHeight});
    page.drawSvgPath(`M 0 0 L 48 0 L 202 300 L 154 300 Z`,{x:0,y:bandTop,color:accent});
    page.drawRectangle({x:0,y:bandBottom-180,width:PAGE_WIDTH,height:180,color:darkInk});
    page.drawText("TECHNICAL REPORT",{x:MARGIN,y:bandBottom-31,size:10,font:semibold,color:rgb(.86,.91,.98)});
    let titleY=bandBottom-71;
    for(const line of wrap(report.title.replace(/^Plumbing /,"Plumbing\n"),semibold,36,CONTENT_WIDTH)){
      page.drawText(line,{x:MARGIN,y:titleY,size:36,font:semibold,color:rgb(1,1,1)});titleY-=48;
    }
    if(report.reportSubtitle)page.drawText(report.reportSubtitle,{x:MARGIN,y:bandBottom-144,size:11,font:regular,color:rgb(.86,.91,.98)});
    page.drawText("Cover photo: Melbourne residential architecture, Troy Mortier / Unsplash. Not the inspected property.",{x:MARGIN,y:bandBottom-164,size:8,font:regular,color:rgb(.84,.89,.95)});
    y=bandBottom-203;
    pair("Property",report.propertySummary.length>150?report.propertySummary.slice(0,147)+"…":report.propertySummary || "Property not recorded");
    pair("Report reference",report.reportNumber);
    pair("Inspection date",melbourneInspectionDateLabel(report.inspectionDate));
    newPage();
  }
  drawLines(report.reportLayout === "detailed" ? "Findings & recommended action" : report.title, 19, semibold, darkInk, 9);
  if(report.reportSubtitle)drawLines(report.reportSubtitle, 11, semibold, grey, 6);
  if(report.reportNumber.endsWith("_DRAFT"))drawLines("DRAFT · for review before issue", 10, semibold, grey, 6);
  metadataRow({label:"Report reference",value:report.reportNumber},{label:"Attendance date",value:melbourneInspectionDateLabel(report.inspectionDate)});
  metadataRow({label:"Property",value:report.propertySummary},{label:"Agency / work order",value:[report.agencyCompanyName,report.jobId].filter(Boolean).join(" / ")});
  const outcome = report.outcome ?? "not_assessed";
  ensure(37);
  page.drawRectangle({x:MARGIN,y:y-24,width:CONTENT_WIDTH,height:32,color:greyFill});
  page.drawText(outcomeLabel[outcome],{x:MARGIN+10,y:y-6,size:11,font:semibold,color:outcome==="further_action" || outcome==="inconclusive" ? rgb(.50,.30,.08) : black});
  y -= 44;

  if (report.findingsSummary) {
    heading("Findings summary");
    drawLines(formatFindingBlock(report.findingsSummary), 11, regular, black, 8);
  }
  const overview = report.sections.flatMap(section=>section.fields.filter(item=>item.result).map(item=>({label:item.label,result:item.result!,priority:item.priority})));
  if(overview.length){
    const order=(item:typeof overview[number])=>item.priority==="critical"?0:item.priority==="urgent"?1:item.result==="issue_noted"?2:item.result==="rectified"?3:4;
    overview.sort((left,right)=>order(left)-order(right));
    heading("Report at a glance");
    tableHeader("Inspection item","Recorded result");
    for(const [i,item] of overview.slice(0,8).entries())tableRow(item.label,statusLabel[item.result]+(item.priority?` · ${priorityLabel[item.priority]}`:""),i%2===0,item.result);
    if(overview.length>8)drawLines("Additional recorded results are listed in the inspection record.",9,regular,grey,6);
  }
  if (report.workCompleted) {
    heading("Work completed");
    drawLines(formatFindingBlock(report.workCompleted), 11, regular, black, 8);
  }
  if (report.recommendations) {
    heading("Recommendations / next action");
    drawLines(formatFindingBlock(report.recommendations), 11, regular, black, 8);
  }
  if (report.reportLayout === "detailed" && y < PAGE_HEIGHT - 230) newPage();
  if (report.sections.some(section => section.moduleId !== "specialist_partner_referral")) {
    drawLines("Inspection record", 17, semibold, darkInk, 8);
  }

  for (const section of report.sections) {
    if (section.moduleId === "specialist_partner_referral") continue;
    heading(section.title);
    tableHeader("Item","Observation / result");
    for(const [index,field] of section.fields.entries()){
      const value=field.result?`${statusLabel[field.result]}${field.priority?` · ${priorityLabel[field.priority]}`:""} · ${field.formatted || field.value}`:isChecklistField(section.moduleId,field.key)?`Not reviewed · ${field.formatted||field.value}`:field.formatted||field.value;
      tableRow(field.label,value,index%2===0,field.result);
    }
    y-=7;
  }

  const details=report.locationDetails??[];
  if(details.length){
    newPage();
    drawLines("Location-specific findings",17,semibold,darkInk,8);
    const groups=new Map<string,typeof details>();
    for(const detail of details){const key=locationGroup(detail);groups.set(key,[...(groups.get(key)??[]),detail]);}
    for(const [group,records] of groups){
      heading(group);
      for(const detail of records){
        const index=details.indexOf(detail)+1;
        ensure(65);
        drawLines(`Record ${index} | ${detail.element||"Element not recorded"}`,12,semibold,black,5);
        pair("Recorded result",detail.result?statusLabel[detail.result]+(detail.priority?` · ${priorityLabel[detail.priority]}`:""):"Not recorded");
        pair("Observation",detail.observation||"Not recorded");
        const dimensions=locationMeasurements(detail);
        if(dimensions.length)pair("Approximate dimensions",dimensions.join("\n"));
        const refs=evidence.flatMap((item,i)=>report.photos.some(slot=>slot.fileId===item.fileId&&slot.locationRecordId===detail.id)?[`Figure ${i+1}`]:[]);
        if(refs.length)pair("Photo evidence",refs.join(", "));
        else pair("Photo evidence",detail.noPhotoReason?`No photo provided: ${detail.noPhotoReason}`:"No verified photo attached");
        y-=8;
      }
    }
  }

  if (report.specialistReferral.included) {
    heading("Specialist leak detection referral");
    drawLines(formatFindingBlock(report.specialistReferral.wording), 11, regular, black, 4);
    pair("Indicative range", report.specialistReferral.rangeLabel || SPECIALIST_LEAK_RANGE_LABEL);
  }

  if(evidence.length){
    // Photo bytes are supplied only by server job-folder verification, never the browser.
    heading("Site photo evidence");
    for(const [index,item] of evidence.entries()){
      const slot=report.photos.find(photo=>photo.fileId===item.fileId)!;
      const photo=await doc.embedJpg(Uint8Array.from(item.bytes));
      if(photo.width>12000||photo.height>12000||photo.width*photo.height>50_000_000)throw new Error("Photo dimensions exceed the report limit.");
      const maxHeight=245,maxWidth=CONTENT_WIDTH;
      const scale=Math.min(maxWidth/photo.width,maxHeight/photo.height);
      const width=photo.width*scale,height=photo.height*scale;
      const caption=`Figure ${index+1} | ${item.side==="before"?"Before":"After"} | ${item.location}`;
      ensure(height+60);drawLines(caption,10,semibold,black,3);
      page.drawImage(photo,{x:MARGIN,y:y-height,width,height});y-=height+12;
      const linked=details.find(record=>record.id===slot.locationRecordId);
      if(linked)drawLines(`Linked record ${details.indexOf(linked)+1}: ${locationLabel(linked)}`,10,semibold,black,4);
      if(slot.caption)drawLines(slot.caption,10,regular,black,4);
      if(slot.evidenceNote)drawLines(slot.evidenceNote,9,regular,grey,5);
      y-=10;
    }
  }
  const captionedPhotos = report.photos.filter((photo) => !photo.fileId&&(photo.caption || photo.evidenceNote));
  if (captionedPhotos.length > 0) {
    heading("Photo notes (images not attached)");
    const captions = captionedPhotos.map((photo, index) => {
      const caption = photo.caption || `Photo ${index + 1}`;
      return photo.evidenceNote ? `${caption} — ${photo.evidenceNote}` : caption;
    });
    drawLines(formatFindingBlock(captions.join("\n")), 11, regular, black, 8);
  }

  newPage();
  heading("Report Terms, Scope & Limitations");
  if (!report.selectedModules.includes("recommendations_compliance")) drawLines(report.limitations || STANDARD_INSPECTION_LIMITATIONS, 9.2, regular, grey, 6);
  for(const note of technicalReportNotes){
    const rows=wrap(note.body,regular,9,CONTENT_WIDTH-18);
    ensure(Math.min(rows.length*12+44,PAGE_HEIGHT-90));
    page.drawRectangle({x:MARGIN,y:y-14,width:CONTENT_WIDTH,height:20,color:accent});
    page.drawText(note.heading,{x:MARGIN+9,y:y-6,size:9,font:semibold,color:report.entity.business==="emoro"?black:rgb(1,1,1)});
    y-=29;
    drawLines(note.body,9,regular,grey,14,9);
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
