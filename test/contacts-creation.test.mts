import assert from "node:assert/strict";
import test from "node:test";
import { creationSkipReason, creationWriteRequest, planCreationContacts, pmIdentity, testContactSkip } from "@/lib/platform/contacts/creation-save";
import { contactFamilyName, contactOrganization } from "@/lib/platform/contacts/plan";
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
  assert.equal(pm?.givenName, "Alex");
  assert.equal(pm?.familyName, "PM");
  assert.equal(pm?.organization, "Test Agency");
  assert.equal(pm?.jobTitle, "Property Manager");
  assert.equal(pm?.addLabel, "ORO PMs");
  const pmBody = creationWriteRequest(pm!).body.organizations as { name: string; title: string }[];
  assert.equal(pmBody[0]?.name, "Test Agency");
  assert.equal(pmBody[0]?.title, "Property Manager");
});

test("cleanup keeps one write per contact, and apply stays off without the confirm text", () => {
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
  const report = planContactCleanup({ directory: [old, duplicate, duplicateBare, friend, ...tests], people });
  assert.equal(isExcludedContact(friend), false);
  assert.equal(report.untouched, 1);
  assert.equal(report.actions.some((action) => action.action === "reformat" && action.displayName.includes("Elizabeth")), true);
  const osama = report.actions.find((action) => action.action === "merge" && action.detail.includes("people/osama-2"));
  assert.equal(osama?.extraResourceNames?.includes("people/osama-1"), true);
  assert.equal(osama?.deleteResourceName, "people/osama-1");
  assert.match(osama?.detail ?? "", /Would delete people\/osama-1/);
  assert.equal(report.actions.some((action) => action.action === "backfill" && action.displayName === "Michael Dhason"), true);
  assert.equal(report.actions.filter((action) => action.action === "delete").length, 3);
  assert.equal(report.actions.some((action) => action.action === "delete" && action.displayName === "A Friend"), false);
  const writes = cleanupWrites(report);
  assert.equal(writes.filter((write) => write.method === "DELETE").length, 3);
  assert.equal(report.actions.filter((action) => action.resourceName === "people/old").length, 1);
  assert.equal(report.actions.filter((action) => action.resourceName === "people/osama-2").length, 1);
  assert.equal(cleanupMayApply({}), false);
  assert.equal(cleanupMayApply({ apply: 1, confirm: "no" }), false);
  assert.equal(cleanupMayApply({ apply: 1, confirm: "apply-contacts-cleanup" }), true);
  const elizabeth = report.actions.find((action) => action.action === "reformat" && action.displayName.includes("Elizabeth"));
  const memberships = (elizabeth?.request?.body as { memberships?: unknown[] } | undefined)?.memberships ?? [];
  assert.equal(memberships.length > 0, true);
  assert.equal(elizabeth?.after.labels.includes("ORO Tenants"), true);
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
  const report = planContactCleanup({ directory: [labelled, shannon, brent, stray, guard, george, phoneOnly], people: [...people, ...oldJobs], groups });
  assert.equal(report.actions.some((action) => action.resourceName === "people/labelled" && action.action === "label"), false);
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

test("named people, test markers, blank rows, and the address list stay within their rules", () => {
  const blank: CleanupContact = { resourceName: "people/blank", displayName: "", givenName: "", familyName: "", organization: "", phones: [], emails: [], labels: [] };
  const emailName: CleanupContact = { resourceName: "people/email-name", displayName: "jgao@barryplant.com.au", givenName: "jgao@barryplant.com.au", familyName: "", organization: "", phones: [], emails: ["jgao@barryplant.com.au"], labels: [] };
  const janeOther: CleanupContact = { resourceName: "people/jane-gao", displayName: "Jane Gao (干妈)", givenName: "Jane", familyName: "Gao (干妈)", organization: "", phones: ["0419476590"], emails: [], labels: [] };
  const helen: CleanupContact = { resourceName: "people/helen", displayName: "Helen (干妈客户)", givenName: "Helen (干妈客户)", familyName: "12 King St", organization: "", phones: ["0400111222"], emails: ["helen@example.com"], labels: [] };
  const stewart: CleanupContact = { resourceName: "people/stewart", displayName: "Stewart (Window Door)", givenName: "Stewart (Window Door)", familyName: "", organization: "", phones: ["0400001002"], emails: [], labels: [] };
  const danka: CleanupContact = { resourceName: "people/danka", displayName: "", givenName: "102/6 Thiele St, Doncaster", familyName: "Danka Simic", organization: "", phones: ["0400444555"], emails: [], labels: [] };
  const fake: CleanupContact = { resourceName: "people/fake", displayName: "1 Fake Avenue, Faketown", givenName: "1 Fake Avenue", familyName: "Faketown", organization: "", phones: [], emails: [], labels: [] };
  const contest: CleanupContact = { resourceName: "people/contest", displayName: "Contest Smith", givenName: "Contest", familyName: "Smith", organization: "", phones: ["0400666777"], emails: [], labels: [] };
  const matchedTest: CleanupContact = { resourceName: "people/matched-test", displayName: "TEST Tenant", givenName: "TEST Tenant", familyName: "9 Real St", organization: "", phones: ["0400888999"], emails: [], labels: [] };
  const aryan: CleanupContact = { resourceName: "people/aryan", displayName: "Aryan Mehan Aryan Mehan", givenName: "Aryan Mehan Aryan Mehan", familyName: "5 Hill St", organization: "", phones: ["0400123123"], emails: [], labels: [] };
  const sharon: CleanupContact = { resourceName: "people/sharon", displayName: "Sharon White", givenName: "Sharon", familyName: "White", organization: "", phones: ["0411111330"], emails: [], labels: [] };
  const listedStreet: CleanupContact = { resourceName: "people/listed", displayName: "", givenName: "12 Burgundy Dr, Doncaster", familyName: "Morgana Interlandi", organization: "", phones: ["0411111148"], emails: [], labels: [] };
  const sameEnding: CleanupContact = { resourceName: "people/sam", displayName: "Sam Other", givenName: "Sam", familyName: "Other", organization: "", phones: ["0422222330"], emails: [], labels: [] };
  const people: CleanupPerson[] = [
    { role: "tenant", name: "Stewart (Window Door)", phone: "0400001002", email: "", address: "4 Trade St, Melbourne", description: "Window", createdAt: "2026-01-01" },
    { role: "tenant", name: "Danka Simic", phone: "0400444555", email: "", address: "102/6 Thiele St, Doncaster VIC 3108", description: "Owner visit", createdAt: "2026-01-01" },
    { role: "tenant", name: "TEST Tenant", phone: "0400888999", email: "", address: "9 Real St, Melbourne", description: "Real", createdAt: "2026-01-01" },
    { role: "tenant", name: "Aryan Mehan Aryan Mehan", phone: "0400123123", email: "", address: "5 Hill St, Melbourne", description: "Tap", createdAt: "2026-01-01" },
    { role: "pm", name: "Stonecore - Robert", phone: "", email: "", address: "1 Agency St", agency: "Stonecore - Robert", description: "", createdAt: "2026-11-24" },
    { role: "pm", name: "Harbour", phone: "0400777000", email: "", address: "2 Agency St", agency: "Harbour", description: "", createdAt: "2026-11-24" },
    { role: "pm", name: "Casey Agent", phone: "0400777111", email: "casey@agency.com", address: "3 Agency St", agency: "Harbour Property", description: "", createdAt: "2026-11-24" },
    { role: "tenant", name: "Sharon White", phone: "0411111330", email: "", address: "12 Burgundy Drive, Doncaster", description: "", createdAt: "2026-11-24" },
  ];
  const report = planContactCleanup({ directory: [blank, emailName, janeOther, helen, stewart, danka, fake, contest, matchedTest, aryan, sharon, listedStreet, sameEnding], people });
  assert.equal(report.skipped.some((row) => row.reason === "blank"), true);
  assert.equal(report.actions.some((action) => action.resourceName === "people/blank"), false);
  const jane = report.actions.find((action) => action.resourceName === "people/email-name");
  assert.equal(jane?.action, "merge");
  assert.equal(jane?.after.givenName, "Jane");
  assert.equal(jane?.after.familyName, "Gao");
  assert.equal(jane?.after.labels.includes("ORO PMs"), true);
  const janeBody = jane?.request?.body as { organizations?: { name: string; title: string }[]; phoneNumbers?: { value: string }[]; emailAddresses?: { value: string }[] };
  assert.equal(janeBody.organizations?.[0]?.name, "Barry Plant Eastern Group");
  assert.equal(janeBody.organizations?.[0]?.title, "Property Manager");
  assert.equal(janeBody.phoneNumbers?.some((row) => row.value === "+61419476590"), true);
  assert.equal(janeBody.emailAddresses?.some((row) => row.value === "jgao@barryplant.com.au"), true);
  assert.equal(report.actions.filter((action) => action.resourceName === "people/email-name" || action.resourceName === "people/jane-gao").length, 1);
  const helenFix = report.actions.find((action) => action.resourceName === "people/helen");
  assert.equal(helenFix?.after.givenName, "Helen");
  assert.equal(helenFix?.after.familyName, "12 King St");
  assert.equal(helenFix?.after.labels.includes("ORO Owners"), true);
  assert.equal(report.actions.some((action) => action.action === "backfill" && action.displayName === "Helen"), false);
  assert.equal(report.actions.find((action) => action.resourceName === "people/stewart")?.after.labels.includes("ORO Trades & Suppliers"), true);
  assert.equal(report.actions.find((action) => action.resourceName === "people/stewart")?.after.labels.includes("ORO Tenants"), true);
  assert.equal(report.actions.find((action) => action.resourceName === "people/danka")?.after.labels.includes("ORO Owners"), true);
  assert.equal(report.actions.some((action) => action.action === "delete" && action.resourceName === "people/fake"), true);
  assert.equal(report.actions.some((action) => action.resourceName === "people/contest"), false);
  assert.equal(report.actions.some((action) => action.action === "delete" && action.resourceName === "people/matched-test"), false);
  assert.equal(report.actions.find((action) => action.resourceName === "people/aryan")?.after.givenName, "Aryan Mehan");
  assert.equal(report.skipped.some((row) => row.name === "Stonecore - Robert"), true);
  assert.equal(report.skipped.some((row) => row.name === "Harbour" && row.reason === "agency name"), true);
  assert.equal(report.actions.some((action) => action.action === "backfill" && action.displayName === "Stonecore - Robert"), false);
  assert.equal(report.actions.some((action) => action.action === "backfill" && action.displayName === "Harbour"), false);
  const casey = report.actions.find((action) => action.action === "backfill" && action.after.givenName === "Casey");
  assert.equal(casey?.after.familyName, "Agent");
  assert.equal((casey?.request?.body as { organizations?: { title?: string }[] }).organizations?.[0]?.title, "Property Manager");
  assert.equal(report.excludedByAddress >= 2, true);
  assert.equal(report.actions.some((action) => action.resourceName === "people/sharon" || action.resourceName === "people/listed"), false);
  assert.equal(JSON.stringify(report.excluded).includes("Burgundy"), false);
  assert.equal(report.actions.some((action) => action.resourceName === "people/sam"), false);
  assert.equal(report.untouched >= 1, true);
});

test("suffixes, agency names, label writes, boilerplate, and text phones stay consistent", () => {
  assert.deepEqual(pmIdentity("Barry Plant - Darren Wang", "Other"), { givenName: "Darren", familyName: "Wang", organization: "Barry Plant" });
  assert.deepEqual(pmIdentity("Optima - Faney"), { givenName: "Faney", familyName: "", organization: "Optima" });
  assert.equal(contactOrganization("Created by ORO Jobs from a screenshot. Leaking tap"), "Leaking tap");
  assert.equal(contactOrganization("Created by ORO Jobs from a screenshot"), "");
  assert.equal(contactOrganization("Leaking tap - please verify"), "Leaking tap");
  assert.equal(contactOrganization("Door seal - please check"), "Door seal");
  assert.equal(contactOrganization("Hot water - please confirm."), "Hot water");
  const helen: CleanupContact = {
    resourceName: "people/helen-full",
    displayName: "Helen（干妈客户）",
    givenName: "Helen (干妈客户)",
    familyName: "Helen（干妈客户）",
    organization: "",
    phones: ["0400111333"],
    emails: [],
    labels: [],
  };
  const belinda: CleanupContact = {
    resourceName: "people/belinda",
    displayName: "Belinda",
    givenName: "Belinda",
    familyName: "",
    organization: "Created by ORO Jobs from a screenshot",
    phones: ["your own number", "你的手机号", "0400555111"],
    emails: [],
    labels: [],
  };
  const ready: CleanupContact = {
    resourceName: "people/ready",
    displayName: "Ready Person",
    givenName: "Ready Person",
    familyName: "6 Ready St, Melbourne",
    organization: "Tap",
    phones: ["0400555000"],
    emails: [],
    labels: [],
  };
  const people: CleanupPerson[] = [
    { role: "tenant", name: "Belinda", phone: "0400555111", email: "", address: "9 Whitehorse Rd, Box Hill VIC 3128", description: "Created by ORO Jobs from a screenshot. Door", createdAt: "2026-01-01" },
    { role: "tenant", name: "Ready Person", phone: "0400555000", email: "", address: "6 Ready St, Melbourne VIC 3000", description: "Tap", createdAt: "2026-01-01" },
    { role: "pm", name: "Barry Plant - Darren Wang", phone: "0400666001", email: "darren@barry.test", address: "1 Office St", agency: "Barry Plant", description: "", createdAt: "2026-11-24" },
    { role: "pm", name: "Optima - Faney", phone: "0400666002", email: "", address: "2 Office St", agency: "Optima", description: "", createdAt: "2026-11-24" },
  ];
  const report = planContactCleanup({ directory: [helen, belinda, ready], people });
  const helenFix = report.actions.find((action) => action.resourceName === "people/helen-full");
  assert.equal(helenFix?.after.givenName, "Helen");
  assert.equal(helenFix?.after.familyName, "");
  assert.equal(JSON.stringify(helenFix?.request?.body).includes("干妈客户"), false);
  const belindaFix = report.actions.find((action) => action.resourceName === "people/belinda");
  assert.equal(report.actions.filter((action) => action.resourceName === "people/belinda").length, 1);
  assert.equal(belindaFix?.after.givenName, "Belinda");
  assert.equal(belindaFix?.after.familyName, "9 Whitehorse Rd, Box Hill");
  assert.match(belindaFix?.request?.url ?? "", /updatePersonFields=names,organizations,phoneNumbers,memberships/);
  const belindaBody = belindaFix?.request?.body as { names?: { givenName: string; familyName: string }[]; organizations?: { name: string }[]; phoneNumbers?: { value: string }[]; memberships?: unknown[] };
  assert.equal(belindaBody.names?.[0]?.familyName, "9 Whitehorse Rd, Box Hill");
  assert.equal(belindaBody.organizations?.[0]?.name, "Door");
  assert.equal(belindaBody.memberships && belindaBody.memberships.length > 0, true);
  assert.deepEqual(belindaBody.phoneNumbers?.map((row) => row.value), ["+61400555111"]);
  const readyFix = report.actions.find((action) => action.resourceName === "people/ready");
  assert.equal(readyFix?.action, "label");
  assert.equal(readyFix?.after.givenName, "Ready Person");
  assert.equal(readyFix?.after.familyName, "6 Ready St, Melbourne");
  assert.match(readyFix?.request?.url ?? "", /updatePersonFields=memberships$/);
  assert.equal("names" in (readyFix?.request?.body ?? {}), false);
  const darren = report.actions.find((action) => action.action === "backfill" && action.after.givenName === "Darren");
  assert.equal(darren?.after.familyName, "Wang");
  assert.equal((darren?.request?.body as { organizations?: { name: string; title: string }[] }).organizations?.[0]?.name, "Barry Plant");
  assert.equal((darren?.request?.body as { organizations?: { title: string }[] }).organizations?.[0]?.title, "Property Manager");
  const faney = report.actions.find((action) => action.action === "backfill" && action.after.givenName === "Faney");
  assert.equal(faney?.after.familyName, "");
  assert.equal((faney?.request?.body as { organizations?: { name: string }[] }).organizations?.[0]?.name, "Optima");
  const bodies = JSON.stringify(report.actions.map((action) => action.request?.body));
  assert.equal(bodies.includes("your own number"), false);
  assert.equal(bodies.includes("你的手机号"), false);
});

test("Stewart keeps the tenant format and both labels, and please-verify tails leave the company", () => {
  const stewart: CleanupContact = {
    resourceName: "people/stewart-jesmond",
    displayName: "Stewart (Window Door)",
    givenName: "Stewart (Window Door)",
    familyName: "",
    organization: "Replace seals - please verify",
    phones: ["0400001002"],
    emails: [],
    labels: ["ORO Tenants"],
    note: "Has a dog.",
  };
  const residue: CleanupContact = {
    resourceName: "people/residue",
    displayName: "Pat Tenant",
    givenName: "Pat Tenant",
    familyName: "8 Hill St, Melbourne",
    organization: "Leaking tap - please verify",
    phones: ["0400555222"],
    emails: [],
    labels: ["ORO Tenants"],
  };
  const people: CleanupPerson[] = [
    { role: "tenant", name: "Stewart (Window Door)", phone: "0400001002", email: "", address: "63 Jesmond Rd, Croydon VIC 3136", description: "Replace seals - please verify", createdAt: "2026-01-01" },
    { role: "tenant", name: "Pat Tenant", phone: "0400555222", email: "", address: "8 Hill St, Melbourne VIC 3000", description: "Leaking tap - please verify", createdAt: "2026-01-01" },
  ];
  const report = planContactCleanup({ directory: [stewart, residue], people });
  const stewartFix = report.actions.find((action) => action.resourceName === "people/stewart-jesmond");
  assert.equal(report.actions.filter((action) => action.resourceName === "people/stewart-jesmond").length, 1);
  assert.equal(stewartFix?.after.givenName, "Stewart");
  assert.equal(stewartFix?.after.familyName, "63 Jesmond Rd, Croydon");
  assert.equal(stewartFix?.after.labels.includes("ORO Tenants"), true);
  assert.equal(stewartFix?.after.labels.includes("ORO Trades & Suppliers"), true);
  const body = stewartFix?.request?.body as { names?: { givenName: string; familyName: string }[]; organizations?: { name: string }[]; biographies?: { value: string }[]; memberships?: { contactGroupMembership: { contactGroupResourceName: string } }[] };
  assert.equal(body.names?.[0]?.givenName, "Stewart");
  assert.equal(body.names?.[0]?.familyName, "63 Jesmond Rd, Croydon");
  assert.equal(body.organizations?.[0]?.name, "Replace seals");
  assert.equal(body.biographies?.[0]?.value, "Has a dog.\nWindow & door repairs");
  assert.equal(body.memberships?.some((row) => row.contactGroupMembership.contactGroupResourceName.includes("ORO%20Tenants")), true);
  assert.equal(body.memberships?.some((row) => row.contactGroupMembership.contactGroupResourceName.includes("ORO%20Trades")), true);
  const residueFix = report.actions.find((action) => action.resourceName === "people/residue");
  assert.equal((residueFix?.request?.body as { organizations?: { name: string }[] }).organizations?.[0]?.name, "Leaking tap");
  assert.equal(JSON.stringify(residueFix?.request?.body).includes("please verify"), false);
});

test("cleanup and autosave do not create a TEST contact", () => {
  assert.equal(testContactSkip({ name: "TEST Lumi Contact", address: "TEST 1 Test Street, Testville", organization: "TEST ONLY. shortcut", phone: "0430016655" }), "test contact");
  assert.equal(testContactSkip({ name: "TEST_Lumi", phone: "0400111222" }), "test contact");
  assert.equal(testContactSkip({ organization: "Door TEST ONLY check" }), "test contact");
  assert.equal(testContactSkip({ phone: "+61430016655" }), "test contact");
  assert.equal(testContactSkip({ name: "Michael Dhason", address: "8 Test St, Melbourne", organization: "New tap", phone: "0400222333" }), null);
  const report = planContactCleanup({
    directory: [],
    people: [
      { role: "tenant", name: "TEST Lumi Contact", phone: "0430016655", email: "", address: "TEST 1 Test Street, Testville", description: "TEST ONLY. do not save", createdAt: "2026-11-24" },
      { role: "tenant", name: "Michael Dhason", phone: "0400222333", email: "", address: "8 Hill St, Melbourne", description: "New tap", createdAt: "2026-11-24" },
    ],
  });
  assert.equal(report.actions.some((action) => action.action === "backfill" && action.displayName.includes("TEST")), false);
  assert.equal(report.skipped.some((row) => row.name === "TEST Lumi Contact" && row.reason === "test contact"), true);
  assert.equal(report.actions.some((action) => action.action === "backfill" && action.displayName === "Michael Dhason"), true);
  const lumiJob = { ...job, title: "TEST tap", pmName: "", pmPhone: "", pmEmail: "", tenants: [{ notionId: "lumi", name: "TEST Lumi Contact", phone: "0430016655", email: "", role: "tenant" as const, googleContactId: "" }] };
  const created = planCreationContacts(lumiJob, []);
  assert.equal(created.changes.some((row) => row.action === "create"), false);
  assert.equal(created.skipped.some((row) => row.reason === "test contact"), true);
  const kept = planCreationContacts(lumiJob, [person({ resourceName: "people/lumi", givenName: "Lumi", phones: ["+61430016655"] })]);
  assert.equal(kept.changes.some((row) => row.action === "update" && row.resourceName === "people/lumi"), true);
});

test("Jane is left alone once her card already matches, and the primary organisation is kept", () => {
  const ready: CleanupContact = {
    resourceName: "people/jane-ready",
    displayName: "Jane Gao",
    givenName: "Jane",
    familyName: "Gao",
    organization: "Barry Plant Eastern Group",
    organizationTitle: "Property Manager",
    phones: ["+61419476590"],
    emails: ["jgao@barryplant.com.au"],
    labels: ["ORO PMs"],
  };
  const quiet = planContactCleanup({ directory: [ready], people: [] });
  assert.equal(quiet.actions.some((action) => action.resourceName === "people/jane-ready"), false);
  const missingTitle: CleanupContact = { ...ready, resourceName: "people/jane-title", organizationTitle: "" };
  const titled = planContactCleanup({ directory: [missingTitle], people: [] });
  assert.equal(titled.actions.some((action) => action.resourceName === "people/jane-title" && action.action === "reformat"), true);
  const missingOrg: CleanupContact = { ...ready, resourceName: "people/jane-org", organization: "" };
  const org = planContactCleanup({ directory: [missingOrg], people: [] });
  assert.equal(org.actions.some((action) => action.resourceName === "people/jane-org"), true);
  const extra: CleanupContact = { ...ready, resourceName: "people/jane-extra", emails: [], phones: ["0419476590"] };
  const merged = planContactCleanup({ directory: [ready, extra], people: [] });
  assert.equal(merged.actions.some((action) => action.action === "merge" && (action.extraResourceNames ?? []).includes("people/jane-extra")), true);
  const parsed = contactsFromPayload({
    connections: [{
      resourceName: "people/jane",
      names: [{ givenName: "Jane", familyName: "Gao" }],
      organizations: [
        { name: "Old agency", title: "Assistant" },
        { name: "Barry Plant Eastern Group", title: "Property Manager", metadata: { primary: true } },
      ],
    }],
  });
  assert.equal(parsed[0]?.organization, "Barry Plant Eastern Group");
  assert.equal(parsed[0]?.organizationTitle, "Property Manager");
});

test("company labels are added for Emoro, Emporo, and both, and a TEST contact is skipped", () => {
  const address = "8 Hill St, Melbourne";
  const family = contactFamilyName(address);
  const card = (resourceName: string, phone: string): CleanupContact => ({
    resourceName,
    displayName: "Sam",
    givenName: "Sam",
    familyName: family,
    organization: "New tap",
    phones: [phone],
    emails: [],
    labels: ["ORO Tenants"],
  });
  const emoro = planContactCleanup({
    directory: [card("people/emoro", "+61400333444")],
    people: peopleFromHistory([{ address, business: "emoro", description: "New tap", tenants: [{ name: "Sam", phone: "0400333444", email: "", role: "tenant" }] }]),
  });
  const emoroLabel = emoro.actions.find((action) => action.resourceName === "people/emoro");
  assert.equal(emoroLabel?.action, "label");
  assert.equal(emoroLabel?.detail.includes("Emoro Building"), true);
  assert.equal(emoroLabel?.detail.includes("Emporo Plumbing"), false);
  assert.equal(emoro.actions.some((action) => action.action === "delete" || action.action === "merge"), false);
  assert.deepEqual(emoro.companyLabelCounts, { "Emoro Building": 1, "Emporo Plumbing": 0 });

  const emporo = planContactCleanup({
    directory: [card("people/emporo", "+61400444555")],
    people: peopleFromHistory([{ address, business: "emporo", description: "New tap", tenants: [{ name: "Sam", phone: "0400444555", email: "", role: "tenant" }] }]),
  });
  const emporoLabel = emporo.actions.find((action) => action.resourceName === "people/emporo");
  assert.equal(emporoLabel?.action, "label");
  assert.equal(emporoLabel?.detail, "Emporo Plumbing");
  assert.deepEqual(emporo.companyLabelCounts, { "Emoro Building": 0, "Emporo Plumbing": 1 });

  const bothPeople = peopleFromHistory([
    { address, business: "emoro", description: "New tap", tenants: [{ name: "Sam", phone: "0400555666", email: "", role: "tenant" }] },
    { address: "9 Other St, Richmond", business: "emporo", description: "Blocked drain", tenants: [{ name: "Sam", phone: "0400555666", email: "", role: "tenant" }] },
  ]);
  assert.deepEqual(bothPeople[0]?.companies, ["emoro", "emporo"]);
  const both = planContactCleanup({
    directory: [card("people/both", "+61400555666")],
    people: bothPeople,
    groups: { "Emoro Building": "contactGroups/emoro", "Emporo Plumbing": "contactGroups/emporo" },
  });
  const bothLabel = both.actions.find((action) => action.resourceName === "people/both");
  assert.equal(bothLabel?.action, "label");
  assert.equal(bothLabel?.detail.includes("Emoro Building"), true);
  assert.equal(bothLabel?.detail.includes("Emporo Plumbing"), true);
  assert.equal(both.actions.some((action) => action.action === "merge" || action.action === "delete"), false);
  assert.deepEqual(both.companyLabelCounts, { "Emoro Building": 1, "Emporo Plumbing": 1 });
  const bothIds = ((bothLabel?.request?.body as { memberships?: { contactGroupMembership: { contactGroupResourceName: string } }[] }).memberships ?? []).map((row) => row.contactGroupMembership.contactGroupResourceName);
  assert.equal(bothIds.includes("contactGroups/emoro"), true);
  assert.equal(bothIds.includes("contactGroups/emporo"), true);

  const testPeople = peopleFromHistory([{
    address: "TEST 1 Test Street, Testville",
    business: "emoro",
    description: "TEST ONLY. do not save",
    createdAt: "2026-11-24",
    tenants: [{ name: "TEST Lumi Contact", phone: "0430016655", email: "", role: "tenant" }],
  }]);
  const testCard: CleanupContact = {
    resourceName: "people/lumi-test",
    displayName: "TEST Lumi Contact",
    givenName: "TEST Lumi Contact",
    familyName: "TEST 1 Test Street, Testville",
    organization: "TEST ONLY. do not save",
    phones: ["+61430016655"],
    emails: [],
    labels: ["ORO Tenants"],
  };
  const skipped = planContactCleanup({ directory: [testCard], people: testPeople });
  assert.equal(skipped.companyLabelCounts["Emoro Building"], 0);
  assert.equal(skipped.companyLabelCounts["Emporo Plumbing"], 0);
  assert.equal(skipped.actions.some((action) => action.detail.includes("Emoro Building") || action.detail.includes("Emporo Plumbing")), false);
});

test("autosave adds the company label and keeps labels the contact already has", () => {
  const emporoJob = { ...job, business: "emporo" as const, pmName: "", pmPhone: "", pmEmail: "" };
  const created = planCreationContacts(emporoJob, []);
  assert.deepEqual(created.changes.find((row) => row.role === "tenant")?.addLabels, ["ORO Tenants", "Emporo Plumbing"]);
  const existing = person({
    resourceName: "people/elizabeth",
    givenName: "Elizabeth Lowther",
    familyName: "14 Burnt St, Nunawading",
    organization: "Dripping kitchen tap",
    phones: ["+61400111222"],
    emails: ["elizabeth@example.com"],
    memberships: ["contactGroups/emporo", "contactGroups/old"],
  });
  const updated = planCreationContacts({ ...job, pmName: "", pmPhone: "", pmEmail: "" }, [existing]);
  const change = updated.changes.find((row) => row.resourceName === "people/elizabeth");
  assert.deepEqual(change?.addLabels, ["ORO Tenants", "Emoro Building"]);
  assert.deepEqual(change?.existingGroupIds, ["contactGroups/emporo", "contactGroups/old"]);
  const written = creationWriteRequest(change!, {
    "ORO Tenants": "contactGroups/tenants",
    "Emoro Building": "contactGroups/emoro",
    "Emporo Plumbing": "contactGroups/emporo",
  });
  const ids = ((written.body.memberships as { contactGroupMembership: { contactGroupResourceName: string } }[]) ?? []).map((row) => row.contactGroupMembership.contactGroupResourceName);
  assert.deepEqual(ids, ["contactGroups/emporo", "contactGroups/old", "contactGroups/tenants", "contactGroups/emoro"]);
});
