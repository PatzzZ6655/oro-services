import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { introBody } from "@/lib/jobs-app/intro-email";
import { flushNativeIntros } from "@/lib/platform/intro/flush";
import { introInWindow, introNotionProperties, introTestInbox, nativeIntroAllowed, nativeIntroEnabled, payloadSender } from "@/lib/platform/intro/plan";
import { sendNativeIntro, type IntroMail, type IntroNotion, type IntroPage } from "@/lib/platform/intro/send";
import type { IntroRecord, IntroStore } from "@/lib/platform/intro/store";
import { productionBranchId, testBranchId } from "@/lib/platform/automations/types";

const morning = new Date("2026-12-06T23:00:00.000Z");
const evening = new Date("2026-12-07T07:00:00.000Z");
const preview = {
  business: "emoro" as const,
  brand: "Emoro Building",
  address: "1 Test St, Testville",
  pmAgency: "Native Test Agency",
  desc: "Leaking tap",
  tenants: [{ name: "Test Tenant", email: "tenant@example.com" }],
};
const body = introBody(preview, "Test");
const subject = "Repair Request At 1 Test St, Testville – Emoro Building";

function memoryStore(): IntroStore {
  const rows = new Map<string, IntroRecord>();
  return {
    async read(jobId) {
      const row = rows.get(jobId);
      return row ? { ...row } : null;
    },
    async insert(row) {
      if (rows.has(row.jobId)) return false;
      rows.set(row.jobId, { ...row });
      return true;
    },
    async claim(jobId) {
      const row = rows.get(jobId);
      if (!row || row.status !== "queued") return null;
      row.status = "sending";
      return { ...row };
    },
    async update(jobId, patch) {
      const row = rows.get(jobId);
      if (!row) return;
      row.status = patch.status;
      if (patch.messageId) row.messageId = patch.messageId;
      if (patch.subject) row.subject = patch.subject;
      if (patch.body) row.body = patch.body;
      if (patch.html) row.html = patch.html;
      if (patch.payload) row.payload = patch.payload;
    },
    async listQueued() {
      return [...rows.values()].filter((row) => row.status === "queued").map((row) => ({ ...row }));
    },
  };
}

function notionFake(page: IntroPage | null): IntroNotion & { patches: Record<string, unknown>[] } {
  const patches: Record<string, unknown>[] = [];
  let current = page;
  return {
    patches,
    async read() {
      return current;
    },
    async write(_jobId, properties) {
      patches.push(properties);
      const status = (properties["Intro Email status"] as { select?: { name?: string } })?.select?.name ?? "";
      const payload = JSON.stringify(properties["Intro Email payload"] ?? "");
      current = { status, payload: current?.payload ?? payload };
      if (properties["Intro Email payload"]) {
        const rich = properties["Intro Email payload"] as { rich_text?: { text?: { content?: string } }[] };
        current = { status, payload: (rich.rich_text ?? []).map((part) => part.text?.content ?? "").join("") };
      }
      return true;
    },
  };
}

function harness(page: IntroPage | null, now: Date) {
  const store = memoryStore();
  const notion = notionFake(page);
  const sent: IntroMail[] = [];
  const mail = async (message: IntroMail) => {
    sent.push(message);
    return { sent: true, messageId: "<intro@test>" };
  };
  const open = async () => ({ query: async () => [], branch: testBranchId });
  return { store, notion, sent, mail, open, now };
}

const base = {
  phones: ["0430016655"],
  action: "send" as const,
  business: "emoro" as const,
  jobId: "42f91037f9ca8100a6aad3485b787543",
  address: preview.address,
  pmAgency: preview.pmAgency,
  desc: preview.desc,
  subject,
  body,
  tenants: preview.tenants,
};

test("native intro stays off, and a real phone never uses it", () => {
  assert.equal(nativeIntroEnabled({}), false);
  assert.equal(nativeIntroEnabled({ PLATFORM_NATIVE_INTRO: "true" }), false);
  assert.equal(nativeIntroAllowed(["0430016655"], {}), false);
  assert.equal(nativeIntroAllowed(["0430016655"], { PLATFORM_NATIVE_INTRO: "1" }), true);
  assert.equal(nativeIntroAllowed(["0400000000"], { PLATFORM_NATIVE_INTRO: "1" }), false);
  assert.equal(introInWindow(morning), true);
  assert.equal(introInWindow(evening), false);
});

test("a daytime TEST intro uses the preview wording and only the test inbox", async () => {
  const tools = harness({ status: "", payload: "" }, morning);
  const result = await sendNativeIntro(base, { ...tools, env: { PLATFORM_NATIVE_INTRO: "1" } });
  assert.equal(result.status, 200);
  assert.equal(result.body.ok && result.body.status, "sent");
  assert.equal(tools.sent.length, 1);
  assert.equal(tools.sent[0]?.to, introTestInbox);
  assert.equal(tools.sent[0]?.subject, subject);
  assert.equal(tools.sent[0]?.subject.includes("[TEST]"), false);
  assert.match(tools.sent[0]?.text ?? "", /Our tradie will be in touch soon to arrange a time that works for you/);
  assert.match(tools.sent[0]?.html ?? "", /Our tradie will be in touch soon to arrange a time that works for you/);
  assert.match(tools.sent[0]?.html ?? "", /ci3\.googleusercontent\.com/);
  assert.equal(JSON.stringify(tools.sent).includes("tenant@example.com"), false);
  const patch = tools.notion.patches[0] ?? {};
  assert.equal("Status" in patch, false);
  assert.deepEqual(patch["Intro Email status"], { select: { name: "sent" } });
  assert.equal(payloadSender(JSON.stringify({ sender: "platform" })), "platform");
});

