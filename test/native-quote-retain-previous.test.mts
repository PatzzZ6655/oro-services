import test from "node:test";
import assert from "node:assert/strict";
import { createVerifiedNativeQuotePdf } from "@/lib/platform/drive/native-quote-retained-pdf";
const pdf="%PDF-1.7\n"+"synthetic fixture ".repeat(12);

test("native quote export verifier runs before uploading and keeps every previous PDF",async()=>{
 const calls:string[]=[];
 const fakeFetch:typeof fetch=async(input,init)=>{
   const url=String(input),method=init?.method??"GET";calls.push(method);
   if(url.includes("/export"))return new Response(pdf,{status:200});
   if(url.includes("/upload/"))return Response.json({id:"synthetic-new-pdf"});
   if(method==="PATCH")throw Error("native previous versions must remain");
   return Response.json({files:[{id:"old-pdf",name:"Synthetic quote.pdf"}]});
 };
 await assert.rejects(createVerifiedNativeQuotePdf({token:"fixture",docId:"synthetic-doc",title:"Synthetic quote",business:"emoro",fetchImpl:fakeFetch,verifyExport:async()=>{throw Error("mismatch")}}),/mismatch/);
 assert.deepEqual(calls,["GET"]);calls.length=0;
 const result=await createVerifiedNativeQuotePdf({token:"fixture",docId:"synthetic-doc",title:"Synthetic quote",business:"emoro",fetchImpl:fakeFetch,verifyExport:async bytes=>{assert.equal(bytes[0],0x25);calls.push("VERIFIED")}});
 assert.equal(result.fileId,"synthetic-new-pdf");assert.equal(result.trashed,0);assert.equal(result.retained,0);
 assert.ok(calls.indexOf("VERIFIED")<calls.indexOf("POST"));assert.equal(calls.includes("PATCH"),false);
});
