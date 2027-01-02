import assert from "node:assert/strict";
import {randomBytes} from "node:crypto";
import {readFileSync} from "node:fs";
import test from "node:test";
import pg from "pg";
import {openIsolatedPg,isolatedPgUrl} from "./isolated-pg";
import {archiveLedger} from "@/lib/platform/sweep/archive-ledger";
import {archiveManifestHash,shaArchiveBytes,type ArchiveManifest} from "@/lib/platform/sweep/archive-contract";
import type {Query} from "@/lib/jobs/queries";

test("A13 isolated scoped roles can append verified archive evidence but cannot change history or cross legal entities",async()=>{
 assert.ok(["127.0.0.1","localhost","[::1]"].includes(new URL(isolatedPgUrl()).hostname));
 const db=await openIsolatedPg({lifecycle:false,migrations:[]});
 const tags=randomBytes(6).toString("hex");
 const roles=[`a13_fixture_a_${tags}`,`a13_fixture_b_${tags}`];const passwords=roles.map(()=>randomBytes(24).toString("hex"));
 const pools:pg.Pool[]=[];
 let createdRoles:string[]=[];
 try{
  const sql=readFileSync(new URL("../db/migrations/075_a13_archive_contract.sql",import.meta.url),"utf8");
  const gate=readFileSync(new URL("../db/drafts/081_a13_archive_filename_gate.sql",import.meta.url),"utf8");
  const c=await db.pool.connect();try{await c.query("BEGIN");await c.query("SET LOCAL oro.a13_isolated_approved='1'");await c.query(sql);await c.query(gate);await c.query("COMMIT");}catch(e){await c.query("ROLLBACK");throw e;}finally{c.release();}
  for(let i=0;i<roles.length;i++){
   await db.query(`CREATE ROLE "${roles[i]}" LOGIN PASSWORD '${passwords[i]}' NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE NOINHERIT`);
   createdRoles.push(roles[i]);
   const url=new URL(db.url);url.username=roles[i];url.password=passwords[i];
   const pool=new pg.Pool({connectionString:url.href,max:1});pool.on("error",()=>undefined);pools.push(pool);
  }
  const roleList=roles.map(r=>`"${r}"`).join(",");
  // Isolated design rehearsal: exact tenant/entity/scope ACL and immutable
  // append-only ledger. No production migration or role is authored here.
  await db.query(`CREATE TABLE platform.archive_scope_acl(
   role_name text NOT NULL,org_id text NOT NULL,legal_entity_id text NOT NULL,scope_id text NOT NULL,
   PRIMARY KEY(role_name,org_id,legal_entity_id,scope_id));
   ALTER TABLE platform.archive_scope_acl ENABLE ROW LEVEL SECURITY;
   CREATE POLICY archive_acl_self ON platform.archive_scope_acl FOR SELECT TO ${roleList} USING(role_name=current_user);
   ALTER TABLE platform.archive_intents ENABLE ROW LEVEL SECURITY;
   ALTER TABLE platform.archive_events ENABLE ROW LEVEL SECURITY;
   CREATE POLICY archive_intent_select ON platform.archive_intents FOR SELECT TO ${roleList}
    USING(EXISTS (SELECT 1 FROM platform.archive_scope_acl a WHERE a.role_name=current_user AND a.org_id=archive_intents.org_id AND a.legal_entity_id=archive_intents.legal_entity_id AND a.scope_id=archive_intents.scope_id));
   CREATE POLICY archive_intent_insert ON platform.archive_intents FOR INSERT TO ${roleList}
    WITH CHECK(EXISTS (SELECT 1 FROM platform.archive_scope_acl a WHERE a.role_name=current_user AND a.org_id=archive_intents.org_id AND a.legal_entity_id=archive_intents.legal_entity_id AND a.scope_id=archive_intents.scope_id));
   -- PostgreSQL requires column UPDATE privilege plus scoped UPDATE visibility
   -- for SELECT FOR UPDATE in the event guard. Actual update stays impossible:
   -- immutable BEFORE UPDATE trigger and false WITH CHECK both reject it.
   CREATE POLICY archive_intent_lock_only ON platform.archive_intents FOR UPDATE TO ${roleList}
    USING(EXISTS (SELECT 1 FROM platform.archive_scope_acl a WHERE a.role_name=current_user AND a.org_id=archive_intents.org_id AND a.legal_entity_id=archive_intents.legal_entity_id AND a.scope_id=archive_intents.scope_id)) WITH CHECK(false);
   CREATE POLICY archive_event_read ON platform.archive_events FOR SELECT TO ${roleList}
    USING(EXISTS (SELECT 1 FROM platform.archive_intents i WHERE i.manifest_hash=archive_events.manifest_hash));
   CREATE POLICY archive_event_append ON platform.archive_events FOR INSERT TO ${roleList}
    WITH CHECK(EXISTS (SELECT 1 FROM platform.archive_intents i WHERE i.manifest_hash=archive_events.manifest_hash));
   GRANT USAGE ON SCHEMA platform TO ${roleList};
   GRANT SELECT ON platform.archive_scope_acl TO ${roleList};
   GRANT SELECT,INSERT ON platform.archive_intents,platform.archive_events TO ${roleList};
   GRANT UPDATE(reserved_at) ON platform.archive_intents TO ${roleList};`);
  await db.query("INSERT INTO platform.archive_scope_acl(role_name,org_id,legal_entity_id,scope_id) VALUES($1,'fixture-org','entity-a','scope-a'),($2,'fixture-org','entity-b','scope-b')",roles);
  const query=(pool:pg.Pool):Query=>async(sql,params=[])=>(await pool.query(sql,params)).rows as never[];
  const qa=query(pools[0]),qb=query(pools[1]),la=archiveLedger(qa),lb=archiveLedger(qb);
  const fixture=(suffix:string):ArchiveManifest=>{
   const bytes=new TextEncoder().encode("fixture-"+suffix);
   return {orgId:"fixture-org",legalEntityId:"entity-"+suffix,scopeId:"scope-"+suffix,sourceAccountId:"source-account-"+suffix,sourceObjectId:"source-"+suffix,sourceRevision:"rev1",sha256:shaArchiveBytes(bytes),sizeBytes:bytes.length,targetAccountId:"target-account-"+suffix,targetRootId:"root-"+suffix,targetFolderId:"folder-"+suffix,targetObjectId:"copy-"+suffix,mimeType:"text/plain",sharingSha256:"a".repeat(64),sourceFilename:"source.txt",filename:"copy.txt",sensitive:false};
  };
  const m=fixture("a"),n=fixture("b");
  const approval=(manifest:ArchiveManifest,ref:string)=>({ref,approvedBy:"fixture-operator",manifestHash:archiveManifestHash(manifest),sensitiveConfirmed:false});
  const aa=approval(m,"approve-a"),ab=approval(n,"approve-b");
  assert.equal(await la.reserve(m,aa),true);
  assert.equal(await lb.reserve(n,ab),true);
  assert.deepEqual(await qa("SELECT manifest_hash FROM platform.archive_intents"),[{manifest_hash:aa.manifestHash}]);
  assert.deepEqual(await qb("SELECT manifest_hash FROM platform.archive_intents"),[{manifest_hash:ab.manifestHash}]);
  await assert.rejects(la.reserve({...n,sourceObjectId:"foreign-source",targetObjectId:"foreign-copy"},approval({...n,sourceObjectId:"foreign-source",targetObjectId:"foreign-copy"},"approve-cross")),/row-level security/);
  const otherOrg={...m,orgId:"other-org",sourceObjectId:"other-org-source",targetObjectId:"other-org-copy"};
  await assert.rejects(la.reserve(otherOrg,approval(otherOrg,"approve-other-org")),/row-level security/);
  assert.deepEqual(await qa("SELECT manifest_hash FROM platform.archive_intents WHERE manifest_hash=$1 FOR UPDATE",[ab.manifestHash]),[]);
  await assert.rejects(la.append(ab.manifestHash,{state:"copied",objectId:n.targetObjectId,verifiedSha:null}));
  await assert.rejects(la.append(aa.manifestHash,{state:"copied",objectId:m.sourceObjectId,verifiedSha:null}),/archive source is not a copy/);
  await la.append(aa.manifestHash,{state:"copied",objectId:m.targetObjectId,verifiedSha:null});
  await la.append(aa.manifestHash,{state:"verified",objectId:m.targetObjectId,verifiedSha:m.sha256});
  await la.append(aa.manifestHash,{state:"registered",objectId:m.targetObjectId,verifiedSha:m.sha256});
  assert.deepEqual(await qa("SELECT state FROM platform.archive_events ORDER BY seq"),[{state:"copied"},{state:"verified"},{state:"registered"}]);
  assert.deepEqual(await qb("SELECT state FROM platform.archive_events"),[]);
  await assert.rejects(qa("UPDATE platform.archive_intents SET reserved_at=clock_timestamp()"),/immutable|row-level security/);
  await assert.rejects(qa("UPDATE platform.archive_intents SET filename='changed.txt'"),/permission denied/);
  await assert.rejects(qa("DELETE FROM platform.archive_intents"),/permission denied/);
  await assert.rejects(qa("TRUNCATE platform.archive_events"),/permission denied/);
  await assert.rejects(qa("INSERT INTO platform.archive_scope_acl VALUES(current_user,'fixture-org','entity-b','scope-b')"),/permission denied/);
  assert.equal(await la.reserve(m,aa),false);
 }finally{
  for(const pool of pools)await pool.end().catch(()=>undefined);
  await db.close();
  const cleanup=new pg.Client({connectionString:isolatedPgUrl()});
  await cleanup.connect();
  try{for(const role of createdRoles)await cleanup.query(`DROP ROLE IF EXISTS "${role}"`);}finally{await cleanup.end();}
 }
});
