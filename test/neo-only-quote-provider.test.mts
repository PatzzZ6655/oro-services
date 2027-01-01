import test from 'node:test';
import assert from 'node:assert/strict';
import { manualFormalQuoteFields } from '@/lib/jobs-app/quote-draft-text';
const id='11111111111141118111111111111111';

test('native quote route without a Make URL holds before any allocation if disabled, then creates via current document path only',async t=>{
 const keys=['PLATFORM_NEON_ONLY','QUOTE_CREATE_ENABLED','PLATFORM_NATIVE_QUOTE_WORD','PLATFORM_REAL_QUOTE_WORD','MAKE_QUOTE_EMORO_ONE_URL'];const old=Object.fromEntries(keys.map(k=>[k,process.env[k]]));const oldFetch=globalThis.fetch;
 let provider=0,allocated=0,pages=0,copies=0,filled=0,pointers=0,declined=false,catalogueBlocked=false;
 Object.assign(process.env,{PLATFORM_NEON_ONLY:'1',QUOTE_CREATE_ENABLED:'1',PLATFORM_REAL_QUOTE_WORD:'1'});delete process.env.MAKE_QUOTE_EMORO_ONE_URL;delete process.env.PLATFORM_NATIVE_QUOTE_WORD;
 globalThis.fetch=async()=>{provider++;throw Error('no external provider');};
 try{
  t.mock.module(new URL('../src/lib/jobs-app/guard.ts',import.meta.url).href,{namedExports:{requireJobsUser:async()=>null,jobsJson:(body:unknown,status=200)=>Response.json(body,{status})}});
  const financial=await import('@/lib/platform/cutover/n2-financial-view');t.mock.module(new URL('../src/lib/platform/cutover/n2-financial-view.ts',import.meta.url).href,{namedExports:{...financial,openN2FinancialScope:async()=>null}});
  const doc=await import('@/lib/jobs-app/quote-doc');t.mock.module(new URL('../src/lib/jobs-app/quote-doc.ts',import.meta.url).href,{namedExports:{...doc,readJobQuoteContext:async()=>({address:'99 Fictional Road',customerName:'Fixture PM',customerId:'',propertyId:''}),findJobQuotes:async()=>[],createQuotePage:async()=>{pages++;return '22222222222242228222222222222222';},writeQuoteDocId:async()=>{},fillQuotePlaceholders:async(_id:unknown,sections:{serviceOverview:string})=>{assert.equal(sections.serviceOverview,'Replace fitting');filled++;}}});
  const contacts=await import('@/lib/sms-reply-jobs');t.mock.module(new URL('../src/lib/sms-reply-jobs.ts',import.meta.url).href,{namedExports:{...contacts,smsJobContacts:async()=>declined?{status:503,body:{ok:false}}:{status:200,body:{ok:true,contacts:[]}}}});
  const billing=await import('@/lib/platform/billing/quote-store');t.mock.module(new URL('../src/lib/platform/billing/quote-store.ts',import.meta.url).href,{namedExports:{...billing,openBillingQuery:async()=>({query:async(sql:string)=>sql.includes('SELECT count(*) AS n FROM platform.billing_docs')?[{n:catalogueBlocked?1:0}]:[],branch:'fixture'}),allocateShadowNumber:async()=>{allocated++;return 'TEST_Q_S123';}}});
  const token=await import('@/lib/platform/drive/token');t.mock.module(new URL('../src/lib/platform/drive/token.ts',import.meta.url).href,{namedExports:{...token,driveFullAccessToken:async()=> 'fixture'}});
  const word=await import('@/lib/platform/drive/quote-word');t.mock.module(new URL('../src/lib/platform/drive/quote-word.ts',import.meta.url).href,{namedExports:{...word,copyQuoteWord:async()=>{copies++;return {id:'fixture-document-id'};},writeQuoteWordTokens:async()=>{}}});
  const pointer=await import('@/lib/jobs-app/explicit-quote-amount');
  t.mock.module(new URL('../src/lib/jobs-app/explicit-quote-amount.ts',import.meta.url).href,{namedExports:{...pointer,saveNativeQuoteDraftDoc:async(_query:unknown,ref:{business:string;jobId:string;pageId:string;number:string;docId:string})=>{
    assert.deepEqual(ref,{business:'emoro',jobId:id,pageId:'22222222222242228222222222222222',number:'TEST_Q_S123',docId:'fixture-document-id'});pointers++;return true;
  }}});
  t.mock.module(new URL('../src/lib/platform/billing/schedule.ts',import.meta.url).href,{namedExports:{scheduleBillingTee:async()=>{}}});
  const {POST}=await import('@/app/jobs/api/quote/route');
  const req=()=>new Request('http://localhost:3000/jobs/api/quote',{method:'POST',body:JSON.stringify({mode:'quoteCreate',business:'emoro',jobId:id,title:'TEST Fixture',address:'99 Fictional Road',...manualFormalQuoteFields({description:'Replace fitting',pricing:'one',totalEx:'100'})})});
  const hold=await POST(req());assert.equal(hold.status,503);assert.match((await hold.json()).message,/Nothing was reserved/);assert.deepEqual([allocated,pages,copies,provider],[0,0,0,0]);
  process.env.PLATFORM_NATIVE_QUOTE_WORD='1';declined=true;const noContacts=await POST(req());assert.equal(noContacts.status,503);assert.deepEqual([allocated,pages,copies,provider],[0,0,0,0]);
  declined=false;const ready=await POST(req());const result=await ready.json();assert.equal(ready.status,200,JSON.stringify(result));assert.equal(result.status,'created');assert.equal(result.docId,'fixture-document-id');assert.deepEqual([allocated,pages,copies,pointers,filled,provider],[1,1,1,1,1,0]);
  // The ordinary job delivery preview is deterministic and read-only, and
  // its cover text must not repeat a stale price from the creation form.
  const preview=(description:string)=>POST(new Request('http://localhost:3000/jobs/api/quote',{method:'POST',body:JSON.stringify({mode:'quotePreview',business:'emoro',jobId:id,title:'Fixture job',address:'99 Fictional Road',description,kind:'formal'})}));
  const ordinary=await preview('Inspect fitting');assert.equal(ordinary.status,200);const ordinaryBody=await ordinary.json();assert.equal(ordinaryBody.bricks,false);assert.equal(ordinaryBody.sent,false);assert.doesNotMatch(ordinaryBody.text,/\$110/);
  const agency=await preview('Reference Number: FIXTURE123 https://trade.bricksandagent.com/external/overview/fixture');assert.equal(agency.status,200);const agencyBody=await agency.json();assert.equal(agencyBody.bricks,true);assert.equal(agencyBody.sent,false);
  const restricted=await POST(new Request('http://localhost:3000/jobs/api/quote',{method:'POST',body:JSON.stringify({mode:'quoteSimple',business:'emoro',jobId:id,title:'Fixture job',address:'99 Fictional Road',description:'Replace fitting',amount:'100'})}));assert.equal(restricted.status,403);
  assert.deepEqual([allocated,pages,copies,pointers,filled,provider],[1,1,1,1,1,0]);
  // A disabled feature cannot be reached through an ordinary legacy request.
  // Existing reviewed documents are protected even when the live flag is off.
  catalogueBlocked=true;
  const heldReviewed=await POST(new Request('http://localhost:3000/jobs/api/quote',{method:'POST',body:JSON.stringify({mode:'quoteSend',business:'emoro',jobId:id,title:'Fixture job',address:'99 Fictional Road',kind:'formal'})}));
  assert.equal(heldReviewed.status,409);assert.match((await heldReviewed.json()).message,/reviewed financial document/);
  assert.deepEqual([allocated,pages,copies,pointers,filled,provider],[1,1,1,1,1,0]);

 }finally{globalThis.fetch=oldFetch;for(const k of keys){if(old[k]===undefined)delete process.env[k];else process.env[k]=old[k];}}
});
