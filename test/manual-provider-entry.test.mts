import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {createManualProviderPost} from '@/lib/platform/integrations/manual-provider-entry';
import {signJobsSession,JOBS_COOKIE} from '@/lib/jobs-app/session';
const owner='owner@example.test',staff='staff@example.test',secret='fixture-only-secret-manual-entry-32-bytes';
const sha=(value:unknown)=>createHash('sha256').update(JSON.stringify(value)).digest('hex');
const fixture=()=>{
 let checks=0,preview=0,exec=0,enabled=true,time=1800000000000;
 const review={jobId:'abc',visitId:'exact-visit',address:'123 Fixture Road',revision:2};
 const post=createManualProviderPost({enabled:()=>enabled,secret:()=>secret,now:()=>time,resolve:async(actor,s)=>{
  checks++;
  if(actor!==owner||s.business!=='emoro'||s.selectionId!=='exact-selection'||s.lane!=='calendar')return null;
  return {orgId:'fixture',scopeId:'abc',preview:async()=>{preview++;return {approval:{lane:'calendar',action:'execute',actor,orgId:'fixture',legalEntityId:'emoro',scopeId:'abc',candidateSha256:sha(review)},review,display:{address:review.address}}},deriveCandidate:sha,execute:async()=>{exec++;return 'confirmed'}};
 }});
 return {post,state:()=>({checks,preview,exec}),disable:()=>enabled=false,expire:()=>time+=301000};
};
const base={action:'preview',lane:'calendar',business:'emoro',selectionId:'exact-selection'};
const req=(b:unknown,cookie:string,origin='https://fixture.example.test')=>new Request('https://fixture.example.test/jobs/api/provider-review',{method:'POST',headers:{'content-type':'application/json',cookie,origin},body:JSON.stringify(b)});
test('manual provider entry rejects unauthenticated/staff, wrong origin, disabled and injected fields before resolution',async()=>{
 process.env.JOBS_SESSION_SECRET='fixture-only-session-secret';process.env.JOBS_ALLOWED_EMAILS=owner+','+staff;process.env.INTERNAL_ALLOWED_EMAILS=owner+','+staff;
 const oc=JOBS_COOKIE+'='+await signJobsSession(owner),sc=JOBS_COOKIE+'='+await signJobsSession(staff),f=fixture();
 for(const [body,cookie,origin,status] of [[base,'',undefined,401],[base,sc,undefined,403],[base,oc,'https://wrong.example.test',403],[base,oc,'',403],[{...base,calendarId:'wrong'},oc,undefined,400],[{...base,actor:owner},oc,undefined,400],[{...base,notify:true},oc,undefined,400]] as [unknown,string,string|undefined,number][]){
  assert.equal((await f.post(req(body,cookie,origin))).status,status);
 }
 assert.deepEqual(f.state(),{checks:0,preview:0,exec:0});
 f.disable();assert.equal((await f.post(req(base,oc))).status,503);assert.equal(f.state().checks,0);
});
test('owner sees exact preview, altered review/token/selection and expiry cannot execute',async()=>{
 const oc=JOBS_COOKIE+'='+await signJobsSession(owner),f=fixture();
 const p=await (await f.post(req(base,oc))).json();assert.equal(p.ok,true);assert.equal(f.state().exec,0);
 const confirm={...base,action:'confirm',review:p.review,token:p.token};
 assert.equal((await f.post(req({...confirm,review:{...p.review,address:'Different'}},oc))).status,409);
 assert.equal((await f.post(req({...confirm,token:'bad'},oc))).status,409);
 assert.equal((await f.post(req({...confirm,business:'emporo'},oc))).status,403);
 assert.equal((await f.post(req({...confirm,selectionId:'another-selection'},oc))).status,403);
 assert.equal(f.state().exec,0);
 assert.equal((await f.post(req(confirm,oc))).status,200);assert.equal(f.state().exec,1);
 f.expire();assert.equal((await f.post(req(confirm,oc))).status,409);assert.equal(f.state().exec,1);
});
