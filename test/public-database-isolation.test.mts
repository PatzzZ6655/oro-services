import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { publicDbSelection, publicRuntimeDatabaseUrl, publicDbRoleNames } from "@/lib/jobs/connection";
import { assertRestrictedPublicPrincipal, publicRuntimeCheck } from "@/lib/jobs/public-schema-ready";
import { runtimeDatabaseTargetEvidence } from "@/lib/platform/database-target";
import type { Query } from "@/lib/jobs/queries";

const legacy = "postgres://owner:fixture@legacy.invalid/neondb";
const scoped = (scope:keyof typeof publicDbRoleNames, host="work-pooler.invalid", db="neondb") =>
  `postgres://${publicDbRoleNames[scope]}:fixture@${host}/${db}?sslmode=require`;
const fixture = () => ({
  DATABASE_URL:legacy,
  PLATFORM_DATABASE_URL:"postgres://owner:fixture@work.invalid/neondb",
  ORO_PUBLIC_DATABASE_ISOLATED:"true",
  ORO_STAFF_DATABASE_URL:scoped("staff"),
  ORO_CONTACTS_DATABASE_URL:scoped("contacts"),
  ORO_ENQUIRY_DATABASE_URL:scoped("enquiry"),
});

test("legacy until explicit flag; isolated selection uses distinct role names and exact shared database",()=>{
  assert.deepEqual(publicDbSelection({DATABASE_URL:legacy}),{mode:"legacy",urls:{staff:legacy,contacts:legacy,enquiry:legacy}});
  const selected=publicDbSelection(fixture());
  assert.equal(selected.mode,"isolated");
  for(const scope of ["staff","contacts","enquiry"] as const){
    const url=new URL(selected.urls[scope]!);
    assert.equal(url.username,publicDbRoleNames[scope]);
    assert.equal(url.searchParams.get("sslmode"),"verify-full");
  }
});
test("invalid strict config refuses all three and never falls back to legacy",()=>{
  const changes=[
    {ORO_PUBLIC_DATABASE_ISOLATED:"typo"},
    {ORO_CONTACTS_DATABASE_URL:undefined},
    {ORO_ENQUIRY_DATABASE_URL:legacy},
    {ORO_STAFF_DATABASE_URL:scoped("staff","legacy.invalid")},
    {ORO_STAFF_DATABASE_URL:scoped("staff","work.invalid","other")},
    {ORO_STAFF_DATABASE_URL:scoped("contacts")},
    {ORO_STAFF_DATABASE_URL:scoped("staff")+"&host=evil.invalid"},
    {ORO_STAFF_DATABASE_URL:scoped("staff")+"&sslmode=disable"},
    {ORO_STAFF_DATABASE_URL:scoped("staff").replace("sslmode=require","sslmode=disable")},
    {PLATFORM_DATABASE_URL:undefined},
    {ORO_STAFF_DATABASE_URL:scoped("staff")+"&connect_timeout=bogus"},
  ];
  for(const change of changes){
    const env={...fixture(),...change};
    assert.deepEqual(publicDbSelection(env),{mode:"invalid",urls:{staff:undefined,contacts:undefined,enquiry:undefined}});
    assert.equal(publicRuntimeDatabaseUrl("staff",env),undefined);
    assert.equal(publicRuntimeDatabaseUrl("contacts",env),undefined);
    assert.equal(publicRuntimeDatabaseUrl("enquiry",env),undefined);
  }
  assert.equal(publicDbSelection({...fixture(),ORO_PUBLIC_DATABASE_ISOLATED:"false"}).urls.staff,legacy);
});
test("strict actual principal gate rejects elevated/wrong/missing results before schema readiness",async()=>{
  const old={...process.env};
  try{
    Object.assign(process.env,fixture());
    const cases=[[],[{safe:false}],[{safe:"true"}],[{safe:true},{safe:true}]];
    for(const rows of cases){
      const q:Query=async(sql,args)=>{
        assert.match(sql,/current_user=session_user/);
        assert.match(sql,/rolbypassrls/);
        assert.match(sql,/pg_auth_members/);
        assert.deepEqual(args,[publicDbRoleNames.staff]);
        return rows as never[];
      };
      await assert.rejects(assertRestrictedPublicPrincipal(q,"jobs"),/not restricted/);
    }
    let calls=0;
    const q:Query=async(sql,args)=>{
      calls++;
      if(calls===1){assert.deepEqual(args,[publicDbRoleNames.contacts]);return [{safe:false}] as never[]}
      if(calls===2){assert.deepEqual(args,[publicDbRoleNames.contacts]);return [{safe:true}] as never[]}
      assert.match(sql,/pg_table_is_visible/);return [{ready:true}] as never[];
    };
    const check=publicRuntimeCheck("contacts");
    await assert.rejects(check(q),/not restricted/);
    await check(q);await check(q);assert.equal(calls,3);
  }finally{for(const key of Object.keys(process.env))if(!(key in old))delete process.env[key];Object.assign(process.env,old)}
});
test("all five actual runtime adapters use scoped selection; diagnostics never expose credentials",()=>{
  for(const path of ["jobs/db.ts","draw/db.ts","field-tools/water-steps-store.ts","platform/contacts/connection.ts","rate-limit.ts"]){
    const source=readFileSync(new URL("../src/lib/"+path,import.meta.url),"utf8");
    assert.match(source,/publicRuntimeDatabaseUrl/);
    assert.doesNotMatch(source,/process\.env\.DATABASE_URL|readFileSync\(join|CREATE TABLE|ALTER TABLE|CREATE INDEX/);
  }
  const result=runtimeDatabaseTargetEvidence(fixture());
  assert.equal(result.connected,false);
  assert.equal(result.publicMode,"isolated");
  assert.equal(result.staff.expectedOwnerRole,false);
  assert.doesNotMatch(JSON.stringify(result),/fixture|work\.invalid|work-pooler|oro_staff_runtime|legacy\.invalid|postgres:/);
});
