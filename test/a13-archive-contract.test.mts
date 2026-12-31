import assert from "node:assert/strict";
import test from "node:test";
import { archiveOnce, archiveManifestHash, shaArchiveBytes, type ArchiveManifest, type ArchiveProvider, type ArchiveLedger, type ArchiveEvent } from "@/lib/platform/sweep/archive-contract";
import { archiveLedger } from "@/lib/platform/sweep/archive-ledger";
import type { Query } from "@/lib/jobs/queries";
const bytes = new TextEncoder().encode("synthetic file only");
const manifest: ArchiveManifest = { orgId:"demo-org", legalEntityId:"demo-entity-a", scopeId:"demo-job-a", sourceAccountId:"account-a", sourceObjectId:"source-a", sourceRevision:"revision-a", sha256:shaArchiveBytes(bytes), sizeBytes:bytes.length, targetAccountId:"account-a", targetRootId:"root-a", targetFolderId:"folder-a", filename:"test-file.txt", sensitive:false };
const approvalFor = (m: ArchiveManifest) => ({ ref:"approval-a", approvedBy:"person-a", manifestHash:archiveManifestHash(m), sensitiveConfirmed:false });
function fixture() {
  const reserved = new Set<string>(); const events: ArchiveEvent[] = []; let copies=0;
  const ledger: ArchiveLedger = { async reserve(m) { const key = `${m.orgId}/${m.sourceAccountId}/${m.sourceObjectId}/${m.sourceRevision}`; if(reserved.has(key))return false;reserved.add(key);return true; }, async append(_hash,event){events.push(event);} };
  const provider: ArchiveProvider = { async readSource(m){return {sourceAccountId:m.sourceAccountId,sourceObjectId:m.sourceObjectId,sourceRevision:m.sourceRevision,bytes:new Uint8Array(bytes)};}, async createOnly(m,marker){copies++;return {targetAccountId:m.targetAccountId,targetRootId:m.targetRootId,targetFolderId:m.targetFolderId,filename:m.filename,objectId:"copy-a",marker};}, async readCopy(_m,copy){return {...copy,bytes:new Uint8Array(bytes)};} };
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
 for(const filename of ["../other.txt","a/b.txt","a\\b.txt","file-123456789.txt","passport.pdf"]) assert.equal(await run(f,{...manifest,filename}),"blocked");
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
 for(const bad of [{objectId:manifest.sourceObjectId},{targetFolderId:"wrong"},{targetAccountId:"wrong"},{marker:"wrong"}]){const f=fixture();const orig=f.provider.createOnly; f.provider.createOnly=async(...args)=>({...await orig(...args),...bad});assert.equal(await run(f),"unknown");assert.equal(f.events[0]?.state,"unknown");assert.equal(await run(f),"already_reserved");}
});
test("verification reads actual bytes; wrong copy object or content stays copied",async()=>{
 for(const bad of [{objectId:"different"},{bytes:new Uint8Array(bytes.length)},{targetRootId:"wrong"}]) { const f=fixture();const orig=f.provider.readCopy; f.provider.readCopy=async(...args)=>({...await orig(...args),...bad});assert.equal(await run(f),"copied");assert.deepEqual(f.events.map(e=>e.state),["copied"]);assert.equal(await run(f),"already_reserved"); }
});
test("ledger commit ambiguity blocks provider mutation and post-copy ledger failure never retries",async()=>{
 const f=fixture();const reserve=f.ledger.reserve; f.ledger.reserve=async(...args)=>{await reserve(...args);throw new Error("network");};assert.equal(await run(f),"unknown");assert.equal(f.copies(),0);
 const g=fixture();g.ledger.append=async()=>{throw new Error("network");};assert.equal(await run(g),"unknown");assert.equal(await run(g),"already_reserved");assert.equal(g.copies(),1);
});
test("SQL adapter binds every manifest and approval field, parameterizes, and verifies reserve acknowledgment",async()=>{
 const calls:{sql:string,params:unknown[]}[]=[];const query:Query=async <T,>(sql:string,params:unknown[]=[])=>{calls.push({sql,params});return (sql.includes("archive_intents")?[{manifest_hash:archiveManifestHash(manifest)}]:[{seq:2}]) as T[];};
 const l=archiveLedger(query);assert.equal(await l.reserve(manifest,approvalFor(manifest)),true);assert.match(calls[0].sql,/ON CONFLICT DO NOTHING/);assert.equal(calls[0].params.length,17);assert.equal(calls[0].sql.includes(manifest.filename),false);await l.append(archiveManifestHash(manifest),{state:"verified",objectId:"copy-a",verifiedSha:manifest.sha256});assert.equal(calls[1].params[1],2);
});
