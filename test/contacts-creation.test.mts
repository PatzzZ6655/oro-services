import assert from "node:assert/strict";
import test from "node:test";
import { creationSkipReason, planCreationContacts } from "@/lib/platform/contacts/creation-save";
import { cleanupMayApply, cleanupWrites, isExcludedContact, planContactCleanup, type CleanupContact, type CleanupPerson } from "@/lib/platform/contacts/cleanup";
import type { ContactJobInput } from "@/lib/platform/contacts/plan";
import type { DirectoryPerson } from "@/lib/platform/contacts/upsert";

const job: ContactJobInput = {
  id: "job-1",
  business: "emoro",
  title: "Tap",
  address: "14 Burnt St, Nunawading VIC 3131",
  description: "Dripping kitchen tap",
  status: "New Work Order",
  pmName: "Alex PM",
  pmAgency: "Test Agency",
  pmPhone: "0400111000",
  pmEmail: "alex@agency.com",
  tenants: [{ notionId: "t1", name: "Elizabeth Lowther", phone: "0400111222", email: "elizabeth@example.com", role: "tenant", googleContactId: "" }],
};

function person(extra: Partial<DirectoryPerson> & Pick<DirectoryPerson, "resourceName" | "givenName">): DirectoryPerson {
  return {
    etag: "e",
    familyName: "",
    organization: "",
    phones: [],
    emails: [],
    note: "",
    ...extra,
  };
}

test("placeholders and an empty phone are skipped, and a real phone matches before the address", () => {
  assert.equal(creationSkipReason({ role: "tenant", name: "Unknown*", phone: "0400000000", email: "" }, job), "placeholder");
  assert.equal(creationSkipReason({ role: "tenant", name: "Vacant", phone: "", email: "" }, job), "placeholder");
  assert.equal(creationSkipReason({ role: "tenant", name: "Pat", phone: "", email: "" }, job), "empty");
  assert.equal(creationSkipReason({ role: "tenant", name: "Pat", phone: "0430016655", email: "" }, job), "test phone");
  assert.equal(creationSkipReason({ role: "tenant", name: "Pat", phone: "0430016655", email: "" }, { ...job, title: "TEST tap" }), null);
  assert.doesNotThrow(() => planCreationContacts({ ...job, tenants: [{ notionId: "x", name: "Pat", phone: "", email: "", role: "tenant", googleContactId: "" }] }, []));
  const sameStreet = person({ resourceName: "people/other", givenName: "Someone Else", familyName: "14 Burnt St, Nunawading", phones: ["+61400999888"] });
  const elizabeth = person({ resourceName: "people/elizabeth", givenName: "Liz", familyName: "Old", phones: ["0400 111 222"], emails: ["old@example.com"] });
  const planned = planCreationContacts(job, [sameStreet, elizabeth]);
  const tenant = planned.changes.find((row) => row.role === "tenant");
  assert.equal(tenant?.action, "update");
  assert.equal(tenant?.resourceName, "people/elizabeth");
  assert.equal(tenant?.givenName, "Elizabeth Lowther");
  assert.equal(tenant?.familyName, "14 Burnt St, Nunawading");
  assert.equal(tenant?.organization, "Dripping kitchen tap");
  assert.equal(tenant?.phones.includes("+61400111222"), true);
  assert.equal(tenant?.emails.includes("old@example.com"), true);
  assert.equal(tenant?.emails.includes("elizabeth@example.com"), true);
  assert.equal(tenant?.addLabel, "ORO Tenants");
  assert.equal(planned.changes.some((row) => row.resourceName === "people/other"), false);
  const pm = planned.changes.find((row) => row.role === "pm");
  assert.equal(pm?.givenName, "Alex PM");
  assert.equal(pm?.familyName, "Test Agency");
  assert.equal(pm?.organization, "Property Manager");
  assert.equal(pm?.addLabel, "ORO PMs");
});

