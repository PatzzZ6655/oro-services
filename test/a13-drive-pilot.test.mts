import assert from "node:assert/strict";
import test from "node:test";
import { createDrivePilot, createManagedDrivePilot, type ManagedDrivePolicy, type DrivePilotPolicy, type DrivePilotTransport } from "@/lib/platform/sweep/drive-pilot";
import {createDrivePilotHttp} from "@/lib/platform/sweep/drive-pilot-http";
import { archiveOnce, archiveManifestHash, shaArchiveBytes, inspectHeldArchive, type ArchiveCopy, type ArchiveManifest, type ArchiveEvent, type ArchiveLedger } from "@/lib/platform/sweep/archive-contract";

const bytes=new TextEncoder().encode("synthetic test contents only");
const policy:DrivePilotPolicy={orgId:"sandbox-org",legalEntityId:"sandbox-entity",scopeId:"sandbox-pilot",accountId:"permission-owner",accountRootId:"account-root",rootMarker:"a".repeat(64),testRootId:"pilot-root",sourceFolderId:"source-folder",targetFolderId:"target-folder",sourceObjectId:"synthetic-source"};
const targetObjectId="generated-copy-id";
const folderMime="application/vnd.google-apps.folder";
function fake(){
 type Meta=Record<string,unknown>;
 const calls:Parameters<DrivePilotTransport>[0][]=[]; const metadata=new Map<string,Meta>();const permissions=new Map<string,unknown[]>();let postMode="ok",sourceByte:Uint8Array=bytes,copyByte:Uint8Array=bytes,postCount=0,account=policy.accountId;
 function ownerMeta(id:string,mimeType:string,parent?:string):Meta {return {id,mimeType,parents:parent?[parent]:[],trashed:false,shared:false,ownedByMe:true,isAppAuthorized:true,owners:[{permissionId:policy.accountId}],capabilities:{canDownload:true,canAddChildren:true}};}
 for(const [id,parent] of [[policy.accountRootId,undefined],[policy.testRootId,policy.accountRootId],[policy.sourceFolderId,policy.testRootId],[policy.targetFolderId,policy.testRootId]] as const)metadata.set(id,ownerMeta(id,folderMime,parent));
 Object.assign(metadata.get(policy.testRootId)!,{name:"ORO synthetic A13 fixture",isAppAuthorized:true,appProperties:{a13PilotRoot:policy.rootMarker}});
 metadata.set(policy.sourceObjectId,{...ownerMeta(policy.sourceObjectId,"text/plain",policy.sourceFolderId),name:"synthetic.txt",headRevisionId:"source-rev-1",size:String(bytes.length)});
 const own=[{id:policy.accountId,type:"user",role:"owner"}];
 const transport:DrivePilotTransport=async req=>{
  calls.push(req);const u=new URL(req.path,"https://mock.invalid");
  if(req.method==="POST"){
   postCount++;assert.equal(u.pathname,"/upload/drive/v3/files");assert.equal(u.searchParams.get("uploadType"),"multipart");assert.equal(u.searchParams.get("ignoreDefaultVisibility"),"true");
   assert.match(req.contentType??"",/^multipart\/related; boundary=/);
   const body=Buffer.from(req.body??[]).toString("utf8");const meta=JSON.parse(body.split("\r\n\r\n")[1].split("\r\n")[0]);
   assert.equal(meta.id,targetObjectId);assert.deepEqual(meta.parents,[policy.targetFolderId]);assert.equal(meta.mimeType,"text/plain");assert.ok(body.includes("synthetic test contents only"));
   if(metadata.has(meta.id) || postMode==="conflict")return {status:409,json:{}};
   metadata.set(meta.id,{...ownerMeta(meta.id,"text/plain",policy.targetFolderId),name:meta.name,appProperties:meta.appProperties,headRevisionId:"copy-rev-1",size:String(bytes.length)});
   if(postMode==="timeout")throw Error("simulated transport timeout");
   if(postMode==="wrong-id")return {status:200,json:{id:"wrong"}};
   return {status:200,json:{id:meta.id}};
  }
  if(u.pathname==="/drive/v3/about")return {status:200,json:{user:{permissionId:account}}};
  if(u.pathname==="/drive/v3/files/generateIds")return {status:200,json:{ids:[targetObjectId]}};
  if(u.pathname==="/drive/v3/files/root"||u.pathname.includes("/files/"+policy.accountRootId))throw Error("unapproved My Drive root inspection");
  const parts=u.pathname.split("/");const objectId=parts[4];if(!objectId || !metadata.has(objectId))return {status:404};
  if(parts[5]==="permissions")return {status:200,json:{permissions:permissions.get(objectId)??own}};
  if(parts.length===5 && u.searchParams.get("alt")==="media")return {status:200,bytes:objectId===policy.sourceObjectId?new Uint8Array(sourceByte):new Uint8Array(copyByte)};
  if(parts.length===5)return {status:200,json:structuredClone(metadata.get(objectId))};
  throw Error("unexpected endpoint");
 };
 const ledger:ArchiveLedger={async reserve(m){const key=archiveManifestHash(m);if(reserved.has(key))return false;reserved.add(key);return true;},async append(_h,e){events.push(e);}};const reserved=new Set<string>();const events:ArchiveEvent[]=[];
 return {transport,metadata,permissions,ledger,events,calls,postCount:()=>postCount,setPostMode:(x:string)=>postMode=x,setSourceBytes:(x:Uint8Array)=>sourceByte=x,setCopyBytes:(x:Uint8Array)=>copyByte=x,setAccount:(x:string)=>account=x};
}
async function setup(){const f=fake();const provider=createDrivePilot(f.transport,policy);const target=await provider.prepareTarget();const generated=await provider.generateTargetId();assert.equal(generated,targetObjectId);const m:ArchiveManifest={...target,sourceObjectId:policy.sourceObjectId,sourceRevision:"source-rev-1",targetObjectId:generated,mimeType:"text/plain",sizeBytes:bytes.length,sha256:shaArchiveBytes(bytes),sourceFilename:"synthetic.txt",filename:"synthetic-archive.txt",sensitive:false};const approval={ref:"synthetic-approval",approvedBy:"demo-user",manifestHash:archiveManifestHash(m),sensitiveConfirmed:false};return {...f,provider,m,approval,target};}
function run(f:Awaited<ReturnType<typeof setup>>){return archiveOnce({manifest:f.m,approval:f.approval,verifiedTarget:f.target,ledger:f.ledger,provider:f.provider});}
test("mock Drive pilot uses actual account, private ancestry, generated ID, exact binary revision and one create; original remains",async()=>{
 const f=await setup();assert.equal(await run(f),"registered");assert.equal(f.postCount(),1);assert.deepEqual(f.events.map(e=>e.state),["copied","verified","registered"]);
 assert.equal(f.metadata.get(policy.sourceObjectId)?.headRevisionId,"source-rev-1");assert.ok(f.metadata.has(targetObjectId));assert.equal(await run(f),"already_reserved");assert.equal(f.postCount(),1);
 assert.ok(f.calls.some(c=>c.path.includes(`/files/${policy.sourceObjectId}?alt=media`)));assert.ok(f.calls.some(c=>c.path.includes(`/files/${targetObjectId}?alt=media`)));assert.ok(f.calls.every(c=>c.method==="GET"||c.method==="POST"));
});
test("wrong account, shared parent, unexpected parent or grant prevents any copy",async()=>{
 for(const alter of [(f:Awaited<ReturnType<typeof setup>>)=>f.setAccount("different"),(f:Awaited<ReturnType<typeof setup>>)=>f.metadata.get(policy.testRootId)!.shared=true,(f:Awaited<ReturnType<typeof setup>>)=>f.metadata.get(policy.targetFolderId)!.parents=["wrong"],(f:Awaited<ReturnType<typeof setup>>)=>f.permissions.set(policy.testRootId,[{id:policy.accountId,type:"user",role:"owner"},{type:"anyone",role:"reader"}])]){
  const f=await setup();alter(f);assert.equal(await run(f),"blocked");assert.equal(f.postCount(),0);assert.equal(f.events.length,0);
 }
});
test("source revision, source parent, shared source or actual content mismatch stops before copy",async()=>{
 for(const alter of [(f:Awaited<ReturnType<typeof setup>>)=>f.metadata.get(policy.sourceObjectId)!.headRevisionId="changed",(f:Awaited<ReturnType<typeof setup>>)=>f.metadata.get(policy.sourceObjectId)!.parents=[policy.targetFolderId],(f:Awaited<ReturnType<typeof setup>>)=>f.metadata.get(policy.sourceObjectId)!.shared=true,(f:Awaited<ReturnType<typeof setup>>)=>f.setSourceBytes(new Uint8Array(bytes.length))]){
  const f=await setup();alter(f);assert.equal(await run(f),"blocked");assert.equal(f.postCount(),0);
 }
});
test("create conflict and ambiguous timeout reserve once, never overwrite or retry",async()=>{
 for(const mode of ["conflict","timeout","wrong-id"]){const f=await setup();f.setPostMode(mode);assert.equal(await run(f),"unknown");assert.equal(await run(f),"already_reserved");assert.equal(f.postCount(),1);assert.equal(f.events[0]?.state,"unknown");}
});
test("read-only held recovery fetches actual copy metadata and bytes, never echoes expectation, never writes",async()=>{
 const f=await setup();f.setPostMode("timeout");assert.equal(await run(f),"unknown");const read=()=>inspectHeldArchive({manifest:f.m,reservationHash:archiveManifestHash(f.m),verifiedTarget:f.target,provider:f.provider});assert.equal(await read(),"verified_copy");
 f.setCopyBytes(new Uint8Array(bytes.length));assert.equal(await read(),"held");f.setCopyBytes(bytes);
 f.metadata.get(targetObjectId)!.appProperties={a13Manifest:"wrong"};assert.equal(await read(),"held");f.metadata.get(targetObjectId)!.appProperties={a13Manifest:archiveManifestHash(f.m)};
 f.permissions.set(targetObjectId,[{id:policy.accountId,type:"user",role:"owner"},{type:"anyone",role:"reader"}]);assert.equal(await read(),"held");assert.equal(f.postCount(),1);assert.equal(f.events.length,1);
});
test("expected metadata from recovery cannot replace actual GET or authorize another object",async()=>{
 const f=await setup();const expected:ArchiveCopy={objectId:targetObjectId,marker:archiveManifestHash(f.m),targetAccountId:f.m.targetAccountId,targetRootId:f.m.targetRootId,targetFolderId:f.m.targetFolderId,filename:f.m.filename,mimeType:f.m.mimeType,sharingSha256:f.m.sharingSha256,parents:[f.m.targetFolderId],trashed:false,appProperties:{a13Manifest:archiveManifestHash(f.m)}};
 await assert.rejects(f.provider.readCopy(f.m,expected));await assert.rejects(f.provider.readCopy(f.m,{...expected,objectId:"others-file"}));assert.equal(f.postCount(),0);assert.ok(!f.calls.some(c=>c.path.includes("others-file")));
});

