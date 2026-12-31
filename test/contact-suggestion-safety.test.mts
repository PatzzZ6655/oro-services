import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { contactReviewBeforeBooking, contactBookingAction, contactReviewLabel, usableContactPhone, usableContactEmail } from "@/lib/jobs-app/contact-review";
import { jobsToDo, jobStepLinks } from "@/lib/jobs-app/next-step";
import { smsSendPhones } from "@/lib/jobs-app/temporary-contact";
import { scheduleSmsHref } from "@/lib/jobs-app/schedule-sms";
const realPhone="0491570006";
const realEmail="tenant@example.test";

test("placeholder, muted or invalid contact details never count as an available channel",()=>{
  for(const phone of ["0400000000","+61 400 000 000","0411111111","", "12345"]) assert.equal(usableContactPhone({name:"Example",phone}),false,phone);
  for(const name of ["Unknown","Unknow *","Vacant","unknown tenant"]) {
    assert.equal(usableContactPhone({name,phone:realPhone}),false,name);
    assert.equal(usableContactEmail({name,email:realEmail}),false,name);
  }
  assert.equal(usableContactPhone({name:"Example",phone:realPhone,phoneMuted:true}),false);
  assert.equal(usableContactEmail({name:"Example",email:realEmail,emailMuted:true}),false);
  assert.equal(usableContactEmail({name:"Example",email:"unknown@gmail.com"}),false);
  assert.equal(usableContactEmail({name:"Example",email:"vacant@example.test"}),false);
  assert.equal(usableContactPhone({name:"Example",phone:realPhone}),true);
  assert.equal(usableContactEmail({name:"Example",email:realEmail}),true);
  assert.equal(usableContactPhone({phone:realPhone}),true); // real phone-only access remains usable
});

test("only unresolved tenant booking asks for contact review; vacant, owner, PM, booked or on-site work is not intercepted",()=>{
 const missing={status:"Quoting",hasPhone:false,hasEmail:false};
 assert.equal(contactReviewBeforeBooking(missing),true);
 assert.equal(contactReviewBeforeBooking({...missing,status:"Contacting Tenant 1"}),true);
 assert.equal(contactReviewBeforeBooking({...missing,status:"In Progress (Contacting Tenant)"}),true);
 assert.equal(contactReviewBeforeBooking({...missing,vacant:true}),false);
 for(const contactParty of ["owner","landlord","pm","property manager"]) assert.equal(contactReviewBeforeBooking({...missing,contactParty}),false);
 for(const status of ["Scheduled","In Progress","Quoting (Collect Key)","Job Key Appointing","Complete","Awaiting Approval","Invoicing (Stage 1)"]) assert.equal(contactReviewBeforeBooking({...missing,status}),false);
 for(const extra of [{scheduled:"2026-12-31"},{departedAt:"2026-12-31"},{openDeparture:true},{hasPhone:true},{hasEmail:true}]) assert.equal(contactReviewBeforeBooking({...missing,...extra}),false);
 for(const id of ["quote","depart","leave","invoice"]) assert.equal(contactBookingAction(id),false);
 assert.equal(contactBookingAction("book"),true);
});

test("Today suggests review rather than sending or booking with absent contact evidence",()=>{
 const now=new Date("2026-12-31T12:00:00Z");
 const rows=jobsToDo([{jobId:"sample",business:"emporo",address:"Example",tenant:"",status:"Contacting Tenant 0",createdAt:now.toISOString(),hasTenantPhone:false,hasTenantEmail:false,contactReview:true}],
  job=>jobStepLinks({jobId:job.jobId,business:job.business}),now);
 assert.equal(rows[0]?.label,contactReviewLabel);
 assert.equal(rows[0]?.href,"/jobs/job/sample?business=emporo");
});

test("invalid or vanished selected temporary recipient never falls back to tenant; valid PM for vacant is preserved",()=>{
 const tenants=[{name:"Example",phone:realPhone},{name:"Unknown",phone:"0400000000"}];
 const temporary=[{name:"Unknow",phone:"0400000000"}];
 const input={audience:"tenant",pick:"temp:0400000000",temporary,tenants,pmPhone:realPhone};
 assert.deepEqual(smsSendPhones(input).phones,[]);
 assert.deepEqual(smsSendPhones({...input,pick:"temp:0412345678"}).phones,[]);
 assert.deepEqual(smsSendPhones({...input,pick:"tenants"}).phones,[realPhone]);
 assert.deepEqual(smsSendPhones({...input,audience:"pm"}).phones,[realPhone]);
 assert.deepEqual(smsSendPhones({...input,audience:"pm",pmPhone:"0400000000"}).phones,[]);
});

test("schedule chooser omits invalid tenant and PM but retains vacant PM and legitimate group",()=>{
 const row={status:"Contacting Tenant 0",vacant:false,tenantName:"Unknow",tenantPhone:"0400000000",tenantEmail:"",pmName:"Example PM",pmPhone:realPhone,brand:"Emporo Plumbing",address:"Example"};
 assert.equal(scheduleSmsHref(row),"");
 const safe=scheduleSmsHref({...row,tenants:[{name:"Unknow",phone:"0400000000"},{name:"Real",phone:realPhone}]});
 assert.ok(safe.includes("to=0491570006"));
 assert.ok(scheduleSmsHref({...row,tenantName:"Real",tenantPhone:realPhone,tenantEmail:"unknown@gmail.com"}).includes("to=0491570006"));assert.ok(!safe.includes("0400000000"));
 const vacant=scheduleSmsHref({...row,vacant:true,status:"Quoting (Collect Key)"});
 assert.ok(vacant.includes("vacant=1"));assert.ok(vacant.includes("pmto=0491570006"));assert.ok(!vacant.includes("0400000000"));
 assert.equal(scheduleSmsHref({...row,vacant:true,status:"Quoting (Collect Key)",pmPhone:"0400000000"}),"");
});

test("linked job review opens contacts without a write and no recipient blocks SMS and message sent controls",()=>{
 const src=(path:string)=>readFileSync(new URL(`../src/components/${path}.tsx`,import.meta.url),"utf8");
 const job=src("jobs/job-record-screen"),chooser=src("sms/status-sms-chooser"),group=src("jobs/group-sms-screen");
 assert.match(job,/onClick=\{\(\) => setWorkspace\("contacts"\)\}/);
 assert.match(job,/contact.role === "tenant" && usableContactPhone\(contact\)/);
 assert.match(job,/tenantSmsHref\(job, business, vacantAccess\)/);
 assert.match(chooser,/missingRecipient = \(Boolean\(job.jobId\) \|\| recipientPick.startsWith\("temp:"\)\) && phones.length === 0/);
 assert.match(chooser,/recipientContext = .*job.business/);
 assert.match(chooser,/!missingRecipient && !missingTime && draft/);
 assert.match(chooser,/job.business && !missingRecipient/);
 assert.match(chooser,/draft && !onDraft && !missingRecipient/);
 assert.match(group,/contactSaved\(contact.googleStatus\)\) && usableContactPhone\(contact\)/);
 assert.match(group,/disabled=\{available.length === 0\}/);
});
