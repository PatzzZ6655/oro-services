import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { classifyDatabaseTarget, runtimeDatabaseTargetEvidence } from "@/lib/platform/database-target";
import { GET } from "@/app/internal/api/platform/database-target/route";
import { SESSION_COOKIE, signSession } from "@/lib/auth/session";
const hash=(value:string)=>createHash("sha256").update(value).digest("hex");
const pins={working:hash("ep-demo.neon.example"),legacy:hash("ep-legacy.neon.example")};
test("fingerprints known canonical and pooler targets without disclosing any URL component",()=>{
 const working=classifyDatabaseTarget("postgres://neondb_owner:synthetic-secret@ep-demo.neon.example/neondb?sslmode=verify-full",pins);
 assert.deepEqual(working,{target:"working",pooler:false,expectedDatabase:true,expectedOwnerRole:true});
 const legacy=classifyDatabaseTarget("postgresql://other-role:another-secret@ep-legacy-pooler.neon.example/otherdb",pins);
 assert.deepEqual(legacy,{target:"legacy",pooler:true,expectedDatabase:false,expectedOwnerRole:false});
 assert.doesNotMatch(JSON.stringify([working,legacy]),/synthetic-secret|another-secret|ep-demo|ep-legacy|other-role|otherdb|postgres:/);
 assert.equal(classifyDatabaseTarget("postgres://someone@ep-demo.neon.example.evil.invalid/neondb",pins).target,"unknown");
 assert.equal(classifyDatabaseTarget("https://ep-demo.neon.example/neondb",pins).target,"invalid");
 assert.equal(classifyDatabaseTarget("bad-url",pins).target,"invalid");
 assert.equal(classifyDatabaseTarget("postgres://someone@ep-demo.neon.example/neondb?host=ep-legacy.neon.example",pins).target,"invalid");
 assert.equal(classifyDatabaseTarget("postgres://someone@ep-demo.neon.example:1234/neondb",pins).target,"invalid");
 assert.equal(classifyDatabaseTarget(undefined,pins).target,"missing");
});
test("the route reads only fixed config, requires existing signed owner, and cannot connect or write",()=>{
 const result=runtimeDatabaseTargetEvidence({DATABASE_URL:"postgres://someuser:never-print@unknown.example/db",PLATFORM_DATABASE_URL:undefined});
 assert.equal(result.connected,false);assert.equal(result.staff.target,"unknown");assert.equal(result.platform.target,"missing");
 assert.doesNotMatch(JSON.stringify(result),/never-print|someuser|unknown.example/);
 const route=readFileSync(new URL("../src/app/internal/api/platform/database-target/route.ts",import.meta.url),"utf8");
 assert.match(route,/await requireDrawingUser\(request\)/);assert.match(route,/staffRole\(user.email\) !== "owner"/);
 assert.match(route,/private, no-store/);assert.match(route,/noindex, nofollow/);
 assert.doesNotMatch(route,/export async function POST|openBillingQuery|fetch\(|new pg\.|\.query\(|console\./);
});

test("actual signed owner route refuses anonymous, staff, cross-origin and preview",async()=>{
 const old={...process.env};
 Object.assign(process.env,{INTERNAL_SESSION_SECRET:"synthetic-owner-route-secret",INTERNAL_ALLOWED_EMAILS:"owner@example.test,staff@example.test",GOOGLE_CLIENT_ID:"fixture",GOOGLE_CLIENT_SECRET:"fixture",VERCEL_ENV:"preview",VERCEL_GIT_COMMIT_SHA:"a".repeat(40),DATABASE_URL:"postgres://fictional:never-disclose@no-network.example/neondb"});
 const req=(token?:string,origin?:string)=>new Request("https://www.orosvc.com/internal/api/platform/database-target",{headers:{...(token?{cookie:SESSION_COOKIE+"="+encodeURIComponent(token)}:{}),...(origin?{origin}:{})}});
 try{
  const owner=await signSession("owner@example.test"),staff=await signSession("staff@example.test");
  assert.equal((await GET(req())).status,401);assert.equal((await GET(req(staff))).status,403);assert.equal((await GET(req(owner,"https://other.invalid"))).status,403);
  assert.equal((await GET(req(owner))).status,409);
  process.env.VERCEL_ENV="production";
  const response=await GET(req(owner));assert.equal(response.status,200);assert.match(response.headers.get("cache-control")??"",/no-store/);
  const body=await response.text();assert.doesNotMatch(body,/never-disclose|fictional|no-network.example|postgres:\/\//);
  assert.equal(JSON.parse(body).connected,false);assert.equal(JSON.parse(body).deploymentSha,"a".repeat(40));
  process.env.VERCEL_GIT_COMMIT_SHA="bad";assert.equal((await GET(req(owner))).status,409);
 }finally{for(const k of Object.keys(process.env))if(!(k in old))delete process.env[k];Object.assign(process.env,old)}
});