test("original changed during copy is held, never automatically copied again",async()=>{
 const f=await setup();const wrapped=createDrivePilot(async request=>{const response=await f.transport(request);if(request.method==="POST")f.metadata.get(policy.sourceObjectId)!.headRevisionId="new-rev";return response;},policy);
 const start=()=>archiveOnce({manifest:f.m,approval:f.approval,verifiedTarget:f.target,ledger:f.ledger,provider:wrapped});
 assert.equal(await start(),"unknown");assert.equal(await start(),"blocked");assert.equal(f.postCount(),1);assert.equal(f.events[0]?.state,"unknown");
});

test("sensitive source passport.txt cannot be archived as synthetic-archive.txt",async()=>{
 const f=await setup();f.metadata.get(policy.sourceObjectId)!.name="passport.txt";
 const m={...f.m,sourceFilename:"passport.txt"};
 const approval={...f.approval,manifestHash:archiveManifestHash(m)};
 assert.equal(await archiveOnce({manifest:m,approval,verifiedTarget:f.target,ledger:f.ledger,provider:f.provider}),"blocked");
 assert.equal(f.postCount(),0);assert.equal(f.events.length,0);assert.equal(f.metadata.has(targetObjectId),false);
});

test("source filename change before or after copy is held and never uploaded twice",async()=>{
 const before=await setup();before.metadata.get(policy.sourceObjectId)!.name="renamed.txt";
 assert.equal(await run(before),"blocked");assert.equal(before.postCount(),0);
 const after=await setup();const wrapped=createDrivePilot(async request=>{const response=await after.transport(request);if(request.method==="POST")after.metadata.get(policy.sourceObjectId)!.name="renamed-after.txt";return response;},policy);
 const start=()=>archiveOnce({manifest:after.m,approval:after.approval,verifiedTarget:after.target,ledger:after.ledger,provider:wrapped});
 assert.equal(await start(),"unknown");assert.equal(await start(),"blocked");assert.equal(after.postCount(),1);
});

