import 'server-only';
import {createManualProviderPost} from './manual-provider-entry';
import {archiveBoundSelection,calendarBoundSelection} from './manual-provider-adapters';
import {providerDatabaseUrl,attestProviderRuntime,type ProviderLane} from './provider-admission';
import {createNeonQuery} from '@/lib/platform/neon-query';
import {runQueryTransaction} from '@/lib/platform/invoices/query-transaction';
import {resolveWorkflowActor,attestWorkflowActor} from '@/lib/platform/workflow/runtime-principal';
import {createRelationalWorkflowStore} from '@/lib/platform/workflow/relational-store';
import {openA12Query} from '@/lib/platform/workbench/a12/runtime';
import {archiveManifestHash,type ArchiveManifest} from '@/lib/platform/sweep/archive-contract';
import type {ManagedDrivePolicy} from '@/lib/platform/sweep/drive-pilot';
import type {ManagedCalendarPolicy} from '@/lib/platform/workflow/calendar-pilot-http';
import {validCalendarPresentation} from '@/lib/platform/workflow/calendar-dispatch-plan';
import {isBusiness,type Business} from '@/lib/jobs-app/types';

type Env=Readonly<Record<string,string|undefined>>;
const denied=()=>Error('Manual provider runtime not admitted.');
const key=(x:unknown):x is string=>typeof x==='string'&&/^[A-Za-z0-9_.:@-]{1,160}$/.test(x);
const driveId=(x:unknown):x is string=>typeof x==='string'&&/^[A-Za-z0-9_-]{1,160}$/.test(x)&&x!=='root'&&x!=='generateIds';
const hash=(x:unknown):x is string=>typeof x==='string'&&/^[a-f0-9]{64}$/.test(x);
const exact=(x:Record<string,unknown>,names:string[])=>Object.keys(x).length===names.length&&names.every(k=>Object.hasOwn(x,k));
const parse=(s:string|undefined)=>{try{if(!s||s.length>8192)return null;const v=JSON.parse(s);return v&&typeof v==='object'&&!Array.isArray(v)?v as Record<string,unknown>:null;}catch{return null;}};
type Common={selectionId:string;legalEntityId:Business;orgId:'oro'};
type CalendarPilot=Common&{jobId:string;visitId:string;intentId:string;policy:ManagedCalendarPolicy};
type ArchivePilot=Common&{filename:string;policy:ManagedDrivePolicy};
/** First pilot is intentionally one exactly configured business selection per lane.
 * No arbitrary provider IDs from browser, legacy credential fallback or bulk sync. */
export function managedCalendarPilot(env:Env):CalendarPilot|null{
 const p=parse(env.ORO_A5_MANUAL_SELECTION);
 if(!p||!exact(p,['selectionId','business','jobId','visitId','intentId','calendarId','ownerEmail','marker'])||
  !key(p.selectionId)||!isBusiness(p.business)||typeof p.jobId!=='string'||!/^[a-f0-9]{32}$/.test(p.jobId)||!key(p.visitId)||!key(p.intentId)||
  typeof p.calendarId!=='string'||!/^[a-z0-9_.-]{1,220}@group\.calendar\.google\.com$/i.test(p.calendarId)||
  typeof p.ownerEmail!=='string'||!/^[a-z0-9_.+-]+@[a-z0-9.-]+$/.test(p.ownerEmail)||p.ownerEmail===p.calendarId||!hash(p.marker))return null;
 return {selectionId:p.selectionId,legalEntityId:p.business,orgId:'oro',jobId:p.jobId,visitId:p.visitId,intentId:p.intentId,
  policy:{orgId:'oro',legalEntityId:p.business,calendarId:p.calendarId,ownerEmail:p.ownerEmail,calendarSummary:p.business==='emoro'?'ORO Emoro Visits':'ORO Emporo Visits',marker:p.marker}};
}
export function managedArchivePilot(env:Env):ArchivePilot|null{
 const p=parse(env.ORO_A13_MANUAL_SELECTION);
 if(!p||!exact(p,['selectionId','business','scopeId','filename','accountId','accountRootId','rootMarker','managedRootId','sourceFolderId','targetFolderId','sourceObjectId'])||
 !key(p.selectionId)||!isBusiness(p.business)||!key(p.scopeId)||typeof p.filename!=='string'||p.filename.length>160||!p.filename||
 !driveId(p.accountId)||!driveId(p.accountRootId)||!hash(p.rootMarker)||!driveId(p.managedRootId)||!driveId(p.sourceFolderId)||!driveId(p.targetFolderId)||!driveId(p.sourceObjectId)||
 new Set([p.accountRootId,p.managedRootId,p.sourceFolderId,p.targetFolderId,p.sourceObjectId]).size!==5)return null;
 return {selectionId:p.selectionId,legalEntityId:p.business,orgId:'oro',filename:p.filename,
  policy:{orgId:'oro',legalEntityId:p.business,scopeId:p.scopeId,accountId:p.accountId,accountRootId:p.accountRootId,rootMarker:p.rootMarker,managedRootId:p.managedRootId,sourceFolderId:p.sourceFolderId,targetFolderId:p.targetFolderId,sourceObjectId:p.sourceObjectId}};
}
const requiredScopes={calendar:['https://www.googleapis.com/auth/calendar.app.created','https://www.googleapis.com/auth/calendar.acls.readonly'],archive:['https://www.googleapis.com/auth/drive.file']} as const;
const credentials=(lane:ProviderLane,env:Env)=>{
 const prefix=lane==='calendar'?'ORO_A5_GOOGLE_':'ORO_A13_GOOGLE_';
 const clientId=env[prefix+'CLIENT_ID'],clientSecret=env[prefix+'CLIENT_SECRET'],refreshToken=env[prefix+'REFRESH_TOKEN'];
 if(!clientId||!clientSecret||!refreshToken||[clientId,clientSecret,refreshToken].some(v=>v!==v.trim()||/[\x00-\x20\x7f]/.test(v)))return null;
 return {clientId,clientSecret,refreshToken};
};
/** Dedicated OAuth client only. Reject missing/extra scopes and redirects;
 * output remains in process memory and never enters a response or log. */
