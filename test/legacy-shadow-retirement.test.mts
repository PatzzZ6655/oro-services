import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { portalGroupsFor } from "@/lib/internal/portal-links";

const file=(path:string)=>readFileSync(new URL(`../${path}`,import.meta.url),"utf8");

test("Neon-only old staff bookmarks move to real workflows before any shadow read; hybrid links and historical ledger remain",()=>{
 const pairs=[['jobs','/jobs/list','loadCachedBoard(today)'],['schedule','/jobs/calendar','loadCachedBoard(today)'],['invoices','/jobs/invoices','loadCachedBoard(melbourneToday())']] as const;
 for(const [page,target,read] of pairs){
  const src=file(`src/app/internal/(portal)/platform/${page}/page.tsx`);
  const auth=src.indexOf('await requireUser()');const guard=src.indexOf(`if (neonOnlyOn()) redirect("${target}")`);const load=src.indexOf(read);
  assert.ok(auth>=0&&guard>auth&&load>guard,page);
 }
 const hrefs=(flag:boolean)=>portalGroupsFor(flag).flatMap(group=>group.links.map(link=>link.href));
 assert.ok(hrefs(false).includes('/internal/platform/schedule'));
 assert.ok(hrefs(false).includes('/internal/platform/invoices'));
 assert.ok(!hrefs(true).includes('/internal/platform/schedule'));
 assert.ok(!hrefs(true).includes('/internal/platform/invoices'));
 for(const href of ['/jobs/calendar','/jobs/invoices','/jobs/list','/internal/platform/billing','/internal/platform/feedback','/internal/platform/automations'])assert.ok(hrefs(true).includes(href),href);
});

test("retired shadow mutations and obsolete history cleanup fail closed, independent directory dry run survives",async t=>{
 const keys=['PLATFORM_NEON_ONLY','INTERNAL_ALLOWED_EMAILS','NOTION_TOKEN'];
 const prior=Object.fromEntries(keys.map(k=>[k,process.env[k]]));const oldFetch=globalThis.fetch;
 let actor:string|null='owner@example.test',calls=0;
 Object.assign(process.env,{PLATFORM_NEON_ONLY:'1',INTERNAL_ALLOWED_EMAILS:'owner@example.test',NOTION_TOKEN:'synthetic-fixture-token'});
 globalThis.fetch=async()=>{calls++;throw Error('provider must not be called');};
 try{
  t.mock.module('next/server.js',{namedExports:{connection:async()=>{}}});
  t.mock.module(new URL('../src/lib/auth/current.ts',import.meta.url).href,{namedExports:{currentUser:async()=>actor?{email:actor}:null}});
  const edit=await import('@/app/internal/platform/jobs/edit/route');const status=await import('@/app/internal/platform/jobs/status/route');const invoice=await import('@/app/internal/platform/invoices/record/route');const cleanup=await import('@/app/api/admin/contacts/cleanup/route');
  const req=(body:unknown)=>new Request('http://localhost:3000/fixture',{method:'POST',body:JSON.stringify(body)});
  actor=null;assert.equal((await edit.POST(req({}))).status,401);assert.equal((await invoice.POST(req({}))).status,401);assert.equal((await status.POST(req({}))).status,403);assert.equal((await cleanup.POST(req({history:true}))).status,401);
  actor='owner@example.test';for(const route of [edit,status,invoice])assert.equal((await route.POST(req({}))).status,410);
  const blocked=await cleanup.POST(req({history:true,apply:1,confirm:'fixture',directory:[],people:[]}));assert.equal(blocked.status,410);assert.equal((await blocked.json()).written,false);
  const dry=await cleanup.POST(req({directory:[],people:[]}));assert.equal(dry.status,200);assert.equal((await dry.json()).written,false);
  delete process.env.PLATFORM_NEON_ONLY;
  for(const route of [edit,status,invoice])assert.equal((await route.POST(req({}))).status,400);
  assert.equal(calls,0);
 }finally{globalThis.fetch=oldFetch;for(const k of keys){if(prior[k]===undefined)delete process.env[k];else process.env[k]=prior[k];}}
});