test("rename during copy readback stays held and does not register or upload again",async()=>{
 const f=await setup();
 const provider=createDrivePilot(async request=>{
  const response=await f.transport(request);
  const path=new URL(request.path,"https://mock.invalid").pathname;
  if(request.method==="GET" && path===`/drive/v3/files/${targetObjectId}` && new URL(request.path,"https://mock.invalid").searchParams.get("alt")==="media") f.metadata.get(policy.sourceObjectId)!.name="passport.txt";
  return response;
 },policy);
 const result=await archiveOnce({manifest:f.m,approval:f.approval,verifiedTarget:f.target,ledger:f.ledger,provider});
 assert.equal(result,"held");assert.equal(f.postCount(),1);assert.equal(f.events.some(e=>e.state==="registered"),false);
 assert.equal(await archiveOnce({manifest:f.m,approval:f.approval,verifiedTarget:f.target,ledger:f.ledger,provider}),"blocked");
 assert.equal(f.postCount(),1);
 assert.equal(await inspectHeldArchive({manifest:f.m,reservationHash:archiveManifestHash(f.m),verifiedTarget:f.target,provider}),"held");
});

test("rename before register stays held and does not register or upload again",async()=>{
 const f=await setup();
 const ledger:ArchiveLedger={async reserve(m,a){return f.ledger.reserve(m,a);},async append(hash,event){await f.ledger.append(hash,event);if(event.state==="verified")f.metadata.get(policy.sourceObjectId)!.name="passport.txt";}};
 const result=await archiveOnce({manifest:f.m,approval:f.approval,verifiedTarget:f.target,ledger,provider:f.provider});
 assert.equal(result,"held");assert.equal(f.postCount(),1);assert.deepEqual(f.events.map(e=>e.state),["copied","verified"]);
 assert.equal(await archiveOnce({manifest:f.m,approval:f.approval,verifiedTarget:f.target,ledger,provider:f.provider}),"blocked");
 assert.equal(f.postCount(),1);
});

