import 'server-only';
import {createHmac,randomBytes,timingSafeEqual} from 'node:crypto';
import type {ProviderLane} from '@/lib/platform/integrations/provider-admission';

/** Server-issued, short-lived approval for one exact reviewed provider operation.
 * Caller MUST resolve actor and scope from authenticated server state, not the request.
 * This is not a login token, scope grant or durable replay ledger. */
export type ManualProviderApproval=Readonly<{
 lane:ProviderLane;action:'execute'|'recover';actor:string;
 orgId:string;legalEntityId:string;scopeId:string;candidateSha256:string;
}>;
const prefix='oro.manual-provider-approval.v1';
const maxAge=5*60*1000;
const id=/^[A-Za-z0-9_.:@-]{1,160}$/;
const digest=/^[a-f0-9]{64}$/;
const actorShape=/^[a-z0-9.!#$%&'+/=?^_`{|}~-]+@[a-z0-9.-]+$/;
const denied=()=>Error('Manual provider approval denied.');
function valid(p:ManualProviderApproval){return !!p&&['calendar','archive'].includes(p.lane)&&['execute','recover'].includes(p.action)&&typeof p.actor==='string'&&p.actor.length<=254&&actorShape.test(p.actor)&&[p.orgId,p.legalEntityId,p.scopeId].every(x=>typeof x==='string'&&id.test(x))&&typeof p.candidateSha256==='string'&&digest.test(p.candidateSha256);}
function key(secret:string){if(typeof secret!=='string'||Buffer.byteLength(secret,'utf8')<32||secret!==secret.trim())throw denied();return secret;}
const tuple=(p:ManualProviderApproval)=>[p.lane,p.action,p.actor,p.orgId,p.legalEntityId,p.scopeId,p.candidateSha256];
function sign(data:string,secret:string){return createHmac('sha256',key(secret)).update(prefix+'.'+data,'utf8').digest();}
function encoded(bytes:Buffer){return bytes.toString('base64url');}
function decode(value:string){if(!/^[A-Za-z0-9_-]+$/.test(value))throw denied();const b=Buffer.from(value,'base64url');if(encoded(b)!==value)throw denied();return b;}
export function sealManualProviderApproval(p:ManualProviderApproval,secret:string,now=Date.now()):string{
 if(!valid(p)||!Number.isSafeInteger(now)||now<0||!Number.isSafeInteger(now+maxAge))throw denied();
 const payload=encoded(Buffer.from(JSON.stringify([prefix,...tuple(p),now,now+maxAge,randomBytes(16).toString('hex')]),'utf8'));
 return payload+'.'+encoded(sign(payload,secret));
}
/** Compare with current trusted server-side expectation. The caller must
 * re-check live role/actor/scope admission and reserve durable intent before a mutation. */
export function verifyManualProviderApproval(token:string,expected:ManualProviderApproval,secret:string,now=Date.now()):boolean{
 try{
  if(typeof token!=='string'||token.length>2048||!valid(expected)||!Number.isSafeInteger(now)||now<0)return false;
  const parts=token.split('.');if(parts.length!==2)return false;
  const data=parts[0]!,signature=decode(parts[1]!);const wanted=sign(data,secret);
  if(signature.length!==wanted.length||!timingSafeEqual(signature,wanted))return false;
  const plain=decode(data);const values:unknown=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(plain));
  if(!Array.isArray(values)||values.length!==11||values[0]!==prefix||JSON.stringify(values)!==plain.toString('utf8'))return false;
  const current=tuple(expected);if(!current.every((v,i)=>v===values[i+1]))return false;
  const issued=values[8],expires=values[9],nonce=values[10];
  if(!Number.isSafeInteger(issued)||!Number.isSafeInteger(expires)||issued<0||expires-issued!==maxAge||now<issued||now>=expires||typeof nonce!=='string'||!/^\w{32}$/.test(nonce)||!/^[a-f0-9]{32}$/.test(nonce))return false;
  return true;
 }catch{return false;}
}
