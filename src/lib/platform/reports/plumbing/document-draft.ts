import type { Business } from "@/lib/jobs-app/types";
import type { PlumbingReportDraft } from "./types";
import { formatInvoiceNarrative } from "@/lib/jobs-app/invoice-narrative";

export type ReportDraftSource={orgId:string;business:Business;jobId:string;attendanceDate:string;revision:number};
export type ReportDocumentDraft =
 | {kind:"invoice";source:ReportDraftSource;wording:string;priceSuggestions:[];requiresPriceReview:true}
 | {kind:"quote";source:ReportDraftSource;scope:string;priceSuggestions:[];requiresPriceReview:true};

/**
 * Imports wording only, never prices or issues a document. Caller must verify
 * job/brand and load the authoritative exact attendance revision server-side.
 * Dates/revisions are retained as provenance, not a live link that mutates draft.
 */
export function reportToEditableDraft(input:{
 source:ReportDraftSource; report:PlumbingReportDraft; kind:"invoice"|"quote";
 selectedIssueIds?:readonly string[]; includeRecommendations?:boolean;
}):ReportDocumentDraft{
 const {report,source}=input;
 if(!source.orgId.trim()||!source.jobId.trim()||report.orgId!==source.orgId||report.billingEntity!==source.business||report.jobId!==source.jobId||report.inspectionDate!==source.attendanceDate||!Number.isSafeInteger(source.revision)||source.revision<1||report.status==="voided")throw new Error("The selected report identity or revision is invalid.");
 const copy={...source};
 if(input.kind==="invoice"){
   const completed=report.workCompleted.trim();
   if(!completed||/^(?:no (?:repair|work) (?:was )?performed(?: during this attendance)?\.?|not applicable|n\/a)$/i.test(completed))throw new Error("Enter verified performed work or explicitly prepare a separate attendance charge. No repair is inferred.");
   return {kind:"invoice",source:copy,wording:formatInvoiceNarrative({primaryObjective:"Site attendance and work described below.",tasks:[{label:"",text:completed}],recommendation:report.recommendations.trim(),recommendationOn:input.includeRecommendations===true}),priceSuggestions:[],requiresPriceReview:true};
 }
 const ids=input.selectedIssueIds??[];
 if(new Set(ids).size!==ids.length)throw new Error("Choose each observed issue once.");
 const locations=report.locationDetails??[];
 const selected=ids.map(id=>{
   const record=locations.find(r=>r.id===id);
   if(!record||record.result!=="issue_noted"||!record.observation.trim())throw new Error("Choose an outstanding observed issue, not a completed or unverified item.");
   return [record.level,record.area,record.element].filter(Boolean).join(" / ")+": "+record.observation.trim();
 });
 const recommendations=input.includeRecommendations===true?report.recommendations.trim():"";
 const scope=[...selected,recommendations].filter(Boolean).join("\n\n");
 if(!scope)throw new Error("Choose issues or recommendations to quote.");
 return {kind:"quote",source:copy,scope,priceSuggestions:[],requiresPriceReview:true};
}
