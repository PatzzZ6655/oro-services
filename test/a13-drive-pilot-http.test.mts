import {archiveManifestHash,shaArchiveBytes,type ArchiveManifest} from "@/lib/platform/sweep/archive-contract";
import assert from "node:assert/strict";
import test from "node:test";
import {createDrivePilotHttp,createManagedDriveHttp} from "@/lib/platform/sweep/drive-pilot-http";
import type {DrivePilotPolicy,DrivePilotTransport,ManagedDrivePolicy} from "@/lib/platform/sweep/drive-pilot";

const policy:DrivePilotPolicy={orgId:"synthetic",legalEntityId:"demo",scopeId:"pilot",accountId:"owner-id",accountRootId:"root-id",rootMarker:"a".repeat(64),testRootId:"test-id",sourceFolderId:"source-folder",targetFolderId:"target-folder",sourceObjectId:"source-id"};
const target="target-generated";
const idsRequest={method:"GET",path:"/drive/v3/files/generateIds?count=1&space=drive&type=files"} as const;
const makeJson=(obj:unknown)=>new Response(JSON.stringify(obj),{headers:{"content-type":"application/json"}});
const boundary="oro-a13-"+"a".repeat(36);
function post(overrides:Record<string,unknown>={}):Parameters<DrivePilotTransport>[0]{
 const metadata={id:target,name:"synthetic.txt",mimeType:"text/plain",parents:[policy.targetFolderId],appProperties:{a13Manifest:"a".repeat(64)},...overrides};
 return {method:"POST",path:"/upload/drive/v3/files?uploadType=multipart&fields=id&ignoreDefaultVisibility=true",contentType:`multipart/related; boundary=${boundary}`,body:Buffer.from(`--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${JSON.stringify(metadata)}\r\n--${boundary}\r\nContent-Type: text/plain\r\n\r\nsynthetic\r\n--${boundary}--\r\n`)};
}
function fixture(response:(url:URL,request:RequestInit)=>Promise<Response>=async (u)=>u.pathname.endsWith("generateIds")?makeJson({ids:[target]}):makeJson({id:target})){
 const called:{url:URL,request:RequestInit}[]=[];
 const fetchImpl:typeof fetch=async (u,request)=>{const url=new URL(String(u));called.push({url,request:request!});return response(url,request!);};
 return {called,transport:createDrivePilotHttp({policy,accessToken:"synthetic-test-not-a-credential",fetchImpl}),fetchImpl};
}
test("transport accepts exact endpoints and synthetic content, only one create per generation",async()=>{
 const f=fixture();await f.transport({method:"GET",path:"/drive/v3/about?fields=user%28permissionId%29"});await f.transport(idsRequest);
 await f.transport(post());await assert.rejects(f.transport(post()));await assert.rejects(f.transport(idsRequest));
 assert.equal(f.called.filter(x=>x.request.method==="POST").length,1);
 assert.ok(f.called.every(x=>x.url.origin==="https://www.googleapis.com"&&x.request.redirect==="error"&&x.request.cache==="no-store"));
});
test("off-scope objects, host changes, unsafe path and query, root download and update prohibited before network",async()=>{
 const f=fixture();
 const requests=[
 {method:"GET",path:"https://evil.invalid/drive/v3/about?fields=user(permissionId)"},
 {method:"GET",path:"//evil.invalid/drive/v3/about?fields=user(permissionId)"},
 {method:"GET",path:"/drive/v3/files/other-id?alt=media"},
 {method:"GET",path:"/drive/v3/files/root-id?alt=media"},
 {method:"GET",path:"/drive/v3/files/source-folder?alt=media"},
 {method:"GET",path:"/drive/v3/files/source-id?alt=media&alt=media"},
 {method:"GET",path:"/drive/v3/files/source-id?alt=media&acknowledgeAbuse=true"},
 {method:"GET",path:"/drive/v3/files/other-id/../source-id?alt=media"},
 {method:"GET",path:"/drive/v3/files/%73ource-id?alt=media"},
 {method:"PATCH",path:"/drive/v3/files/source-id"},
 post(),
 ] as Parameters<DrivePilotTransport>[0][];
 for(const request of requests)await assert.rejects(f.transport(request));
 assert.equal(f.called.length,0);
});
test("generated target cannot be original/parent/other ID; multipart refuses other destination, sensitive name and extra privileges",async()=>{
 const f=fixture();await f.transport(idsRequest);
 for(const override of [{id:"other-id"},{id:policy.sourceObjectId},{parents:["other-folder"]},{name:"passport.txt"},{writersCanShare:true},{appProperties:{a13Manifest:"bad"}}])await assert.rejects(f.transport(post(override)));
 assert.equal(f.called.length,1);
 const invalid=fixture(async()=>makeJson({ids:[policy.sourceObjectId]}));await assert.rejects(invalid.transport(idsRequest));await assert.rejects(invalid.transport(post()));
});
test("lost create response never automatically retries or makes second POST",async()=>{
 const f=fixture(async(_u,r)=>{if(r.method==="POST")throw new Error("ambiguous");return makeJson({ids:[target]});});
 await f.transport(idsRequest);await assert.rejects(f.transport(post()));await assert.rejects(f.transport(post()));assert.equal(f.called.filter(x=>x.request.method==="POST").length,1);
});
test("recovery mode reads only bound target and rejects create or generate",async()=>{
 const f=fixture();const t=createDrivePilotHttp({policy,accessToken:"synthetic-token",recoveryTargetId:target,fetchImpl:f.fetchImpl});
 await t({method:"GET",path:`/drive/v3/files/${target}?alt=media`});await assert.rejects(t(post()));await assert.rejects(t(idsRequest));assert.equal(f.called.length,1);
});
test("bounded binary body rejects advertised or streamed oversize, malformed JSON, redirects and non-200",async()=>{
 const request={method:"GET",path:"/drive/v3/files/source-id?alt=media"} as const;
 const huge=fixture(async()=>new Response("tiny",{headers:{"content-length":"99999999"}}));await assert.rejects(huge.transport(request));
 const stream=fixture(async()=>new Response(new ReadableStream({start(c){for(let i=0;i<6;i++)c.enqueue(new Uint8Array(1024*1024));c.close();}})));await assert.rejects(stream.transport(request));
 const malformed=fixture(async()=>new Response("not-json",{headers:{"content-type":"application/json"}}));await assert.rejects(malformed.transport(idsRequest));
 const redirect=fixture(async()=>new Response(null,{status:302,headers:{location:"https://evil.invalid"}}));assert.equal((await redirect.transport(request)).status,302);assert.equal(redirect.called.length,1);
 const denied=fixture(async()=>new Response("private provider error",{status:403}));assert.deepEqual(await denied.transport(request),{status:403});
});