test("rename during read-only recovery stays held and does not upload",async()=>{
 const f=await setup();assert.equal(await run(f),"registered");assert.equal(f.postCount(),1);
 const provider=createDrivePilot(async request=>{
  const response=await f.transport(request);
  const path=new URL(request.path,"https://mock.invalid").pathname;
  if(request.method==="GET" && path===`/drive/v3/files/${targetObjectId}` && new URL(request.path,"https://mock.invalid").searchParams.get("alt")==="media") f.metadata.get(policy.sourceObjectId)!.name="passport.txt";
  return response;
 },policy);
 assert.equal(await inspectHeldArchive({manifest:f.m,reservationHash:archiveManifestHash(f.m),verifiedTarget:f.target,provider}),"held");
 assert.equal(f.postCount(),1);
});

test("current head changed during binary read is blocked without pinning older revision", async()=>{
 const f=await setup();
 const wrapped=createDrivePilot(async request=>{
  const response=await f.transport(request);
  const u=new URL(request.path,"https://mock.invalid");
  if(u.pathname===`/drive/v3/files/${policy.sourceObjectId}`&&u.searchParams.get("alt")==="media")f.metadata.get(policy.sourceObjectId)!.headRevisionId="source-rev-2";
  return response;
 },policy);
 assert.equal(await archiveOnce({manifest:f.m,approval:f.approval,verifiedTarget:f.target,ledger:f.ledger,provider:wrapped}),"blocked");
 assert.equal(f.postCount(),0);
 assert.ok(f.calls.every(c=>!c.path.includes("/revisions/")));
});
test("copy current head changes during readback; never registers or repeats creation",async()=>{
 const f=await setup();
 const wrapped=createDrivePilot(async request=>{
  const response=await f.transport(request);
  const u=new URL(request.path,"https://mock.invalid");
  if(u.pathname===`/drive/v3/files/${targetObjectId}`&&u.searchParams.get("alt")==="media")f.metadata.get(targetObjectId)!.headRevisionId="copy-rev-2";
  return response;
 },policy);
 assert.equal(await archiveOnce({manifest:f.m,approval:f.approval,verifiedTarget:f.target,ledger:f.ledger,provider:wrapped}),"copied");
 assert.equal(f.postCount(),1);
 assert.ok(f.events.every(e=>e.state!=="registered"));
 assert.equal(await archiveOnce({manifest:f.m,approval:f.approval,verifiedTarget:f.target,ledger:f.ledger,provider:wrapped}),"already_reserved");
});

