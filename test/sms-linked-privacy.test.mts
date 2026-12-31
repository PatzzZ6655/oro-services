import assert from 'node:assert/strict';
import test from 'node:test';
import {readFileSync} from 'node:fs';
import {signJobsSession} from '@/lib/jobs-app/session';
import {signSession} from '@/lib/auth/session';
import {linkedSmsRetryHref,mayReadLinkedSms} from '@/lib/jobs-app/sms-view-auth';
const id='11111111111141118111111111111111';

test('private linked SMS allows either verified existing session, denies missing/forged sessions and leaves manual choice untouched',async()=>{
 const vars={JOBS_ALLOWED_EMAILS:'owner@example.test',JOBS_SESSION_SECRET:'fixture-jobs-session-123456789012345',INTERNAL_ALLOWED_EMAILS:'staff@example.test',INTERNAL_SESSION_SECRET:'fixture-staff-session-123456789012345',GOOGLE_CLIENT_ID:'fixture-client',GOOGLE_CLIENT_SECRET:'fixture-secret'};
 const prior=Object.fromEntries(Object.keys(vars).map(k=>[k,process.env[k]]));Object.assign(process.env,vars);
 try{
  assert.equal(await mayReadLinkedSms(id),false);assert.equal(await mayReadLinkedSms(id,'forged','forged'),false);
  assert.equal(await mayReadLinkedSms(id,await signJobsSession('owner@example.test')),true);
  assert.equal(await mayReadLinkedSms(id,undefined,await signSession('staff@example.test')),true);
  assert.equal(await mayReadLinkedSms(''),true);
  assert.equal(linkedSmsRetryHref(id,'emporo'),`/sms/choose?job=${id}&business=emporo`);
  assert.equal(linkedSmsRetryHref('//other.example','bad'),'/jobs');
 }finally{for(const k of Object.keys(vars)){if(prior[k]===undefined)delete process.env[k];else process.env[k]=prior[k];}}
 const page=readFileSync(new URL('../src/app/sms/choose/page.tsx',import.meta.url),'utf8');const auth=page.indexOf('if (!(await mayReadLinkedSms');assert.ok(auth>0&&auth<page.indexOf('let fields = smsChooserFromParams')&&auth<page.indexOf('await resolveSmsPick'));
 assert.match(page,/referrer: "no-referrer"/);
 const config=readFileSync(new URL('../next.config.ts',import.meta.url),'utf8');
 assert.match(config,/source: "\/sms", headers: priceListPrivacy/);
 assert.match(config,/source: "\/sms\/:path\*", headers: priceListPrivacy/);
});

test('Neon-only old linked chooser redirect drops supplied private contact fields; bare/manual and hybrid links still work',async t=>{
 const prior=process.env.PLATFORM_NEON_ONLY;process.env.PLATFORM_NEON_ONLY='1';
 try{
  t.mock.module('next/server.js',{namedExports:{connection:async()=>{}}});
  const {GET}=await import('@/app/sms/route');
  const input=new URL('http://localhost:3000/sms');input.search=new URLSearchParams({job:id,business:'emoro',name:'Fixture Old',to:'0491570006',pmto:'0491570007',addr:'99 Fictional Road',body:'Fixture',area:'Bathroom'}).toString();
  const response=await GET(new Request(input));assert.equal(response.status,302);const dest=new URL(response.headers.get('location')!);assert.deepEqual([...dest.searchParams.keys()],['job','business','area']);assert.equal(dest.searchParams.get('job'),id);assert.equal(response.headers.get('referrer-policy'),'no-referrer');
  const plain=await GET(new Request('http://localhost:3000/sms?status=Scheduled&name=Fixture&to=0491570006'));assert.equal(new URL(plain.headers.get('location')!).searchParams.get('name'),'Fixture');
  delete process.env.PLATFORM_NEON_ONLY;const hybrid=await GET(new Request(input));assert.equal(new URL(hybrid.headers.get('location')!).searchParams.get('to'),'0491570006');
 }finally{if(prior===undefined)delete process.env.PLATFORM_NEON_ONLY;else process.env.PLATFORM_NEON_ONLY=prior;}
});
