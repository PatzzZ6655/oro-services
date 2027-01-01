import test from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import pg from "pg";
import { openIsolatedPg } from "./isolated-pg";
import { assertPublicRuntimeSchema, publicRuntimeContracts } from "@/lib/jobs/public-schema-ready";
import { runQueryTransaction } from "@/lib/platform/invoices/query-transaction";
import type { Query } from "@/lib/jobs/queries";
test("PG actual non-owner staff readiness uses provisioned schema, never repairs it", async () => {
  const db=await openIsolatedPg({lifecycle:false,migrations:["001_jobs.sql","002_drawings.sql","003_drawing_images.sql","005_water_steps.sql","010_contacts_google_grant.sql","011_contacts_google_audit.sql","080_public_enquiry_rate.sql"]});
  const role="staff_schema_"+db.schema.slice(3), password=randomBytes(24).toString("hex");
  let pool:pg.Pool|null=null;let madeRole=false;
  try {
    await db.query(`CREATE ROLE "${role}" LOGIN PASSWORD '${password}' NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE NOINHERIT`);
    madeRole=true;
    await db.query(`GRANT USAGE ON SCHEMA public TO "${role}"`);
    const url=new URL(db.url);url.username=role;url.password=password;
    pool=new pg.Pool({connectionString:url.href,max:1});
    const q:Query=async (sql,params=[]) => (await pool!.query(sql,params)).rows as never[];
    const principal=await q<{safe:boolean}>("SELECT current_user=session_user AND NOT rolsuper AND NOT rolcreaterole AND NOT rolbypassrls AND NOT has_schema_privilege(current_user,'public','CREATE') AS safe FROM pg_roles WHERE rolname=current_user");
    assert.equal(principal[0]?.safe,true);
    for (const group of Object.keys(publicRuntimeContracts) as (keyof typeof publicRuntimeContracts)[]) await assertPublicRuntimeSchema(q,group);
    await runQueryTransaction(db.query,async q=>{
      await q("SET TRANSACTION READ ONLY");
      for (const group of Object.keys(publicRuntimeContracts) as (keyof typeof publicRuntimeContracts)[]) await assertPublicRuntimeSchema(q,group);
    });
    await db.query("DROP INDEX public.enquiry_rate_ip_at");
    await assert.rejects(assertPublicRuntimeSchema(q,"enquiryRate"),/Reviewed maintenance/);
    assert.equal((await db.query<{idx:string|null}>("SELECT to_regclass('public.enquiry_rate_ip_at') AS idx"))[0]?.idx,null);
    await db.query("ALTER TABLE public.staff_drawings DROP COLUMN geometry_hash");
    await assert.rejects(assertPublicRuntimeSchema(q,"drawings"),/Reviewed maintenance/);
    assert.equal((await db.query("SELECT 1 FROM pg_attribute WHERE attrelid='public.staff_drawings'::regclass AND attname='geometry_hash' AND NOT attisdropped")).length,0);
    // A duplicate unqualified name in a different namespace is not readiness.
    await db.query("CREATE SCHEMA fixture_shadow");
    await db.query("CREATE TABLE fixture_shadow.jobs(id text)");
    await runQueryTransaction(db.query,async q=>{
      await q("SET LOCAL search_path=fixture_shadow,public");
      await assert.rejects(assertPublicRuntimeSchema(q,"jobs"),/Reviewed maintenance/);
    });
  }finally{
    if(pool)await pool.end();
    await db.close();
    if(madeRole){
      const admin=new pg.Client({connectionString:process.env.A2_TEST_DATABASE_URL?.trim()||"postgres://oro_test:oro_test@127.0.0.1:5432/oro_a2_test"});
      try{await admin.connect();await admin.query(`DROP ROLE "${role}"`)}finally{await admin.end()}
    }
  }
});