test("per-file transport rejects both My Drive root alias and resolved parent identity before any network call",async()=>{
 const f=fixture();const fields="id,name,mimeType,parents,trashed,shared,ownedByMe,owners(permissionId),driveId,headRevisionId,size,appProperties,isAppAuthorized,capabilities(canDownload,canAddChildren)";
 for(const id of ["root",policy.accountRootId]){
  await assert.rejects(f.transport({method:"GET",path:"/drive/v3/files/"+id+"?"+new URLSearchParams({fields})}));
  await assert.rejects(f.transport({method:"GET",path:"/drive/v3/files/"+id+"/permissions?"+new URLSearchParams({fields:"nextPageToken,permissions(id,type,role,deleted,allowFileDiscovery)",pageSize:"100"})}));
 }
 assert.equal(f.called.length,0);
});

test("managed preview has no POST; approved execution pins preallocated ID, bytes, filename and manifest across requests",async()=>{
 const f=fixture(),managed:ManagedDrivePolicy={...policy,managedRootId:policy.testRootId,legalEntityId:"emoro"};
 const m:ArchiveManifest={orgId:managed.orgId,legalEntityId:managed.legalEntityId,scopeId:managed.scopeId,sourceAccountId:managed.accountId,sourceObjectId:managed.sourceObjectId,sourceRevision:"rev1",sha256:shaArchiveBytes(new TextEncoder().encode("synthetic")),sizeBytes:9,targetAccountId:managed.accountId,targetRootId:managed.managedRootId,targetFolderId:managed.targetFolderId,targetObjectId:target,mimeType:"text/plain",sharingSha256:"a".repeat(64),sourceFilename:"source.txt",filename:"synthetic.txt",sensitive:false};
 const preview=createManagedDriveHttp({policy:managed,accessToken:"fixture-only",fetchImpl:f.fetchImpl,mode:"preview"});
 await preview(idsRequest);await assert.rejects(preview(post({appProperties:{a13Manifest:archiveManifestHash(m)}})));
 const exec=createManagedDriveHttp({policy:managed,accessToken:"fixture-only",fetchImpl:f.fetchImpl,mode:"execute",approvedManifest:m});
 await assert.rejects(exec(idsRequest));await assert.rejects(exec(post({appProperties:{a13Manifest:"a".repeat(64)}})));
 await assert.rejects(exec(post({name:"different.txt",appProperties:{a13Manifest:archiveManifestHash(m)}})));
 const valid=post({appProperties:{a13Manifest:archiveManifestHash(m)}});const wrong={...valid,body:Buffer.from(Buffer.from(valid.body!).toString().replace("\r\nsynthetic\r\n","\r\nwrongdata\r\n"))};
 await assert.rejects(exec(wrong));await exec(valid);await assert.rejects(exec(valid));
 const recovery=createManagedDriveHttp({policy:managed,accessToken:"fixture-only",fetchImpl:f.fetchImpl,mode:"recover",approvedManifest:m});await assert.rejects(recovery(valid));
 assert.equal(f.called.filter(x=>x.request.method==="POST").length,1);
});
