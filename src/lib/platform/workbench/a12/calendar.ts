import type {Business} from "@/lib/jobs-app/types";
import type {CalendarRawEvent} from "@/lib/platform/workbench/connectors/calendar-adapter";
import {companyCalendars} from "@/lib/platform/calendar/read";
import {getReadToken,googleGet,googleReadConfigured,pageToken,ReadError,type A12Env} from "./google-read";
import type {KnownCalendarVisit} from "@/lib/platform/workbench/connectors/types";
import type {WorkbenchCalendarEvent,WorkbenchEvidenceEvent} from "@/lib/platform/workbench/types";

export type CalendarBatch={events:CalendarRawEvent[];nextToken:string;full:boolean;expired:boolean};
export type A12CalendarClient={configured:boolean;read(business:Business,token:string,windowStart:string,windowEnd:string):Promise<CalendarBatch>};
function parseEvent(row:Record<string,unknown>,business:Business):CalendarRawEvent{
 if(typeof row.id!=="string"||!row.id||row.id.length>300||!["confirmed","tentative","cancelled"].includes(String(row.status)))throw new ReadError(502,"Calendar event identity/status unavailable.");
 const start=(row.start as {dateTime?:unknown;date?:unknown}|undefined)?.dateTime ?? "";
 if(row.status!=="cancelled"&&typeof start!=="string")throw new ReadError(502,"Calendar event start unavailable.");
 // All-day events cannot certify a booked timed visit; retain as tentative/unverified.
 const timed=typeof start==="string"&&Number.isFinite(Date.parse(start));
 return {id:row.id,business,status:row.status==="confirmed"&&!timed?"tentative":String(row.status),start:timed?String(start):"",summary:typeof row.summary==="string"?row.summary.slice(0,500):"",location:typeof row.location==="string"?row.location.slice(0,500):""};
}
export function createA12CalendarClient(env:A12Env=process.env,fetchImpl:typeof fetch=fetch):A12CalendarClient{
 const configured=googleReadConfigured("calendar",env);
 return {configured,async read(business,cursor,windowStart,windowEnd){
   const access=await getReadToken("calendar",env,fetchImpl);
   const read=async(sync:string):Promise<CalendarBatch>=>{
     let next="",seen=new Set<string>(),events:CalendarRawEvent[]=[];
     for(let i=0;i<12;i++){
       const url=new URL("https://www.googleapis.com/calendar/v3/calendars/"+encodeURIComponent(companyCalendars[business])+"/events");
       url.searchParams.set("singleEvents","true");url.searchParams.set("showDeleted","true");url.searchParams.set("maxResults","250");
       if(sync)url.searchParams.set("syncToken",sync);else {url.searchParams.set("timeMin",windowStart);url.searchParams.set("timeMax",windowEnd)}
       if(next)url.searchParams.set("pageToken",next);
       const row=await googleGet(url,access,fetchImpl);
       if(!Array.isArray(row.items))throw new ReadError(502,"Incomplete Calendar event page.");
       for(const item of row.items){if(!item||typeof item!=="object"||Array.isArray(item))throw new ReadError(502,"Invalid Calendar event.");events.push(parseEvent(item,business));}
       next=pageToken(row);
       if(!next){if(typeof row.nextSyncToken!=="string"||!row.nextSyncToken||row.nextSyncToken.length>4096)throw new ReadError(502,"Calendar sync token missing.");return {events,nextToken:row.nextSyncToken,full:!sync,expired:false}}
       if(seen.has(next))throw new ReadError(502,"Repeated Calendar page token.");seen.add(next);
     }
     throw new ReadError(503,"Calendar pagination limit reached; prior evidence preserved.");
   };
   try{return await read(cursor)}catch(e){
     // 410 explicitly requires full resync; 404 can be missing calendar/access, never evidence of deletion.
     if(cursor&&e instanceof ReadError&&e.status===410){const result=await read("");return {...result,expired:true}}
     throw e;
   }
 }};
}

