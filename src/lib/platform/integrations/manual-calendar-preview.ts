import 'server-only';
import {createHash} from 'node:crypto';
import {calendarDispatchDigest,planCalendarDispatch,type CalendarAdmission,type CalendarDispatchPlan} from '@/lib/platform/workflow/calendar-dispatch-plan';
import {requireOperationalWriter,type WorkflowTransactionStore} from '@/lib/platform/workflow/authority';
import {checkedCase,type CaseIdentity} from '@/lib/platform/workflow/work-scope';
import {type ManualProviderApproval,verifyManualProviderApproval} from './manual-provider-approval';
const refused=()=>Error('Manual calendar review denied.');
export const calendarManualCandidateDigest=(plan:CalendarDispatchPlan,authorityRevision:number)=>createHash('sha256').update(JSON.stringify(['manual-calendar-v1',authorityRevision,calendarDispatchDigest(plan)])).digest('hex');
/** Preview the exact date/visit/provider identity under the same canonical lock as reserve.
 * No claim, provider access or user-supplied calendar admission. */
export async function previewManualCalendar(store:WorkflowTransactionStore,scope:CaseIdentity,visitId:string,intentId:string,authorityRevision:number,visitRevision:number,resolveAdmission:()=>Promise<CalendarAdmission>){
 return store.withLockedCase(scope,async tx=>{
  requireOperationalWriter(scope,tx.authority,'central',authorityRevision);checkedCase(tx.facts,scope);
  const visit=tx.facts.visits.find(v=>v.id===visitId);
  if(!visit||visit.revision!==visitRevision||!tx.readCalendarDispatchRecords||!tx.verifyNewCalendarVisit||!await tx.verifyNewCalendarVisit(visitId))throw refused();
  const plan=planCalendarDispatch(scope,visit,await resolveAdmission(),await tx.readCalendarDispatchRecords(visitId));
  if(plan.intentId!==intentId)throw refused();
  return {plan,planSha256:calendarDispatchDigest(plan),candidateSha256:calendarManualCandidateDigest(plan,authorityRevision)};
 });
}
/** Only used as the validator INSIDE reserveCalendarDispatchInTransaction.
 * It checks the exact freshly rederived plan, not a browser preview object. */
export function calendarApprovalValidator(input:{actor:string;scope:CaseIdentity;authorityRevision:number;approvedCandidateSha256:string;token:string;secret:string;action?:'execute'|'recover';now?:()=>number}){
 return (plan:CalendarDispatchPlan)=>{
  if(plan.orgId!==input.scope.orgId||plan.legalEntityId!==input.scope.legalEntityId||plan.jobId!==input.scope.jobId||calendarManualCandidateDigest(plan,input.authorityRevision)!==input.approvedCandidateSha256)throw refused();
  const expected:ManualProviderApproval={lane:'calendar',action:input.action??'execute',actor:input.actor,orgId:input.scope.orgId,legalEntityId:input.scope.legalEntityId,scopeId:input.scope.jobId,candidateSha256:input.approvedCandidateSha256};
  if(!verifyManualProviderApproval(input.token,expected,input.secret,input.now?.()??Date.now()))throw refused();
 };
}
