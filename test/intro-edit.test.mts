import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { introBody, introBookedBody, introBookedSubject, introBookedWhen, introDraftIssue, introEmailWasSent, introSubject } from "@/lib/jobs-app/intro-email";
import { parseNewJobDraft, rewindIntroToCheck } from "@/lib/jobs-app/new-job-draft";

const preview = {
  business: "emoro" as const,
  brand: "Emoro Building",
  address: "1 Test Street",
  pmAgency: "Test Agency",
  desc: "TEST leak",
  tenants: [{ name: "Test Tenant", email: "test.tenant@example.com" }],
};

test("the default intro wording is unchanged and an edit is what gets sent", async () => {
  const subject = introSubject(preview.address, preview.brand);
  const body = introBody(preview, "Test Tenant");
  assert.equal(subject, "Repair Request At 1 Test Street – Emoro Building");
  assert.match(body, /We hope you're having a great week\. We're Emoro Building, and your property manager at Test Agency/);
  assert.match(body, /Our tradie will be in touch soon to arrange a time that works for you/);
  assert.equal(body.includes("One of our tradies"), false);
  assert.match(body, /P {2}0430 016 655/);
  assert.equal(body.includes("will be in touch soon"), true);
  const booked = introBookedBody(preview, "Test Tenant", introBookedWhen(""));
  assert.equal(introBookedSubject(preview.address, preview.brand), "Repair booked at 1 Test Street – Emoro Building");
  assert.match(booked, /your property manager at Test Agency has kindly asked us to look after a repair at 1 Test Street/);
  assert.match(booked, /As discussed, we've booked the repair in for \[date\] \[time\]/);
  assert.match(booked, /If you need to change this time, please let us know at least 24 hours beforehand by replying to this email, and we'll arrange another time\./);
  assert.match(booked, /If you have any other questions, just reply to this email\./);
  assert.equal(booked.includes("If anything changes or you have any questions"), false);
  assert.equal(booked.includes("If anything changes, just reply"), false);
  assert.equal(booked.includes("will be in touch"), false);
  assert.equal(introBookedWhen("2026-12-02"), "Wednesday 2 December, [time]");
  assert.equal(introBookedWhen("2026-12-02T14:30:00+11:00"), "Wednesday 2 December, around 2:30pm");
  assert.equal(introBody(preview, "Test Tenant"), body);
  assert.equal(introDraftIssue({ subject: "", body, checked: preview.tenants, extra: "" })?.field, "subject");
  assert.equal(introDraftIssue({ subject, body: "", checked: [], extra: "" })?.field, "recipients");
  assert.equal(introDraftIssue({ subject, body, checked: [], extra: "not-an-email" })?.field, "extra");
  assert.equal(introDraftIssue({ subject, body: "   ", checked: preview.tenants, extra: "" })?.field, "body");
  assert.equal(introDraftIssue({ subject, body, checked: [{ email: "" }], extra: "extra.tenant@example.com" }), null);

  process.env.MAKE_SHORTCUTS_SECRET = "test-make-secret";
  process.env.MAKE_JOBS_TODAY_URL = "http://127.0.0.1:9/today";
  process.env.MAKE_DEPART_URL = "http://127.0.0.1:9/depart";
  process.env.MAKE_LEAVE_URL = "http://127.0.0.1:9/leave";
  process.env.MAKE_NEWJOB_URL = "http://127.0.0.1:9/new";
  const { sendIntroEmail } = await import("@/lib/jobs-app/webhooks");
  const original = globalThis.fetch;
  let sent = "";
  globalThis.fetch = (async (_url: string, init?: RequestInit) => {
    sent = String(init?.body ?? "");
    return new Response(JSON.stringify({ ok: true, mode: "sendIntroEmail", status: "queued", message: "queued" }), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  }) as typeof fetch;
  try {
    const edited = "Dear Test Tenant,\n\nTEST only. Phone on the job is 0430016655.";
    const result = await sendIntroEmail({
      jobId: "abc123test",
      business: "emoro",
      desc: preview.desc,
      address: preview.address,
      pmAgency: preview.pmAgency,
      tenants: [{ name: "Test Tenant", email: "test.tenant@example.com" }],
      action: "send",
      subject: "TEST intro",
      body: edited,
    });
    assert.equal(result.status, 200);
    const payload = JSON.parse(sent) as Record<string, unknown>;
    assert.equal(payload.mode, "sendIntroEmail");
    assert.equal(payload.action, "send");
    assert.equal(payload.subject, "TEST intro");
    assert.equal(payload.body, edited);
    assert.match(String(payload.html), /Dear Test Tenant,/);
    assert.equal(String(payload.html).includes("<script"), false);
    assert.deepEqual(payload.tenants, [{ name: "Test Tenant", email: "test.tenant@example.com" }]);
    assert.equal(String(payload.body).includes("0430016655"), true);
    await sendIntroEmail({
      jobId: "abc123test",
      business: "emoro",
      desc: preview.desc,
      address: preview.address,
      pmAgency: "",
      tenants: preview.tenants,
      action: "skip",
    });
    const skipped = JSON.parse(sent) as Record<string, unknown>;
    assert.equal(skipped.action, "skip");
    assert.equal("subject" in skipped, false);
    assert.equal("body" in skipped, false);
    assert.equal("html" in skipped, false);
  } finally {
    globalThis.fetch = original;
  }
});

const defaultIntroBody = `Hi Test,

We hope you're having a great week. We're Emoro Building, and your property manager at Test Agency has kindly asked us to look after a repair at 1 Test Street:

TEST leak

Our tradie will be in touch soon to arrange a time that works for you. To help everything go smoothly, we'd be grateful for your help with a few things:

Timing: We always do our best to arrive on time. Occasionally, Melbourne traffic, an earlier job running over, or an urgent safety call such as a gas leak may mean we need to adjust the time. If so, we'll let you know as early as we can and rearrange at no extra cost. We really appreciate your flexibility.
Access: Where possible, please make sure our tradie can reach the work area. It helps a lot if furniture or stored items are moved out of the way, and if you can let us know about any access codes, parking or building rules.
Pets and children: For everyone's safety, we'd appreciate it if pets could be secured and children kept clear of the work area while we're working.
Missed appointments: If we're unable to get access at the agreed time, we may need to rebook, and your property manager may be advised.
Safety first: If our technician finds anything unsafe, we may need to isolate the gas, water or power, or postpone and reschedule the visit until it's made safe. Urgent safety repairs may extend the attendance time. Your safety and the property's safety come first, so we may use fixtures and fittings on site (such as taps and appliances) for safety checks and testing without prior notice.
Cleaning and dust: We always tidy up and clean the work area before we leave. Some repairs use materials such as plaster, sealant, paint or grout that need time to cure and dry, and tasks like cutting or sanding can leave fine dust in the air that takes a little while to settle, so the area may not be completely spotless straight away. Opening a window or two for a few hours helps. We appreciate your understanding. If anything has clearly been left untidy, please take a photo and reply to this email, and we'll sort it out promptly.
Photos: We may take before and after photos of the work area for your property manager's records.

Our full terms are available at https://orosvc.com/terms.

If you have any questions at all, please feel free to reply to this email.

Kind regards,
Emoro Building

Emoro Building Pty Ltd
P  0430 016 655
E  info.emoro@orosvc.com
W  www.orosvc.com
ABN 36 695 596 019`;

test("the default intro body stays byte-identical", () => {
  assert.equal(introBody(preview, "Test Tenant"), defaultIntroBody);
  assert.equal(introSubject(preview.address, preview.brand), "Repair Request At 1 Test Street – Emoro Building");
});

test("the booked intro includes the same notes as the default", () => {
  const booked = introBookedBody(preview, "Test Tenant", introBookedWhen(""));
  const notes = [
    "Timing: We always do our best to arrive on time. Occasionally, Melbourne traffic, an earlier job running over, or an urgent safety call such as a gas leak may mean we need to adjust the time. If so, we'll let you know as early as we can and rearrange at no extra cost. We really appreciate your flexibility.",
    "Access: Where possible, please make sure our tradie can reach the work area. It helps a lot if furniture or stored items are moved out of the way, and if you can let us know about any access codes, parking or building rules.",
    "Pets and children: For everyone's safety, we'd appreciate it if pets could be secured and children kept clear of the work area while we're working.",
    "Missed appointments: If we're unable to get access at the agreed time, we may need to rebook, and your property manager may be advised.",
    "Safety first: If our technician finds anything unsafe, we may need to isolate the gas, water or power, or postpone and reschedule the visit until it's made safe. Urgent safety repairs may extend the attendance time. Your safety and the property's safety come first, so we may use fixtures and fittings on site (such as taps and appliances) for safety checks and testing without prior notice.",
    "Cleaning and dust: We always tidy up and clean the work area before we leave. Some repairs use materials such as plaster, sealant, paint or grout that need time to cure and dry, and tasks like cutting or sanding can leave fine dust in the air that takes a little while to settle, so the area may not be completely spotless straight away. Opening a window or two for a few hours helps. We appreciate your understanding. If anything has clearly been left untidy, please take a photo and reply to this email, and we'll sort it out promptly.",
    "Photos: We may take before and after photos of the work area for your property manager's records.",
  ];
  const bookedAt = booked.indexOf("As discussed, we've booked the repair in for [date] [time].");
  const helpAt = booked.indexOf("To help everything go smoothly, we'd be grateful for your help with a few things:");
  assert.equal(bookedAt >= 0 && helpAt === bookedAt + "As discussed, we've booked the repair in for [date] [time].\n\n".length, true);
  let cursor = helpAt;
  for (const note of notes) {
    const at = booked.indexOf(note, cursor);
    assert.equal(at > cursor, true);
    assert.equal(defaultIntroBody.includes(note), true);
    cursor = at + note.length;
  }
  assert.equal(booked.includes("Our full terms are available at https://orosvc.com/terms."), true);
  assert.equal(booked.includes("If you need to change this time, please let us know at least 24 hours beforehand by replying to this email, and we'll arrange another time."), true);
  assert.equal(booked.includes("If you have any other questions, just reply to this email."), true);
  assert.equal(booked.includes("If anything changes or you have any questions"), false);
  assert.equal(booked.includes("If anything changes, just reply to this email and let us know."), false);
  assert.equal(booked.includes("Our tradie will be in touch soon"), false);
  assert.equal(booked.includes("If you have any questions at all, please feel free to reply to this email."), false);
});

test("back from the intro step returns to check job and does not unsend", () => {
  const draft = rewindIntroToCheck({
    business: "emoro",
    address: "1 Test Street",
    pmAgency: "Test Agency",
    description: "TEST leak",
    notes: "",
    workOrderNumber: "WO-1",
    voucher: "",
    tenants: [{ name: "Test Tenant", phone: "0430016655", email: "test.tenant@example.com" }],
  });
  assert.equal(draft.step, "check");
  assert.equal(draft.phone, "0430016655");
  assert.equal(parseNewJobDraft(JSON.stringify(draft))?.step, "check");
  assert.equal(JSON.stringify(draft).includes("Intro Email"), false);
  assert.equal(introEmailWasSent("sent"), true);
  assert.equal(introEmailWasSent("queued"), true);
  assert.equal(introEmailWasSent("alreadySent"), true);
  assert.equal(introEmailWasSent("skipped"), false);
  const screen = readFileSync(new URL("../src/components/jobs/new-screen.tsx", import.meta.url), "utf8");
  assert.match(screen, /Back to previous step/);
  assert.match(screen, /clearStoredNewJobIntro\(\)/);
  assert.match(screen, /writeStoredNewJobDraft\(draft\)/);
  assert.match(screen, /will not unsend it/);
  assert.equal(screen.includes("Redo this step"), false);
  assert.equal(screen.includes("重做"), false);
});
