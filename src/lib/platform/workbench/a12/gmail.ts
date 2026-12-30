import type {Business} from "@/lib/jobs-app/types";
import type {JobCoreRecord,WorkbenchEvidenceEvent} from "@/lib/platform/workbench/types";
import {extractAddressHint,extractWorkOrderNumber} from "@/lib/platform/workbench/connectors/gmail-adapter";
import {getReadToken,googleGet,googleReadConfigured,pageToken,ReadError,type A12Env} from "./google-read";
const primary="pat.z@orosvc.com",aliases={emoro:"info.emoro@orosvc.com",emporo:"info.emporo@orosvc.com",group:"info@orosvc.com"} as const;
type HeaderMap=Record<string,string>;
export type A12GmailMessage={id:string;threadId:string;internalDate:string;headers:HeaderMap;snippet:string;labels:string[]};
export type GmailBatch={messages:A12GmailMessage[];historyId:string;full:boolean;expired:boolean};
export type A12GmailClient={configured:boolean;read(historyId:string,windowStart:string,windowEnd:string,knownThreads?:readonly string[]):Promise<GmailBatch>};
function headerAddresses(value:string):string[]{return Array.from(value.toLowerCase().matchAll(/[a-z0-9.!#$%&'*+\/=?^_`{|}~-]+@[a-z0-9.-]+\.[a-z]{2,}/g),x=>x[0])}
function id(value:unknown){if(typeof value!=="string"||!value||value.length>256||!/^[A-Za-z0-9_-]+$/.test(value))throw new ReadError(502,"Invalid Gmail object identity.");return value}
function history(value:unknown){if(typeof value!=="string"||!/^\d{1,40}$/.test(value))throw new ReadError(502,"Invalid Gmail history cursor.");return value}
function parseMessage(raw:Record<string,unknown>):A12GmailMessage{
 const headers:HeaderMap={};const list=(raw.payload as {headers?:unknown}|null)?.headers;
 if(!Array.isArray(list))throw new ReadError(502,"Missing Gmail metadata.");
 for(const h of list){if(h&&typeof h.name==="string"&&typeof h.value==="string"){const k=h.name.toLowerCase();headers[k]=[headers[k],h.value].filter(Boolean).join(", ").slice(0,2000)}}
 const ms=Number(raw.internalDate);if(!Number.isFinite(ms)||ms<=0)throw new ReadError(502,"Gmail internal date invalid.");
 if(!Array.isArray(raw.labelIds)||!raw.labelIds.every(x=>typeof x==="string"))throw new ReadError(502,"Gmail labels unavailable.");
 return {id:id(raw.id),threadId:id(raw.threadId),internalDate:new Date(ms).toISOString(),headers,snippet:typeof raw.snippet==="string"?raw.snippet.slice(0,480):"",labels:raw.labelIds as string[]};
}
/** A single Workspace mailbox is the source. Exact functional alias headers or an
 * unambiguous already-bound ORO thread establish a brand. Neutral/ambiguous work
 * mail is not duplicated or guessed. Sender/recipient names in message text are never authority. */
export function routeGmailMessage(message:A12GmailMessage,jobs:readonly JobCoreRecord[]):{business:Business;boundJobId?:string;direction:"inbound"|"outbound"}|"unrouted"|"ignore"{
 if(message.labels.some(x=>["DRAFT","SPAM","TRASH"].includes(x)))return "ignore";
 const from=headerAddresses(message.headers.from??""),received=headerAddresses([message.headers.to,message.headers.cc,message.headers["delivered-to"],message.headers["x-original-to"]].filter(Boolean).join(","));
 const all=[...from,...received];
 const direct=(["emoro","emporo"] as const).filter(b=>received.includes(aliases[b])||(message.labels.includes("SENT")&&from.includes(aliases[b])));
 const threads=jobs.filter(j=>j.emailThreadId===message.threadId);
 const known=threads.length===1?threads[0]:null;
 if(direct.length>1||threads.length>1||(known&&direct.length===1&&direct[0]!==known.business))return "unrouted";
 const business=direct[0]??known?.business;
 const isWork=direct.length>0||all.includes(aliases.group)||threads.length>0||(all.includes(primary)&&/\b(work order|quote|quotation|maintenance|repair|booking|tenant|property manager)\b/i.test((message.headers.subject??"")+" "+message.snippet));
 if(!business)return isWork?"unrouted":"ignore";
 const direction=message.labels.includes("SENT")&&from.some(x=>[primary,aliases.emoro,aliases.emporo,aliases.group].includes(x as never))?"outbound":"inbound";
 return {business,boundJobId:known?.jobId,direction};
}
/** Only explicit "due/deadline/by" date evidence. No invented deadline from status. */
export function extractDeadlineHint(text:string,receivedAt:string):string{
 const local=new Intl.DateTimeFormat("en-CA",{timeZone:"Australia/Melbourne",year:"numeric",month:"2-digit",day:"2-digit"}).format(new Date(receivedAt));
 const matches=[...text.matchAll(/\b(?:due(?:\s+by)?|deadline(?:\s+is)?|complete\s+by)\s*[: ]\s*(tomorrow|today|\d{4}-\d{2}-\d{2}|\d{1,2}\/\d{1,2}\/\d{4})\b/gi)];
 if(!matches.length)return "";
 const dates=new Set<string>();
 for(const m of matches){let v=m[1]!.toLowerCase();if(v==="today"||v==="tomorrow"){const d=new Date(local+"T12:00:00Z");if(v==="tomorrow")d.setUTCDate(d.getUTCDate()+1);v=d.toISOString().slice(0,10)}else if(v.includes("/")){const [d,mo,y]=v.split("/");v=y+"-"+mo!.padStart(2,"0")+"-"+d!.padStart(2,"0")}
 const date=new Date(v+"T12:00:00Z");if(!Number.isFinite(date.getTime())||date.toISOString().slice(0,10)!==v)return "";dates.add(v)}
 return dates.size===1?[...dates][0]!:"";
}
export function evidenceFromGmail(message:A12GmailMessage,jobs:readonly JobCoreRecord[]):WorkbenchEvidenceEvent|"unrouted"|"ignore"{
 const route=routeGmailMessage(message,jobs);if(typeof route==="string")return route;
 const subject=(message.headers.subject??"").slice(0,500),description=subject+"\n"+message.snippet;
 // Gmail text is limited, untrusted evidence; no attachments or full bodies read.
 return {source:"gmail",externalId:message.id,threadId:message.threadId,business:route.business,boundJobId:route.boundJobId,direction:route.direction,
   workOrderNumber:extractWorkOrderNumber(description)||undefined,address:extractAddressHint(description)||undefined,
   summary:(route.direction==="inbound"?"Inbound: ":"Outbound: ")+(subject||"Gmail message"),body:message.snippet,occurredAt:message.internalDate,
   ...(route.direction==="inbound"&&extractDeadlineHint(description,message.internalDate)?{deadlineHint:extractDeadlineHint(description,message.internalDate)}:{}),
   claimsBooked:/\b(booking confirmed|visit (?:is )?confirmed|scheduled for)\b/i.test(description)&&! /\b(not confirmed|not booked|cancelled|canceled|proposed|tentative|would be)\b/i.test(description)};
}
export function createA12GmailClient(env:A12Env=process.env,fetchImpl:typeof fetch=fetch):A12GmailClient{
 const configured=googleReadConfigured("gmail",env);
 let inFlight=new Map<string,Promise<GmailBatch>>();
 async function read(cursor:string,windowStart:string,windowEnd:string,knownThreads:readonly string[]=[]):Promise<GmailBatch>{
  const access=await getReadToken("gmail",env,fetchImpl),base="https://gmail.googleapis.com/gmail/v1/users/me/";
  async function profile(){const row=await googleGet(new URL(base+"profile"),access,fetchImpl);if(typeof row.emailAddress!=="string"||row.emailAddress.toLowerCase()!==primary)throw new ReadError(403,"Unexpected Workspace mailbox.");return history(row.historyId)}
  async function fetchMessage(mid:string){return googleGet(new URL(base+"messages/"+encodeURIComponent(mid)+"?"+new URLSearchParams([["format","metadata"],...["From","To","Cc","Delivered-To","X-Original-To","Subject"].map(v=>["metadataHeaders",v])])),access,fetchImpl).then(parseMessage)}
  async function fetchAll(ids:Set<string>){
   if(ids.size>400)throw new ReadError(503,"Gmail message cap reached; cursor unchanged.");
   const out:A12GmailMessage[]=[];const all=[...ids];
   for(let i=0;i<all.length;i+=8)out.push(...await Promise.all(all.slice(i,i+8).map(fetchMessage)));
   return out;
  }
  async function full(expired:boolean):Promise<GmailBatch>{
   // Capture profile before list to prevent messages arriving mid-scan from falling between cursor and window.
   const baseline=await profile(),ids=new Set<string>();let next="";const seen=new Set<string>();
   const after=Math.floor(Date.parse(windowStart)/1000),before=Math.ceil(Date.parse(windowEnd)/1000);
   if(!Number.isFinite(after)||!Number.isFinite(before))throw new ReadError(400,"Invalid Gmail window.");
   // Alias/search covers both Sent and received. The primary is the shared business Workspace.
   const q="after:"+after+" before:"+before+" {to:"+aliases.emoro+" from:"+aliases.emoro+" to:"+aliases.emporo+" from:"+aliases.emporo+" to:"+aliases.group+" from:"+aliases.group+" to:"+primary+" from:"+primary+" deliveredto:"+primary+" deliveredto:"+aliases.emoro+" deliveredto:"+aliases.emporo+" deliveredto:"+aliases.group+"}";
   for(let page=0;page<12;page++){
    const url=new URL(base+"messages");url.searchParams.set("q",q);url.searchParams.set("maxResults","100");if(next)url.searchParams.set("pageToken",next);
    const row=await googleGet(url,access,fetchImpl);
    if(row.messages!==undefined&&!Array.isArray(row.messages))throw new ReadError(502,"Invalid Gmail list.");
    for(const v of (row.messages??[]) as {id:unknown}[])ids.add(id(v.id));
    next=pageToken(row);
    if(!next){
     if(ids.size>400)throw new ReadError(503,"Gmail bounded scan exceeded; no cursor advance.");
     return {messages:await fetchAll(ids),historyId:baseline,full:true,expired};
    }
    if(seen.has(next))throw new ReadError(502,"Repeated Gmail list page.");seen.add(next);
   }
   throw new ReadError(503,"Gmail pagination limit reached; prior evidence preserved.");
  }
  if(!cursor)return full(false);
  // Verify actual signed-in Workspace mailbox, not only token scope.
  await profile();const ids=new Set<string>(),seen=new Set<string>();let next="";
  try{
   for(let page=0;page<12;page++){
    const url=new URL(base+"history");url.searchParams.set("startHistoryId",history(cursor));url.searchParams.set("historyTypes","messageAdded");url.searchParams.set("maxResults","100");if(next)url.searchParams.set("pageToken",next);
    const row=await googleGet(url,access,fetchImpl);
    if(row.history!==undefined&&!Array.isArray(row.history))throw new ReadError(502,"Invalid Gmail history.");
    for(const h of (row.history??[]) as {messagesAdded?:{message?:{id?:unknown}}[]}[]){if(h.messagesAdded!==undefined&&!Array.isArray(h.messagesAdded))throw new ReadError(502,"Invalid Gmail history additions.");for(const hit of h.messagesAdded??[])ids.add(id(hit.message?.id))}
    next=pageToken(row);
    if(!next){const nextId=history(row.historyId);if(BigInt(nextId)<BigInt(cursor))throw new ReadError(502,"Gmail history cursor regressed.");return {messages:await fetchAll(ids),historyId:nextId,full:false,expired:false}}
    if(seen.has(next))throw new ReadError(502,"Repeated Gmail history page.");seen.add(next);
   }
   throw new ReadError(503,"Gmail history pagination limit reached; prior evidence preserved.");
  }catch(e){if(e instanceof ReadError&&e.status===404)return full(true);throw e}
 }
 return {configured,read(cursor,start,end,knownThreads=[]){
   const key=cursor+"|"+start+"|"+end;
   const current=inFlight.get(key);if(current)return current;
   const promise=read(cursor,start,end,knownThreads);inFlight.set(key,promise);
   // Client is per sync operation; both brands share same single mailbox batch.
   return promise;
 }};
}
