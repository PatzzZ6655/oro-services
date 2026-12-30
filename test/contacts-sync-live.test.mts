import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { actionHint } from "@/lib/job-action-hints";
import type { ContactDryRow } from "@/lib/platform/contacts/dry-run";
import { googleDirectoryMatch, planContactDryRun, type DryContact } from "@/lib/platform/contacts/dry-run";
import { contactKeysFromConnections } from "@/lib/platform/contacts/people-read";
import { contactsSyncLive, googleCreateBody, notionContactSavedProperties, rowsToCreate, syncOneContact, syncWouldCreateRows } from "@/lib/platform/contacts/sync-plan";

function row(outcome: ContactDryRow["outcome"], notionId = "c1"): ContactDryRow {
  return {
    displayName: "Fixture Tenant Alpha · TEST 97 Fictional St · Tenant",
    firstName: "Fixture Alpha",
    suburb: "Melbourne",
    phone: outcome === "no-phone" ? "" : "+61 491 570 006",
    email: "alpha@example.test",
    business: "Emoro Building",
    role: "Tenant",
    notionId,
    jobId: "job-1",
    outcome,
    duplicate: "",
    duplicateWhere: "",
    note: "Added automatically by ORO for Emoro Building. Notion contact c1",
  };
}

test("the sync switch is off unless it is exactly 1", () => {
  assert.equal(contactsSyncLive({}), false);
  assert.equal(contactsSyncLive({ CONTACTS_SYNC_LIVE: "yes" }), false);
  assert.equal(contactsSyncLive({ CONTACTS_SYNC_LIVE: "1" }), true);
  assert.equal(contactsSyncLive({ CONTACTS_AUTOSAVE_LIVE: "1" }), false);
});

test("only a would-create row is sent, and a second pass does not create it again", async () => {
  const rows = [row("would-create", "new"), row("duplicate", "dup"), row("already-saved", "saved"), row("no-phone", "empty")];
  assert.deepEqual(rowsToCreate(rows).map((item) => item.notionId), ["new"]);
  const body = googleCreateBody(rows[0]!);
  assert.deepEqual(body.names, [{ unstructuredName: "Fixture Tenant Alpha · TEST 97 Fictional St · Tenant" }]);
  assert.deepEqual(body.organizations, [{ name: "Emoro Building" }]);
  assert.deepEqual(body.phoneNumbers, [{ value: "+61 491 570 006" }]);
  assert.deepEqual(notionContactSavedProperties("people/c1"), {
    "Google Contact ID": { rich_text: [{ type: "text", text: { content: "people/c1" } }] },
    "Google Contact Status": { select: { name: "saved" } },
  });
  const created: string[] = [];
  const first = await syncWouldCreateRows({
    rows,
    readNotionId: async () => "",
    googleHasPhone: async () => false,
    create: async (item) => { created.push(item.notionId); return "people/c1"; },
    writeNotion: async () => true,
  });
  assert.deepEqual(first.map((item) => item.result), ["created"]);
  const again = await syncWouldCreateRows({
    rows,
    readNotionId: async (id) => id === "new" ? "people/c1" : "",
    googleHasPhone: async () => true,
    create: async () => { throw new Error("must not create"); },
    writeNotion: async () => { throw new Error("must not write"); },
  });
  assert.equal(again[0]?.result, "skipped");
  assert.equal(created.length, 1);
});

test("the retired route cannot call legacy contact sync, even when the old switch is on", () => {
  const hint = actionHint("contactsSync");
  assert.equal(hint.length > 0 && hint.length <= 40, true);
  assert.equal(/make|notion/i.test(hint), false);
  const route = readFileSync(new URL("../src/app/jobs/api/contacts-preview/route.ts", import.meta.url), "utf8");
  assert.match(route, /410/);
  assert.doesNotMatch(route, /contactsSyncLive|runContactSyncOne|request.json/);
  assert.equal(route.includes("runContactSync("), false);
  assert.equal(route.includes("people:updateContact"), false);
  assert.equal(route.includes("deleteContact"), false);
  const live = readFileSync(new URL("../src/lib/platform/contacts/sync-live.ts", import.meta.url), "utf8");
  const preview = readFileSync(new URL("../src/lib/platform/contacts/dry-run-load.ts", import.meta.url), "utf8");
  assert.equal(live.includes("searchContacts"), false);
  assert.equal(preview.includes("searchContacts"), false);
  assert.match(live, /listGoogleContactKeys/);
  assert.match(preview, /listGoogleContactKeys/);
  assert.equal(live.split("peopleAccessToken").length - 1, 2);
});

test("an older Google contact with the same phone or email is a duplicate in either number form", async () => {
  const riley = {
    name: "Fixture Tenant Beta Unit 2/99 Fictional Rd, Melbourne",
    labels: ["ORO Tenants", "Emoro Building"],
    phones: ["+61491570007"],
    emails: ["beta@example.test"],
  };
  const maritza = {
    name: "Fixture Tenant Gamma",
    labels: ["ORO Tenants", "Emoro Building"],
    phones: ["0491570008"],
    emails: ["gamma@example.test"],
  };
  assert.equal(googleDirectoryMatch([riley], "+61 491 570 007", "beta@example.test"), "both");
  assert.equal(googleDirectoryMatch([riley], "0491570007", "BETA@example.test"), "both");
  assert.equal(googleDirectoryMatch([maritza], "+61 491 570 008", "gamma@example.test"), "both");
  assert.equal(googleDirectoryMatch([riley], "+61491570009", "other@example.test"), "");
  const parsed = contactKeysFromConnections({
    connections: [{
      names: [{ displayName: riley.name }],
      phoneNumbers: [{ value: "+61491570007" }],
      emailAddresses: [{ value: riley.emails[0] }],
      memberships: riley.labels.map((label) => ({ contactGroupMembership: { contactGroupResourceName: label } })),
    }],
  });
  assert.equal(googleDirectoryMatch(parsed.people, "0491 570 007", riley.emails[0]!), "both");
  const source: DryContact = {
    notionId: "riley",
    name: "Fixture Tenant Beta",
    phone: "0491570007",
    email: "beta@example.test",
    role: "tenant",
    jobId: "job-1",
    address: "Unit 2/99 Fictional Rd, Melbourne, VIC",
    business: "emoro",
    googleContactId: "",
  };
  const preview = planContactDryRun([source], [{ notionId: "", phone: "+61491570007", email: riley.emails[0]!, where: "google" }]);
  assert.equal(preview[0]?.outcome, "duplicate");
  assert.match(preview[0]?.displayName ?? "", /^Fixture Tenant Beta · .+ · Tenant$/);
  assert.notEqual(preview[0]?.displayName, riley.name);
  let created = 0;
  const skipped = await syncOneContact({
    row: row("would-create", "riley"),
    notionGoogleId: "",
    googleDuplicate: "both",
    create: async () => { created += 1; return { resourceName: "people/c9" }; },
    writeNotion: async () => true,
  });
  assert.equal(skipped.result, "skipped");
  assert.equal(skipped.detail, "duplicate");
  assert.equal(created, 0);
  const failed = await syncOneContact({
    row: row("would-create", "riley"),
    notionGoogleId: "",
    googleDuplicate: "",
    create: async () => ({ status: 400, message: "Request contains an invalid argument." }),
    writeNotion: async () => { throw new Error("must not write"); },
  });
  assert.equal(failed.result, "failed");
  assert.equal(failed.status, 400);
  assert.match(failed.detail, /invalid argument/);
});
