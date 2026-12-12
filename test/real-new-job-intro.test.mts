import assert from "node:assert/strict";
import test from "node:test";

import { introBody, introBodyToHtml, introSubject } from "@/lib/jobs-app/intro-email";
import { flushNativeIntros } from "@/lib/platform/intro/flush";
import { introHoldForMake, introNotionProperties, introTestInbox } from "@/lib/platform/intro/plan";
import { sendNativeIntro, type IntroMail, type IntroNotion, type IntroPage } from "@/lib/platform/intro/send";
import type { IntroRecord, IntroStore } from "@/lib/platform/intro/store";
import { createNativeJob } from "@/lib/platform/native-job/create";
import { testBranchId } from "@/lib/platform/automations/types";
import type { Query } from "@/lib/jobs/queries";

const morning = new Date("2026-12-06T23:00:00.000Z");
const evening = new Date("2026-12-07T07:00:00.000Z");
const jobId = "42f91037f9ca8100a6aad3485b787543";

function memoryStore(): IntroStore & { rows: Map<string, IntroRecord> } {
  const rows = new Map<string, IntroRecord>();
  return {
    rows,
    async read(id) {
      const row = rows.get(id);
      return row ? { ...row } : null;
    },
    async insert(row) {
      if (rows.has(row.jobId)) return false;
      rows.set(row.jobId, { ...row });
      return true;
    },
    async claim(id) {
      const row = rows.get(id);
      if (!row || row.status !== "queued") return null;
      row.status = "sending";
      return { ...row };
    },
    async update(id, patch) {
      const row = rows.get(id);
      if (!row) return;
      row.status = patch.status;
      if (patch.messageId) row.messageId = patch.messageId;
      if (patch.payload) row.payload = patch.payload;
    },
    async listQueued() {
      return [...rows.values()].filter((row) => row.status === "queued").map((row) => ({ ...row }));
    },
  };
}

function notionFake(page: IntroPage): IntroNotion & { patches: Record<string, unknown>[] } {
  const patches: Record<string, unknown>[] = [];
  let current = page;
  return {
    patches,
    async read() {
      return current;
    },
    async write(_id, properties) {
      patches.push(properties);
      const status = (properties["Intro Email status"] as { select?: { name?: string } })?.select?.name ?? "";
      const rich = properties["Intro Email payload"] as { rich_text?: { text?: { content?: string } }[] } | undefined;
      const payload = (rich?.rich_text ?? []).map((part) => part.text?.content ?? "").join("");
      const thread = properties["Email Thread ID"] as { rich_text?: { text?: { content?: string } }[] } | undefined;
      current = {
        status,
        payload,
        threadId: (thread?.rich_text ?? []).map((part) => part.text?.content ?? "").join(""),
      };
      return true;
    },
  };
}

function richText(value: unknown): string {
  const rich = value as { rich_text?: { text?: { content?: string } }[] } | undefined;
  return (rich?.rich_text ?? []).map((part) => part.text?.content ?? "").join("");
}

