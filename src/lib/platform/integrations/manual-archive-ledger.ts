import 'server-only';
import {createHash} from 'node:crypto';
import type {Query} from '@/lib/jobs/queries';
import {runQueryTransaction} from '@/lib/platform/invoices/query-transaction';
import {archiveManifestHash,archiveReservationAllowed,type ArchiveApproval,type ArchiveManifest,type ArchiveLedger} from '@/lib/platform/sweep/archive-contract';
import {archiveLedger} from '@/lib/platform/sweep/archive-ledger';
import {type ManualProviderApproval,verifyManualProviderApproval} from './manual-provider-approval';
const denied=()=>Error('Manual archive review denied.');
export const archiveCandidateDigest=(manifest:ArchiveManifest,sensitiveConfirmed:boolean)=>createHash('sha256').update(JSON.stringify(['manual-archive-v1',archiveManifestHash(manifest),sensitiveConfirmed])).digest('hex');
/** Only call from an authenticated owner route with a trusted approved manifest.
 * The preflight happens BEFORE any provider read, each subsequent reservation or
 * event append reattests the same connection and exact active scope. No provider IO here. */
export async function prepareApprovedArchiveLedger(input:{query:Query;manifest:ArchiveManifest;actor:string;sensitiveConfirmed:boolean;token:string;secret:string;attest:(tx:Query)=>Promise<void>;now?:()=>number}):Promise<{approval:ArchiveApproval;ledger:ArchiveLedger}>{
 const m=Object.freeze({...input.manifest}),hash=archiveManifestHash(m),candidateSha256=archiveCandidateDigest(m,input.sensitiveConfirmed);
 const approval:ArchiveApproval=Object.freeze({ref:createHash('sha256').update(input.token).digest('hex'),manifestHash:hash,approvedBy:input.actor,sensitiveConfirmed:input.sensitiveConfirmed});
 const expected:ManualProviderApproval={lane:'archive',action:'execute',actor:input.actor,orgId:m.orgId,legalEntityId:m.legalEntityId,scopeId:m.scopeId,candidateSha256};
 const valid=()=>verifyManualProviderApproval(input.token,expected,input.secret,input.now?.()??Date.now())&&archiveReservationAllowed(m,approval);
 const scope=async(tx:Query)=>{
  await input.attest(tx);
  const rows=await tx<{admitted:boolean}>(`SELECT EXISTS(SELECT 1 FROM platform.archive_scope_acl WHERE role_name=current_user AND org_id=$1 AND legal_entity_id=$2 AND scope_id=$3) AS admitted`,[m.orgId,m.legalEntityId,m.scopeId]);
  if(rows.length!==1||rows[0]?.admitted!==true)throw denied();
 };
 if(!valid())throw denied();
 await runQueryTransaction(input.query,async tx=>{await scope(tx);if(!valid())throw denied();});
 let committed=false;
 const ledger:ArchiveLedger={
  reserve:async(proposed,a)=>{
   if(committed||archiveManifestHash(proposed)!==hash||a.manifestHash!==hash||a.ref!==approval.ref||a.approvedBy!==approval.approvedBy||a.sensitiveConfirmed!==approval.sensitiveConfirmed)return false;
   const result=await runQueryTransaction(input.query,async tx=>{await scope(tx);if(!valid())throw denied();return archiveLedger(tx).reserve(m,approval);});
   committed=result;return result;
  },
  append:async(manifestHash,event)=>{
   // Once a reservation committed, preserve evidence even if the short approval
   // expires during the single provider attempt. No second fresh copy is permitted.
   if(!committed||manifestHash!==hash)throw denied();
   await runQueryTransaction(input.query,async tx=>{await scope(tx);await archiveLedger(tx).append(hash,event);});
  },
 };
 return {approval,ledger};
}
