import test from "node:test";
import assert from "node:assert/strict";
const job="a".repeat(32);
test("N2 active ordinary voucher preserves real legacy route, held job and ambiguous native result never replay",async t=>{
 let held=false,active=true,native:"null"|"error"|"success"="null",nativeCalls=0,legacyCalls=0;
 t.mock.module(new URL("../src/lib/platform/cutover/n2-automation.ts",import.meta.url).href,{namedExports:{openN2AutomationGuard:async()=>active?async()=>held:null}});
 t.mock.module(new URL("../src/lib/platform/vouchers/run.ts",import.meta.url).href,{namedExports:{redeemNativeVoucher:async()=>{nativeCalls++;if(native==="error")throw Error("result uncertain");return native==="null"?null:{status:200,body:{ok:true,source:"native"}}}}});
 t.mock.module(new URL("../src/lib/jobs-app/webhooks.ts",import.meta.url).href,{namedExports:{applyVoucher:async()=>{legacyCalls++;return {status:200,body:{ok:true,source:"legacy"}}}}});
 t.mock.module(new URL("../src/lib/jobs-app/guard.ts",import.meta.url).href,{namedExports:{requireJobsUser:async()=>null,jobsJson:(body:unknown,status=200)=>Response.json(body,{status})}});
 const {POST}=await import("@/app/jobs/api/voucher/route");
 const req=()=>new Request("https://example.test/jobs/api/voucher",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({jobRef:job,code:"SYNTHETIC",business:"emoro"})});
 const first=await POST(req());assert.equal(first.status,200);assert.equal((await first.json()).source,"legacy");assert.equal(legacyCalls,1);
 held=true;assert.equal((await POST(req())).status,409);assert.equal(nativeCalls,1);assert.equal(legacyCalls,1);
 held=false;native="error";assert.equal((await POST(req())).status,503);assert.equal(legacyCalls,1);
 native="success";const own=await POST(req());assert.equal((await own.json()).source,"native");assert.equal(legacyCalls,1);
 active=false;native="null";assert.equal((await (await POST(req())).json()).source,"legacy");assert.equal(legacyCalls,2);
});
