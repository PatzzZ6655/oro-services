import 'server-only';
import type {Query} from '@/lib/jobs/queries';
import {runQueryTransaction} from '@/lib/platform/invoices/query-transaction';
import {createManagedDrivePilot,type ManagedDrivePolicy} from '@/lib/platform/sweep/drive-pilot';
import {createManagedDriveHttp} from '@/lib/platform/sweep/drive-pilot-http';
import {archiveOnce,archiveManifestHash,inspectHeldArchive,type ArchiveManifest} from '@/lib/platform/sweep/archive-contract';
import {archiveCandidateDigest,prepareApprovedArchiveLedger} from './manual-archive-ledger';
import {verifyManualProviderApproval,type ManualProviderApproval} from './manual-provider-approval';

/** Internal-only service. The future operator endpoint must derive this selection
 * from authenticated owner state and private app-created Drive folder records.
 * No client-provided account, root, folder, role, callback or credential. */
export type ManagedArchiveContext=Readonly<{
 query:Query;attest:(tx:Query)=>Promise<void>;actor:string;policy:ManagedDrivePolicy;
 accessToken:string;fetchImpl:typeof fetch;approvalSecret:string;now?:()=>number;
}>;
const deny=()=>Error('Manual archive operation denied.');
async function admit(c:ManagedArchiveContext){
 await runQueryTransaction(c.query,async tx=>{
  await c.attest(tx);
  const p=c.policy;
  const rows=await tx<{admitted:boolean}>(`SELECT EXISTS(SELECT 1 FROM platform.archive_scope_acl WHERE role_name=current_user AND org_id=$1 AND legal_entity_id=$2 AND scope_id=$3) AS admitted`,[p.orgId,p.legalEntityId,p.scopeId]);
  if(rows.length!==1||rows[0]?.admitted!==true)throw deny();
 });
}
function bind(c:ManagedArchiveContext,m:ArchiveManifest){
 const p=c.policy;
 if(m.orgId!==p.orgId||m.legalEntityId!==p.legalEntityId||m.scopeId!==p.scopeId||m.sourceAccountId!==p.accountId||m.targetAccountId!==p.accountId||m.sourceObjectId!==p.sourceObjectId||m.targetRootId!==p.managedRootId||m.targetFolderId!==p.targetFolderId||m.sensitive!==false)throw deny();
}
function expectation(c:ManagedArchiveContext,m:ArchiveManifest,action:ManualProviderApproval['action']):ManualProviderApproval{
 return {lane:'archive',actor:c.actor,action,orgId:m.orgId,legalEntityId:m.legalEntityId,scopeId:m.scopeId,candidateSha256:archiveCandidateDigest(m,false)};
}
export async function previewManagedArchive(c:ManagedArchiveContext,filename:string){
 await admit(c);
 const transport=createManagedDriveHttp({...c,mode:'preview'});
 const provider=createManagedDrivePilot(transport,c.policy);
 const manifest=await provider.previewManifest(filename);bind(c,manifest);
 return {manifest,approval:expectation(c,manifest,'execute')};
}
export async function executeManagedArchive(c:ManagedArchiveContext,manifest:ArchiveManifest,token:string){
 const m=Object.freeze({...manifest});bind(c,m);
 const {approval,ledger}=await prepareApprovedArchiveLedger({query:c.query,manifest:m,actor:c.actor,sensitiveConfirmed:false,token,secret:c.approvalSecret,attest:c.attest,now:c.now});
 const provider=createManagedDrivePilot(createManagedDriveHttp({...c,mode:'execute',approvedManifest:m}),c.policy);
 return archiveOnce({manifest:m,approval,ledger,provider,verifiedTarget:m});
}
/** Recovery checks a durable reservation and the exact separate approval before
 * any provider read. Never registers, copies or advances the evidence state. */
export async function recoverManagedArchive(c:ManagedArchiveContext,manifest:ArchiveManifest,token:string){
 const m=Object.freeze({...manifest});bind(c,m);
 if(!verifyManualProviderApproval(token,expectation(c,m,'recover'),c.approvalSecret,c.now?.()??Date.now()))throw deny();
 await admit(c);
 const hash=archiveManifestHash(m);
 const rows=await runQueryTransaction(c.query,async tx=>{
  await c.attest(tx);
  return tx<{manifest_hash:string}>(`SELECT manifest_hash FROM platform.archive_intents WHERE manifest_hash=$1 AND org_id=$2 AND legal_entity_id=$3 AND scope_id=$4`,[hash,m.orgId,m.legalEntityId,m.scopeId]);
 });
 if(rows.length!==1||rows[0]?.manifest_hash!==hash)throw deny();
 const provider=createManagedDrivePilot(createManagedDriveHttp({...c,mode:'recover',approvedManifest:m}),c.policy);
 return inspectHeldArchive({manifest:m,reservationHash:hash,verifiedTarget:m,provider});
}
