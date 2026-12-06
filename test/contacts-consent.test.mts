import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { peopleApiScope } from "@/lib/platform/contacts/plan";
import { contactsAuthUrl, exchangeContactsCode, openContactsState } from "@/lib/platform/contacts/google-auth";
import { countGoogleContacts, findGoogleContactByPhone, listUserContactGroups, readUserContactGroup } from "@/lib/platform/contacts/people-read";
import { decryptRefreshToken, encryptRefreshToken, readContactsGrant, saveContactsGrant } from "@/lib/platform/contacts/token-store";
import type { Query } from "@/lib/jobs/queries";

const secret = "contacts-test-secret";

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

test("contacts consent asks only for the People API scope on its own client", async () => {
  process.env.CONTACTS_GOOGLE_CLIENT_ID = "contacts-client";
  process.env.CONTACTS_GOOGLE_CLIENT_SECRET = "contacts-secret";
  process.env.CONTACTS_TOKEN_SECRET = secret;
  const auth = await contactsAuthUrl({ origin: "https://www.orosvc.com", email: "pat.z@orosvc.com" });
  const url = new URL(auth.url);
  assert.equal(url.searchParams.get("client_id"), "contacts-client");
  assert.equal(url.searchParams.get("scope"), peopleApiScope);
  assert.equal(url.searchParams.get("access_type"), "offline");
  assert.equal(url.searchParams.get("prompt"), "consent");
  assert.equal(url.searchParams.get("include_granted_scopes"), "true");
  assert.equal(url.searchParams.get("redirect_uri"), "https://www.orosvc.com/internal/platform/contacts/connect/callback");
  assert.equal(url.searchParams.get("scope")?.includes("openid"), false);
  assert.equal(url.searchParams.get("scope")?.includes("email"), false);
  const opened = await openContactsState(auth.cookie);
  assert.equal(opened?.email, "pat.z@orosvc.com");
  assert.equal(opened?.state, url.searchParams.get("state"));
  const staff = readFileSync(new URL("../src/lib/auth/google.ts", import.meta.url), "utf8");
  const jobs = readFileSync(new URL("../src/lib/jobs-app/google.ts", import.meta.url), "utf8");
  assert.match(staff, /scope", "openid email"/);
  assert.match(jobs, /openid email profile/);
  assert.equal(staff.includes("auth/contacts"), false);
  assert.equal(jobs.includes("auth/contacts"), false);
  assert.equal(jobs.includes("/internal/platform/contacts"), false);
});

test("the refresh token is stored as ciphertext and is not logged", async () => {
  process.env.CONTACTS_TOKEN_SECRET = secret;
  const refresh = "refresh-token-value-not-for-logs";
  const errors: string[] = [];
  const logs: string[] = [];
  const originalError = console.error;
  const originalLog = console.log;
  console.error = (...args: unknown[]) => { errors.push(args.map(String).join(" ")); };
  console.log = (...args: unknown[]) => { logs.push(args.map(String).join(" ")); };
  try {
    const stored = await encryptRefreshToken(refresh, secret);
    assert.equal(stored.includes(refresh), false);
    assert.equal(await decryptRefreshToken(stored, secret), refresh);
    const rows: { email: string; refresh_token: string }[] = [];
    const query: Query = async <T,>(text: string, params: unknown[] = []) => {
      if (text.startsWith("INSERT")) rows.push({ email: String(params[1]), refresh_token: String(params[2]) });
      return rows as T[];
    };
    await saveContactsGrant(query, "pat.z@orosvc.com", refresh);
    assert.equal(rows[0]?.refresh_token.includes(refresh), false);
    const read = await readContactsGrant(query);
    assert.equal(read?.refreshToken, refresh);
    const fetchImpl: typeof fetch = async () => jsonResponse({ access_token: "access-not-logged", scope: "openid" }, 400);
    await assert.rejects(() => exchangeContactsCode({ code: "code-value", verifier: "verifier-value", redirectUri: "https://www.orosvc.com/internal/platform/contacts/connect/callback" }, fetchImpl));
    assert.equal([...errors, ...logs].some((line) => line.includes(refresh) || line.includes("code-value") || line.includes("access-not-logged")), false);
  } finally {
    console.error = originalError;
    console.log = originalLog;
  }
  const sql = readFileSync(new URL("../db/migrations/010_contacts_google_grant.sql", import.meta.url), "utf8");
  assert.match(sql, /CREATE TABLE IF NOT EXISTS contacts_google_grant/);
  assert.equal(sql.includes("DROP"), false);
});

test("a connected account can be counted and found by phone, and writes are refused", async () => {
  process.env.CONTACTS_GOOGLE_CLIENT_ID = "contacts-client";
  process.env.CONTACTS_GOOGLE_CLIENT_SECRET = "contacts-secret";
  const calls: { url: string; method: string }[] = [];
  const fetchImpl: typeof fetch = async (input, init) => {
    const url = String(input);
    const method = init?.method ?? "GET";
    calls.push({ url, method });
    if (url.includes("oauth2.googleapis.com/token")) return jsonResponse({ access_token: "access-token" });
    if (url.includes("/connections?")) return jsonResponse({ totalPeople: 12 });
    if (url.includes("searchContacts")) {
      return jsonResponse({
        results: [
          { person: { names: [{ givenName: "Frances", familyName: "Quittner" }], phoneNumbers: [{ canonicalForm: "+61412345678" }] } },
          { person: { names: [{ displayName: "Someone else" }], phoneNumbers: [{ value: "0390000000" }] } },
        ],
      });
    }
    return jsonResponse({}, 404);
  };
  assert.equal(await countGoogleContacts("refresh-token-value", fetchImpl), 12);
  const found = await findGoogleContactByPhone("refresh-token-value", "0412 345 678", fetchImpl);
  assert.equal(found.matches, 1);
  assert.deepEqual(found.names, ["Frances Quittner"]);
  assert.equal(calls.every((call) => call.url.includes("oauth2.googleapis.com") || call.method === "GET"), true);
  assert.equal(calls.some((call) => call.url.includes("createContact") || call.url.includes("updateContact")), false);
});

test("contact group inventory lists user labels and skips system groups", async () => {
  process.env.CONTACTS_GOOGLE_CLIENT_ID = "contacts-client";
  process.env.CONTACTS_GOOGLE_CLIENT_SECRET = "contacts-secret";
  const calls: { url: string; method: string }[] = [];
  const fetchImpl: typeof fetch = async (input, init) => {
    const url = String(input);
    const method = init?.method ?? "GET";
    calls.push({ url, method });
    if (url.includes("oauth2.googleapis.com/token")) return jsonResponse({ access_token: "access-token" });
    if (url.includes("/contactGroups?") && !url.includes("pageToken=")) {
      return jsonResponse({
        nextPageToken: "page-2",
        contactGroups: [
          { resourceName: "contactGroups/myContacts", name: "myContacts", formattedName: "My Contacts", groupType: "SYSTEM_CONTACT_GROUP", memberCount: 400 },
          { resourceName: "contactGroups/tenants", name: "ORO Tenants", formattedName: "ORO Tenants", groupType: "USER_CONTACT_GROUP", memberCount: 12 },
          { resourceName: "contactGroups/blank", name: "", groupType: "USER_CONTACT_GROUP", memberCount: 1 },
        ],
      });
    }
    if (url.includes("pageToken=page-2")) {
      return jsonResponse({
        contactGroups: [
          { resourceName: "contactGroups/emoro", name: "Emoro Building", groupType: "USER_CONTACT_GROUP", memberCount: 3 },
        ],
      });
    }
    if (url.endsWith("/contactGroups/tenants?groupFields=name,formattedName,groupType,memberCount") || url.includes("/contactGroups/tenants?")) {
      return jsonResponse({ resourceName: "contactGroups/tenants", name: "ORO Tenants", formattedName: "ORO Tenants", groupType: "USER_CONTACT_GROUP", memberCount: 12 });
    }
    if (url.includes("/contactGroups/starred?")) {
      return jsonResponse({ resourceName: "contactGroups/starred", name: "starred", formattedName: "Starred", groupType: "SYSTEM_CONTACT_GROUP", memberCount: 2 });
    }
    return jsonResponse({}, 404);
  };
  const groups = await listUserContactGroups("refresh-token-value", fetchImpl);
  assert.deepEqual(groups, [
    { resourceName: "contactGroups/tenants", name: "ORO Tenants", formattedName: "ORO Tenants", memberCount: 12 },
    { resourceName: "contactGroups/emoro", name: "Emoro Building", formattedName: "Emoro Building", memberCount: 3 },
  ]);
  assert.equal(calls.filter((call) => call.url.includes("/contactGroups")).every((call) => call.method === "GET"), true);
  assert.equal(calls.some((call) => call.url.includes("members:modify") || call.method === "POST" && call.url.includes("contactGroups")), false);
  const one = await readUserContactGroup("refresh-token-value", "contactGroups/tenants", fetchImpl);
  assert.deepEqual(one, { resourceName: "contactGroups/tenants", name: "ORO Tenants", formattedName: "ORO Tenants", memberCount: 12 });
  const system = await readUserContactGroup("refresh-token-value", "contactGroups/starred", fetchImpl);
  assert.equal(system, null);
  await assert.rejects(() => readUserContactGroup("refresh-token-value", "contactGroups/tenants/members:modify", fetchImpl));
});

test("the contacts page keeps the list and search visible and closes the dry-run notes", () => {
  const screen = readFileSync(new URL("../src/components/platform/contacts.tsx", import.meta.url), "utf8");
  assert.match(screen, /<details className="mt-8">/);
  assert.match(screen, /Details \(后台详情\)/);
  assert.equal(screen.includes("<details open"), false);
  const detailsAt = screen.indexOf("<details");
  assert.ok(detailsAt > screen.indexOf("contact-search"));
  assert.ok(screen.indexOf("Old contacts to reformat") > detailsAt);
  assert.ok(screen.indexOf("When it would run") > detailsAt);
  assert.ok(screen.indexOf("Skipped") > detailsAt);
  assert.ok(screen.indexOf("CONTACTS_AUTOSAVE_LIVE") > detailsAt);
  assert.equal(screen.includes("Shadow mode is on"), false);
});
