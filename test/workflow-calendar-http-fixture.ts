import assert from "node:assert/strict";
type Obj=Record<string,unknown>;
export class FakeCalendarHttp{
 readonly policy={calendarId:"isolated-calendar@group.calendar.google.com",ownerEmail:"fixture.owner@example.test",calendarSummary:"ORO synthetic private calendar"};
 managed=false; marker="a".repeat(64);
 get managedPolicy(){return {...this.policy,calendarSummary:"ORO Emoro Visits",orgId:"oro",legalEntityId:"emoro" as const,marker:this.marker};}
 get managedTransport(){return {policy:this.managedPolicy,accessToken:"fixture-token",fetchImpl:this.fetchImpl};}
 readonly events=new Map<string,Obj>();
 readonly writes:string[]=[];
 shared=false; unavailable=false; failAfterWrite=false; failReadback=false; failEtag=false;
 readonly fetchImpl:typeof fetch=async(input,opts)=>{
  const u=new URL(input instanceof Request?input.url:String(input)),method=opts?.method??"GET",headers=new Headers(opts?.headers);
  assert.equal(u.origin,"https://www.googleapis.com");
  assert.equal(opts?.redirect,"error");assert.equal(headers.get("authorization"),"Bearer fixture-token");
  const json=(x:unknown,status=200)=>new Response(JSON.stringify(x),{status,headers:{"content-type":"application/json"}});
  if(u.pathname.includes("/calendarList/"))throw Error("calendar list access is outside scope");
  if(u.pathname==="/calendar/v3/calendars/"+encodeURIComponent(this.policy.calendarId))return this.unavailable?json({},403):json({id:this.policy.calendarId,summary:this.managed?this.managedPolicy.calendarSummary:this.policy.calendarSummary,description:this.managed?"ORO managed calendar v1:"+this.marker:"One-time synthetic integration validation; no customers",dataOwner:this.policy.ownerEmail});
  if(u.pathname.endsWith("/acl"))return json({items:[{id:"user:"+this.policy.calendarId,role:"owner",scope:{type:"user",value:this.policy.calendarId}},{id:"user:"+this.policy.ownerEmail,role:"owner",scope:{type:"user",value:this.policy.ownerEmail}},...(this.shared?[{id:"default",role:"reader",scope:{type:"default"}}]:[])]});
  const last=u.pathname.split("/").at(-1)!;
  if(method==="GET"){
   if(this.failReadback)return json({},503);
   return this.events.has(last)?json(this.events.get(last)):json({},404);
  }
  assert.equal(u.searchParams.get("sendUpdates"),"none");
  if(method==="POST"){
   const p=JSON.parse(String(opts?.body));assert.equal(last,"events");assert.equal(p.attendees,undefined);if(this.managed){assert.ok(p.summary.startsWith("Emoro Site Visit: "));assert.ok(p.location);assert.ok(p.description.startsWith("Open ORO job: https://orosvc.com/jobs/job/"));}else assert.equal(p.summary,"ORO synthetic visit");
   if(this.events.has(p.id))return json({},409);
   assert.equal(p.transparency,"opaque");
   delete p.transparency; // Real Google may omit its documented opaque default.
   this.events.set(p.id,{...p,status:"confirmed",eventType:"default",organizer:{self:true,email:this.policy.calendarId},etag:'"v1"'});
  }else{
   const old=this.events.get(last)!;assert.ok(old);assert.equal(headers.get("if-match"),old.etag);
   if(this.failEtag)return json({},412);
   if(method==="PUT"){
    const p=JSON.parse(String(opts?.body));assert.equal(p.id,last);
    assert.equal(p.transparency,"opaque");delete p.transparency;
    this.events.set(last,{...old,...p,etag:'"v'+(this.writes.length+1)+'"'});
   }else {assert.equal(method,"DELETE");this.events.set(last,{id:last,status:"cancelled"});}
  }
  this.writes.push(method);
  if(this.failAfterWrite){this.failAfterWrite=false;this.failReadback=true;throw Error("response lost after mutation");}
  return method==="DELETE"?new Response(null,{status:204}):json({});
 };
 get transport(){return {policy:this.policy,accessToken:"fixture-token",fetchImpl:this.fetchImpl};}
}
