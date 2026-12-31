import assert from "node:assert/strict";
import test from "node:test";
import { archiveOnce, inspectHeldArchive, archiveManifestHash, shaArchiveBytes, type ArchiveManifest, type ArchiveProvider, type ArchiveLedger, type ArchiveEvent, type ArchiveApproval } from "@/lib/platform/sweep/archive-contract";
import { archiveLedger } from "@/lib/platform/sweep/archive-ledger";
import type { Query } from "@/lib/jobs/queries";
const bytes = new TextEncoder().encode("synthetic file only");
const manifest: ArchiveManifest = { orgId:"demo-org", legalEntityId:"demo-entity-a", scopeId:"demo-job-a", sourceAccountId:"account-a", sourceObjectId:"source-a", sourceRevision:"revision-a", sha256:shaArchiveBytes(bytes), sizeBytes:bytes.length, targetAccountId:"account-a", targetRootId:"root-a", targetFolderId:"folder-a", targetObjectId:"copy-a", mimeType:"text/plain", sharingSha256:"a".repeat(64), filename:"test-file.txt", sensitive:false };
const approvalFor = (m: ArchiveManifest) => ({ ref:"approval-a", approvedBy:"person-a", manifestHash:archiveManifestHash(m), sensitiveConfirmed:false });
function fixture() {
  const reserved = new Set<string>(); const events: ArchiveEvent[] = []; let copies=0;
  const ledger: ArchiveLedger = { async reserve(m) { const key = `${m.orgId}/${m.sourceAccountId}/${m.sourceObjectId}/${m.sourceRevision}`; if(reserved.has(key))return false;reserved.add(key);return true; }, async append(_hash,event){events.push(event);} };
  const provider: ArchiveProvider = { async readSource(m){return {sourceAccountId:m.sourceAccountId,sourceObjectId:m.sourceObjectId,sourceRevision:m.sourceRevision,mimeType:m.mimeType,bytes:new Uint8Array(bytes)};}, async inspectTarget(m){return {...m};}, async createOnly(m,marker){copies++;return {targetAccountId:m.targetAccountId,targetRootId:m.targetRootId,targetFolderId:m.targetFolderId,filename:m.filename,objectId:m.targetObjectId,marker,parents:[m.targetFolderId],trashed:false,mimeType:m.mimeType,sharingSha256:m.sharingSha256,appProperties:{a13Manifest:marker}};}, async readCopy(_m,copy){return {...copy,bytes:new Uint8Array(bytes)};} };
  return {ledger,provider,reserved,events,copies:()=>copies};
}
function run(f: ReturnType<typeof fixture>, m=manifest, approval=approvalFor(m)) { return archiveOnce({manifest:m,approval,verifiedTarget:manifest,ledger:f.ledger,provider:f.provider}); }
test("exact approval, scope and source revision produce one verified copy and register in order",async()=>{
 const f=fixture(); assert.equal(await run(f),"registered");assert.deepEqual(f.events.map(e=>e.state),["copied","verified","registered"]);assert.equal(f.copies(),1);
 assert.equal(await run(f),"already_reserved");assert.equal(f.copies(),1);
});
test("changed target, legal entity, org or source account cannot pass a server allowlist",async()=>{
 for(const m of [{...manifest,targetFolderId:"folder-b"},{...manifest,targetRootId:"root-b"},{...manifest,legalEntityId:"other"},{...manifest,orgId:"other"},{...manifest,sourceAccountId:"other"}]) { const f=fixture();assert.equal(await run(f,m),"blocked");assert.equal(f.copies(),0);assert.equal(f.reserved.size,0); }
});
test("approval cannot be reused for renamed file; sensitive filename or unsafe path fails closed",async()=>{
 const f=fixture();assert.equal(await run(f,{...manifest,filename:"other.txt"},approvalFor(manifest)),"blocked");
 for(const filename of ["../other.txt","a/b.txt","a\\b.txt","file-123456789.txt","passport.pdf","tfn_987654321.pdf","passport_xy9876543.pdf","xy9876543.pdf","my_passport.pdf","driver_licence.pdf","bank_statement_2026.pdf","bsb_987654.pdf"]) assert.equal(await run(f,{...manifest,filename}),"blocked");
 assert.equal(await run(f,{...manifest,sensitive:true}),"blocked");assert.equal(f.copies(),0);
});
test("wrong revision, missing bytes or changed byte hash never reserve or copy",async()=>{
 for(const bad of [{sourceRevision:"revision-b"},{bytes:new Uint8Array(bytes.length)},{bytes:undefined}]) {const f=fixture();const orig=f.provider.readSource; f.provider.readSource=async(m)=>({...await orig(m),...bad}) as Awaited<ReturnType<ArchiveProvider['readSource']>>;assert.equal(await run(f),"blocked");assert.equal(f.reserved.size,0);assert.equal(f.copies(),0);}
});
test("parallel execution calls reserve once before any provider mutation",async()=>{
 const f=fixture();const r=await Promise.all([run(f),run(f),run(f)]);assert.equal(r.filter(x=>x==="registered").length,1);assert.equal(f.copies(),1);
});
test("copy network ambiguity is held and must never trigger automatic second upload",async()=>{
 const f=fixture();const orig=f.provider.createOnly;f.provider.createOnly=async(...args)=>{await orig(...args);throw new Error("secret raw provider error");};assert.equal(await run(f),"unknown");assert.deepEqual(f.events,[{state:"unknown",objectId:null,verifiedSha:null}]);assert.equal(await run(f),"already_reserved");assert.equal(f.copies(),1);
});
test("bad output account, folder, marker or source object ID never registers",async()=>{
 for(const bad of [{objectId:manifest.sourceObjectId},{targetFolderId:"wrong"},{targetAccountId:"wrong"},{marker:"wrong"},{objectId:"other-copy"},{parents:["folder-a","folder-b"]},{trashed:true},{mimeType:"application/vnd.google-apps.document"},{sharingSha256:"b".repeat(64)},{appProperties:{a13Manifest:"wrong"}}]){const f=fixture();const orig=f.provider.createOnly; f.provider.createOnly=async(...args)=>({...await orig(...args),...bad});assert.equal(await run(f),"unknown");assert.equal(f.events[0]?.state,"unknown");assert.equal(await run(f),"already_reserved");}
});
test("verification reads actual bytes; wrong copy object or content stays copied",async()=>{
 for(const bad of [{objectId:"different"},{bytes:new Uint8Array(bytes.length)},{targetRootId:"wrong"},{parents:[] as string[]},{trashed:true},{sharingSha256:"b".repeat(64)}]) { const f=fixture();const orig=f.provider.readCopy; f.provider.readCopy=async(...args)=>({...await orig(...args),...bad});assert.equal(await run(f),"copied");assert.deepEqual(f.events.map(e=>e.state),["copied"]);assert.equal(await run(f),"already_reserved"); }
});
test("ledger commit ambiguity blocks provider mutation and post-copy ledger failure never retries",async()=>{
 const f=fixture();const reserve=f.ledger.reserve; f.ledger.reserve=async(...args)=>{await reserve(...args);throw new Error("network");};assert.equal(await run(f),"unknown");assert.equal(f.copies(),0);
 const g=fixture();g.ledger.append=async()=>{throw new Error("network");};assert.equal(await run(g),"unknown");assert.equal(await run(g),"already_reserved");assert.equal(g.copies(),1);
});
test("SQL adapter binds every manifest and approval field, parameterizes, and verifies reserve acknowledgment",async()=>{
 const calls:{sql:string,params:unknown[]}[]=[];const query:Query=async <T,>(sql:string,params:unknown[]=[])=>{calls.push({sql,params});return (sql.includes("archive_intents")?[{manifest_hash:archiveManifestHash(manifest)}]:[{seq:2}]) as T[];};
 const l=archiveLedger(query);assert.equal(await l.reserve(manifest,approvalFor(manifest)),true);assert.match(calls[0].sql,/ON CONFLICT DO NOTHING/);assert.equal(calls[0].params.length,20);assert.equal(calls[0].sql.includes(manifest.filename),false);await l.append(archiveManifestHash(manifest),{state:"verified",objectId:"copy-a",verifiedSha:manifest.sha256});assert.equal(calls[1].params[1],2);
});


