import test from "node:test";
import assert from "node:assert/strict";
import { GET } from "@/app/internal/api/platform/n2-preflight/route";
import { SESSION_COOKIE, signSession } from "@/lib/auth/session";
import { runN2OwnerPreflight } from "@/lib/platform/cutover/n2-owner-preflight";
import { N2_WORKING_TARGET,N2_PREVIOUS_MIGRATION,N2_PREVIOUS_SHA256 } from "@/lib/platform/cutover/n2-formal-schema";
import type { Query } from "@/lib/jobs/queries";
import { scheduleBillingTee } from "@/lib/platform/billing/schedule";

const env={VERCEL_ENV:"production",VERCEL_GIT_COMMIT_SHA:"a".repeat(40)};
const correct={...N2_WORKING_TARGET,host:"192.0.2.1"};
const secret="synthetic-private-error";
function fixture(options:{identity?:object;present?:boolean;badPrior?:boolean}={}){
 const calls:string[]=[];
 const query:Query=async(sql)=>{
  calls.push(sql);assert.match(sql,/^SELECT /);
  if(sql.includes("current_setting('neon.branch_id'"))return [options.identity??correct] as never[];
  if(sql.includes("schema_migrations"))return [{migration_id:N2_PREVIOUS_MIGRATION,checksum:options.badPrior?"bad":N2_PREVIOUS_SHA256}] as never[];
  if(sql.includes("to_regclass"))return [{present:options.present??false}] as never[];
  throw Error(secret);
 };
 return {calls,open:async()=>({query,branch:N2_WORKING_TARGET.branch})};
}
test("actual N2 connection factory evidence is scope-limited, read-only and does not disclose identity strings",async()=>{
 const f=fixture();const result=await runN2OwnerPreflight({env,open:f.open});
 assert.deepEqual(result,{ok:true,wrote:false,identityVerified:true,deploymentSha:env.VERCEL_GIT_COMMIT_SHA,authorityEnabled:false,aggregatesEnabled:false,registry:"not_installed"});
 assert.equal(f.calls.length,3);assert.ok(!JSON.stringify(result).includes(N2_WORKING_TARGET.project));
});
test("N2 preflight rejects preview, malformed deployment, mismatched flags, wrong identity, partial schema, and unknown errors",async()=>{
 for(const patch of [{VERCEL_ENV:"preview"},{VERCEL_GIT_COMMIT_SHA:"bad"},{PLATFORM_N2_AGGREGATES_ENABLED:"1"}]){
  const f=fixture();assert.equal((await runN2OwnerPreflight({env:{...env,...patch},open:f.open})).ok,false);assert.equal(f.calls.length,0);
 }
 for(const f of [fixture({identity:{...correct,endpoint:null}}),fixture({present:true}),fixture({badPrior:true})])assert.equal((await runN2OwnerPreflight({env,open:f.open})).ok,false);
 const rejected=await runN2OwnerPreflight({env,open:async()=>{throw Error(secret)}});assert.equal(rejected.ok,false);assert.ok(!JSON.stringify(rejected).includes(secret));
 assert.equal((await runN2OwnerPreflight({env:{...env,PLATFORM_N2_AUTHORITY_REQUIRED:"1",PLATFORM_N2_AGGREGATES_ENABLED:"1"},open:fixture().open})).ok,false);
});
test("N2 actual route checks owner and origin first, then production-only",async()=>{
 const old={...process.env}; Object.assign(process.env,{INTERNAL_SESSION_SECRET:"synthetic-owner-route-secret",INTERNAL_ALLOWED_EMAILS:"pat.z@orosvc.com,staff@orosvc.com",GOOGLE_CLIENT_ID:"synthetic",GOOGLE_CLIENT_SECRET:"synthetic",VERCEL_ENV:"preview"});
 const req=(cookie?:string,origin?:string)=>new Request("https://www.orosvc.com/internal/api/platform/n2-preflight",{headers:{...(cookie?{cookie:SESSION_COOKIE+"="+encodeURIComponent(cookie)}:{}),...(origin?{origin}:{})}});
 try{
  const owner=await signSession("pat.z@orosvc.com","Pat"),staff=await signSession("staff@orosvc.com","Staff");
  assert.equal((await GET(req())).status,401);assert.equal((await GET(req(staff))).status,403);assert.equal((await GET(req(owner,"https://other.invalid"))).status,403);
  const p=await GET(req(owner));assert.equal(p.status,409);assert.match(p.headers.get("cache-control")??"",/no-store/);assert.equal((await p.json()).reason,"production_only");
 }finally{for(const k of Object.keys(process.env))if(!(k in old))delete process.env[k];Object.assign(process.env,old)}
});
test("billing after callback returns a pending promise; fallback awaits completion, never detaches writes",async()=>{
 let release!:()=>void;let done=false; let cb:(()=>Promise<void>)|undefined;
 const p=new Promise<void>(resolve=>{release=resolve});
 await scheduleBillingTee(async()=>{await p;done=true},((work:()=>Promise<void>)=>{cb=work}) as never);
 assert.equal(done,false);assert.ok(cb);const pending=cb();assert.ok(pending instanceof Promise);assert.equal(done,false);release();await pending;assert.equal(done,true);
 let release2!:()=>void;let done2=false;const p2=new Promise<void>(resolve=>{release2=resolve});
 const fallback=scheduleBillingTee(async()=>{await p2;done2=true},(()=>{throw Error("no request scope")}) as never);
 assert.equal(done2,false);release2();await fallback;assert.equal(done2,true);
});
