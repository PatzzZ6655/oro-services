import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import type { ContactJobInput } from "@/lib/platform/contacts/plan";
import { planTenantContacts } from "@/lib/platform/contacts/plan";
import { boroniaBackfill, contactWriteRequest, contactsAutosaveLive, jobForPlan, melbourneDay, planContactUpsert, saveHttpResult, type DirectoryPerson } from "@/lib/platform/contacts/upsert";
import { scheduleNewJobContacts } from "@/lib/platform/contacts/upsert-run";

const boronia: ContactJobInput = {
  id: "job-boronia",
  business: "emoro",
  title: "Jane_34 Darwin Rd, Boronia_Roof vent",
  address: "34 Darwin Rd, Boronia VIC 3155",
  description: "Roof vent",
  status: "New Work Order",
  tenants: [{ notionId: "unknown", name: "Unknown*", phone: "0400000000", email: "unknown@gmail.com", role: "tenant", googleContactId: "" }],
};

const kathy: DirectoryPerson = {
  resourceName: "people/kathy",
  etag: "etag-kathy",
  givenName: "Kathy",
  familyName: "34 Darwin Rd, Boronia",
  organization: "Old work",
  phones: ["+61 400 111 222"],
  emails: [],
  note: "",
};

test("a placeholder job at Boronia plans the three tenants and does not match by address", () => {
  const now = new Date("2026-11-30T02:00:00.000Z");
  assert.equal(melbourneDay(now).month, "2026-11");
  assert.equal(melbourneDay(new Date("2026-11-30T14:00:00.000Z")).month, "2026-12");
  const changes = planContactUpsert(boronia, [kathy], now);
  assert.deepEqual(changes.filter((row) => row.kind === "create").map((row) => row.givenName), boroniaBackfill.map((row) => row.name));
  const moved = changes.find((row) => row.kind === "moved-out");
  assert.equal(moved?.givenName, "Kathy (moved out 2026-11)");
  assert.equal(moved?.familyName, "34 Darwin Rd, Boronia");
  assert.match(moved?.note ?? "", /Moved out 2026-11-30/);
  assert.equal(changes.some((row) => row.resourceName === "people/kathy" && row.kind !== "moved-out"), false);
  const frances = changes.find((row) => row.givenName === "Frances Quittner");
  assert.equal(frances?.kind, "create");
  assert.equal(frances?.familyName, "34 Darwin Rd, Boronia");
  const request = contactWriteRequest(frances!);
  assert.equal(request.method, "POST");
  assert.equal(request.url, "https://people.googleapis.com/v1/people:createContact");
  const movedRequest = contactWriteRequest(moved!);
  assert.equal(movedRequest.method, "PATCH");
  assert.match(movedRequest.url, /updatePersonFields=names,biographies/);
  assert.equal(JSON.stringify(movedRequest.body).includes("delete"), false);
});

test("the same tenant only changes company, and a moved-out tenant who returns loses the tag", () => {
  const frances: DirectoryPerson = {
    resourceName: "people/frances",
    etag: "etag-frances",
    givenName: "Frances Quittner",
    familyName: "34 Darwin Rd, Boronia",
    organization: "Old work",
    phones: ["+61418556297"],
    emails: ["franquittner@gmail.com"],
    note: "",
  };
  const kieran: DirectoryPerson = {
    resourceName: "people/kieran",
    etag: "etag-kieran",
    givenName: "Kieran Quittner (moved out 2026-10)",
    familyName: "10 Other St, Boronia",
    organization: "Old",
    phones: [],
    emails: ["kieranqui@icloud.com"],
    note: "Moved out 2026-10-01.",
  };
  const job: ContactJobInput = {
    ...boronia,
    description: "Roof vent repair",
    tenants: boroniaBackfill,
  };
  const changes = planContactUpsert(job, [frances, kieran, kathy], new Date("2026-11-30T02:00:00.000Z"));
  const company = changes.find((row) => row.resourceName === "people/frances");
  assert.equal(company?.kind, "update-company");
  assert.equal(company?.familyName, "34 Darwin Rd, Boronia");
  assert.equal(company?.organization, "Roof vent repair");
  const companyRequest = contactWriteRequest(company!);
  assert.equal(companyRequest.url.includes("updatePersonFields=organizations"), true);
  assert.equal("names" in companyRequest.body, false);
  const returned = changes.find((row) => row.resourceName === "people/kieran");
  assert.equal(returned?.kind, "return");
  assert.equal(returned?.givenName, "Kieran Quittner");
  assert.equal(returned?.familyName, "34 Darwin Rd, Boronia");
  assert.match(returned?.note ?? "", /Returned 2026-11-30/);
  assert.equal(changes.find((row) => row.resourceName === "people/kathy")?.kind, "moved-out");
  const quiet = planContactUpsert({ ...job, description: "Old work" }, [frances], new Date("2026-11-30T02:00:00.000Z"));
  assert.equal(quiet.some((row) => row.kind === "update-company"), false);
});