export async function managedProviderToken(lane:ProviderLane,env:Env,fetchImpl:typeof fetch){
 const c=credentials(lane,env);if(!c)throw denied();
 const r=await fetchImpl('https://oauth2.googleapis.com/token',{method:'POST',body:new URLSearchParams({client_id:c.clientId,client_secret:c.clientSecret,refresh_token:c.refreshToken,grant_type:'refresh_token'}),headers:{'content-type':'application/x-www-form-urlencoded'},redirect:'error',cache:'no-store',signal:AbortSignal.timeout(10000)});
 if(!r.ok||r.redirected||!r.body){await r.body?.cancel().catch(()=>undefined);throw denied();}
 const reader=r.body.getReader(),chunks:Uint8Array[]=[];let size=0;
 try{for(;;){const x=await reader.read();if(x.done)break;size+=x.value.length;if(size>16384){await reader.cancel();throw denied();}chunks.push(x.value);}}finally{reader.releaseLock();}
 const v=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(Buffer.concat(chunks)));
 const scopes=typeof v.scope==='string'?v.scope.trim().split(/\s+/).sort():[];
 if(typeof v.access_token!=='string'||!v.access_token||/[\x00-\x20\x7f]/.test(v.access_token)||String(v.token_type).toLowerCase()!=='bearer'||typeof v.expires_in!=='number'||v.expires_in<120||JSON.stringify(scopes)!==JSON.stringify([...requiredScopes[lane]].sort()))throw denied();
 return v.access_token as string;
}
/** Distinct manual pilot feature gate; does not enable Google or write data simply
 * by importing the route. Roles, scope admission and profiles must be prepared separately. */