test("fixed HTTP transport carries exact pilot bytes through private boundary, one POST, readback and durable-contract registration",async()=>{
 const f=fake();
 const fetchImpl:typeof fetch=async(input,init)=>{
  const u=new URL(String(input));assert.equal(u.origin,"https://www.googleapis.com");
  assert.equal(init?.redirect,"error");
  const method=init?.method==="POST"?"POST":"GET";
  const headers=new Headers(init?.headers);
  const res=await f.transport({method,path:u.pathname+u.search,contentType:method==="POST"?headers.get("Content-Type")??undefined:undefined,body:method==="POST"?new Uint8Array(init?.body as Uint8Array):undefined});
  if(res.bytes)return new Response(Buffer.from(res.bytes),{status:res.status,headers:{"content-type":"application/octet-stream"}});
  return new Response(JSON.stringify(res.json??{}),{status:res.status,headers:{"content-type":"application/json"}});
 };
 const transport=createDrivePilotHttp({policy,accessToken:"synthetic-test-token",fetchImpl});
 const provider=createDrivePilot(transport,policy), target=await provider.prepareTarget();
 const generated=await provider.generateTargetId();
 const m:ArchiveManifest={...target,sourceObjectId:policy.sourceObjectId,sourceRevision:"source-rev-1",targetObjectId:generated,mimeType:"text/plain",sizeBytes:bytes.length,sha256:shaArchiveBytes(bytes),sourceFilename:"synthetic.txt",filename:"synthetic-archive.txt",sensitive:false};
 const approval={ref:"synthetic-approval",approvedBy:"demo-user",manifestHash:archiveManifestHash(m),sensitiveConfirmed:false};
 const run=()=>archiveOnce({manifest:m,approval,verifiedTarget:target,ledger:f.ledger,provider});
 assert.equal(await run(),"registered");assert.equal(await run(),"already_reserved");assert.equal(f.postCount(),1);
 assert.deepEqual(f.events.map(e=>e.state),["copied","verified","registered"]);
 assert.ok(f.calls.every(x=>!x.path.includes("/revisions/")));
});

test("per-file scope uses only the app-created root, and blocks missing marker, moved or shared root, without inspecting My Drive",async()=>{
 const f=fake();const provider=createDrivePilot(f.transport,policy);
 assert.equal((await provider.prepareTarget()).targetRootId,policy.testRootId);
 assert.ok(f.calls.every(x=>!x.path.includes('/files/root')&&!x.path.includes('/files/'+policy.accountRootId)));
 for(const mutation of [
  (root:Record<string,unknown>)=>{root.appProperties={a13PilotRoot:"b".repeat(64)}},
  (root:Record<string,unknown>)=>{root.isAppAuthorized=false},
  (root:Record<string,unknown>)=>{root.parents=["other-parent"]},
  (root:Record<string,unknown>)=>{root.shared=true},
 ]){
  const bad=fake();mutation(bad.metadata.get(policy.testRootId)!);const p=createDrivePilot(bad.transport,policy);
  await assert.rejects(p.prepareTarget());assert.equal(bad.postCount(),0);
 }
});