test("preview and save plan the same fallback tenants, and old contacts are updated", () => {
  const job: ContactJobInput = {
    id: "42291037f9ca80b18fb5de09f2696281",
    business: "emoro",
    title: "34 Darwin Road",
    address: "34 Darwin Road",
    description: "Roof vent",
    status: "New Work Order",
    tenants: [{ notionId: "unknown", name: "Unknown*", phone: "0400000000", email: "unknown@gmail.com", role: "tenant", googleContactId: "" }],
  };
  const prepared = jobForPlan(job);
  const preview = planTenantContacts([prepared]);
  const saved = planContactUpsert(prepared, []);
  assert.deepEqual(preview.planned.map((row) => row.givenName), boroniaBackfill.map((row) => row.name));
  assert.deepEqual(saved.filter((row) => row.kind === "create").map((row) => row.givenName), preview.planned.map((row) => row.givenName));
  assert.equal(preview.skipped.length, 1);
  const old: DirectoryPerson[] = [
    { resourceName: "people/frances", etag: "e1", givenName: "Frances Quittner 34 Darwin Rd, Boronia", familyName: "", organization: "Roof vent", phones: ["+61418556297"], emails: ["franquittner@gmail.com"], note: "" },
    { resourceName: "people/kieran", etag: "e2", givenName: "Kieran Quittner 34 Darwin Rd, Boronia", familyName: "", organization: "Roof vent", phones: [], emails: ["kieranqui@icloud.com"], note: "" },
    { resourceName: "people/lauren", etag: "e3", givenName: "Lauren Quittner 34 Darwin Rd, Boronia", familyName: "", organization: "Roof vent", phones: [], emails: ["laurenquittner@hotmail.com"], note: "" },
  ];
  const updates = planContactUpsert(prepared, old);
  assert.deepEqual(updates.map((row) => row.kind), ["update-format", "update-format", "update-format"]);
  assert.deepEqual(updates.map((row) => row.givenName), boroniaBackfill.map((row) => row.name));
  assert.equal(updates[0]?.familyName, "34 Darwin Road");
  assert.equal(updates.some((row) => row.kind === "create"), false);
  const request = contactWriteRequest(updates[0]!);
  assert.match(request.url, /people\/frances:updateContact/);
  const names = request.body.names as { givenName: string; familyName: string }[];
  assert.equal(names[0]?.givenName, "Frances Quittner");
  assert.equal(names[0]?.familyName, "34 Darwin Road");
});

test("Road and a titled address still backfill Darwin, and a skip is not a 200", () => {
  const road: ContactJobInput = { ...boronia, address: "34 Darwin Road, Boronia VIC 3155", title: "Roof vent" };
  const fromRoad = planContactUpsert(road, [], new Date("2026-11-30T02:00:00.000Z"));
  assert.equal(fromRoad.filter((row) => row.kind === "create").length, 3);
  const fromTitle: ContactJobInput = { ...boronia, address: "", title: "Jane_34 Darwin Rd, Boronia_Roof vent" };
  assert.equal(planContactUpsert(fromTitle, [], new Date("2026-11-30T02:00:00.000Z")).some((row) => row.givenName === "Frances Quittner"), true);
  const skipped = saveHttpResult({ live: true, created: 0, updated: 0, movedOut: 0, returned: 0, failed: 0, reason: "No tenant could be saved." });
  assert.equal(skipped.status, 422);
  assert.match(skipped.body.error, /No tenant could be saved/);
  const failed = saveHttpResult({ live: true, created: 0, updated: 0, movedOut: 0, returned: 0, failed: 1, reason: "Google Contacts rejected a write." });
  assert.equal(failed.status, 502);
  const saved = saveHttpResult({ live: true, created: 3, updated: 0, movedOut: 0, returned: 0, failed: 0, reason: "Google Contacts was updated." });
  assert.equal(saved.status, 200);
});

test("autosave stays off unless its own flag is set, and the page no longer asks for consent", async () => {
  assert.equal(contactsAutosaveLive({}), false);
  assert.equal(contactsAutosaveLive({ CONTACTS_AUTOSAVE_LIVE: "1" }), true);
  assert.equal(contactsAutosaveLive({ CONTACTS_AUTOSAVE_LIVE: " true " }), true);
  assert.equal(contactsAutosaveLive({ CONTACTS_AUTOSAVE_LIVE: "yes" }), true);
  assert.equal(contactsAutosaveLive({ CONTACTS_AUTOSAVE_LIVE: "0" }), false);
  await scheduleNewJobContacts(boronia, "new-job");
  const screen = readFileSync(new URL("../src/components/platform/contacts.tsx", import.meta.url), "utf8");
  assert.match(screen, /Save now/);
  assert.equal(screen.includes("Going live needs"), false);
  assert.match(screen, /<details/);
  const sql = readFileSync(new URL("../db/migrations/011_contacts_google_audit.sql", import.meta.url), "utf8");
  assert.match(sql, /CREATE TABLE IF NOT EXISTS contacts_google_audit/);
  assert.equal(sql.toLowerCase().includes("refresh"), false);
  assert.equal(sql.includes("DROP"), false);
  const upsert = readFileSync(new URL("../src/lib/platform/contacts/upsert.ts", import.meta.url), "utf8");
  assert.equal(upsert.includes("PLATFORM_AUTOMATION_LIVE"), false);
  const login = readFileSync(new URL("../src/lib/auth/google.ts", import.meta.url), "utf8");
  const jobs = readFileSync(new URL("../src/lib/jobs-app/google.ts", import.meta.url), "utf8");
  assert.match(login, /openid email"/);
  assert.match(jobs, /openid email profile/);
  assert.equal(login.includes("CONTACTS_AUTOSAVE_LIVE"), false);
  assert.equal(jobs.includes("CONTACTS_AUTOSAVE_LIVE"), false);
});
