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
  assert.match(body, /One of our tradies will be in touch soon/);
  assert.match(body, /P {2}0430 016 655/);
  assert.equal(body.includes("will be in touch soon"), true);
  const booked = introBookedBody(preview, "Test Tenant", introBookedWhen(""));
  assert.equal(introBookedSubject(preview.address, preview.brand), "Repair booked at 1 Test Street – Emoro Building");
  assert.match(booked, /your property manager at Test Agency has kindly asked us to look after a repair at 1 Test Street/);
  assert.match(booked, /We've already locked in \[date\] \[time\] with you, so there's no need to arrange another time/);
  assert.match(booked, /If anything changes, just reply to this email and let us know/);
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
  } finally {
    globalThis.fetch = original;
  }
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