test("single archive and read-only recovery remove redundant reads, preserve one create and exact verification",async()=>{
 const f=await setup();
 assert.equal(await run(f),"registered");
 assert.equal(await inspectHeldArchive({manifest:f.m,reservationHash:archiveManifestHash(f.m),verifiedTarget:f.target,provider:f.provider}),"verified_copy");
 assert.equal(f.postCount(),1);
 // Local mock has no setup folder/source writes. Bound the verified workflow
 // without hiding permissions or dropping source/copy read-back.
 assert.ok(f.calls.length<=183,`unexpected repeated provider calls: ${f.calls.length}`);
 assert.ok(f.calls.some(c=>c.path.includes(`/files/${targetObjectId}/permissions`)));
 assert.ok(f.calls.some(c=>c.path.includes(`/files/${policy.sourceObjectId}?alt=media`)));
 assert.ok(f.calls.some(c=>c.path.includes(`/files/${targetObjectId}?alt=media`)));
});

test("managed root is separate from synthetic, exact company and marker, one private reviewed copy",async()=>{
 const f=fake();const mp:ManagedDrivePolicy={...policy,managedRootId:policy.testRootId,legalEntityId:"emoro"};
 const managed=createManagedDrivePilot(f.transport,mp);await assert.rejects(managed.prepareTarget());
 Object.assign(f.metadata.get(policy.testRootId)!,{name:"ORO Emporo Archive",appProperties:{a13ManagedRoot:policy.rootMarker,a13LegalEntity:"emoro"}});await assert.rejects(managed.prepareTarget());
 Object.assign(f.metadata.get(policy.testRootId)!,{name:"ORO Emoro Archive",appProperties:{a13ManagedRoot:policy.rootMarker,a13LegalEntity:"emoro"}});
 await assert.rejects(createDrivePilot(f.transport,policy).prepareTarget());
 const target=await managed.prepareTarget();
 f.metadata.get(policy.sourceObjectId)!.isAppAuthorized=false;await assert.rejects(managed.previewManifest("archive.txt"));f.metadata.get(policy.sourceObjectId)!.isAppAuthorized=true;
 const m=await managed.previewManifest("archive.txt");assert.equal(m.targetObjectId,targetObjectId);assert.equal(m.sha256,shaArchiveBytes(bytes));
 const approval={ref:"approved-manual",approvedBy:"fixture-owner",manifestHash:archiveManifestHash(m),sensitiveConfirmed:false};
 assert.equal(await archiveOnce({manifest:m,approval,verifiedTarget:target,ledger:f.ledger,provider:managed}),"registered");assert.equal(f.postCount(),1);
});