test("runtime approver identifiers must be real strings before any source access",async()=>{
 let reads=0;const f=fixture();const original=f.provider.readSource;f.provider.readSource=async(m)=>{reads++;return original(m);};
 for(const bad of [{ref:undefined},{approvedBy:null},{ref:123},{ref:"ref "}]) assert.equal(await run(f,manifest,{...approvalFor(manifest),...bad} as ArchiveApproval),"blocked");
 assert.equal(reads,0);assert.equal(f.copies(),0);
});
test("pre-generated target ID and MIME/sharing claims are fixed, source ID never valid as a cross-account copy",async()=>{
 for(const change of [{targetObjectId:"copy-b"},{mimeType:"application/pdf"},{sharingSha256:"b".repeat(64)}]){const f=fixture();assert.equal(await run(f,{...manifest,...change},approvalFor(manifest)),"blocked");assert.equal(f.copies(),0);}
 const cross={...manifest,targetAccountId:"account-b"};const f=fixture();const original=f.provider.createOnly;f.provider.createOnly=async(...args)=>({...await original(...args),objectId:cross.sourceObjectId});
 assert.equal(await archiveOnce({manifest:cross,approval:approvalFor(cross),verifiedTarget:cross,ledger:f.ledger,provider:f.provider}),"unknown");assert.equal(f.events[0]?.state,"unknown");
 const g=fixture();const same={...cross,targetObjectId:cross.sourceObjectId};assert.equal(await archiveOnce({manifest:same,approval:approvalFor(same),verifiedTarget:same,ledger:g.ledger,provider:g.provider}),"blocked");assert.equal(g.copies(),0);
});
test("target permission ancestry change before or after durable reserve holds without copying",async()=>{
 const a=fixture();a.provider.inspectTarget=async(m)=>({...m,sharingSha256:"b".repeat(64)});assert.equal(await run(a),"blocked");assert.equal(a.reserved.size,0);
 const b=fixture();let inspections=0;b.provider.inspectTarget=async(m)=>({...m,sharingSha256:++inspections===1?m.sharingSha256:"b".repeat(64)});assert.equal(await run(b),"unknown");assert.equal(b.copies(),0);assert.equal(await run(b),"blocked");
});


test("unknown-copy recovery reads by pre-generated ID only and never creates or registers",async()=>{
 const f=fixture();const result=await inspectHeldArchive({manifest,reservationHash:archiveManifestHash(manifest),verifiedTarget:manifest,provider:f.provider});
 assert.equal(result,"verified_copy");assert.equal(f.copies(),0);assert.equal(f.events.length,0);
 const original=f.provider.readCopy;f.provider.readCopy=async(...args)=>({...await original(...args),objectId:"wrong-object"});
 assert.equal(await inspectHeldArchive({manifest,reservationHash:archiveManifestHash(manifest),verifiedTarget:manifest,provider:f.provider}),"held");
 assert.equal(await inspectHeldArchive({manifest,reservationHash:"b".repeat(64),verifiedTarget:manifest,provider:f.provider}),"held");
 assert.equal(f.copies(),0);assert.equal(f.events.length,0);
});