export function manualProviderRuntime(env:Env=process.env,fetchImpl:typeof fetch=fetch){
 return createManualProviderPost({
  enabled:()=>env.ORO_MANUAL_PROVIDER_ENTRY==='1',
  secret:()=>env.ORO_MANUAL_PROVIDER_APPROVAL_SECRET??null,
  resolve:async(actor,s)=>{
   if(env.ORO_MANUAL_PROVIDER_ENTRY!=='1')return null;
   const url=providerDatabaseUrl(s.lane,env),secret=env.ORO_MANUAL_PROVIDER_APPROVAL_SECRET;
   if(!url||!secret||!credentials(s.lane,env))return null;
   if(s.lane==='calendar'){
    const pilot=managedCalendarPilot(env);
    if(!pilot||pilot.selectionId!==s.selectionId||pilot.legalEntityId!==s.business||pilot.policy.ownerEmail!==actor||env.PLATFORM_A12_RESTRICTED_RUNTIME_REQUIRED!=='1')return null;
    const query=createNeonQuery(url),attest=(tx:typeof query)=>attestProviderRuntime(tx,'calendar');
    const a=await runQueryTransaction(query,async tx=>{await attest(tx);return resolveWorkflowActor(tx,actor,pilot.legalEntityId,pilot.jobId,pilot.orgId);});
    if(!a)return null;
    const store=createRelationalWorkflowStore(query,attest,'oro_a5_dispatcher',(tx,scope)=>attestWorkflowActor(tx,a,scope));
    const revision=await store.withLockedCase(a.scope,async tx=>{
     if(tx.authority.kind!=='verified'||tx.authority.authority.phase!=='active'||!tx.readCalendarDispatchRecords)return null;
     const v=tx.facts.visits.find(x=>x.id===pilot.visitId);if(!v)return null;
     const records=await tx.readCalendarDispatchRecords(v.id),i=records.find(x=>x.intent.intentId===pilot.intentId)?.intent;
     if(!i||!['pending','claimed','uncertain'].includes(i.state)||i.visitRevision!==v.revision||i.state!=='pending'&&!i.claimRef)return null;
     return {authorityRevision:tx.authority.authority.revision,visitRevision:v.revision,...(i.state!=='pending'?{recoveryClaimRef:i.claimRef}:{})};
    });
    if(!revision)return null;
    // Use the independently attested A12 restricted reader, not legacy owner role.
    const resolveAdmission=async()=>{
     const reader=await openA12Query({...env});
     const rows=await reader<{address:string}>(`SELECT address FROM platform.jobs WHERE wf_org=$1 AND business=$2 AND notion_id=$3 AND wf_phase='active'`,[a.scope.orgId,a.scope.legalEntityId,a.scope.jobId]);
     const presentation={address:rows[0]?.address};
     if(rows.length!==1||!validCalendarPresentation(presentation))throw denied();
     return {...a.scope,visitId:pilot.visitId,calendarId:pilot.policy.calendarId,ownership:'new_managed' as const,presentation};
    };
    return calendarBoundSelection({actor:a.actorId,scope:a.scope,store,visitId:pilot.visitId,intentId:pilot.intentId,...revision,resolveAdmission,approvalSecret:secret,getTransport:async()=>({policy:pilot.policy,accessToken:await managedProviderToken('calendar',env,fetchImpl),fetchImpl})});
   }
   const pilot=managedArchivePilot(env);
   if(!pilot||pilot.selectionId!==s.selectionId||pilot.legalEntityId!==s.business)return null;
   const query=createNeonQuery(url),attest=(tx:typeof query)=>attestProviderRuntime(tx,'archive'),p=pilot.policy;
   const admit=async()=>await runQueryTransaction(query,async tx=>{
    await attest(tx);
    const rows=await tx<{admitted:boolean}>(`SELECT EXISTS(SELECT 1 FROM platform.archive_scope_acl WHERE role_name=current_user AND org_id=$1 AND legal_entity_id=$2 AND scope_id=$3) AS admitted`,[p.orgId,p.legalEntityId,p.scopeId]);
    return rows.length===1&&rows[0]?.admitted===true;
   });
   if(!await admit())return null;
   // An existing exact reservation is verification-only. Never generate a
   // fresh ID merely because the previous server response was ambiguous.
   const existing=await runQueryTransaction(query,async tx=>{
    await attest(tx);
    return tx<{manifest_hash:string;manifest:ArchiveManifest}>(`SELECT manifest_hash,jsonb_build_object(
     'orgId',org_id,'legalEntityId',legal_entity_id,'scopeId',scope_id,'sourceAccountId',source_account_id,'sourceObjectId',source_object_id,'sourceRevision',source_revision,
     'sha256',sha256,'sizeBytes',size_bytes,'targetAccountId',target_account_id,'targetRootId',target_root_id,'targetFolderId',target_folder_id,'targetObjectId',target_object_id,
     'mimeType',mime_type,'sharingSha256',sharing_sha256,'sourceFilename',source_filename,'filename',filename,'sensitive',sensitive) manifest
     FROM platform.archive_intents WHERE org_id=$1 AND legal_entity_id=$2 AND scope_id=$3 AND source_object_id=$4 LIMIT 2`,[p.orgId,p.legalEntityId,p.scopeId,p.sourceObjectId]);
   });
   if(existing.length>1||existing.length===1&&archiveManifestHash(existing[0]!.manifest)!==existing[0]!.manifest_hash)return null;
   return archiveBoundSelection({recoveryManifest:existing[0]?.manifest,actor,orgId:p.orgId,legalEntityId:p.legalEntityId,scopeId:p.scopeId,sourceObjectId:p.sourceObjectId,filename:pilot.filename,getContext:async()=>{
    if(!await admit())throw denied();return {query,attest,actor,policy:p,accessToken:await managedProviderToken('archive',env,fetchImpl),fetchImpl,approvalSecret:secret};
   }});
  }
 });
}