export type StoredCalendarEvent=WorkbenchCalendarEvent & {state:"confirmed"|"tentative"|"cancelled"|"unverified";verifiedAt:string};
const ekey=(b:Business,id:string)=>b+":"+id;
function iso(s:string){return Number.isFinite(Date.parse(s))?new Date(s).toISOString():""}
/** A delta may be empty. A full read omission marks only unverified, never cancelled.
 * Strong exact business+Calendar event ID binding alone creates a job cancellation warning. */
export function mergeCalendarBatch(prior:readonly StoredCalendarEvent[],batch:CalendarBatch,business:Business,known:readonly KnownCalendarVisit[],now:string){
 const records=new Map(prior.filter(v=>v.business===business).map(v=>[v.eventId,v]));
 const knownById=new Map<string,KnownCalendarVisit>();
 const conflicted=new Set<string>();
 for(const v of known){
  if(v.business!==business||!v.eventId)continue;
  const previous=knownById.get(v.eventId);
  if(previous&&previous.jobId!==v.jobId)conflicted.add(v.eventId);
  if(!previous)knownById.set(v.eventId,v);
 }
 for(const id of conflicted)knownById.delete(id);
 const incoming=new Map<string,CalendarRawEvent>();for(const e of batch.events){if(e.business!==business)throw new Error("Calendar brand mismatch");if(incoming.has(e.id))throw new Error("Duplicate Calendar event in provider result");incoming.set(e.id,e)}
 const evidence:WorkbenchEvidenceEvent[]=[];
 for(const [id,event] of incoming){
  const old=records.get(id),bound=knownById.get(id),start=iso(event.start)||old?.start||bound?.start||"";
  const state=conflicted.has(id)?"unverified":event.status==="cancelled"?"cancelled":event.status==="confirmed"?"confirmed":"tentative";
  const v:StoredCalendarEvent={eventId:id,business,jobId:bound?.jobId,address:event.location||old?.address||bound?.address,start,summary:event.summary||old?.summary||"",state,verification:state==="confirmed"?"confirmed":"unverified",verifiedAt:now};
  records.set(id,v);
  if(!bound)continue; // unrelated calendar items remain scoped but never generate a guessed action
  const previousStart=old?.start||bound.start||"";
  let kind="";
  if(state==="cancelled"&&old?.state!=="cancelled")kind="cancelled";
  else if(state==="confirmed"&&previousStart&&iso(previousStart)!==iso(start))kind="rescheduled";
  else if(state==="confirmed"&&!old)kind="confirmed";
  if(kind)evidence.push({source:"calendar",externalId:id+":"+kind+":"+(kind==="rescheduled"?start:kind==="cancelled"?now:start),threadId:"",business,boundJobId:bound.jobId,calendarEventId:id,calendarStatus:state,summary:"Calendar visit "+kind,occurredAt:now,address:bound.address});
 }
 if(batch.full){
  for(const [id,v] of records)if(!incoming.has(id)&&v.state!=="cancelled")records.set(id,{...v,state:"unverified",verification:"unverified"});
 }
 for(const [id,bound] of knownById){
  if(!records.has(id))records.set(id,{eventId:id,business,jobId:bound.jobId,address:bound.address,start:bound.start??"",summary:"Platform-linked visit not yet verified",state:"unverified",verification:"unverified",verifiedAt:""});
 }
 // A duplicate binding is not a cancellation or confirmation for either job.
 for(const id of conflicted){
  const record=records.get(id);
  if(record)records.set(id,{...record,jobId:undefined,state:"unverified",verification:"unverified"});
  else records.set(id,{eventId:id,business,start:"",summary:"Ambiguous Platform visit binding",state:"unverified",verification:"unverified",verifiedAt:""});
 }
 // Only job-linked or currently observed events, no cross-business merge.
 return {records:[...records.values()],evidence};
}
