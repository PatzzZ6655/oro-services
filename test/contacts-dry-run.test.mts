import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { actionHint } from "@/lib/job-action-hints";
import { auMobile, contactDisplayName, dryContactsFromPages, planContactDryRun, type DryContact } from "@/lib/platform/contacts/dry-run";

const jean: DryContact = {
  notionId: "contact-fixture-alpha",
  name: "Fixture Tenant Alpha",
  phone: "0491570006",
  email: "alpha@example.test",
  role: "tenant",
  jobId: "job-1",
  address: "TEST 97 Fictional St, Melbourne VIC 3000",
  business: "emoro",
  googleContactId: "",
};

test("a dry run names the contact and does not treat a landline as a mobile", () => {
  assert.equal(contactDisplayName("Fixture Tenant Alpha", "TEST 97 Fictional St, Melbourne", "tenant"), "Fixture Tenant Alpha · TEST 97 Fictional St · Tenant");
  assert.equal(auMobile("0491570006"), "+61 491 570 006");
  assert.equal(auMobile("0300000000"), "");
  const [row] = planContactDryRun([jean], []);
  assert.equal(row?.outcome, "would-create");
  assert.equal(row?.business, "Emoro Building");
  assert.match(row?.note ?? "", /Notion contact contact-fixture-alpha/);
  const blocked = planContactDryRun([{ ...jean, phone: "" }], []);
  assert.equal(blocked[0]?.outcome, "no-phone");
});

test("a dry run marks a phone already on another page or in Google", () => {
  const other = planContactDryRun([jean], [{ notionId: "other", phone: "+61491570006", email: "", where: "notion" }]);
  assert.equal(other[0]?.outcome, "duplicate");
  assert.equal(other[0]?.duplicate, "phone");
  assert.equal(other[0]?.duplicateWhere, "notion");
  const google = planContactDryRun([jean], [{ notionId: "", phone: "+61491570006", email: "alpha@example.test", where: "google" }]);
  assert.equal(google[0]?.duplicate, "both");
  assert.equal(google[0]?.duplicateWhere, "google");
  const saved = planContactDryRun([{ ...jean, googleContactId: "people/1" }], []);
  assert.equal(saved[0]?.outcome, "already-saved");
});

test("a real job address rollup supplies the street in the proposed name", () => {
  const jobs = [{
    id: "11111111-1111-4111-8111-111111111111",
    properties: {
      "Property Address (rollup)": {
        rollup: {
          type: "array",
          array: [{ type: "title", title: [{ plain_text: "TEST 97 Fictional St, Melbourne VIC 3000" }] }],
        },
      },
    },
  }];
  const contacts = [{
    id: "person-fixture-alpha",
    properties: {
      Name: { title: [{ plain_text: "Fixture Tenant Alpha" }] },
      Phone: { phone_number: "0491570006" },
      Jobs: { relation: [{ id: "11111111-1111-4111-8111-111111111111" }] },
      Select: { select: { name: "Tenant" } },
    },
  }];
  const rows = dryContactsFromPages("emoro", jobs, contacts);
  assert.equal(rows[0]?.address, "TEST 97 Fictional St, Melbourne VIC 3000");
  const [shown] = planContactDryRun(rows, []);
  assert.equal(shown?.displayName, "Fixture Tenant Alpha · TEST 97 Fictional St · Tenant");
});

test("a contact with no job is left out, and the preview does not write", () => {
  const jobs = [{ id: "job-1", properties: { "Property Address (rollup)": { title: [{ plain_text: "1 Test St, Melbourne" }] } } }];
  const contacts = [
    { id: "person-1", properties: { Name: { title: [{ plain_text: "Fixture Alpha" }] }, Phone: { phone_number: "0491570006" }, Jobs: { relation: [{ id: "job-1" }] }, Select: { select: { name: "Owner" } } } },
    { id: "person-2", properties: { Name: { title: [{ plain_text: "Fixture Owner" }] }, Jobs: { relation: [] } } },
  ];
  const rows = dryContactsFromPages("emoro", jobs, contacts);
  assert.equal(rows.length, 1);
  assert.equal(rows[0]?.role, "owner");
  const route = readFileSync(new URL("../src/app/jobs/api/contacts-preview/route.ts", import.meta.url), "utf8");
  const load = readFileSync(new URL("../src/lib/platform/contacts/dry-run-load.ts", import.meta.url), "utf8");
  assert.equal(route.includes("PATCH"), false);
  assert.equal(load.includes("createContact"), false);
  assert.equal(load.includes("readOnlyNotionFetch"), true);
  const hint = actionHint("contactsPreview");
  assert.equal(hint.length > 0 && hint.length <= 40, true);
  assert.equal(/make|notion/i.test(hint), false);
  assert.match(route, /410/);
  assert.doesNotMatch(route, /loadContactDryRun|runContactSyncOne/);
});
