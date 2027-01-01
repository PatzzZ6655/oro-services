import assert from 'node:assert/strict';
import test from 'node:test';
import {readFileSync} from 'node:fs';
import {openIsolatedPg} from './isolated-pg';
import {listToday,departJob,invoiceContext} from '@/lib/jobs-app/webhooks';
import {syncContact} from '@/lib/jobs-app/job-record';
import {quoteHookUrl} from '@/lib/jobs-app/quote-doc';
import {listJobsToday,listNativeJobsToday} from '@/lib/jobs-app/jobs-today';
import {createdAtForOwnJob,readNotionCreatedAt} from '@/lib/platform/jobs/created-at';
const id='11111111111141118111111111111111',other='22222222222242228222222222222222';
const fixtureUrl='https://webhook.example.test/fixture';
function tempEnv(values:Record<string,string|undefined>){const old=Object.fromEntries(Object.keys(values).map(k=>[k,process.env[k]]));for(const[k,v]of Object.entries(values)){if(v===undefined)delete process.env[k];else process.env[k]=v;}return()=>{for(const[k,v]of Object.entries(old)){if(v===undefined)delete process.env[k];else process.env[k]=v;}};}

test('Neon-only fallback cannot invoke configured legacy Make, and absent authority never reads alternate Today sources',async()=>{
 const restore=tempEnv({PLATFORM_NEON_ONLY:'1',PLATFORM_N2_AUTHORITY_REQUIRED:undefined,MAKE_SHORTCUTS_SECRET:'fixture-legacy-secret',MAKE_NEWJOB_URL:fixtureUrl,MAKE_DEPART_URL:fixtureUrl,MAKE_LEAVE_URL:fixtureUrl,MAKE_JOBS_TODAY_URL:fixtureUrl,MAKE_QUOTE_EMORO_ONE_URL:fixtureUrl,JOB_CONTACT_SYNC:'1'});
 let calls=0;const forbidden=async()=>{calls++;throw Error('no provider');};
 try{
  assert.equal((await listToday(forbidden)).status,503);
  assert.equal((await departJob('emoro',id,forbidden)).status,503);
  assert.equal((await invoiceContext({business:'emoro',type:'general',jobId:id},forbidden)).status,503);
  assert.equal((await syncContact({business:'emoro',jobId:id,pageId:other,name:'Fixture Contact',phone:'0491570006',email:'fixture@example.test',role:'Tenant',displayName:'Fixture Contact'},forbidden)).ok,false);
  assert.equal(quoteHookUrl('emoro','one'),null);
  const today=await listJobsToday(new Date('2026-12-31T00:00:00Z'),{make:forbidden,native:forbidden,record:forbidden});assert.equal(today.status,503);
  const native=await listNativeJobsToday(new Date('2026-12-31T00:00:00Z'),false,forbidden);assert.equal(native.status,503);
  assert.equal(calls,0);
  delete process.env.PLATFORM_NEON_ONLY;assert.equal(quoteHookUrl('emoro','one'),fixtureUrl);
 }finally{restore();}
});

test('real isolated database date is authoritative, absent date stays unknown, and missing/wrong-brand jobs are rejected without Notion',async()=>{
 const d=await openIsolatedPg({lifecycle:false,migrations:['013_platform_job_edits.sql','053_job_contacts_note.sql']});
 const restore=tempEnv({PLATFORM_NEON_ONLY:'1',PLATFORM_N2_AUTHORITY_REQUIRED:undefined,NOTION_TOKEN:'fixture-token'});let calls=0;
 const forbidden=async()=>{calls++;throw Error('no Notion');};
 try{
  await d.query('ALTER TABLE platform.jobs ADD COLUMN IF NOT EXISTS inactive boolean DEFAULT false');
  await d.query('ALTER TABLE platform.jobs ADD COLUMN IF NOT EXISTS native_source text');
  await d.query("INSERT INTO platform.jobs(notion_id,business,title,status,contact_state,notion_created_at) VALUES($1,'emoro','Fixture A','Scheduled','has_contact','2026-12-01T01:02:03Z'),($2,'emporo','Fixture B','Scheduled','has_contact',NULL)",[id,other]);
  assert.equal(new Date((await createdAtForOwnJob(id,'2026-12-31T01:02:03Z',forbidden,{query:d.query,business:'emoro'}))!).toISOString(),'2026-12-01T01:02:03.000Z');
  assert.equal(await createdAtForOwnJob(other,'',forbidden,{query:d.query,business:'emporo'}),null);
  await assert.rejects(()=>createdAtForOwnJob(id,'',forbidden,{query:d.query,business:'emporo'}),/cross_business_job/);
  await assert.rejects(()=>createdAtForOwnJob('3'.repeat(32),'',forbidden,{query:d.query,business:'emoro'}),/neon_job_unavailable/);
  assert.equal(await readNotionCreatedAt(id,forbidden),'');assert.equal(calls,0);
  const rows=await d.query<{n:number}>('SELECT count(*)::int n FROM platform.jobs');assert.equal(rows[0]!.n,2);
 }finally{restore();await d.close();}
});

test('quote native admission and booking timestamp verification occur before external effects or number claims',()=>{
 const quote=readFileSync(new URL('../src/app/jobs/api/quote/route.ts',import.meta.url),'utf8');const scope=quote.slice(quote.indexOf('if (input.mode === "quoteCreate")'));
 const guard=scope.indexOf('if (onlyNeon && choice.action !== "fill" && !useNativeWord)');assert.ok(guard>0&&guard<scope.indexOf('await reserveLegacyWithCatalogueGuard(')&&scope.indexOf('await reserveLegacyWithCatalogueGuard(')<scope.indexOf('claimRealQuoteNumber(')&&guard<scope.indexOf('await createQuotePage('));
 assert.match(scope,/reserveLegacyWithCatalogueGuard\(openedForNumber.query,jobId,q=>claimRealQuoteNumber/);
 assert.match(scope,/const hook = onlyNeon \? null : quoteHookUrl/);assert.ok(scope.indexOf('if (!hook) return kept(')<scope.indexOf('await fetch(hook'));
 const book=readFileSync(new URL('../src/lib/job-status/booking-apply.ts',import.meta.url),'utf8');const write=book.slice(book.indexOf('async function writeBooking('));assert.ok(write.indexOf('const verifiedCreatedAt')<write.indexOf('return saveRealCalendarBooking('));assert.match(write,/verifiedCreatedAt !== undefined \? verifiedCreatedAt : await createdAtForOwnJob/);
});