test("a real intro is tenant-only, has no time, and saves the thread id", async () => {
  const store = memoryStore();
  const notion = notionFake({ status: "", payload: "" });
  const sent: IntroMail[] = [];
  const tenants = [
    { name: "Ada Tenant", email: "ada@example.com" },
    { name: "Lee Tenant", email: "lee@example.com" },
  ];
  const result = await sendNativeIntro({
    phones: ["0400000000"],
    action: "send",
    business: "emporo",
    jobId,
    address: "2 Pipe St, Testville",
    pmAgency: "Native Test Agency",
    desc: "Leaking tap",
    subject: "Repair booked at 2 Pipe St, Testville – Emporo Plumbing",
    body: "As discussed, we've booked the repair in for Monday, around 9am.",
    tenants,
  }, {
    env: { PLATFORM_NATIVE_INTRO: "1", PLATFORM_REAL_INTRO: "1" },
    now: morning,
    open: async () => ({ query: async () => [], branch: testBranchId }),
    store,
    notion,
    mail: async (message) => {
      sent.push(message);
      return { sent: true, messageId: "<intro@test>" };
    },
    lookupGmail: async (rfc) => {
      assert.equal(rfc, "<intro@test>");
      return { id: "1a25e4c7292b3e01", threadId: "1a25e4c7292b3e02" };
    },
  });
  assert.equal(result.body.ok && result.body.status, "sent");
  assert.equal(sent.length, 1);
  assert.equal(sent[0]?.to, "ada@example.com, lee@example.com");
  assert.equal("cc" in (sent[0] ?? {}), false);
  assert.equal(sent[0]?.subject, introSubject("2 Pipe St, Testville", "Emporo Plumbing"));
  assert.match(sent[0]?.text ?? "", /^Hi Ada and Lee,/);
  assert.equal((sent[0]?.text ?? "").includes("booked the repair"), false);
  assert.match(sent[0]?.html ?? "", /ci3\.googleusercontent\.com\/mail-sig\//);
  assert.equal((sent[0]?.html ?? "").includes("orosvc.com/email/"), false);
  assert.equal(richText(notion.patches[0]?.["Email Msg ID"]), "1a25e4c7292b3e01");
  assert.equal(richText(notion.patches[0]?.["Email Thread ID"]), "1a25e4c7292b3e02");
  assert.equal("Status" in (notion.patches[0] ?? {}), false);
});

test("a platform queue is hidden from Make's flush, and an existing thread is not sent again", async () => {
  const store = memoryStore();
  const notion = notionFake({ status: "", payload: "" });
  const queued = await sendNativeIntro({
    phones: ["0430016655"],
    action: "send",
    business: "emoro",
    jobId,
    address: "1 Test St, Testville",
    pmAgency: "Native Test Agency",
    desc: "Leaking tap",
    subject: "Repair Request At 1 Test St, Testville – Emoro Building",
    body: introBody({
      business: "emoro",
      brand: "Emoro Building",
      address: "1 Test St, Testville",
      pmAgency: "Native Test Agency",
      desc: "Leaking tap",
      tenants: [{ name: "Test Tenant", email: "tenant@example.com" }],
    }, "Test"),
    tenants: [{ name: "Test Tenant", email: "tenant@example.com" }],
  }, {
    env: { PLATFORM_NATIVE_INTRO: "1" },
    now: evening,
    open: async () => ({ query: async () => [], branch: testBranchId }),
    store,
    notion,
    mail: async () => {
      throw new Error("must not send");
    },
  });
  assert.equal(queued.body.ok && queued.body.status, "queued");
  const held = JSON.parse(richText(notion.patches[0]?.["Intro Email payload"])) as { desc?: string; sender?: string };
  assert.equal(held.desc, "");
  assert.equal(held.sender, "platform");
  assert.match(store.rows.get(jobId)?.body ?? "", /Leaking tap/);
  const flushed = await flushNativeIntros({
    now: morning,
    store,
    notion,
    open: async () => ({ query: async () => [], branch: testBranchId }),
    mail: async (message) => {
      assert.equal(message.to, introTestInbox);
      return { sent: true, messageId: "<flushed@test>" };
    },
  });
  assert.equal(flushed.ok && flushed.flush.sent, 1);

  const again = notionFake({ status: "", payload: "", threadId: "<already@test>" });
  let posted = false;
  const skipped = await sendNativeIntro({
    phones: ["0400000000"],
    action: "send",
    business: "emoro",
    jobId,
    address: "1 Test St, Testville",
    pmAgency: "",
    desc: "Leaking tap",
    subject: "Repair Request",
    body: "Hi",
    tenants: [{ name: "Ada", email: "ada@example.com" }],
  }, {
    env: { PLATFORM_NATIVE_INTRO: "1", PLATFORM_REAL_INTRO: "1" },
    now: morning,
    open: async () => ({ query: async () => [], branch: testBranchId }),
    store: memoryStore(),
    notion: again,
    mail: async () => {
      posted = true;
      return { sent: true, messageId: "<no>" };
    },
  });
  assert.equal(skipped.body.ok && skipped.body.status, "alreadySent");
  assert.equal(posted, false);
  const sample = introHoldForMake(JSON.stringify({ desc: "Leaking tap", sender: "platform" }));
  assert.equal(JSON.parse(sample).desc, "");
  const marked = introNotionProperties({
    status: "sent",
    payload: "{}",
    stamp: "2026-12-07T10:00:00",
    gmailMessageId: "1a25e4c7292b3e01",
    gmailThreadId: "1a25e4c7292b3e02",
  });
  assert.equal(richText(marked["Email Msg ID"]), "1a25e4c7292b3e01");
  assert.equal(richText(marked["Email Thread ID"]), "1a25e4c7292b3e02");
  const ignored = introNotionProperties({ status: "sent", payload: "{}", stamp: "2026-12-07T10:00:00", gmailMessageId: "<intro@test>", gmailThreadId: "<intro@test>" });
  assert.equal(ignored["Email Msg ID"], undefined);
  assert.equal(ignored["Email Thread ID"], undefined);
});

test("a native job does not create a Drive folder or link a tenant to the property", async () => {
  const calls: { url: string; properties: Record<string, unknown> }[] = [];
  const fetchImpl: typeof fetch = async (input, init) => {
    const url = String(input);
    const body = typeof init?.body === "string" ? JSON.parse(init.body) as { properties?: Record<string, unknown> } : null;
    const properties = body?.properties ?? {};
    calls.push({ url, properties });
    if (url.includes("/query")) return Response.json({ results: [] });
    const kind = properties.Address ? "1" : properties.Customer ? "2" : properties.Name ? "3" : "4";
    return Response.json({
      id: `11111111-1111-1111-1111-11111111111${kind}`,
      url: "https://www.notion.so/job",
      properties,
    });
  };
  const form = new FormData();
  form.set("business", "emoro");
  form.set("address", "Unit 9/99 Native Test St, Testville VIC 3108");
  form.set("description", "Leaking tap under the kitchen sink");
  form.set("tenants", JSON.stringify([{ name: "Test Tenant", phone: "0430016655", email: "zhuyubskl@gmail.com" }]));
  form.set("pmName", "Pat Test");
  form.set("pmAgency", "Native Test Agency");
  form.set("pmEmail", "zhuyubskl@gmail.com");
  const query: Query = async () => [];
  process.env.NOTION_TOKEN = "test-notion-token";
  const result = await createNativeJob(form, {
    env: { PLATFORM_NATIVE_NEW_JOB: "1" },
    fetchImpl,
    open: async () => ({ query, branch: testBranchId }),
  });
  assert.equal(result.status, 200);
  assert.equal(calls.some((call) => /googleapis\.com\/drive|drive\.google\.com/i.test(call.url)), false);
  const property = calls.find((call) => call.properties.Address);
  const contact = calls.find((call) => call.properties.Name);
  const job = calls.find((call) => call.properties.Job);
  assert.deepEqual(Object.keys(property?.properties ?? {}).sort(), ["Address"]);
  assert.equal("Property" in (contact?.properties ?? {}), false);
  assert.equal("Properties (Plumbing)" in (contact?.properties ?? {}), false);
  assert.ok(job?.properties.Contacts);
  assert.ok(job?.properties.Property);
});

test("intro samples use the company logo and not the old site image", () => {
  for (const business of ["emoro", "emporo"] as const) {
    const brand = business === "emporo" ? "Emporo Plumbing" : "Emoro Building";
    const text = introBody({
      business,
      brand,
      address: "1 Test St, Testville",
      pmAgency: "Native Test Agency",
      desc: "Leaking tap",
      tenants: [{ name: "Pat Test", email: "zhuyubskl@gmail.com" }],
    }, "Pat");
    const html = introBodyToHtml(text, brand);
    assert.match(text, /^Hi Pat,/);
    assert.equal(text.includes("booked the repair"), false);
    assert.match(html, /ci3\.googleusercontent\.com\/mail-sig\//);
    assert.equal(html.includes("orosvc.com/email/"), false);
  }
});
