import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { contactJobsFromPages } from "@/lib/platform/contacts/load";
import { contactFamilyName, contactMatches, contactOrganization, contactSyncWouldRun, planTenantContacts, placeholderTenantEmail, placeholderTenantName } from "@/lib/platform/contacts/plan";
import { darwinContactJob, exampleContactJobs, unitContactJob } from "@/lib/platform/contacts/sample";

test("the family name is the street and suburb, and a unit number stays", () => {
  assert.equal(contactFamilyName("34 Darwin Rd, Boronia VIC 3155"), "34 Darwin Rd, Boronia");
  assert.equal(contactFamilyName("34 Kenman Cl, Templestowe"), "34 Kenman Cl, Templestowe");
  assert.equal(contactFamilyName("Unit 2/16 Simpsons Rd, Box Hill VIC 3128"), "Unit 2/16 Simpsons Rd, Box Hill");
  assert.equal(contactOrganization("Leaking tap\nunder the sink"), "Leaking tap under the sink");
});

test("placeholder names, repeated phones, and unknown emails are skipped", () => {
  assert.equal(placeholderTenantName("Unknown*"), true);
  assert.equal(placeholderTenantName("Unknow"), true);
  assert.equal(placeholderTenantName("Vacant **"), true);
  assert.equal(placeholderTenantName("Frances Quittner"), false);
  assert.equal(placeholderTenantEmail("Unknown@gmail.com"), true);
  const plan = planTenantContacts([darwinContactJob, unitContactJob]);
  assert.equal(plan.executed, false);
  assert.match(plan.reason, /Google Contacts was not changed/);
  const names = plan.planned.map((row) => row.givenName);
  assert.deepEqual(names, ["Frances Quittner", "Kieran Quittner", "Lauren Quittner", "Kathy"]);
  const frances = plan.planned[0];
  assert.equal(frances?.action, "update");
  assert.equal(frances?.familyName, "34 Darwin Rd, Boronia");
  assert.equal(frances?.organization, "Roof vent");
  assert.equal(frances?.phone, "+61 412 345 678");
  assert.match(frances?.tel ?? "", /^tel:\+61/);
  assert.match(frances?.sms ?? "", /^https:\/\/www\.orosvc\.com\/sms\?to=/);
  assert.equal(plan.planned[1]?.phone, "");
  assert.equal(plan.planned[1]?.action, "create");
  assert.equal(plan.planned[1]?.email, "kieran.quittner@example.com");
  assert.equal(plan.planned[3]?.familyName, "Unit 2/16 Simpsons Rd, Box Hill");
  assert.equal(plan.skipped.some((row) => row.reason === "placeholder name"), true);
  assert.equal(plan.reformat.length, 1);
  const update = plan.requests.find((item) => item.action === "update");
  assert.equal(update?.method, "PATCH");
  assert.match(update?.url ?? "", /people\/c-darwin-frances:updateContact/);
  assert.equal(update?.body.names[0]?.familyName, "34 Darwin Rd, Boronia");
  assert.equal(update?.body.names[0]?.givenName, "Frances Quittner");
  const create = plan.requests.find((item) => item.contactId === "fixture-kieran");
  assert.equal(create?.method, "POST");
  assert.equal(create?.url, "https://people.googleapis.com/v1/people:createContact");
  assert.equal(create?.body.emailAddresses?.[0]?.value, "kieran.quittner@example.com");
  assert.equal(create?.body.phoneNumbers, undefined);
});

