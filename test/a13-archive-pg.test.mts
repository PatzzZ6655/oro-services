import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { openIsolatedPg, isolatedPgUrl } from "./isolated-pg";
import { archiveManifestHash,shaArchiveBytes,type ArchiveManifest } from "@/lib/platform/sweep/archive-contract";
import { archiveLedger } from "@/lib/platform/sweep/archive-ledger";

test("A13 real isolated PostgreSQL reservation and immutable transition gates",async()=>{
 assert.ok(["127.0.0.1","localhost","[::1]"].includes(new URL(isolatedPgUrl()).hostname),"A13 test refuses non-loopback Postgres");
 const db=await openIsolatedPg({lifecycle:false,migrations:[]});
 try {
  const sql=readFileSync(new URL("../db/migrations/075_a13_archive_contract.sql",import.meta.url),"utf8");
  await assert.rejects(db.pool.query(sql),/isolated-only/);
  const client=await db.pool.connect();try{await client.query("BEGIN");await client.query("SET LOCAL oro.a13_isolated_approved='1'");await client.query(sql);await client.query("COMMIT");}catch(e){await client.query("ROLLBACK");throw e;}finally{client.release();}
  const bytes=new TextEncoder().encode("synthetic fixture");const m:ArchiveManifest={orgId:"org-a",legalEntityId:"entity-a",scopeId:"scope-a",sourceAccountId:"acct-a",sourceObjectId:"source-a",sourceRevision:"v1",sha256:shaArchiveBytes(bytes),sizeBytes:bytes.length,targetAccountId:"acct-a",targetRootId:"root-a",targetFolderId:"folder-a",targetObjectId:"copy-a",mimeType:"text/plain",sharingSha256:"a".repeat(64),filename:"sample.txt",sensitive:false};
  const a={ref:"approve-a",approvedBy:"operator-a",manifestHash:archiveManifestHash(m),sensitiveConfirmed:false};const l=archiveLedger(db.query);
  const result=await Promise.all([l.reserve(m,a),l.reserve(m,a)]);assert.equal(result.filter(Boolean).length,1);
  const alt={...m,sourceObjectId:"other-source",targetObjectId:"other-copy"};assert.equal(await l.reserve(alt,{...a,ref:"approve-b",manifestHash:archiveManifestHash(alt)}),false);
  await assert.rejects(l.append(a.manifestHash,{state:"registered",objectId:"copy-a",verifiedSha:m.sha256}));
  await assert.rejects(l.append(a.manifestHash,{state:"copied",objectId:m.sourceObjectId,verifiedSha:null}));
  await l.append(a.manifestHash,{state:"copied",objectId:"copy-a",verifiedSha:null});
  await assert.rejects(l.append(a.manifestHash,{state:"verified",objectId:"copy-a",verifiedSha:"0".repeat(64)}));
  await assert.rejects(l.append(a.manifestHash,{state:"verified",objectId:"copy-b",verifiedSha:m.sha256}));
  await l.append(a.manifestHash,{state:"verified",objectId:"copy-a",verifiedSha:m.sha256});
  await l.append(a.manifestHash,{state:"registered",objectId:"copy-a",verifiedSha:m.sha256});
  await assert.rejects(db.query("UPDATE platform.archive_intents SET filename='different.txt'"),/immutable/);
  await assert.rejects(db.query("DELETE FROM platform.archive_events"),/immutable/);
  await assert.rejects(db.query("TRUNCATE platform.archive_events"),/immutable/);
  assert.deepEqual(await db.query("SELECT state FROM platform.archive_events ORDER BY seq"),[{state:"copied"},{state:"verified"},{state:"registered"}]);
  const hold={...m,scopeId:"scope-hold",sourceObjectId:"source-hold",targetObjectId:"copy-hold"};const holdHash=archiveManifestHash(hold);assert.equal(await l.reserve(hold,{...a,ref:"approve-hold",manifestHash:holdHash}),true);
  const cross={...m,legalEntityId:"entity-b",scopeId:"scope-b",sourceAccountId:"acct-b",sourceObjectId:"source-b",targetAccountId:"acct-b"};
  assert.equal(await l.reserve(cross,{...a,ref:"approve-cross",manifestHash:archiveManifestHash(cross)}),false);
  const crossOwn={...cross,targetObjectId:"copy-cross"};const crossHash=archiveManifestHash(crossOwn);assert.equal(await l.reserve(crossOwn,{...a,ref:"approve-cross",manifestHash:crossHash}),true);
  await assert.rejects(l.append(crossHash,{state:"copied",objectId:"copy-a",verifiedSha:null}));
  await assert.rejects(l.append(crossHash,{state:"copied",objectId:crossOwn.sourceObjectId,verifiedSha:null}));
  const ws={...m,sourceObjectId:"source-extra ",scopeId:"scope-extra",targetObjectId:"copy-extra"};await assert.rejects(l.reserve(ws,{...a,ref:"approve-ws",manifestHash:archiveManifestHash(ws)}),/check constraint/);
  const bad={...ws,sourceObjectId:"source-extra"};await assert.rejects(l.reserve(bad,{...a,ref:"approve-ws ",manifestHash:archiveManifestHash(bad)}),/check constraint/);
  const same={...crossOwn,sourceObjectId:"source-cross-alias",targetObjectId:"source-cross-alias",sourceAccountId:"source-account",scopeId:"different-scope"};await assert.rejects(l.reserve(same,{...a,ref:"approve-alias",manifestHash:archiveManifestHash(same)}),/check constraint/);
  await l.append(holdHash,{state:"unknown",objectId:null,verifiedSha:null});
  await assert.rejects(l.append(holdHash,{state:"copied",objectId:"different-copy",verifiedSha:null}));
  await assert.rejects(l.append(holdHash,{state:"verified",objectId:"different-copy",verifiedSha:hold.sha256}));
  assert.equal(await l.reserve(hold,{...a,ref:"approve-retry",manifestHash:holdHash}),false);
  await assert.rejects(db.query("TRUNCATE platform.archive_intents, platform.archive_events"),/immutable/);
 }finally{await db.close();}
});
