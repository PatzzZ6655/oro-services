import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import {
  completionChannel,
  completionNeighbour,
  completionTarget,
  contactKind,
  contactKindLabel,
  planCompletion,
} from "@/lib/jobs-app/contact-situation";

const jobId = "43091037f9ca81c29f1ece8e773b1dc2";
const address = "1 Test St, Testville VIC 3000";

const tenant = { name: "Sam Lee", phone: "0412 345 678", email: "sam@example.com", role: "tenant" };
const owner = { name: "Alex Owner", phone: "0412 345 679", email: "alex@example.com", role: "owner" };
const neighbour = { name: "Jo Neighbour", phone: "0412 345 670", email: "jo@example.com", role: "neighbour" };

test("contact kinds are Vacant, Tenant, and Owner direct", () => {
  assert.equal(contactKind({ vacant: true }), "vacant");
  assert.equal(contactKind({ access: "vacant" }), "vacant");
  assert.equal(contactKind({ contactParty: "landlord" }), "owner");
  assert.equal(contactKind({ access: "landlord" }), "owner");
  assert.equal(contactKind({ contactParty: "tenant" }), "tenant");
  assert.equal(contactKindLabel("owner"), "Owner direct");
  assert.equal(contactKindLabel("vacant"), "Vacant");
  assert.equal(contactKindLabel("tenant"), "Tenant");
});

test("completion uses email only when a valid non-muted email exists", () => {
  assert.equal(completionChannel({ kind: "tenant", email: "sam@example.com" }), "email");
  assert.equal(completionChannel({ kind: "owner", email: "alex@example.com" }), "email");
  assert.equal(completionChannel({ kind: "tenant", email: "sam@example.com", emailMuted: true }), "sms");
  assert.equal(completionChannel({ kind: "owner", email: "" }), "sms");
  assert.equal(completionChannel({ kind: "vacant", email: "pm@example.com" }), "sms");
});

test("the completion target follows the contact type and skips a muted email", () => {
  const tenantTarget = completionTarget({ kind: "tenant", contacts: [tenant, owner] });
  assert.equal(tenantTarget.email, "sam@example.com");
  const muted = completionTarget({ kind: "tenant", contacts: [{ ...tenant, emailMuted: true }] });
  assert.equal(muted.email, "");
  assert.equal(completionChannel({ kind: "tenant", email: muted.email }), "sms");
  const ownerTarget = completionTarget({ kind: "owner", contacts: [owner] });
  assert.equal(ownerTarget.name, "Alex Owner");
  const vacant = completionTarget({ kind: "vacant", contacts: [tenant], pmName: "Jane PM", pmPhone: "0411 111 111", pmEmail: "pm@example.com" });
  assert.equal(vacant.phone, "+61411111111");
  assert.equal(vacant.email, "");
});

test("neighbour appears in completion only when New Job ticked Neighbour involved", () => {
  assert.equal(completionNeighbour({ neighbourTicked: false, contacts: [tenant, neighbour] }), null);
  const shown = completionNeighbour({ neighbourTicked: true, contacts: [tenant, neighbour] });
  assert.equal(shown?.name, "Jo Neighbour");
});

test("voucher and review toggles change both the SMS and the email", () => {
  const plain = planCompletion({
    kind: "tenant",
    business: "emoro",
    address,
    jobId,
    contacts: [tenant],
    neighbourTicked: false,
    includeVoucher: false,
    includeReview: false,
  });
  assert.equal(plain.channel, "email");
  assert.equal(plain.sms.includes("review"), false);
  assert.equal(plain.email.includes("/rate/"), false);
  assert.equal(plain.sms.includes("voucher"), false);
  assert.equal(plain.email.includes("voucher"), false);
  assert.equal(plain.neighbour, null);

  const full = planCompletion({
    kind: "tenant",
    business: "emoro",
    address,
    jobId,
    contacts: [tenant, neighbour],
    neighbourTicked: true,
    includeVoucher: true,
    includeReview: true,
    reviewLink: "https://www.orosvc.com/rate/example",
    now: new Date("2026-12-14T05:32:00.000Z"),
  });
  assert.match(full.sms, /review/);
  assert.match(full.email, /\/rate\/example/);
  assert.match(full.sms, /\$60 voucher/);
  assert.match(full.email, /\$60 voucher/);
  assert.equal(full.neighbour?.name, "Jo Neighbour");
  assert.equal(full.sms.includes("1."), false);
});

test("vacant completion is the PM key text, and owner without email stays SMS", () => {
  const vacant = planCompletion({
    kind: "vacant",
    business: "emporo",
    address,
    jobId,
    contacts: [],
    neighbourTicked: false,
    pmName: "Jane PM",
    pmPhone: "0411111111",
    includeVoucher: false,
    includeReview: false,
  });
  assert.equal(vacant.channel, "sms");
  assert.match(vacant.sms, /keys are back/);
  const ownerSms = planCompletion({
    kind: "owner",
    business: "emoro",
    address,
    jobId,
    contacts: [{ ...owner, email: "" }],
    neighbourTicked: false,
    includeVoucher: false,
    includeReview: true,
    reviewLink: "https://www.orosvc.com/rate/example",
  });
  assert.equal(ownerSms.channel, "sms");
  assert.match(ownerSms.sms, /\/rate\/example/);
});

test("Leave records the visit first, then one completion step with confirm", () => {
  const leave = readFileSync(new URL("../src/components/jobs/leave-screen.tsx", import.meta.url), "utf8");
  const completion = readFileSync(new URL("../src/components/jobs/leave-completion.tsx", import.meta.url), "utf8");
  const route = readFileSync(new URL("../src/app/jobs/api/leave/route.ts", import.meta.url), "utf8");
  const send = readFileSync(new URL("../src/app/jobs/api/leave/complete/route.ts", import.meta.url), "utf8");
  assert.match(leave, /<LeaveCompletion/);
  assert.equal(leave.includes("<LeaveFeedbackPreview"), false);
  assert.equal(leave.includes("leaveFinishSms("), false);
  assert.match(leave, /Create Tax Invoice/);
  assert.equal(leave.includes("Prepare email"), false);
  assert.match(completion, /Include \$60 voucher/);
  assert.match(completion, /Include review link/);
  assert.match(completion, /Confirm send/);
  assert.match(route, /hidePersonalSms: true/);
  assert.equal(route.includes("feedbackPreview"), false);
  assert.match(send, /confirm: body.confirm === true/);
  const header = readFileSync(new URL("../src/components/jobs/leave-job-header.tsx", import.meta.url), "utf8");
  assert.match(header, /leaveSwitchLabel/);
});
