import 'server-only';
import {randomBytes} from 'node:crypto';
import {type BoundSelection} from './manual-provider-entry';
import {calendarManualCandidateDigest,previewManualCalendar} from './manual-calendar-preview';
import {archiveCandidateDigest} from './manual-archive-ledger';
import {executeManagedArchive,previewManagedArchive,recoverManagedArchive,type ManagedArchiveContext} from './manual-archive-service';
import {dispatchManagedCalendar,recoverManagedCalendar,type ManagedCalendarTransport} from '@/lib/platform/workflow/calendar-pilot-http';
import {type CalendarAdmission,type CalendarDispatchPlan} from '@/lib/platform/workflow/calendar-dispatch-plan';
import {readCalendarDispatchReservation} from '@/lib/platform/workflow/calendar-dispatch-reservation';
import {projectCalendarSlot} from '@/lib/platform/workflow/calendar-slot-projection';
import {archiveManifestHash,type ArchiveManifest} from '@/lib/platform/sweep/archive-contract';
import {type WorkflowTransactionStore} from '@/lib/platform/workflow/authority';
import type {CaseIdentity} from '@/lib/platform/workflow/work-scope';

const denied=()=>Error('Provider selection changed or was not admitted.');
const raw=(x:unknown):x is Record<string,unknown>=>!!x&&typeof x==='object'&&!Array.isArray(x);
/** Caller supplies the exact selected scope and intent after authenticated
 * actor resolution, then reattests actor/scope within the locked store. */
export function calendarBoundSelection(c:Readonly<{
 actor:string;scope:CaseIdentity;store:WorkflowTransactionStore;visitId:string;intentId:string;
 authorityRevision:number;visitRevision:number;resolveAdmission:()=>Promise<CalendarAdmission>;
 getTransport:()=>Promise<ManagedCalendarTransport>;approvalSecret:string;now?:()=>number;recoveryClaimRef?:string;
}>):BoundSelection{
 const scope=Object.freeze({...c.scope});
 const action=c.recoveryClaimRef?'recover' as const:'execute' as const;
 const preview=async()=>{
  if(!c.recoveryClaimRef)return previewManualCalendar(c.store,scope,c.visitId,c.intentId,c.authorityRevision,c.visitRevision,c.resolveAdmission);
  const r=await readCalendarDispatchReservation(c.store,scope,c.visitId,c.intentId,c.recoveryClaimRef,c.authorityRevision);
  return {...r,candidateSha256:calendarManualCandidateDigest(r.plan,c.authorityRevision)};
 };
 const deriveCandidate=(review:unknown)=>{
  if(!raw(review)||!raw(review.plan)||Object.keys(review).length!==1)throw denied();
  const p=review.plan as unknown as CalendarDispatchPlan;
  if(p.orgId!==scope.orgId||p.legalEntityId!==scope.legalEntityId||p.jobId!==scope.jobId||p.visitId!==c.visitId||p.intentId!==c.intentId||p.visitRevision!==c.visitRevision||!p.presentation)throw denied();
  return calendarManualCandidateDigest(p,c.authorityRevision);
 };
 return {orgId:scope.orgId,scopeId:scope.jobId,action,deriveCandidate,
  preview:async()=>{
   const p=await preview();
   if(!p.plan.presentation||((p.plan.operation==='insert'||p.plan.operation==='update')&&(!p.plan.slot||projectCalendarSlot(p.plan.slot).kind==='review')))throw denied();
   return {approval:{lane:'calendar',action,actor:c.actor,orgId:scope.orgId,legalEntityId:scope.legalEntityId,scopeId:scope.jobId,candidateSha256:p.candidateSha256},
    review:{plan:p.plan},display:{company:scope.legalEntityId,address:p.plan.presentation.address,visit:c.visitId,date:p.plan.slot?.date??'',time:p.plan.slot?.time??'',operation:action==='recover'?'verify existing event only':p.plan.operation}};
  },
  execute:async(input)=>{
   const p=await preview();
   if(p.candidateSha256!==input.approval.candidateSha256||deriveCandidate(input.review)!==p.candidateSha256)throw denied();
   if(c.recoveryClaimRef){
    const result=await recoverManagedCalendar({store:c.store,scope,visitId:c.visitId,intentId:c.intentId,claimRef:c.recoveryClaimRef,authorityRevision:c.authorityRevision,actor:c.actor,approvedCandidateSha256:p.candidateSha256,token:input.token,approvalSecret:c.approvalSecret,now:c.now},await c.getTransport());
    return result.state;
   }
   const result=await dispatchManagedCalendar({store:c.store,scope,visitId:c.visitId,intentId:c.intentId,claimRef:randomBytes(16).toString('hex'),authorityRevision:c.authorityRevision,visitRevision:c.visitRevision,resolveAdmission:c.resolveAdmission,previewPlan:p.plan,actor:c.actor,approvedCandidateSha256:p.candidateSha256,token:input.token,approvalSecret:c.approvalSecret,now:c.now},await c.getTransport());
   return result.state;
  }};
}
const manifestFields=['orgId','legalEntityId','scopeId','sourceAccountId','sourceObjectId','sourceRevision','sha256','sizeBytes','targetAccountId','targetRootId','targetFolderId','targetObjectId','mimeType','sharingSha256','sourceFilename','filename','sensitive'];
/** The exact private root / folders / source are resolved from server data;
 * getContext obtains the separately scoped credential only after the caller's
 * authenticated selection has been admitted. No client policy fields. */