test("managed service requires scoped admission before IO and durable reservation before one POST",async()=>{
 const {previewManagedArchive,executeManagedArchive,recoverManagedArchive}=await import("@/lib/platform/integrations/manual-archive-service");
 const {sealManualProviderApproval}=await import("@/lib/platform/integrations/manual-provider-approval");
 const {attachQueryTransaction}=await import("@/lib/platform/invoices/query-transaction");
 const f=fake();const policyManaged:ManagedDrivePolicy={...policy,managedRootId:policy.testRootId,legalEntityId:"emoro"};
 Object.assign(f.metadata.get(policy.testRootId)!,{name:"ORO Emoro Archive",appProperties:{a13ManagedRoot:policy.rootMarker,a13LegalEntity:"emoro"}});
 let admitted=false,reserved:string|undefined;const events:number[]=[];
 const q:import("@/lib/jobs/queries").Query=async(sql,params=[])=>{
  if(sql.includes("archive_scope_acl"))return [{admitted}] as never[];
  if(sql.includes("INSERT INTO platform.archive_intents")){if(reserved)return [];reserved=String(params[0]);return [{manifest_hash:reserved}] as never[];}
  if(sql.includes("INSERT INTO platform.archive_events")){events.push(Number(params[1]));return [{seq:params[1]}] as never[];}
  if(sql.includes("SELECT manifest_hash FROM platform.archive_intents"))return reserved===params[0]?[{manifest_hash:reserved}] as never[]:[];
  throw Error("Unexpected test query");
 };
 attachQueryTransaction(q,async fn=>fn(q));
 const fetchImpl:typeof fetch=async(url,init)=>{
  const u=new URL(String(url));assert.equal(u.origin,"https://www.googleapis.com");
  if(init?.method==="POST")assert.ok(reserved);
  const r=await f.transport({method:init?.method==="POST"?"POST":"GET",path:u.pathname+u.search,contentType:new Headers(init?.headers).get("content-type")??undefined,body:init?.body?new Uint8Array(init.body as Uint8Array):undefined});
  return new Response(r.bytes?Buffer.from(r.bytes):r.json?JSON.stringify(r.json):null,{status:r.status,headers:{"content-type":r.bytes?"application/octet-stream":"application/json"}});
 };
 let time=1800000000000;
 const c={query:q,attest:async()=>{},actor:"fixture.owner@example.test",policy:policyManaged,accessToken:"fixture-not-credential",fetchImpl,approvalSecret:"fixture-only-secret-for-archive-service",now:()=>time};
 await assert.rejects(previewManagedArchive(c,"archive.txt"));assert.equal(f.calls.length,0);
 admitted=true;const preview=await previewManagedArchive(c,"archive.txt");assert.equal(f.postCount(),0);
 const token=sealManualProviderApproval(preview.approval,c.approvalSecret,time);
 const count=f.calls.length;
 await assert.rejects(executeManagedArchive(c,{...preview.manifest,filename:"changed.txt"},token));assert.equal(f.calls.length,count);
 admitted=false;await assert.rejects(executeManagedArchive(c,preview.manifest,token));assert.equal(f.calls.length,count);
 admitted=true;
 assert.equal(await executeManagedArchive(c,preview.manifest,token),"registered");
 assert.deepEqual(events,[1,2,3]);assert.equal(f.postCount(),1);
 assert.equal(await executeManagedArchive(c,preview.manifest,token),"already_reserved");assert.equal(f.postCount(),1);
 await assert.rejects(recoverManagedArchive(c,preview.manifest,token));
 const recovery=sealManualProviderApproval({...preview.approval,action:"recover"},c.approvalSecret,time);
 assert.equal(await recoverManagedArchive(c,preview.manifest,recovery),"verified_copy");assert.equal(f.postCount(),1);assert.deepEqual(events,[1,2,3]);
 time+=300001;await assert.rejects(recoverManagedArchive(c,preview.manifest,recovery));
 const {archiveBoundSelection}=await import("@/lib/platform/integrations/manual-provider-adapters");
 const {createManualProviderPost}=await import("@/lib/platform/integrations/manual-provider-entry");
 const {signJobsSession,JOBS_COOKIE}=await import("@/lib/jobs-app/session");
 process.env.JOBS_SESSION_SECRET="fixture-only-session-secret";process.env.JOBS_ALLOWED_EMAILS=c.actor;process.env.INTERNAL_ALLOWED_EMAILS=c.actor;
 const cookie=JOBS_COOKIE+"="+await signJobsSession(c.actor);
 const adapter=archiveBoundSelection({actor:c.actor,orgId:policyManaged.orgId,scopeId:policyManaged.scopeId,legalEntityId:policyManaged.legalEntityId,sourceObjectId:policyManaged.sourceObjectId,filename:preview.manifest.filename,recoveryManifest:preview.manifest,getContext:async()=>c});
 const post=createManualProviderPost({enabled:()=>true,secret:()=>c.approvalSecret,now:()=>time,resolve:async(actor,s)=>actor===c.actor&&s.lane==="archive"&&s.business==="emoro"&&s.selectionId==="exact-fixture"?adapter:null});
 const base={action:"preview",lane:"archive",business:"emoro",selectionId:"exact-fixture"};
 const req=(body:unknown)=>new Request("https://fixture.example.test/jobs/api/provider-review",{method:"POST",headers:{origin:"https://fixture.example.test",cookie,"content-type":"application/json"},body:JSON.stringify(body)});
 const pr=await (await post(req(base))).json();assert.equal(pr.display.destination,"Verify existing private copy only");
 const result=await (await post(req({...base,action:"confirm",review:pr.review,token:pr.token}))).json();
 assert.equal(result.state,"verified_copy");assert.equal(result.ok,true);assert.equal(f.postCount(),1);assert.deepEqual(events,[1,2,3]);
});
