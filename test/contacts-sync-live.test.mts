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
    displayName: "Jean Chen · TEST 97 Invoice Test St · Tenant",
    firstName: "Jean",
    suburb: "Mitcham",
    phone: outcome === "no-phone" ? "" : "+61 430 016 655",
    email: "jean@example.com",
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
  assert.deepEqual(body.names, [{ unstructuredName: "Jean Chen · TEST 97 Invoice Test St · Tenant" }]);
  assert.deepEqual(body.organizations, [{ name: "Emoro Building" }]);
  assert.deepEqual(body.phoneNumbers, [{ value: "+61 430 016 655" }]);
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

test("the save button is confirm-only and the route refuses when the switch is off", () => {
  const hint = actionHint("contactsSync");
  assert.equal(hint.length > 0 && hint.length <= 40, true);
  assert.equal(/make|notion/i.test(hint), false);
  const page = readFileSync(new URL("../src/components/jobs/contacts-preview.tsx", import.meta.url), "utf8");
  assert.match(page, /contactsSaveLabel/);
  assert.match(page, /contactsSync/);
  assert.match(page, /confirm: true, notionId/);
  assert.match(page, /contactsSaveProgress/);
  const route = readFileSync(new URL("../src/app/jobs/api/contacts-preview/route.ts", import.meta.url), "utf8");
  assert.match(route, /contactsSyncLive\(\)/);
  assert.match(route, /confirm !== true/);
  assert.match(route, /runContactSyncOne/);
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
    name: "Riley Wilson Unit 2/57 Summit Dr, Bulleen",
    labels: ["ORO Tenants", "Emoro Building"],
    phones: ["+61421500394"],
    emails: ["riley.wilson2301@gmail.com"],
  };
  const maritza = {
    name: "Maritza Brunt",
    labels: ["ORO Tenants", "Emoro Building"],
    phones: ["0427699255"],
    emails: ["maritzabrunt@gmail.com"],
  };
  assert.equal(googleDirectoryMatch([riley], "+61 421 500 394", "riley.wilson2301@gmail.com"), "both");
  assert.equal(googleDirectoryMatch([riley], "0421500394", "Riley.Wilson2301@gmail.com"), "both");
  assert.equal(googleDirectoryMatch([maritza], "+61 427 699 255", "maritzabrunt@gmail.com"), "both");
  assert.equal(googleDirectoryMatch([riley], "+61400000000", "other@example.com"), "");
  const parsed = contactKeysFromConnections({
    connections: [{
      names: [{ displayName: riley.name }],
      phoneNumbers: [{ value: "+61421500394" }],
      emailAddresses: [{ value: riley.emails[0] }],
      memberships: riley.labels.map((label) => ({ contactGroupMembership: { contactGroupResourceName: label } })),
    }],
  });
  assert.equal(googleDirectoryMatch(parsed.people, "0421 500 394", riley.emails[0]!), "both");
  const source: DryContact = {
    notionId: "riley",
    name: "Riley Wilson",
    phone: "0421500394",
    email: "riley.wilson2301@gmail.com",
    role: "tenant",
    jobId: "job-1",
    address: "Unit 2/57 Summit Dr, Bulleen, VIC",
    business: "emoro",
    googleContactId: "",
  };
  const preview = planContactDryRun([source], [{ notionId: "", phone: "+61421500394", email: riley.emails[0]!, where: "google" }]);
  assert.equal(preview[0]?.outcome, "duplicate");
  assert.match(preview[0]?.displayName ?? "", /^Riley Wilson · .+ · Tenant$/);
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