export function archiveBoundSelection(c:Readonly<{
 actor:string;orgId:string;legalEntityId:'emoro'|'emporo';scopeId:string;sourceObjectId:string;
 filename:string;getContext:()=>Promise<ManagedArchiveContext>;recoveryManifest?:ArchiveManifest;
}>):BoundSelection{
 const check=(review:unknown):ArchiveManifest=>{
  if(!raw(review)||Object.keys(review).length!==manifestFields.length||!manifestFields.every(k=>Object.hasOwn(review,k))||review.orgId!==c.orgId||review.legalEntityId!==c.legalEntityId||review.scopeId!==c.scopeId||review.sourceObjectId!==c.sourceObjectId||review.filename!==c.filename||review.sensitive!==false)throw denied();
  const m=review as unknown as ArchiveManifest;
  if(c.recoveryManifest&&archiveManifestHash(m)!==archiveManifestHash(c.recoveryManifest))throw denied();
  return m;
 };
 const context=async()=>{
  const v=await c.getContext(),p=v.policy;
  if(v.actor!==c.actor||p.orgId!==c.orgId||p.legalEntityId!==c.legalEntityId||p.scopeId!==c.scopeId||p.sourceObjectId!==c.sourceObjectId)throw denied();
  return v;
 };
 return {orgId:c.orgId,scopeId:c.scopeId,action:c.recoveryManifest?'recover':'execute',deriveCandidate:r=>archiveCandidateDigest(check(r),false),
  preview:async()=>{
   if(c.recoveryManifest){
    const m=check(c.recoveryManifest);
    return {approval:{lane:'archive',action:'recover',actor:c.actor,orgId:c.orgId,legalEntityId:c.legalEntityId,scopeId:c.scopeId,candidateSha256:archiveCandidateDigest(m,false)},review:m,display:{company:m.legalEntityId,source:m.sourceFilename,filename:m.filename,bytes:String(m.sizeBytes),sha256:m.sha256,destination:'Verify existing private copy only'}};
   }
   const p=await previewManagedArchive(await context(),c.filename),m=check(p.manifest);
   return {approval:p.approval,review:m,display:{company:m.legalEntityId,source:m.sourceFilename,filename:m.filename,bytes:String(m.sizeBytes),sha256:m.sha256,destination:'Private company archive'}};
  },
  execute:async i=>c.recoveryManifest?recoverManagedArchive(await context(),check(i.review),i.token):executeManagedArchive(await context(),check(i.review),i.token),
 };
}
