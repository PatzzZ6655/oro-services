import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { deskStepLines, jobNextView, jobStepLinks } from "@/lib/jobs-app/next-step";
import { chosenIntroEmails } from "@/lib/platform/intro/plan";
import { realMailTo } from "@/lib/platform/real-switch";
import {
  applyMutes,
  emailIsMuted,
  liveEmails,
  phoneIsMuted,
  pmWrongEmailDraft,
  skipMutedEmails,
  skipMutedPhones,
  uniqueEmails,
} from "@/lib/platform/contacts/mute";
import {
  bounceAlertText,
  bounceIsPermanent,
  bounceSmsKeyboard,
  introIsBounced,
  parsePermanentBounce,
} from "@/lib/platform/intro/bounce";
import { defaultSmsTenants, visibleSmsTenants } from "@/lib/sms-reply-tenants";

const permanentDsn = `From: Mail Delivery Subsystem <mailer-daemon@googlemail.com>
Subject: Delivery Status Notification (Failure)
Final-Recipient: rfc822; wrong.tenant@example.com
Original-Message-ID: <intro-123@orosvc.com>
Status: 5.1.1
Diagnostic-Code: smtp; 550 5.1.1 The email account that you tried to reach does not exist.
`;

const temporaryDsn = `From: Mail Delivery Subsystem <mailer-daemon@googlemail.com>
Subject: Delivery Status Notification (Delay)
Final-Recipient: rfc822; tenant@example.com
Status: 4.2.2
Diagnostic-Code: smtp; 451 4.2.2 The recipient inbox is full.
`;

test("wrong phone and wrong email mutes keep the original value and skip it later", () => {
  const mutes = [
    { kind: "phone" as const, value: "0412 345 678" },
    { kind: "email" as const, value: "Wrong.Tenant@Example.com" },
  ];
  const contacts = applyMutes([
    { name: "Sam", phone: "+61412345678", email: "wrong.tenant@example.com" },
    { name: "Alex", phone: "+61412345679", email: "alex@example.com" },
  ], mutes);
  assert.equal(contacts[0]?.phone, "+61412345678");
  assert.equal(contacts[0]?.email, "wrong.tenant@example.com");
  assert.equal(contacts[0]?.phoneMuted, true);
  assert.equal(contacts[0]?.emailMuted, true);
  assert.equal(contacts[1]?.phoneMuted, false);
  assert.equal(phoneIsMuted("0412345678", mutes), true);
  assert.equal(emailIsMuted("WRONG.TENANT@example.com", mutes), true);
  assert.deepEqual(skipMutedPhones(["0412345678", "0412345679"], mutes), ["+61412345679"]);
  assert.deepEqual(skipMutedEmails(["Wrong.Tenant@Example.com", "alex@example.com", "ALEX@example.com"], mutes), ["alex@example.com"]);
  assert.deepEqual(liveEmails(contacts), ["alex@example.com"]);
});

test("automated tenant emails dedupe without regard to case", () => {
  assert.deepEqual(uniqueEmails(["Pat@Example.com", " pat@example.com ", "other@example.com"]), ["pat@example.com", "other@example.com"]);
  assert.deepEqual(chosenIntroEmails([
    { email: "Pat@Example.com" },
    { email: "pat@example.com" },
    { email: "muted@example.com", emailMuted: true },
  ]), ["pat@example.com"]);
  assert.equal(realMailTo({
    testJob: false,
    real: true,
    addresses: ["Pat@Example.com", "pat@example.com"],
    testInbox: "test@example.com",
  }), "pat@example.com");
});

test("SMS reply defaults to every valid tenant", () => {
  const visible = visibleSmsTenants([
    { name: "Sam Lee", phone: "0412 345 678" },
    { name: "Alex Chen", phone: "0412 345 679" },
  ]);
  assert.deepEqual(defaultSmsTenants(visible), ["+61412345678", "+61412345679"]);
});

test("a permanent 5xx bounce is read, and a temporary 4xx is ignored", () => {
  const bounce = parsePermanentBounce(permanentDsn);
  assert.equal(bounce?.recipient, "wrong.tenant@example.com");
  assert.equal(bounce?.statusCode, "5.1.1");
  assert.equal(bounce?.messageId, "intro-123@orosvc.com");
  assert.equal(parsePermanentBounce(temporaryDsn), null);
  assert.equal(bounceIsPermanent("5.1.1", ""), true);
  assert.equal(bounceIsPermanent("4.2.2", "451"), false);
});

test("a bounced intro is 退信, not a tick, and the SMS button opens first booking", () => {
  const facts = {
    status: "Contacting Tenant",
    introStatus: "bounced",
    introBouncedAt: "2026-12-19T01:00:00.000Z",
    emailThreadId: "thread",
    hasTenantPhone: true,
    hasTenantEmail: true,
  };
  assert.equal(introIsBounced(facts.introStatus, facts.introBouncedAt), true);
  assert.deepEqual(deskStepLines(facts).slice(0, 1), ["退信 Intro email"]);
  const view = jobNextView(facts, jobStepLinks({ jobId: "job1", business: "emoro", smsHref: "/sms" }));
  assert.equal(view.items.find((item) => item.id === "intro")?.state, "bounced");
  assert.equal(view.action?.id, "intro");
  const alert = bounceAlertText({ address: "1 Test St", recipient: "wrong.tenant@example.com", statusCode: "5.1.1" });
  assert.match(alert, /Intro bounced/);
  assert.equal(alert.split("\n").length <= 3, true);
  const keyboard = bounceSmsKeyboard({ jobId: "job1", business: "emoro", origin: "https://www.orosvc.com" });
  assert.equal(keyboard.inline_keyboard[0]?.[0]?.text, "💬短信");
  assert.match(keyboard.inline_keyboard[0]?.[0]?.url ?? "", /\/internal\/sms-reply\?job=job1/);
});

test("the PM draft asks for the correct tenant email and does not send", () => {
  const draft = pmWrongEmailDraft({
    address: "1 Test St",
    tenantName: "Sam Lee",
    wrongEmail: "wrong.tenant@example.com",
    bounced: true,
  });
  assert.match(draft.subject, /1 Test St/);
  assert.match(draft.body, /bounced/);
  assert.match(draft.body, /correct email/);
  const migration = readFileSync(new URL("../db/migrations/043_tenant_mute_and_bounce.sql", import.meta.url), "utf8");
  assert.match(migration, /platform\.contact_mutes/);
  assert.match(migration, /platform\.intro_bounces/);
  assert.doesNotMatch(migration, /DROP TABLE|DELETE FROM platform\.job_tenants/);
});
