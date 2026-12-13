import assert from "node:assert/strict";
import test from "node:test";

import { jobNextView, jobStepLinks } from "@/lib/jobs-app/next-step";
import { setupFromForm, setupReady, startingStatus } from "@/lib/jobs-app/new-job-setup";
import { chooseTenantMatch, platformCopyFailure, readNativeNewJob, sameSpokenPerson } from "@/lib/platform/native-job/plan";
import { keyMailShownTo } from "@/lib/platform/job-mail/letters";
import { contactSaveLine } from "@/lib/jobs-app/job-record";
import { scopedVisitId } from "@/lib/job-status/visit-for";
import { introGreeting } from "@/lib/jobs-app/intro-email";

function form(fields: Record<string, string>): FormData {
  const data = new FormData();
  for (const [key, value] of Object.entries(fields)) data.set(key, value);
  return data;
}

const base = {
  business: "emoro",
  address: "1 Test St, Testville VIC 3000",
  description: "Leaking tap",
  tenants: JSON.stringify([{ name: "Pat", phone: "0430016655", email: "zhuyubskl@gmail.com" }]),
};

test("a new job needs a type, and a combined job needs a parent", () => {
  assert.equal(setupReady(setupFromForm(form({ jobType: "" }))), "Choose Quote first or Direct.");
  assert.equal(setupReady(setupFromForm(form({ jobType: "direct", link: "combine" }))), "Choose the job to combine with.");
  const ready = setupFromForm(form({ jobType: "quote", link: "new" }));
  assert.equal(setupReady(ready), "");
  assert.equal(ready.sendIntro, true);
  assert.equal(ready.sendFirstSms, true);
});

test("a child skips the intro and the first text unless the ticks are on", () => {
  const skipped = setupFromForm(form({ jobType: "direct", link: "combine", parentJobId: "parent-1" }));
  assert.equal(skipped.parentJobId, "parent-1");
  assert.equal(skipped.sendIntro, false);
  assert.equal(skipped.sendFirstSms, false);
  const opted = setupFromForm(form({ jobType: "direct", link: "combine", parentJobId: "parent-1", sendIntro: "1", sendFirstSms: "1" }));
  assert.equal(opted.sendIntro, true);
  assert.equal(opted.sendFirstSms, true);
  assert.equal(skipped.inheritParent, true);
  const linkedOnly = setupFromForm(form({ jobType: "direct", link: "combine", parentJobId: "parent-1", linkOnly: "1", sendIntro: "1" }));
  assert.equal(linkedOnly.parentJobId, "parent-1");
  assert.equal(linkedOnly.inheritParent, false);
  assert.equal(setupFromForm(form({ jobType: "direct", link: "new" })).parentJobId, "");
});

test("starting status follows quote first and vacant access", () => {
  assert.equal(startingStatus({ jobType: "quote", access: "tenant" }), "Quoting");
  assert.notEqual(startingStatus({ jobType: "quote", access: "tenant" }), "Quoting (Contacting Tenant)");
  assert.equal(startingStatus({ jobType: "quote", access: "vacant" }), "Quoting (Collect Key)");
  assert.equal(startingStatus({ jobType: "direct", access: "vacant" }), "Job Key Appointing");
  assert.equal(startingStatus({ jobType: "direct", access: "landlord" }), "New Work Order");
});

test("an older create form with no job type still reads as a direct job", () => {
  const read = readNativeNewJob(form(base));
  assert.equal(read.ok, true);
  if (!read.ok) return;
  assert.equal(read.input.setup.jobType, "direct");
  assert.equal(startingStatus(read.input.setup), "New Work Order");
});

test("a vacant job can be created with no tenant", () => {
  const read = readNativeNewJob(form({
    business: "emporo",
    address: "104 Vacant Edge St, Mitcham",
    description: "Vacant repair",
    jobType: "direct",
    access: "vacant",
    tenants: "[]",
    pmEmail: "pm@agency.com",
  }));
  assert.equal(read.ok, true);
  if (!read.ok) return;
  assert.equal(read.input.tenants.length, 0);
  assert.equal(read.input.setup.access, "vacant");
  const refused = readNativeNewJob(form({
    business: "emoro",
    address: "1 Tenant St",
    description: "Needs a person",
    jobType: "direct",
    access: "tenant",
    tenants: "[]",
  }));
  assert.equal(refused.ok, false);
  if (refused.ok) return;
  assert.equal(refused.message, "Enter a name or a phone.");
});

test("a blank job type on a new form is refused", () => {
  const read = readNativeNewJob(form({ ...base, jobType: "" }));
  assert.equal(read.ok, false);
});

test("a second tenant with the same phone and a different name is not the same contact", () => {
  assert.equal(sameSpokenPerson("TEST Pat", "Pat"), true);
  assert.equal(sameSpokenPerson("TEST Pat", "Sam"), false);
  assert.equal(chooseTenantMatch([{ title: "TEST Pat" }], "Sam"), null);
  assert.equal(chooseTenantMatch([{ title: "TEST Pat" }], "Pat")?.title, "TEST Pat");
  assert.equal(platformCopyFailure.includes("Make"), false);
  assert.equal(introGreeting([{ name: "TEST Pat" }]), "Hi Pat,");
  assert.equal(keyMailShownTo({ title: "TEST 100 Key Test St", address: "TEST 100 Key Test St", pmEmail: "pm@agency.com" }), "zhuyubskl@gmail.com");
  assert.equal(keyMailShownTo({ title: "12 Real St", address: "12 Real St", pmEmail: "pm@agency.com" }), "pm@agency.com");
  assert.equal(contactSaveLine(""), "");
  assert.equal(contactSaveLine("pending"), "saving contact");
  assert.equal(contactSaveLine("saved"), "Saved in Google");
  assert.equal(scopedVisitId("job-a", "visit-1"), "job-a-visit-1");
  assert.equal(scopedVisitId("job-b", "visit-1"), "job-b-visit-1");
  assert.notEqual(scopedVisitId("job-a", "visit-1"), scopedVisitId("job-b", "visit-1"));
});

test("vacant shows a keys chip and a neighbour shows a neighbour chip", () => {
  const links = jobStepLinks({ jobId: "abc", business: "emoro", smsHref: "/sms", bookingAllowed: true });
  const keys = jobNextView({ status: "Job Key Appointing", vacant: true, bookingAllowed: true }, links);
  assert.equal(keys.items.some((item) => item.id === "keys" && item.label === "Collect keys"), true);
  assert.equal(keys.items.some((item) => item.id === "intro"), false);
  const neighbour = jobNextView({ status: "New Work Order", neighbourInvolved: true, hasTenantPhone: true }, links);
  assert.equal(neighbour.items.some((item) => item.id === "neighbour" && item.label === "Neighbour"), true);
  assert.notEqual(neighbour.action?.id, "keys");
  assert.notEqual(neighbour.action?.id, "neighbour");
});
