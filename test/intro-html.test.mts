import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { introBody, introBodyToHtml, introBookedBody, introBookedWhen, introLandingNotice } from "@/lib/jobs-app/intro-email";
import { schedulePreview } from "@/lib/platform/schedule/preview";

const preview = {
  business: "emoro" as const,
  brand: "Emoro Building",
  address: "1 Test Street",
  pmAgency: "Test Agency",
  desc: "TEST leak",
  tenants: [{ name: "Test Tenant", email: "test.tenant@example.com" }],
};

const labels = ["Timing", "Access", "Pets and children", "Missed appointments", "Safety first", "Cleaning and dust", "Photos"];

function box(html: string): string {
  const match = /<div style="background:#f4f4f5;border-left:3px solid [^"]+">([\s\S]*?)<\/div>/.exec(html);
  assert.ok(match?.[1], "description box");
  return match[1];
}

test("a queued intro is not described as sent", () => {
  assert.equal(introLandingNotice("sent", "Sent."), "Intro email sent.");
  assert.match(introLandingNotice("queued", "queued for the daily flush"), /Queued for the next 07:30 Melbourne time/);
  assert.match(introLandingNotice("failed", "The mailbox refused it."), /mailbox refused/);
});

test("emoro default intro html keeps the words and the grey box", () => {
  const plain = introBody(preview, "Test Tenant");
  const html = introBodyToHtml(plain, "emoro");
  assert.equal(plain.includes("Our tradie will be in touch soon"), true);
  assert.match(html, /border-left:3px solid #CA3500/);
  assert.match(html, /background:#f4f4f5/);
  assert.equal(html.includes("#1E40AF"), false);
  const described = box(html);
  assert.match(described, /TEST leak/);
  assert.equal(described.includes("will be in touch"), false);
  assert.equal(described.includes("repair at"), false);
  assert.match(html, /<ul style="margin:0 0 16px;padding-left:20px">/);
  for (const label of labels) assert.match(html, new RegExp(`<li style="margin:0 0 8px"><b>${label}:</b> `));
  assert.match(html, /<a href="https:\/\/orosvc.com\/terms">https:\/\/orosvc.com\/terms<\/a>/);
  assert.match(html, /Kind regards,<br>Emoro Building/);
  assert.match(html, /margin-top:24px"><table/);
  assert.match(plain, /Kind regards,\nEmoro Building\n\nEmoro Building Pty Ltd/);
  const cleaningAt = html.indexOf("<b>Cleaning and dust:</b>");
  const photosAt = html.indexOf("<b>Photos:</b>");
  assert.equal(cleaningAt > 0 && photosAt > cleaningAt, true);
  assert.equal(html.includes("P  0430 016 655"), false);
  assert.match(html, /alt="Emoro Building logo"/);
  assert.match(html, /border-right:1px solid rgb\(202,53,0\)/);
  assert.match(html, /ABN 36 695 596 019/);
  assert.match(plain, /P {2}0430 016 655/);
  assert.match(plain, /ABN 36 695 596 019/);
  assert.equal(html.includes("<script"), false);
  assert.equal(introBody(preview, "Test Tenant"), plain);
});

test("already booked intro html boxes the problem and leaves the booking line out", () => {
  const when = introBookedWhen("2026-12-02T14:30:00+11:00");
  const plain = introBookedBody(preview, "Test Tenant", when);
  const html = introBodyToHtml(plain, "Emoro Building");
  assert.match(html, /border-left:3px solid #CA3500/);
  const described = box(html);
  assert.match(described, /TEST leak/);
  assert.equal(described.includes("we've booked"), false);
  assert.match(html, /As discussed, we've booked the repair in for Wednesday 2 December, around 2:30pm\./);
  assert.match(html, /<a href="https:\/\/orosvc.com\/terms">https:\/\/orosvc.com\/terms<\/a>/);
  for (const label of labels) assert.match(html, new RegExp(`<b>${label}:</b>`));
  assert.match(html, /Kind regards,<br>Emoro Building/);
  assert.equal(plain.includes("Our tradie will be in touch soon"), false);
});

test("emporo uses the blue rule and edited text is escaped", () => {
  const plumbing = introBody(
    { ...preview, business: "emporo", brand: "Emporo Plumbing", desc: `a <b>tag</b> & "quote"` },
    "Jean",
  );
  const html = introBodyToHtml(plumbing, "emporo");
  assert.match(html, /border-left:3px solid #1E40AF/);
  assert.match(html, /alt="Emporo Plumbing logo"/);
  assert.match(html, /border-right:1px solid rgb\(30,64,175\)/);
  assert.equal(html.includes("#CA3500"), false);
  const described = box(html);
  assert.match(described, /a &lt;b&gt;tag&lt;\/b&gt; &amp; &quot;quote&quot;/);
  assert.equal(described.includes("<b>tag</b>"), false);
  assert.match(html, /Hi Test,/);
  const greeting = introBodyToHtml("Dear Jean,\n\nThe tap is leaking.", "Emoro Building");
  assert.match(greeting, /<p style="margin:0 0 16px">Dear Jean,<\/p>/);
  assert.equal(greeting.includes("Hi Jean"), false);
});

test("a multi-line problem stays in one box", () => {
  const plain = introBody({ ...preview, desc: "First line.\n\nSecond line." }, "Test Tenant");
  const html = introBodyToHtml(plain, "emoro");
  const described = box(html);
  assert.match(described, /First line\./);
  assert.match(described, /Second line\./);
  assert.equal(html.match(/background:#f4f4f5/g)?.length, 1);
  assert.equal(described.includes("will be in touch"), false);
});

test("the portal preview renders this html for the job brand", () => {
  const form = readFileSync(new URL("../src/components/jobs/intro-email-form.tsx", import.meta.url), "utf8");
  const screen = readFileSync(new URL("../src/components/jobs/new-screen.tsx", import.meta.url), "utf8");
  assert.match(form, /introBodyToHtml\(body, business\)/);
  assert.match(screen, /business=\{business \?\? "emoro"\}/);
  const mailer = readFileSync(new URL("../src/lib/gmail.ts", import.meta.url), "utf8");
  assert.match(mailer, /message\.html\?\.trim\(\) \? \{ html: message\.html \} : \{\}/);
  assert.equal(mailer.includes("PLATFORM_AUTOMATION_LIVE"), false);
});

test("schedule created and updated letters stay on their own builder", () => {
  const row = schedulePreview({
    id: "job",
    business: "emoro",
    address: "1 Test Street",
    names: ["Jean"],
    start: "2026-12-02T14:30:00+11:00",
    end: "",
    calendarEventId: "",
    emailThreadId: "",
  });
  assert.match(row.booking, /^Hi Jean,/);
  assert.match(row.update, /Just a quick update/);
  assert.equal(row.booking.includes("<p"), false);
  assert.equal(row.booking.includes("repair at"), false);
  const source = readFileSync(new URL("../src/lib/platform/schedule/preview.ts", import.meta.url), "utf8");
  assert.equal(source.includes("introBodyToHtml"), false);
  assert.equal(source.includes("introBody("), false);
});

test("the send payload keeps the plain body and adds html Make can ignore", async () => {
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
  const plain = introBody({ ...preview, desc: "TEST <leak>" }, "Test Tenant");
  try {
    const result = await sendIntroEmail({
      jobId: "abc123test",
      business: "emoro",
      desc: "TEST <leak>",
      address: preview.address,
      pmAgency: preview.pmAgency,
      tenants: preview.tenants,
      action: "send",
      ccPm: true,
      pmEmail: "pm@agency.com",
      subject: "Repair Request At 1 Test Street – Emoro Building",
      body: plain,
    });
    assert.equal(result.status, 200);
    const payload = JSON.parse(sent) as Record<string, unknown>;
    assert.equal(payload.body, plain);
    assert.equal(payload.ccPm, "1");
    assert.equal(payload.pmEmail, "pm@agency.com");
    assert.match(String(payload.html), /TEST &lt;leak&gt;/);
    assert.match(String(payload.html), /#CA3500/);
    assert.equal(String(payload.html).includes("<leak>"), false);
    await sendIntroEmail({
      jobId: "abc123test",
      business: "emoro",
      desc: preview.desc,
      address: preview.address,
      pmAgency: preview.pmAgency,
      tenants: preview.tenants,
      action: "skip",
    });
    const skipped = JSON.parse(sent) as Record<string, unknown>;
    assert.equal("html" in skipped, false);
    assert.equal("body" in skipped, false);
    assert.equal("subject" in skipped, false);
  } finally {
    globalThis.fetch = original;
  }
});
