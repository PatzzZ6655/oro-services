import assert from "node:assert/strict";
import test from "node:test";
import { mergeSmsChooser, smsChooserFromParams, smsPickToChooser } from "@/lib/sms-chooser";
import type { SmsPick } from "@/lib/sms-job-pick";
const id='11111111111141118111111111111111';
const current:SmsPick={id,business:'emporo',title:'Fixture job',address:'99 Fictional Road',status:'Scheduled',vacant:false,tenantName:'',tenantPhone:'',pmName:'',pmPhone:'',brand:'Emporo Plumbing',tenants:[],temporaryContacts:[],description:''};

test('authoritative SMS choice never resurrects stale/muted tenant, temporary, PM or brand from a legacy shortcut',()=>{
 const stale=smsChooserFromParams(new URLSearchParams({job:id,name:'Old Fixture',to:'0491570006',pm:'Old Fixture PM',pmto:'0491570007',brand:'Emoro Building',addr:'88 Fictional Road',status:'Quoting',temp:'Old Fixture Temporary|0491570008|Fixture',area:'Kitchen'}));
 const merged=mergeSmsChooser(stale,smsPickToChooser(current),{area:'Bathroom'},true);
 assert.deepEqual(merged.tenants,[]);assert.deepEqual(merged.temporaryContacts,[]);assert.equal(merged.tenantPhone,'');assert.equal(merged.pmPhone,'');assert.equal(merged.name,'');assert.equal(merged.brand,'Emporo Plumbing');assert.equal(merged.address,'99 Fictional Road');assert.equal(merged.status,'Scheduled');assert.equal(merged.area,'Bathroom');
 const one={...current,tenantName:'Fixture Tenant',tenantPhone:'0491570009',tenants:[{name:'Fixture Tenant',phone:'0491570009'}],temporaryContacts:[{name:'Fixture Current Temporary',phone:'0491570010',note:'Fixture access'}]};
 const active=mergeSmsChooser(stale,smsPickToChooser(one),{},true);
 assert.equal(active.tenantPhone,'0491570009');assert.deepEqual(active.temporaryContacts,one.temporaryContacts);assert.equal(active.pmPhone,'');
 assert.equal(mergeSmsChooser(stale,smsPickToChooser(current),{}).tenantPhone,'0491570006'); // hybrid compatibility
});

test('staff picker search and selected-job JSON both preserve current temporary contacts, without sending',async t=>{
 let calls=0;const oldFetch=globalThis.fetch;globalThis.fetch=async()=>{calls++;throw Error('no provider calls');};
 const pick={...current,temporaryContacts:[{name:'Fixture Current Temporary',phone:'0491570010',note:'Fixture access'}]};
 try{
  t.mock.module('next/server.js',{namedExports:{connection:async()=>{}}});
  t.mock.module(new URL('../src/lib/auth/google.ts',import.meta.url).href,{namedExports:{publicOrigin:()=> 'http://localhost:3000'}});
  t.mock.module(new URL('../src/lib/auth/current.ts',import.meta.url).href,{namedExports:{currentUser:async()=>({email:'staff@example.test'})}});
  t.mock.module(new URL('../src/lib/sms-job-pick-live.ts',import.meta.url).href,{namedExports:{loadSmsPicks:async()=>({ok:true,jobs:[pick]})}});
  t.mock.module(new URL('../src/lib/platform/jobs/intro-details.ts',import.meta.url).href,{namedExports:{loadIntroDetails:async()=>({area:'',time:'',visits:''})}});
  const {POST}=await import('@/app/internal/api/job-sms/route');
  const req=(body:unknown)=>new Request('http://localhost:3000/internal/api/job-sms',{method:'POST',body:JSON.stringify(body)});
  const search=await POST(req({q:'Fixture Current Temporary'}));assert.equal(search.status,200);const found=await search.json();assert.deepEqual(found.jobs[0].temporaryContacts,pick.temporaryContacts);
  const selected=await POST(req({id}));assert.equal(selected.status,200);assert.deepEqual((await selected.json()).job.temporaryContacts,pick.temporaryContacts);
  assert.equal(calls,0);
 }finally{globalThis.fetch=oldFetch;}
});
