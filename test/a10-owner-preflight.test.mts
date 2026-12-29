import test from "node:test";
import assert from "node:assert/strict";
import { GET } from "@/app/internal/api/platform/a10-preflight/route";
import { SESSION_COOKIE, signSession } from "@/lib/auth/session";
import { A10_REVIEWED_SKELETON, A10_REVIEWED_SKELETON_SHA } from "@/lib/platform/invoices/a10-reviewed-skeleton";
import { runA10OwnerPreflight } from "@/lib/platform/invoices/a10-owner-preflight";
import { a10Sha256 } from "@/lib/platform/invoices/a10-production-template";
import { draftInvoiceFolder } from "@/lib/platform/billing/invoice-copy";

const env = { VERCEL_ENV: "production" };
const syntheticToken = "synthetic-test-token-not-for-production";
const skeleton = JSON.parse(A10_REVIEWED_SKELETON);
const manifest = JSON.stringify({ ...skeleton, templates: skeleton.templates.map((row:Record<string, unknown>)=>({...row,driveVersion:"100"})) });

test("owner preflight uses the fixed reviewed bytes and reads only source/draft capabilities", async () => {
  const calls: Array<{id:string;method:string;cache?:RequestCache}> = [];
  const fake = (async (input, init) => {
    const url = new URL(String(input));
    const id = decodeURIComponent(url.pathname.split("/").at(-1)!);
    const folder = Object.values(draftInvoiceFolder).some(value=>value===id);
    calls.push({id,method:init?.method??"GET",cache:init?.cache});
    assert.equal(url.hostname,"www.googleapis.com");
    assert.equal(new Headers(init?.headers).get("authorization"),"Bearer "+syntheticToken);
    return Response.json({id,trashed:false,mimeType:folder?"application/vnd.google-apps.folder":"application/vnd.google-apps.document",
      capabilities: folder ? {canAddChildren:true} : {canCopy:true}});
  }) as typeof fetch;
  const result = await runA10OwnerPreflight({env,fetchImpl:fake,tokenReader:async()=>syntheticToken,
    freeze:async (args) => {
      assert.equal(args.rawSkeleton,A10_REVIEWED_SKELETON);
      assert.equal(a10Sha256(args.rawSkeleton),A10_REVIEWED_SKELETON_SHA);
      assert.equal(args.expectedSha256,A10_REVIEWED_SKELETON_SHA);
      await assert.rejects(async()=>args.fetchImpl("https://www.googleapis.com/drive/v3/files/ignored",{method:"POST"}),/Read-only/);
      return {manifest,sha256:a10Sha256(manifest)};
    }});
  assert.equal(result.ok,true);
  assert.equal(result.wrote,false);
  assert.equal(result.candidateCopies,10);
  assert.equal(result.draftFolders,2);
  assert.equal(result.sha256,a10Sha256(manifest));
  assert.equal(calls.length,12);
  assert.ok(calls.every(call=>call.method==="GET"&&call.cache==="no-store"));
  assert.equal(JSON.stringify(result).includes(syntheticToken),false);
});

test("owner preflight refuses Preview, already activated, or changed Price List policy before OAuth", async()=> {
  for(const [overrides,reason] of [
    [{VERCEL_ENV:"preview"},"production_only"],
    [{INVOICE_A10_V4_TEMPLATES_ENABLED:"1"},"activation_must_stay_off"],
    [{PRICE_LIST_TOKEN:"valid-synthetic-token-1234567"},"price_list_policy_changed"],
  ] as const) {
    let tokenCalls=0;
    const result=await runA10OwnerPreflight({env:{...env,...overrides},tokenReader:async()=>{tokenCalls++;return syntheticToken}});
    assert.equal(result.ok,false);
    assert.equal(result.reason,reason);
    assert.equal(tokenCalls,0);
    assert.equal("manifest" in result,false);
  }
});

test("owner preflight fails closed on invalid token or source verification; no raw exception strings",async()=>{
  const missing=await runA10OwnerPreflight({env,tokenReader:async()=>null});
  assert.equal(missing.reason,"drive_unavailable");
  const fail=await runA10OwnerPreflight({env,tokenReader:async()=>syntheticToken,freeze:async()=>{throw Error(syntheticToken)}});
  assert.equal(fail.reason,"candidate_verification_failed");
  assert.equal(JSON.stringify(fail).includes(syntheticToken),false);
  assert.equal("manifest" in fail,false);
});

test("owner preflight denies the mapping if any copy or destination capability is unverified",async()=>{
  const fake=(async(input)=>{
    const id=decodeURIComponent(new URL(String(input)).pathname.split("/").at(-1)!);
    const folder=Object.values(draftInvoiceFolder).some(value=>value===id);
    return Response.json({id,trashed:false,mimeType:folder?"application/vnd.google-apps.folder":"application/vnd.google-apps.document",
      capabilities:folder?{canAddChildren:false}:{canCopy:true}});
  }) as typeof fetch;
  const failed=await runA10OwnerPreflight({env,fetchImpl:fake,tokenReader:async()=>syntheticToken,
    freeze:async()=>({manifest,sha256:a10Sha256(manifest)})});
  assert.equal(failed.ok,false);
  assert.equal(failed.reason,"drive_capability_unverified");
  assert.equal(failed.draftFolders,0);
  assert.equal("manifest" in failed,false);
});

test("actual owner route rejects staff, missing auth, and wrong origin before provider access",async()=>{
  const old={...process.env};
  process.env.INTERNAL_SESSION_SECRET="synthetic-owner-route-test-secret";
  process.env.INTERNAL_ALLOWED_EMAILS="pat.z@orosvc.com,staff@orosvc.com";
  process.env.GOOGLE_CLIENT_ID="synthetic-client";
  process.env.GOOGLE_CLIENT_SECRET="synthetic-secret";
  process.env.VERCEL_ENV="preview";
  const request=(cookie?:string,origin?:string)=>new Request("https://www.orosvc.com/internal/api/platform/a10-preflight",{
    headers:{...(cookie?{cookie:SESSION_COOKIE+"="+encodeURIComponent(cookie)}:{}),...(origin?{origin}:{})}});
  try {
    const owner=await signSession("pat.z@orosvc.com","Pat");
    const staff=await signSession("staff@orosvc.com","Staff");
    assert.equal((await GET(request())).status,401);
    assert.equal((await GET(request(staff))).status,403);
    assert.equal((await GET(request(owner,"https://other.invalid"))).status,403);
    const preview=await GET(request(owner));
    assert.equal(preview.status,409);
    assert.match(preview.headers.get("cache-control")??"",/no-store/);
    assert.equal((await preview.json()).reason,"production_only");
  } finally {
    for(const key of Object.keys(process.env)) if(!(key in old)) delete process.env[key];
    Object.assign(process.env,old);
  }
});
