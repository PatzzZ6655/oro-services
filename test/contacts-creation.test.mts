import assert from "node:assert/strict";
import test from "node:test";
import { creationSkipReason, planCreationContacts } from "@/lib/platform/contacts/creation-save";
import { assignPendingGroups, cleanupMayApply, cleanupWrites, contactsFromPayload, historyFromRecords, isExcludedContact, isNamedTestContact, membershipBody, peopleFromHistory, planContactCleanup, type CleanupContact, type CleanupPerson } from "@/lib/platform/contacts/cleanup";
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
  const label = report.actions.find((action) => action.action === "label");
  assert.equal(label?.detail, "ORO Tenants");
  assert.ok(label?.request?.body && Array.isArray((label.request.body as { memberships?: unknown[] }).memberships));
  assert.equal(((label?.request?.body as { memberships?: unknown[] }).memberships ?? []).length > 0, true);
  assert.equal(label?.before.labels.includes("ORO Tenants"), false);
  assert.equal(label?.after.labels.includes("ORO Tenants"), true);
});

test("labels, split test names, old addresses, and history are planned without writing", () => {
  const groups = { "ORO Tenants": "contactGroups/tenants" };
  const labelled: CleanupContact = {
    resourceName: "people/labelled",
    displayName: "Elizabeth Lowther",
    givenName: "Elizabeth Lowther",
    familyName: "14 Burnt St, Nunawading",
    organization: "",
    phones: ["+61400111222"],
    emails: ["elizabeth@example.com"],
    labels: ["ORO Tenants"],
    groupIds: ["contactGroups/tenants"],
  };
  const shannon: CleanupContact = {
    resourceName: "people/shannon",
    displayName: "Vermont South Shannon (Tenant)",
    givenName: "Vermont South",
    familyName: "Shannon (Tenant)",
    organization: "",
    phones: ["0400 222 333"],
    emails: [],
    labels: [],
    groupIds: [],
  };
  const brent: CleanupContact = {
    resourceName: "people/brent",
    displayName: "29 Tracey St",
    givenName: "29 Tracey St, Doncaster East",
    familyName: "Brent",
    organization: "",
    phones: ["+61400333444"],
    emails: [],
    labels: [],
  };
  const stray: CleanupContact = {
    resourceName: "people/stray",
    displayName: "8 Nowhere St",
    givenName: "8 Nowhere St, Richmond",
    familyName: "Someone",
    organization: "",
    phones: ["+61400999000"],
    emails: [],
    labels: [],
  };
  const guard: CleanupContact = {
    resourceName: "people/guard-split",
    displayName: "99 TEST Wo-Guard St, Testville VIC 3000 TEST Tenant (shortcut test)",
    givenName: "99 TEST Wo-Guard St, Testville VIC 3000",
    familyName: "TEST Tenant (shortcut test)",
    organization: "",
    phones: ["0491 570 156"],
    emails: [],
    labels: [],
  };
  const george: CleanupContact = {
    resourceName: "people/george-split",
    displayName: "Tenants at George",
    givenName: "1/31 George St, Bentleigh East",
    familyName: "Tenants",
    organization: "",
    phones: ["0430016655"],
    emails: [],
    labels: [],
  };
  const phoneOnly: CleanupContact = {
    resourceName: "people/phone-only",
    displayName: "A real tenant",
    givenName: "A real",
    familyName: "Tenant",
    organization: "",
    phones: ["0430016655"],
    emails: [],
    labels: [],
  };
  const jane: CleanupContact = {
    resourceName: "people/jane",
    displayName: "Jane Gao (干妈)",
    givenName: "Jane",
    familyName: "Gao (干妈)",
    organization: "",
    phones: ["0430016655"],
    emails: [],
    labels: [],
  };
  const people: CleanupPerson[] = [
    { role: "tenant", name: "Shannon (Tenant)", phone: "0400222333", email: "", address: "12 Vermont South Rd, Vermont South VIC 3133", description: "Leak", createdAt: "2020-01-02" },
    { role: "tenant", name: "Brent", phone: "0400333444", email: "", address: "29 Tracey St, Doncaster East VIC 3109", description: "Tap", createdAt: "2024-05-01" },
  ];
  const oldJobs = peopleFromHistory([
    { address: "14 Burnt St, Nunawading VIC 3131", description: "Tap", createdAt: "2020-04-01", tenants: [{ name: "Elizabeth Lowther", phone: "0400111222", email: "elizabeth@example.com" }] },
    { address: "1 Agency St", createdAt: "2019-01-01", pm: { name: "Alex PM", phone: "0400111000", email: "alex@agency.com", agency: "Test Agency" }, tenants: [] },
  ]);
  assert.equal(oldJobs.some((person) => person.name === "Elizabeth Lowther" && person.createdAt === "2020-04-01"), true);
  assert.equal(oldJobs.some((person) => person.role === "pm" && person.agency === "Test Agency"), true);
  assert.equal(peopleFromHistory(Array.from({ length: 300 }, (_, index) => ({ address: `${index} St`, tenants: [{ name: `Person ${index}`, phone: `0400${String(index).padStart(6, "0")}`, email: "" }] }))).length, 300);
  const report = planContactCleanup({ directory: [labelled, shannon, brent, stray, guard, george, phoneOnly, jane], people: [...people, ...oldJobs], groups });
  assert.equal(report.actions.some((action) => action.resourceName === "people/labelled" && action.action === "label"), false);
  assert.equal(report.actions.some((action) => action.resourceName === "people/jane"), false);
  assert.equal(report.excluded.some((name) => name.includes("干妈")), true);
  const shannonFix = report.actions.find((action) => action.resourceName === "people/shannon" && action.action === "reformat");
  assert.equal(shannonFix?.after.givenName, "Shannon");
  assert.equal(shannonFix?.after.familyName, "12 Vermont South Rd, Vermont South");
  assert.equal(shannonFix?.before.familyName, "Shannon (Tenant)");
  assert.match(JSON.stringify(shannonFix?.request?.body), /contactGroups\/tenants/);
  const brentFix = report.actions.find((action) => action.resourceName === "people/brent" && action.action === "reformat");
  assert.equal(brentFix?.after.givenName, "Brent");
  assert.equal(brentFix?.after.familyName, "29 Tracey St, Doncaster East");
  assert.equal(report.unmatched.some((row) => row.resourceName === "people/stray" && row.note === "unmatched, left as is"), true);
  assert.equal(report.actions.some((action) => action.resourceName === "people/stray"), false);
  assert.equal(isNamedTestContact(guard), true);
  assert.equal(isNamedTestContact(george), true);
  assert.equal(isNamedTestContact(phoneOnly), false);
  assert.equal(report.actions.filter((action) => action.action === "delete").map((action) => action.resourceName).sort().join(","), "people/george-split,people/guard-split");
  const parsed = contactsFromPayload({
    connections: [{
      resourceName: "people/labelled",
      names: [{ givenName: "Elizabeth", familyName: "Lowther" }],
      phoneNumbers: [{ value: "+61400111222" }],
      memberships: [{ contactGroupMembership: { contactGroupResourceName: "contactGroups/tenants" } }, { contactGroupMembership: { contactGroupResourceName: "contactGroups/myContacts" } }],
    }],
  }, { "contactGroups/tenants": "ORO Tenants", "contactGroups/myContacts": "myContacts" });
  assert.deepEqual(parsed[0]?.labels, ["ORO Tenants"]);
  assert.equal(parsed[0]?.groupIds?.includes("contactGroups/myContacts"), true);
  const pending = membershipBody([], "ORO PMs", {});
  assert.match(pending[0]?.contactGroupMembership.contactGroupResourceName ?? "", /ORO%20PMs/);
  const filled = assignPendingGroups({ memberships: pending }, { "ORO PMs": "contactGroups/pms" });
  assert.match(JSON.stringify(filled), /contactGroups\/pms/);
  const linked = historyFromRecords({
    jobs: [{ notionId: "job-1", description: "Roof", address: "", propertyId: "prop-1", customerId: "cust-1", createdAt: "2021-02-02", contactIds: ["c1"] }],
    contacts: [
      { notionId: "c1", name: "Elizabeth Lowther", phone: "0400111222", email: "", role: "tenant", jobIds: ["job-1"] },
      { notionId: "c2", name: "Second Tenant", phone: "0400555666", email: "", role: "tenant", jobIds: ["job-1"] },
    ],
    customers: [{ notionId: "cust-1", name: "Harbour", phone: "0400777888", email: "pm@harbour.com" }],
    properties: [{ notionId: "prop-1", address: "34 Darwin Rd, Boronia" }],
  });
  assert.equal(linked[0]?.tenants.length, 2);
  assert.equal(linked[0]?.address, "34 Darwin Rd, Boronia");
  assert.equal(linked[0]?.pm?.name, "Harbour");
});
