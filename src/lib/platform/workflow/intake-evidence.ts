import {parseBricksAgent,type BricksKind} from "@/lib/platform/billing/bricks";
import type {CaseIdentity} from "./work-scope";
export type ProviderScope={orgId:string;legalEntityId:string;agencyId:string;assignmentId:string;provider:"bricks-agent"};
export type ProviderJobLink=ProviderScope&{providerJobNumber:string;jobId:string};
export type VerifiedIncomingSource=ProviderScope&{assignment:"verified"|"unverified"|"not_ours";sourceVerified:boolean;messageId:string};
type Decision={kind:"link_evidence"|"review_new_work"|"review_identity"|"not_ours";jobId?:string;providerJobNumber?:string;reference?:string;eventKind?:BricksKind;messageId:string;reason:string;createsJob:false;changesFinance:false;sends:false};
const validScope=(s:ProviderScope)=>[s.orgId,s.legalEntityId,s.agencyId,s.assignmentId].every(x=>typeof x==="string"&&x.trim()===x&&x.length>0)&&s.provider==="bricks-agent";
const sameAgency=(a:ProviderScope,b:ProviderScope)=>a.orgId===b.orgId&&a.legalEntityId===b.legalEntityId&&a.agencyId===b.agencyId&&a.assignmentId===b.assignmentId&&a.provider===b.provider;
/** Intake identity only; caller must verify assignment/agency independently.
 * Parser patterns and sender string are evidence, never authentication.
 * Reference number is a document/message reference, not the provider job key.
 * No booking, warranty, recurrence, accepted scope or financial state inference. */
export function reviewProviderEvidence(source:VerifiedIncomingSource,message:Parameters<typeof parseBricksAgent>[0],links:readonly ProviderJobLink[]):Decision{
 const base={messageId:source.messageId,createsJob:false as const,changesFinance:false as const,sends:false as const};
 if(source.assignment==="not_ours")return {...base,kind:"not_ours",reason:"Unassigned / different contractor. Do not create a job."};
 if(!source.sourceVerified||source.assignment!=="verified"||!validScope(source)||!source.messageId.trim())return {...base,kind:"review_identity",reason:"Verify provider, agency and contractor assignment."};
 const parsed=parseBricksAgent(message);
 if(!parsed||!/^\d{5,20}$/.test(parsed.jobNumber))return {...base,kind:"review_identity",reason:"Verified provider job number missing; address or reference alone is insufficient."};
 const e={...base,providerJobNumber:parsed.jobNumber,reference:parsed.reference||undefined,eventKind:parsed.kind};
 const hits=links.filter(l=>l.provider==="bricks-agent"&&l.orgId===source.orgId&&l.providerJobNumber===parsed.jobNumber);
 if(hits.some(l=>!sameAgency(l,source))||hits.length>1||hits.some(l=>!l.jobId.trim()))return {...e,kind:"review_identity",reason:"Provider job identity conflicts with an existing company or assignment."};
 if(hits.length===1)return {...e,kind:"link_evidence",jobId:hits[0]!.jobId,reason:"Exact scoped provider job number; preserve reference as separate evidence."};
 return {...e,kind:"review_new_work",reason:"New verified provider job number; review independently, even if the address matches another job."};
}
export function providerLinkMatchesCase(link:ProviderJobLink,scope:CaseIdentity):boolean{
 return link.orgId===scope.orgId&&link.legalEntityId===scope.legalEntityId&&link.jobId===scope.jobId;
}
