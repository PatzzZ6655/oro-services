import test from "node:test";
import assert from "node:assert/strict";
import pg from "pg";
import { randomBytes } from "node:crypto";
import { openIsolatedPg } from "./isolated-pg";
import { publicDbRoleNames } from "@/lib/jobs/connection";
import { assertRestrictedPublicPrincipal, assertPublicRuntimeSchema } from "@/lib/jobs/public-schema-ready";
import type { Query } from "@/lib/jobs/queries";

test("actual isolated PG logins cannot access another public service or platform table", async()=>{
  const db=await openIsolatedPg({lifecycle:false,migrations:["001_jobs.sql","002_drawings.sql","003_drawing_images.sql","005_water_steps.sql","010_contacts_google_grant.sql","011_contacts_google_audit.sql","080_public_enquiry_rate.sql"]});
  const old={...process.env}, pools:pg.Pool[]=[], made:string[]=[];
  const role=publicDbRoleNames;
  try {
    await db.query("CREATE TABLE public.private_platform_fixture(id int)");
    const scopedFixture=(username:string)=>`postgres://${username}:fake@isolated.invalid/neondb`;
    Object.assign(process.env,{ORO_PUBLIC_DATABASE_ISOLATED:"true",PLATFORM_DATABASE_URL:scopedFixture("owner"),ORO_STAFF_DATABASE_URL:scopedFixture(role.staff),ORO_CONTACTS_DATABASE_URL:scopedFixture(role.contacts),ORO_ENQUIRY_DATABASE_URL:scopedFixture(role.enquiry)});
    async function login(name:string):Promise<Query>{
      const password=randomBytes(24).toString("hex");
      // Only the disposable CI cluster. Fixed names are intentional; a pre-existing role must fail rather than be reused.
      await db.query(`CREATE ROLE "${name}" LOGIN PASSWORD '${password}' NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE NOINHERIT`);
      made.push(name);
      await db.query(`GRANT USAGE ON SCHEMA public TO "${name}"`);
      const url=new URL(db.url);url.username=name;url.password=password;
      const pool=new pg.Pool({connectionString:url.href,max:1});pools.push(pool);
      return async(sql,params=[]) => (await pool.query(sql,params)).rows as never[];
    }
    const staff=await login(role.staff), contacts=await login(role.contacts), rate=await login(role.enquiry);
    await db.query(`GRANT SELECT,INSERT,UPDATE ON public.jobs TO "${role.staff}"`);
    await db.query(`GRANT SELECT,INSERT ON public.job_reports TO "${role.staff}"`);
    await db.query(`GRANT USAGE ON SEQUENCE public.job_number_seq TO "${role.staff}"`);
    await db.query(`GRANT SELECT,INSERT,UPDATE,DELETE ON public.staff_drawings,public.staff_drawing_versions TO "${role.staff}"`);
    await db.query(`GRANT SELECT,INSERT,DELETE ON public.staff_drawing_images TO "${role.staff}"`);
    await db.query(`GRANT SELECT,INSERT,UPDATE ON public.staff_water_steps TO "${role.staff}"`);
    await db.query(`GRANT SELECT,INSERT,UPDATE ON public.contacts_google_grant TO "${role.contacts}"`);
    await db.query(`GRANT INSERT ON public.contacts_google_audit TO "${role.contacts}"`);
    await db.query(`GRANT SELECT,INSERT,DELETE ON public.enquiry_rate TO "${role.enquiry}"`);
    await assertRestrictedPublicPrincipal(staff,"jobs");await assertPublicRuntimeSchema(staff,"jobs");
    await assertRestrictedPublicPrincipal(staff,"drawings");await assertPublicRuntimeSchema(staff,"drawings");
    await assertRestrictedPublicPrincipal(staff,"waterSteps");await assertPublicRuntimeSchema(staff,"waterSteps");
    await assertRestrictedPublicPrincipal(contacts,"contacts");await assertPublicRuntimeSchema(contacts,"contacts");
    await assertRestrictedPublicPrincipal(rate,"enquiryRate");await assertPublicRuntimeSchema(rate,"enquiryRate");
    await assert.rejects(assertRestrictedPublicPrincipal(staff,"contacts"),/not restricted/);
    await assert.rejects(assertRestrictedPublicPrincipal(db.query,"jobs"),/not restricted/);
    for(const [q,sql] of [[staff,"SELECT * FROM contacts_google_grant"],[staff,"SELECT * FROM private_platform_fixture"],[staff,"CREATE TABLE forbidden(id int)"],[contacts,"DELETE FROM contacts_google_audit"],[contacts,"SELECT * FROM jobs"],[rate,"SELECT * FROM jobs"],[rate,"SELECT * FROM contacts_google_grant"]] as [Query,string][]) await assert.rejects(q(sql),/permission denied/);
    await rate("INSERT INTO enquiry_rate(ip) VALUES ('fixture')");
    await rate("DELETE FROM enquiry_rate WHERE ip='fixture'");
  }finally{
    for(const key of Object.keys(process.env))if(!(key in old))delete process.env[key];Object.assign(process.env,old);
    for(const pool of pools)await pool.end();
    await db.close();
    if(made.length){const admin=new pg.Client({connectionString:process.env.A2_TEST_DATABASE_URL?.trim()||"postgres://oro_test:oro_test@127.0.0.1:5432/oro_a2_test"});try{await admin.connect();for(const name of made.reverse())await admin.query(`DROP ROLE "${name}"`)}finally{await admin.end()}}
  }
});
