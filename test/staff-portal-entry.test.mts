import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { staffPortalLanding } from "@/lib/internal/portal-entry";
const root = new URL("../",import.meta.url);
const source = (p:string)=>readFileSync(new URL(p,root),"utf8");
const configured={email:"demo@example.test",jobsConfigured:true,jobsAllowlist:"demo@example.test"};
test("existing Staff portal default leads separately admitted staff to new Jobs home",()=>{
 assert.equal(staffPortalLanding(configured),"/jobs");
 assert.equal(staffPortalLanding({...configured,email:"DEMO@example.test"}),"/jobs");
 assert.equal(staffPortalLanding({...configured,legacy:"1"}),null);
});
test("staff-only, unconfigured, missing or different Jobs allowlist safely stays legacy",()=>{
 for(const args of [{...configured,email:"other@example.test"},{...configured,jobsConfigured:false},{...configured,jobsAllowlist:""},{...configured,jobsAllowlist:"other@example.test"}])assert.equal(staffPortalLanding(args),null);
});
test("redirect occurs only after existing staff authentication, before loading expensive old overview",()=>{
 const portal=source("src/app/internal/(portal)/page.tsx");
 assert.ok(portal.indexOf("await requireUser()")<portal.indexOf("staffPortalLanding({"));
 assert.ok(portal.indexOf("if (landing) redirect(landing)")<portal.indexOf("<PortalFrame"));
 assert.doesNotMatch(portal,/signJobsSession|\.set\(|setCookie/);
 assert.match(source("src/app/jobs/page.tsx"),/<Authed>/);
});
test("new shared More menu preserves explicit legacy entry and original catalog",()=>{
 const nav=source("src/components/jobs/desk-nav.tsx");
 assert.match(nav,/href: "\/internal\?legacy=1", label: "Legacy staff tools", id: "legacy-staff", group: "more"/);
 const portal=source("src/app/internal/(portal)/page.tsx");assert.match(portal,/<PortalHome overview=\{overview\}/);
 assert.match(source("src/app/internal/(portal)/layout.tsx"),/await requireUser\(\)/);
 assert.match(source("public/internal/manifest.webmanifest"),/"start_url": "\/internal"/);
 assert.match(source("public/jobs/manifest.webmanifest"),/"start_url": "\/jobs"/);
});
