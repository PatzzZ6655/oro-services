import 'server-only';
import {staffRole} from '@/lib/auth/session';
import {jobsJson,originDenied} from '@/lib/jobs-app/guard';
import {jobsCookieValue,readJobsSession} from '@/lib/jobs-app/session';
import {isBusiness,type Business} from '@/lib/jobs-app/types';
import {sealManualProviderApproval,verifyManualProviderApproval,type ManualProviderApproval} from './manual-provider-approval';

type Lane='calendar'|'archive';
type Selection=Readonly<{lane:Lane;business:Business;selectionId:string}>;
type Preview=Readonly<{approval:ManualProviderApproval;review:unknown;display:Readonly<Record<string,string>>}>;
export type BoundSelection=Readonly<{
 orgId:string;scopeId:string;action?:'execute'|'recover';
 preview:()=>Promise<Preview>;
 /** The server adapter verifies the candidate digest against fresh locked data
  * before its durable claim; only the reviewed provider payload reaches it. */
 execute:(input:Readonly<{review:unknown;token:string;approval:ManualProviderApproval}>)=>Promise<string>;
 deriveCandidate:(review:unknown)=>string;
}>;
type Dependencies=Readonly<{
 enabled:()=>boolean;secret:()=>string|null;
 resolve:(actor:string,selection:Selection)=>Promise<BoundSelection|null>;
 now?:()=>number;
}>;
const shape=(x:unknown):x is Record<string,unknown>=>!!x&&typeof x==='object'&&!Array.isArray(x);
const id=(x:unknown):x is string=>typeof x==='string'&&/^[a-zA-Z0-9_.:@-]{1,160}$/.test(x);
const digest=(x:unknown):x is string=>typeof x==='string'&&/^[a-f0-9]{64}$/.test(x);
const exact=(o:Record<string,unknown>,fields:string[])=>Object.keys(o).length===fields.length&&fields.every(k=>Object.hasOwn(o,k));
const err=(status:number,message:string)=>jobsJson({ok:false,message,sends:false},status);
const sizeLimit=16384;
async function boundedJson(request:Request):Promise<unknown>{
 const type=request.headers.get('content-type')??'';
 if(!/^application\/json(?:;|$)/i.test(type)||Number(request.headers.get('content-length')??0)>sizeLimit||!request.body)throw Error('Invalid request.');
 const reader=request.body.getReader();let size=0;const chunks:Uint8Array[]=[];
 try{for(;;){const r=await reader.read();if(r.done)break;size+=r.value.byteLength;if(size>sizeLimit){await reader.cancel();throw Error('Invalid request.');}chunks.push(r.value);}}
 finally{reader.releaseLock();}
 return JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(Buffer.concat(chunks)));
}
/** Browser submits a selection and a server-issued review, never an account,
 * provider URL, credential, calendar/folder policy, company override or actor.
 * The authenticated owner gate is additionally checked by the scoped adapter. */
export function createManualProviderPost(deps:Dependencies){
 return async(request:Request):Promise<Response>=>{
  if(request.method!=='POST')return err(405,'Use the review panel.');
  const denied=originDenied(request);if(denied)return denied;
  if(!request.headers.get('origin'))return err(403,'Verify request origin.');
  if(!deps.enabled())return err(503,'Manual provider pilot is not enabled.');
  const session=await readJobsSession(jobsCookieValue(request));
  if(!session)return err(401,'Sign in again.');
  if(staffRole(session.email)!=='owner')return err(403,'Owner approval required.');
  const secret=deps.secret();if(!secret||Buffer.byteLength(secret)<32)return err(503,'Manual provider pilot is not configured.');
  let b:unknown;try{b=await boundedJson(request);}catch{return err(400,'Review the selected item again.');}
  if(!shape(b)||!(b.lane==='calendar'||b.lane==='archive')||!isBusiness(b.business)||!id(b.selectionId))return err(400,'Select one exact item.');
  const preview=b.action==='preview',confirm=b.action==='confirm';
  if(!(preview&&exact(b,['action','lane','business','selectionId'])||confirm&&exact(b,['action','lane','business','selectionId','review','token'])&&typeof b.token==='string'&&b.token.length<=2048))return err(400,'Review the exact item first.');
  const selection:Selection={lane:b.lane as Lane,business:b.business,selectionId:b.selectionId};
  try{
   const selected=await deps.resolve(session.email,selection);
   if(!selected||!id(selected.orgId)||!id(selected.scopeId))return err(403,'Selection is not admitted.');
   const expect=(candidateSha256:string):ManualProviderApproval=>({lane:selection.lane,action:selected.action??'execute',actor:session.email,orgId:selected.orgId,legalEntityId:selection.business,scopeId:selected.scopeId,candidateSha256});
   if(preview){
    const p=await selected.preview();
    const expected=expect(selected.deriveCandidate(p.review));
    if(!digest(expected.candidateSha256)||Object.entries(expected).some(([k,v])=>p.approval[k as keyof ManualProviderApproval]!==v))return err(409,'Selection changed; review again.');
    const token=sealManualProviderApproval(expected,secret,deps.now?.()??Date.now());
    return jobsJson({ok:true,review:p.review,display:p.display,token,sends:false});
   }
   const candidateSha256=selected.deriveCandidate(b.review);
   if(!digest(candidateSha256))return err(400,'Invalid review.');
   const expected=expect(candidateSha256),token=b.token as string;
   if(!verifyManualProviderApproval(token,expected,secret,deps.now?.()??Date.now()))return err(409,'Review changed or expired. No action attempted.');
   // The service re-attests scope and reservation before provider mutation.
   const state=await selected.execute({review:b.review,token,approval:expected});
   if(!['confirmed','uncertain','blocked','already_reserved','unknown','held','copied','verified','registered','verified_copy'].includes(state))return err(409,'Result not confirmed; do not retry automatically.');
   const success=['confirmed','registered','verified_copy'].includes(state);
   return jobsJson({ok:success,state,sends:false,message:state==='verified_copy'?'Existing copy verified. No new copy created.':success?'Confirmed. No customer message sent.':'Review the recorded result; do not retry automatically.'});
  }catch{return err(409,'Review could not be verified or completed. Do not retry automatically.');}
 };
}
