import type {Query} from "@/lib/jobs/queries";
import {jobNextView,jobStepLinks,jobsToDo,deskStepItems,type JobStepFacts} from "@/lib/jobs-app/next-step";
import {workbenchNextStepLabel} from "@/lib/platform/workbench/job-facade";
import type {JobCoreRecord} from "@/lib/platform/workbench/types";
import {cardsFromRows,type CalendarVisitRow} from "@/lib/jobs-app/calendar-feed";
import type {InvoiceProgress,QuoteProgress} from "@/lib/jobs-app/financial-progress";
import {legacyJobKey,readLegacyVisitSnapshot,type LegacyVisitLoad,type LegacyJobScope} from "./visit-evidence";
import {projectWorkflowShadow,type AccessFacts,type WorkflowShadow} from "./projection";
const finance=(s:string|undefined):InvoiceProgress|undefined=>["none","draft","sent","paid","partial","review"].includes(s??"")?s as InvoiceProgress:undefined;
const quote=(s:string|undefined):QuoteProgress|undefined=>["none","draft","sent","accepted","variation","review"].includes(s??"")?s as QuoteProgress:undefined;
const labels:Record<NonNullable<WorkflowShadow["action"]>["kind"],string>={
 review_evidence:"Review visit and evidence",review_scope:"Review authorised scope",review_booking:"Review booking",review_access:"Review access",
 record_return_visit:"Plan a return visit",review_work_completion:"Review work completion",close_visit:"Record selected visit outcome"
};
export type WorkflowSurfaceSummary={work:WorkflowShadow["work"];finance:WorkflowShadow["finance"];nextLabel:string;visitIds:readonly string[];requiresReview:boolean};
export function workflowSurfaceSummary(shadow:WorkflowShadow):WorkflowSurfaceSummary{
 return {work:shadow.work,finance:shadow.finance,nextLabel:shadow.action?labels[shadow.action.kind]:"No pending operational action",visitIds:shadow.action?.visitIds??[],requiresReview:shadow.holds.length>0||Boolean(shadow.action?.kind.startsWith("review"))};
}
export type WorkflowDiagnostic={
 mode:"isolated_comparison";legacy:{detailLabel:string;todayLabel:string|null;workbenchLabel:string;deskSteps:string[];calendarIds:string[]};
 candidate:{summary:WorkflowSurfaceSummary;calendar:{id:string;state:string;scheduled:string|null}[];holds:string[]};
 differences:string[];writes:false;sends:false;
};
/** Pass the existing canonical job record, detail facts and calendar rows
 * from the same authorised fixture snapshot. No separate live read route, no
 * UI rewrite, no contact or monetary values in diagnostics, no actionable href. */
export function compareWorkflowSurfaces(input:{scope:LegacyJobScope;job:JobCoreRecord;detail:JobStepFacts;calendarRows:readonly CalendarVisitRow[];snapshot:LegacyVisitLoad;access?:AccessFacts;now:Date}):WorkflowDiagnostic{
 const {scope,job,detail}=input;
 const key=legacyJobKey(scope.jobId);
 if(scope.orgId!=="oro"||!key||legacyJobKey(job.jobId)!==key||job.business!==scope.business||
 input.calendarRows.some(row=>legacyJobKey(row.job_id)!==key||row.business!==scope.business)||
 input.snapshot.kind==="available"&&(legacyJobKey(input.snapshot.snapshot.job_id)!==key||input.snapshot.snapshot.business!==scope.business))throw Error("Workflow diagnostic requires a single verified job/company scope.");
 if(detail.status!==undefined&&detail.status!==job.status)throw Error("Cross-surface source revision differs; refresh fixture.");
 const inputFacts:JobStepFacts={...detail,status:job.status,createdAt:job.createdAt,scheduled:job.scheduled,quoteState:quote(job.quoteState),invoiceState:finance(job.invoiceState)};
 const links=jobStepLinks({jobId:job.jobId,business:job.business});
 const old=jobNextView(inputFacts,links);
 const todo=jobsToDo([{...inputFacts,jobId:job.jobId,business:job.business,address:job.address,tenant:job.tenantName}],()=>links,input.now);
 const cards=cardsFromRows(input.calendarRows,false).cards;
 const shadow=projectWorkflowShadow({load:input.snapshot,finance:finance(job.invoiceState),quote:quote(job.quoteState),access:input.access});
 const summary=workflowSurfaceSummary(shadow);
 const candidateCalendar=shadow.visits.filter(v=>v.scheduled&&["schedule_recorded","departed"].includes(v.state)).map(v=>({id:v.id,state:v.state,scheduled:v.scheduled}));
 const legacy={detailLabel:old.action?.label??old.notice??old.stage,todayLabel:todo[0]?.label??null,workbenchLabel:workbenchNextStepLabel(job),deskSteps:deskStepItems(inputFacts,links).map(s=>s.text),calendarIds:cards.map(c=>c.id)};
 const diffs:string[]=[];
 if(summary.nextLabel!==legacy.detailLabel)diffs.push("detail_next_action_differs");
 if(summary.nextLabel!==legacy.workbenchLabel)diffs.push("workbench_next_action_differs");
 if(summary.nextLabel!==legacy.todayLabel)diffs.push("today_visibility_or_action_differs");
 if(candidateCalendar.length!==legacy.calendarIds.length||candidateCalendar.some(v=>!legacy.calendarIds.includes(v.id)))diffs.push("calendar_visit_identity_differs");
 return {mode:"isolated_comparison",legacy,candidate:{summary,calendar:candidateCalendar,holds:[...shadow.holds]},differences:diffs,writes:false,sends:false};
}
/** Diagnostic database entry point is deliberately restricted to the exact
 * disposable PostgreSQL fixture identity. No environment-variable bypass,
 * no production flag, no route or live credential use. */
export async function loadIsolatedWorkflowDiagnostic(query:Query,input:Omit<Parameters<typeof compareWorkflowSurfaces>[0],"snapshot">):Promise<WorkflowDiagnostic>{
 const rows=await query<{valid:boolean}>(`SELECT ((current_database() ~ '^a2_[a-f0-9]{32}$' AND host(inet_server_addr()) IN ('127.0.0.1','::1') AND coalesce(current_setting('neon.branch_id',true),'')='' AND coalesce(current_setting('neon.project_id',true),'')='' AND coalesce(current_setting('neon.endpoint_id',true),'')='') IS TRUE) AS valid`);
 if(rows.length!==1||rows[0]?.valid!==true)throw Error("Workflow diagnostic is isolated-fixture-only.");
 return compareWorkflowSurfaces({...input,snapshot:await readLegacyVisitSnapshot(query,input.scope)});
}
