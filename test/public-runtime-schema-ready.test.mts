import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { assertPublicRuntimeSchema, publicRuntimeCheck, publicRuntimeContracts, publicRuntimeProbe } from "@/lib/jobs/public-schema-ready";
import type { Query } from "@/lib/jobs/queries";
test("all staff readiness contracts are catalog-only and use fixed parameters", async () => {
  for (const [group, contract] of Object.entries(publicRuntimeContracts)) {
    let calls=0;
    const query: Query=async (sql, args)=>{
      calls++;
      assert.equal(sql,publicRuntimeProbe);
      assert.deepEqual(args,[JSON.stringify(contract.tables),JSON.stringify(contract.indexes),JSON.stringify(contract.sequences)]);
      assert.doesNotMatch(sql,/\b(?:CREATE|ALTER|DROP|INSERT|UPDATE|DELETE|TRUNCATE)\b/i);
      return [{ready:true}] as never[];
    };
    await assertPublicRuntimeSchema(query,group as keyof typeof publicRuntimeContracts);
    assert.equal(calls,1);
  }
  assert.match(publicRuntimeProbe,/pg_table_is_visible/);
  assert.match(publicRuntimeProbe,/indisvalid/);
  assert.match(publicRuntimeProbe,/relkind='S'/);
});
test("missing schema and unknown response fail closed; a later reviewed provision can be checked",async ()=>{
  for(const rows of [[],[{ready:false}],[{ready:"true"}],[{ready:true},{ready:true}]]){
    const query:Query=async()=>rows as never[];
    await assert.rejects(assertPublicRuntimeSchema(query,"jobs"),/Reviewed maintenance/);
  }
  let calls=0;
  const query:Query=async()=>[{ready:++calls>1}] as never[];
  const check=publicRuntimeCheck("jobs");
  await assert.rejects(check(query),/Reviewed maintenance/);
  await Promise.all([check(query),check(query)]);
  await check(query);
  assert.equal(calls,2);
});
test("five live bootstrap implementations no longer perform DDL or run migrations",()=>{
  for(const path of ["jobs/db.ts","draw/db.ts","field-tools/water-steps-store.ts","platform/contacts/connection.ts","rate-limit.ts"]){
    const source=readFileSync(new URL("../src/lib/"+path,import.meta.url),"utf8");
    assert.match(source,/publicRuntimeCheck/);
    assert.doesNotMatch(source,/readFileSync|db\/migrations|CREATE TABLE|CREATE INDEX|ALTER TABLE/);
  }
});