test("cleanup excludes personal contacts, and apply stays off without the confirm text", () => {
  const jane: CleanupContact = {
    resourceName: "people/jane",
    displayName: "Jane Gao (干妈)",
    givenName: "Jane",
    familyName: "Gao",
    organization: "",
    phones: ["+61400111222"],
    emails: [],
    labels: [],
  };
  const old: CleanupContact = {
    resourceName: "people/old",
    displayName: "",
    givenName: "14 Burnt St, Nunawading",
    familyName: "Elizabeth Lowther",
    organization: "",
    phones: ["+61400111222"],
    emails: [],
    labels: [],
  };
  const duplicate: CleanupContact = {
    resourceName: "people/osama-2",
    displayName: "Osama Izzeldin",
    givenName: "Osama",
    familyName: "Izzeldin",
    organization: "",
    phones: ["+61400111000"],
    emails: ["osama@example.com"],
    labels: [],
  };
  const duplicateBare: CleanupContact = {
    resourceName: "people/osama-1",
    displayName: "Osama Izzeldin",
    givenName: "Osama",
    familyName: "Izzeldin",
    organization: "",
    phones: ["0400 111 000"],
    emails: [],
    labels: [],
  };
  const friend: CleanupContact = {
    resourceName: "people/friend",
    displayName: "A Friend",
    givenName: "A",
    familyName: "Friend",
    organization: "",
    phones: ["+61400888777"],
    emails: [],
    labels: [],
  };
  const tests: CleanupContact[] = [
    { resourceName: "people/lumi", displayName: "TEST Lumi Contact · TEST – 1 Test Street, Testville · Tenant", givenName: "", familyName: "", organization: "", phones: [], emails: [], labels: [] },
    { resourceName: "people/guard", displayName: "99 TEST Wo-Guard St, Testville VIC 3000 / TEST Tenant (shortcut test)", givenName: "", familyName: "", organization: "", phones: [], emails: [], labels: [] },
    { resourceName: "people/george", displayName: "1/31 George St, Bentleigh East / Tenants", givenName: "", familyName: "", organization: "", phones: ["0430016655"], emails: [], labels: [] },
  ];
  const people: CleanupPerson[] = [
    { role: "tenant", name: "Elizabeth Lowther", phone: "0400111222", email: "elizabeth@example.com", address: "14 Burnt St, Nunawading VIC 3131", description: "Tap", createdAt: "2026-11-01" },
    { role: "tenant", name: "Osama Izzeldin", phone: "0400111000", email: "osama@example.com", address: "10 Loraine Av, Melbourne", description: "Leak", createdAt: "2026-10-01" },
    { role: "tenant", name: "Michael Dhason", phone: "0400222333", email: "", address: "8 Test St, Melbourne", description: "New tap", createdAt: "2026-11-24" },
  ];
  const report = planContactCleanup({ directory: [jane, old, duplicate, duplicateBare, friend, ...tests], people });
  assert.equal(isExcludedContact(jane), true);
  assert.equal(report.excluded.some((name) => name.includes("干妈")), true);
  assert.equal(report.actions.some((action) => action.resourceName === "people/jane"), false);
  assert.equal(report.untouched, 1);
  assert.equal(report.actions.some((action) => action.action === "reformat" && action.displayName.includes("Elizabeth")), true);
  assert.equal(report.actions.some((action) => action.action === "merge" && action.detail.includes("people/osama-2")), true);
  assert.equal(report.actions.some((action) => action.action === "backfill" && action.displayName === "Michael Dhason"), true);
  assert.equal(report.actions.filter((action) => action.action === "delete").length, 3);
  assert.equal(report.actions.some((action) => action.action === "delete" && action.displayName === "A Friend"), false);
  const writes = cleanupWrites(report);
  assert.equal(writes.filter((write) => write.method === "DELETE").length, 3);
  assert.equal(writes.some((write) => write.url.includes("people/jane")), false);
  assert.equal(cleanupMayApply({}), false);
  assert.equal(cleanupMayApply({ apply: 1, confirm: "no" }), false);
  assert.equal(cleanupMayApply({ apply: 1, confirm: "apply-contacts-cleanup" }), true);
});
