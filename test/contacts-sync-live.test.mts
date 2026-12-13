import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { actionHint } from "@/lib/job-action-hints";
import type { ContactDryRow } from "@/lib/platform/contacts/dry-run";
import { contactsSyncLive, googleCreateBody, notionContactSavedProperties, rowsToCreate, syncWouldCreateRows } from "@/lib/platform/contacts/sync-plan";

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
  assert.match(page, /confirm: true/);
  const route = readFileSync(new URL("../src/app/jobs/api/contacts-preview/route.ts", import.meta.url), "utf8");
  assert.match(route, /contactsSyncLive\(\)/);
  assert.match(route, /confirm !== true/);
  assert.equal(route.includes("people:updateContact"), false);
  assert.equal(route.includes("deleteContact"), false);
});
