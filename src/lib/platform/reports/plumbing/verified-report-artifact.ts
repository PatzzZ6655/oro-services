import { isPlumbingReportModuleId, reportModuleAppliesToTrade, plumbingReportModule } from "@/lib/platform/reports/plumbing/modules";
import { reportLocationProblems } from "@/lib/platform/reports/plumbing/locations";
import { reportChecklist } from "@/lib/platform/reports/plumbing/checklist";
import type { BoundReportPhoto } from "@/lib/jobs-app/photo-drive";
import type { Business } from "@/lib/jobs-app/types";
import { melbourneDate } from "@/lib/platform/invoices/editor/draft";
import { inspectBundleAttachment } from "@/lib/platform/reports/plumbing/bundle";
import { parsePlumbingReportDraft } from "@/lib/platform/reports/plumbing/draft";
import { reportAgencyCompanyName } from "@/lib/platform/reports/plumbing/format";
import { buildDualPdfReadyPayload } from "@/lib/platform/reports/plumbing/payload";
import { renderPlumbingReportPdf } from "@/lib/platform/reports/plumbing/pdf";

export type VerifiedJobReportIdentity={orgId:string;business:Business;jobId:string;address:string;agencyCompanyName:string};
type Failure={ok:false;reason:string;liveSend:false;writesDatabase:false};
type Success={ok:true;reportSnapshotHash:string;report:{bytes:Uint8Array;sha256:string;filename:string};liveSend:false;writesDatabase:false};
const fail=(reason:string):Failure=>({ok:false,reason,liveSend:false,writesDatabase:false});

function compactJobId(value: string): string {
  return value.trim().replace(/-/g, "").toLowerCase();
}
function addressKey(value: string): string {
  return value.normalize("NFKC").trim().replace(/\s+/g, " ").toLowerCase();
}
function exactDate(value: unknown, now: Date): boolean {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(value + "T00:00:00Z");
  return Number.isFinite(date.valueOf()) && date.toISOString().slice(0, 10) === value && value <= melbourneDate(now);
}

function matchesIdentity(invoice: VerifiedJobReportIdentity, raw: Record<string, unknown>): boolean {
  return raw.orgId === invoice.orgId
    && raw.billingEntity === invoice.business
    && typeof raw.jobId === "string" && compactJobId(raw.jobId) === compactJobId(invoice.jobId)
    && typeof raw.propertySummary === "string" && addressKey(raw.propertySummary) === addressKey(invoice.address)
    && typeof raw.agencyCompanyName === "string"
    && addressKey(reportAgencyCompanyName(raw.agencyCompanyName)) === addressKey(reportAgencyCompanyName(invoice.agencyCompanyName));
}

/** One shared, read-only report validator for both invoice attachments and saved field PDF previews.
 * Identity and the report number must come from the server; caller controls issuance/retention. */