test("outside 08:00-17:00 the intro is queued and not sent", async () => {
  const tools = harness({ status: "", payload: "" }, evening);
  const result = await sendNativeIntro(base, { ...tools, env: { PLATFORM_NATIVE_INTRO: "1" } });
  assert.equal(result.body.ok && result.body.status, "queued");
  assert.equal(tools.sent.length, 0);
  const patch = tools.notion.patches[0] ?? {};
  assert.deepEqual(patch["Intro Email status"], { select: { name: "queued" } });
  assert.equal("Status" in patch, false);
  const payload = ((patch["Intro Email payload"] as { rich_text: { text: { content: string } }[] }).rich_text ?? []).map((part) => part.text.content).join("");
  const parsed = JSON.parse(payload) as { sender?: string; tenants?: { email: string }[] };
  assert.equal(parsed.sender, "platform");
  assert.equal(parsed.tenants?.[0]?.email, introTestInbox);
});

test("a job Make already queued is left alone", async () => {
  const tools = harness({ status: "queued", payload: JSON.stringify({ v: 1, tenants: [{ email: "tenant@example.com" }] }) }, morning);
  const result = await sendNativeIntro(base, { ...tools, env: { PLATFORM_NATIVE_INTRO: "1" } });
  assert.equal(result.body.ok && result.body.status, "queued");
  assert.equal(tools.sent.length, 0);
  assert.equal(tools.notion.patches.length, 0);
});

test("an intro that was already sent is not sent again", async () => {
  const tools = harness({ status: "sent", payload: "" }, morning);
  const result = await sendNativeIntro(base, { ...tools, env: { PLATFORM_NATIVE_INTRO: "1" } });
  assert.equal(result.body.ok && result.body.status, "alreadySent");
  assert.equal(tools.sent.length, 0);
});

test("an explicit redo resends the edited intro and a normal send still does not", async () => {
  const tools = harness({ status: "sent", payload: "" }, morning);
  await tools.store.insert({ jobId: base.jobId, business: "emoro", status: "sent", messageId: "<old>", toAddress: introTestInbox, subject, body, html: "", payload: "" });
  const edited = "Edited redo intro for the second visit.";
  const again = await sendNativeIntro({ ...base, body: edited, resend: true }, { ...tools, env: { PLATFORM_NATIVE_INTRO: "1" } });
  assert.equal(again.body.ok && again.body.status, "sent");
  assert.equal(tools.sent.length, 1);
  assert.equal(tools.sent[0]?.text, edited);
  assert.equal(tools.sent[0]?.to, introTestInbox);
});

test("skip writes skipped and does not change the job status", async () => {
  const tools = harness({ status: "", payload: "" }, morning);
  const result = await sendNativeIntro({ ...base, action: "skip" }, { ...tools, env: { PLATFORM_NATIVE_INTRO: "1" } });
  assert.equal(result.body.ok && result.body.status, "skipped");
  assert.equal(tools.sent.length, 0);
  assert.equal("Status" in (tools.notion.patches[0] ?? {}), false);
  assert.deepEqual(tools.notion.patches[0]?.["Intro Email status"], { select: { name: "skipped" } });
});

test("the morning flush sends a platform queue once", async () => {
  const tools = harness({ status: "", payload: "" }, evening);
  await sendNativeIntro(base, { ...tools, env: { PLATFORM_NATIVE_INTRO: "1" } });
  const first = await flushNativeIntros({ ...tools, now: morning, dryRun: false });
  const second = await flushNativeIntros({ ...tools, now: morning, dryRun: false });
  assert.equal(first.ok && first.flush.sent, 1);
  assert.equal(tools.sent.length, 1);
  assert.equal(tools.sent[0]?.to, introTestInbox);
  assert.equal(second.ok && second.flush.sent, 0);
  assert.equal(tools.sent.length, 1);
});

test("a dry run lists the queue and does not send", async () => {
  const tools = harness({ status: "", payload: "" }, evening);
  await sendNativeIntro(base, { ...tools, env: { PLATFORM_NATIVE_INTRO: "1" } });
  const listed = await flushNativeIntros({ ...tools, now: morning, dryRun: true });
  assert.equal(listed.ok && listed.flush.dryRun, true);
  assert.equal(listed.ok && listed.flush.queued, 1);
  assert.equal(tools.sent.length, 0);
  assert.equal(tools.notion.patches.length, 1);
});

test("the production database is refused before any send", async () => {
  let called = false;
  const result = await sendNativeIntro(base, {
    env: { PLATFORM_NATIVE_INTRO: "1" },
    now: morning,
    open: async () => ({ query: async () => [], branch: productionBranchId }),
    notion: { async read() { called = true; return { status: "", payload: "" }; }, async write() { called = true; return true; } },
    mail: async () => { called = true; return { sent: true, messageId: "x" }; },
  });
  assert.equal(result.status, 503);
  assert.equal(called, false);
  const properties = introNotionProperties({ status: "sent", payload: "{}", stamp: "2026-12-07T10:00:00", clearFlag: true, messageId: "abc" });
  assert.equal("Status" in properties, false);
  const vercel = readFileSync(new URL("../vercel.json", import.meta.url), "utf8");
  const route = readFileSync(new URL("../src/app/api/platform/intro-flush/route.ts", import.meta.url), "utf8");
  assert.match(route, /CRON_SECRET/);
  assert.match(route, /dry_run/);
  assert.equal(vercel.includes("intro-flush"), false);
});