test("the same phone updates the saved contact instead of creating another", () => {
  const first = planTenantContacts([{
    ...darwinContactJob,
    tenants: [
      { notionId: "a", name: "Frances Quittner", phone: "0412 345 678", email: "", role: "tenant", googleContactId: "people/c1" },
      { notionId: "b", name: "Frances Quittner", phone: "0412345678", email: "frances@example.com", role: "tenant", googleContactId: "" },
    ],
  }]);
  assert.deepEqual(first.planned.map((row) => row.action), ["update", "update"]);
  assert.equal(first.planned[1]?.googleContactId, "people/c1");
  const byEmail = planTenantContacts([{
    ...darwinContactJob,
    tenants: [
      { notionId: "a", name: "Kieran Quittner", phone: "", email: "kieran.quittner@example.com", role: "tenant", googleContactId: "people/c2" },
      { notionId: "b", name: "Kieran Quittner", phone: "", email: "Kieran.Quittner@example.com", role: "tenant", googleContactId: "" },
    ],
  }]);
  assert.equal(byEmail.planned[1]?.action, "update");
  const live = planTenantContacts(exampleContactJobs, { PLATFORM_AUTOMATION_LIVE: "1" });
  assert.equal(live.executed, false);
  assert.match(live.reason, /not implemented/);
});

test("search matches the street number, street, suburb, or tenant, and the trigger stays unwired", () => {
  const plan = planTenantContacts(exampleContactJobs);
  assert.deepEqual(plan.planned.filter((row) => contactMatches(row, "34")).map((row) => row.familyName), ["34 Darwin Rd, Boronia", "34 Darwin Rd, Boronia", "34 Darwin Rd, Boronia"]);
  assert.equal(plan.planned.filter((row) => contactMatches(row, "Darwin")).length, 3);
  assert.equal(plan.planned.filter((row) => contactMatches(row, "boronia")).length, 3);
  assert.deepEqual(plan.planned.filter((row) => contactMatches(row, "Lauren")).map((row) => row.givenName), ["Lauren Quittner"]);
  assert.equal(plan.planned.filter((row) => contactMatches(row, "16")).every((row) => row.familyName.startsWith("Unit 2/16")), true);
  assert.equal(contactSyncWouldRun({ created: true, status: "In Progress" }), true);
  assert.equal(contactSyncWouldRun({ created: false, status: "New Work Order" }), true);
  assert.equal(contactSyncWouldRun({ created: false, status: "In Progress" }), false);
  const portal = readFileSync(new URL("../src/app/internal/(portal)/page.tsx", import.meta.url), "utf8");
  const links = readFileSync(new URL("../src/lib/internal/portal-links.ts", import.meta.url), "utf8");
  assert.match(links, /\/internal\/platform\/contacts/);
  assert.equal(portal.toLowerCase().includes("stock dashboard"), false);
  const jobsLogin = readFileSync(new URL("../src/lib/jobs-app/google.ts", import.meta.url), "utf8");
  assert.match(jobsLogin, /openid email profile/);
  assert.equal(jobsLogin.includes("auth/contacts"), false);
});

test("job contacts come from the job relation, not the property", () => {
  const job = {
    id: "e2a99c4d-87e9-4f3d-a99f-35d777781c32",
    properties: {
      Job: { title: [{ plain_text: "Jane_34 Darwin Rd, Boronia_Roof vent" }] },
      Status: { select: { name: "New Work Order" } },
      "Job Description": { rich_text: [{ plain_text: "Roof vent" }] },
      "Property Address (rollup)": { rich_text: [{ plain_text: "34 Darwin Rd, Boronia VIC 3155" }] },
      Contacts: { relation: [{ id: "11111111-1111-1111-1111-111111111111" }] },
    },
  };
  const contact = {
    id: "11111111-1111-1111-1111-111111111111",
    properties: {
      Name: { title: [{ plain_text: "Frances Quittner" }] },
      Phone: { phone_number: "0412 345 678" },
      Email: { email: "" },
      Select: { select: null },
      Jobs: { relation: [{ id: "e2a99c4d-87e9-4f3d-a99f-35d777781c32" }] },
      "Google Contact ID": { rich_text: [{ plain_text: "people/c-from-notion" }] },
      Property: { relation: [{ id: "22222222-2222-2222-2222-222222222222" }] },
    },
  };
  const jobs = contactJobsFromPages("emoro", [job], [contact]);
  assert.equal(jobs.length, 1);
  assert.equal(jobs[0]?.tenants.length, 1);
  assert.equal(jobs[0]?.tenants[0]?.googleContactId, "people/c-from-notion");
  assert.equal(jobs[0]?.address, "34 Darwin Rd, Boronia VIC 3155");
});
