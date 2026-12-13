import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { contactsAccountConnected, contactsAccountLine, contactsAccountMissing } from "@/lib/job-action-hints";
import { accountFromStoredEmail, emailFromGoogleAccount } from "@/lib/platform/contacts/grant-email";

test("the desktop line uses the stored grant email and does not invent one", () => {
  assert.equal(accountFromStoredEmail(null), "missing");
  assert.equal(accountFromStoredEmail(undefined), "missing");
  assert.equal(accountFromStoredEmail("  "), "lookup");
  assert.equal(accountFromStoredEmail("not-an-email"), "lookup");
  assert.equal(accountFromStoredEmail("pat.z@orosvc.com"), "pat.z@orosvc.com");
  assert.equal(contactsAccountLine("pat.z@orosvc.com"), "Google 通讯录账号：pat.z@orosvc.com");
  assert.equal(contactsAccountMissing, "未连接");
  assert.equal(contactsAccountConnected, "已连接");
});

test("a blank stored email is read from people/me, then userinfo", () => {
  assert.equal(emailFromGoogleAccount({ emailAddresses: [{ value: "pat.z@orosvc.com" }] }), "pat.z@orosvc.com");
  assert.equal(emailFromGoogleAccount({ email: "pat.z@orosvc.com" }), "pat.z@orosvc.com");
  assert.equal(emailFromGoogleAccount({ email: "people/c123" }), "");
  assert.equal(emailFromGoogleAccount({ access_token: "secret" }), "");
});

test("the account line is read-only and the token stays on the server", () => {
  const route = readFileSync(new URL("../src/app/jobs/api/contacts-preview/route.ts", import.meta.url), "utf8");
  const reader = readFileSync(new URL("../src/lib/platform/contacts/grant-email-read.ts", import.meta.url), "utf8");
  const page = readFileSync(new URL("../src/components/jobs/contacts-preview.tsx", import.meta.url), "utf8");
  assert.match(route, /loadContactsAccountLine/);
  assert.match(page, /preview\.account/);
  assert.match(reader, /SELECT email FROM contacts_google_grant/);
  assert.match(reader, /BEGIN READ ONLY/);
  assert.match(reader, /people\/me\?personFields=emailAddresses/);
  assert.match(reader, /oauth2\/v3\/userinfo/);
  assert.match(reader, /method: "GET"/);
  assert.equal(/\b(insert|update|delete|create)\b/i.test(reader), false);
  assert.equal(reader.includes("createContact"), false);
  assert.equal(reader.includes("refreshToken"), false);
  assert.equal(route.includes("refreshToken"), false);
});