export async function prepareVerifiedReportArtifact(
 identity:VerifiedJobReportIdentity,draft:unknown,reportNumber:string,now=new Date(),
 resolvePhotos?:(ids:readonly string[])=>Promise<BoundReportPhoto[]|null>,
):Promise<Failure|Success>{
 const prefix=identity.business==="emoro"?"EMB":identity.business==="emporo"?"EMP":"";
 if(!prefix||!identity.orgId.trim()||!identity.jobId.trim()||!identity.address.trim()||!identity.agencyCompanyName.trim()||!new RegExp(`^${prefix}_RPT_(?:DRAFT(?:_R[1-9][0-9]*)?|[0-9]{4,}(?:_(?:D|S1|S2|F))?)$`).test(reportNumber))return fail("report_identity_mismatch");
    const raw = draft && typeof draft === "object" ? draft as Record<string, unknown> : {};
    if (!matchesIdentity(identity, raw)) return fail("report_identity_mismatch");
    if (!exactDate(raw.inspectionDate, now)) return fail("report_inspection_date_required");
    if (raw.trade !== "plumbing" && raw.trade !== "handyman") return fail("report_trade_required");
    const trade=raw.trade;
    if(!Array.isArray(raw.selectedModules)||raw.selectedModules.some(id=>!isPlumbingReportModuleId(id)||!reportModuleAppliesToTrade(id,trade)))return fail("report_scope_mismatch");
    const normalized = parsePlumbingReportDraft(raw, now);
    if (normalized.outcome==="rectified" && (normalized.selectedModules.some(id=>Object.values(normalized.checkResults?.[id]??{}).includes("issue_noted"))||normalized.locationDetails?.some(detail=>detail.result==="issue_noted")))return fail("report_outcome_conflict");
    const rawPhotos=Array.isArray(raw.photos)?raw.photos:[];
    if(rawPhotos.some(photo=>photo&&typeof photo==="object"&&Object.hasOwn(photo,"fileId")&&!(typeof photo.fileId==="string"&&/^[A-Za-z0-9_-]{8,80}$/.test(photo.fileId))))return fail("report_photo_invalid");
    const photoIds=normalized.photos.flatMap(photo=>photo.fileId?[photo.fileId]:[]);
    if(rawPhotos.filter(photo=>photo&&typeof photo==="object"&&photo.fileId).length!==photoIds.length||photoIds.length>8||new Set(photoIds).size!==photoIds.length)return fail("report_photo_invalid");
    let evidence:BoundReportPhoto[]=[];
    if(photoIds.length){
      if(!resolvePhotos)return fail("report_photo_unverified");
      try{const result=await resolvePhotos(photoIds);if(!result||result.length!==photoIds.length)return fail("report_photo_unverified");evidence=result}catch{return fail("report_photo_unverified")}
    }
    if (normalized.reportMode !== "formal") return fail("formal_report_not_requested");
    if (!normalized.findingsSummary.trim() || !normalized.workCompleted.trim()) return fail("report_narrative_required");

    // Existing preview templates contain example observations. The actual companion
    // must never silently convert boilerplate into a record of work performed.
    const givenSections = raw.sections && typeof raw.sections === "object" ? raw.sections as Record<string, unknown> : {};
    const reviewedSections = { ...normalized.sections };
    for (const moduleId of normalized.selectedModules) {
      const module = plumbingReportModule(moduleId);
      const given = givenSections[moduleId] && typeof givenSections[moduleId] === "object" ? givenSections[moduleId] as Record<string, unknown> : {};
      const section = { ...reviewedSections[moduleId] };
      for (const field of module.fields) {
        // The existing specialist range/referral text is fixed conditional guidance,
        // not a claim that a test or repair was performed.
        if ((moduleId === "specialist_partner_referral" && (field.key === "indicativeRange" || field.key === "referralNotes")) || (moduleId === "recommendations_compliance" && field.key === "limitations")) continue;
        const value = given[field.key];
        const actual = typeof value === "string" ? value.trim() : "";
        if (actual && actual === field.defaultValue.trim() && field.defaultValue.trim()) return fail("report_template_text_unreviewed");
        section[field.key] = actual ? (normalized.sections[moduleId]?.[field.key] ?? "Not recorded") : "Not recorded";
      }
      reviewedSections[moduleId] = section;
    }
    if (!reportChecklist(normalized).ready) return fail("report_checklist_incomplete");
    if(reportLocationProblems(normalized,raw.locationDetails,raw.photos).length)return fail("report_location_incomplete");
    const bound = { ...normalized, sections: reviewedSections, orgId: identity.orgId, billingEntity: identity.business, jobId: identity.jobId, propertySummary: identity.address, agencyCompanyName: reportAgencyCompanyName(identity.agencyCompanyName), reportNumber };
    const payload = buildDualPdfReadyPayload(bound);
    const reportSnapshotHash = payload.snapshotHash;
    let rendered: Awaited<ReturnType<typeof renderPlumbingReportPdf>>;
    try { rendered = await renderPlumbingReportPdf(payload,evidence); } catch { return fail("report_pdf_render_failed"); }
    if (!rendered.ok) return fail(rendered.error);
    const reportProblem = inspectBundleAttachment(rendered.bytes, rendered.filename);
    if (reportProblem) return fail(reportProblem.error);
    return {ok:true,reportSnapshotHash,report:rendered,liveSend:false,writesDatabase:false};
}
