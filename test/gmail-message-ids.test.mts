import assert from "node:assert/strict";
import test from "node:test";

import { testBranchId } from "@/lib/platform/automations/types";
import { gmailApiId, lookupGmailByRfc822, smtpReplyHeader, smtpThreadId } from "@/lib/platform/gmail-ids";
import { sendNativeIntro, type IntroMail, type IntroNotion, type IntroPage } from "@/lib/platform/intro/send";
import type { IntroRecord, IntroStore } from "@/lib/platform/intro/store";

const morning = new Date("2026-12-06T23:00:00.000Z");
const messageId = "1a25e4c7292b3e01";
const threadId = "1a25e4c7292b3e02";

test("a Gmail id is hex, and an RFC Message-ID stays a header", () => {
  assert.equal(gmailApiId(messageId), messageId);
  assert.equal(gmailApiId(`<34eab76c-1111-2222-3333-444444444444@orosvc.com>`), "");
  assert.equal(smtpReplyHeader(`<34eab76c-1111-2222-3333-444444444444@orosvc.com>`), "<34eab76c-1111-2222-3333-444444444444@orosvc.com>");
  assert.equal(smtpReplyHeader(messageId), "");
  assert.equal(smtpReplyHeader("thread-1"), "thread-1");
  assert.equal(smtpThreadId(messageId, "thread-1", "<intro@test>"), "<intro@test>");
});

test("rfc822msgid search reads Gmail's id and thread id", async () => {
  const calls: string[] = [];
  const fetchImpl: typeof fetch = async (input) => {
    const url = String(input);
    calls.push(url);
    if (url.includes("oauth2.googleapis.com")) return Response.json({ access_token: "token" });
    const query = new URL(url).searchParams.get("q") ?? "";
    assert.equal(query, "rfc822msgid:<34eab76c-1111-2222-3333-444444444444@orosvc.com>");
    return Response.json({ messages: [{ id: messageId, threadId }] });
  };
  const found = await lookupGmailByRfc822("<34eab76c-1111-2222-3333-444444444444@orosvc.com>", {
    fetchImpl,
    env: { GOOGLE_GMAIL_REFRESH_TOKEN: "refresh", GOOGLE_GMAIL_CLIENT_ID: "id", GOOGLE_GMAIL_CLIENT_SECRET: "secret" },
  });
  assert.deepEqual(found, { id: messageId, threadId });
  assert.equal(calls.some((url) => url.includes("users/me/messages")), true);
});

test("a missing Gmail token does not call Gmail", async () => {
  let called = false;
  const fetchImpl: typeof fetch = async () => {
    called = true;
    return Response.json({});
  };
  const found = await lookupGmailByRfc822("<intro@test>", { fetchImpl, env: {} });
  assert.equal(found, null);
  assert.equal(called, false);
});

test("the intro stores Gmail ids in Notion and the copy, and keeps the RFC header beside them", async () => {
  const jobId = "42f91037f9ca8100a6aad3485b787543";
  const rows = new Map<string, IntroRecord>();
  const store: IntroStore = {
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
      if (patch.gmailMessageId) row.gmailMessageId = patch.gmailMessageId;
      if (patch.gmailThreadId) row.gmailThreadId = patch.gmailThreadId;
    },
    async listQueued() {
      return [...rows.values()].filter((row) => row.status === "queued");
    },
  };
  const patches: Record<string, unknown>[] = [];
  const notion: IntroNotion = {
    async read(): Promise<IntroPage> {
      return { status: "", payload: "" };
    },
    async write(_id, properties) {
      patches.push(properties);
      return true;
    },
  };
  const sql: { text: string; params: unknown[] }[] = [];
  const query = async (text: string, params?: unknown[]) => {
    sql.push({ text, params: params ?? [] });
    return [];
  };
  let looked = false;
  const result = await sendNativeIntro({
    phones: ["0400000000"],
    action: "send",
    business: "emoro",
    jobId,
    address: "1 Test St, Testville",
    pmAgency: "Native Test Agency",
    desc: "Leaking tap",
    subject: "Repair Request At 1 Test St, Testville – Emoro Building",
    body: "Hi Ada,\n\nLeaking tap.",
    tenants: [{ name: "Ada Tenant", email: "ada@example.com" }],
  }, {
    env: { PLATFORM_NATIVE_INTRO: "1", PLATFORM_REAL_INTRO: "1" },
    now: morning,
    open: async () => ({ query, branch: testBranchId }),
    store,
    notion,
    mail: async (message: IntroMail) => {
      assert.match(message.to, /ada@example.com/);
      return { sent: true, messageId: "<34eab76c-1111-2222-3333-444444444444@orosvc.com>" };
    },
    lookupGmail: async (rfc) => {
      looked = true;
      assert.equal(rfc, "<34eab76c-1111-2222-3333-444444444444@orosvc.com>");
      return { id: messageId, threadId };
    },
  });
  assert.equal(result.body.ok && result.body.status, "sent");
  assert.equal(looked, true);
  const rich = (value: unknown) => {
    const text = (value as { rich_text?: { text?: { content?: string } }[] } | undefined)?.rich_text ?? [];
    return text.map((part) => part.text?.content ?? "").join("");
  };
  assert.equal(rich(patches.at(-1)?.["Email Msg ID"]), messageId);
  assert.equal(rich(patches.at(-1)?.["Email Thread ID"]), threadId);
  assert.equal(JSON.stringify(patches).includes("34eab76c"), false);
  assert.equal(rows.get(jobId)?.messageId, "<34eab76c-1111-2222-3333-444444444444@orosvc.com>");
  assert.equal(rows.get(jobId)?.gmailMessageId, messageId);
  assert.equal(rows.get(jobId)?.gmailThreadId, threadId);
  const saved = sql.find((item) => item.text.includes("UPDATE platform.jobs"));
  assert.deepEqual(saved?.params, [jobId, messageId, threadId, "<34eab76c-1111-2222-3333-444444444444@orosvc.com>"]);
});

test("ids already on the send response skip the lookup", async () => {
  const jobId = "42f91037f9ca8100a6aad3485b787543";
  const rows = new Map<string, IntroRecord>();
  const store: IntroStore = {
    async read(id) {
      const row = rows.get(id);
      return row ? { ...row } : null;
    },
    async insert(row) {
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
    },
    async listQueued() {
      return [];
    },
  };
  let looked = false;
  const result = await sendNativeIntro({
    phones: ["0400000000"],
    action: "send",
    business: "emporo",
    jobId,
    address: "2 Pipe St, Testville",
    pmAgency: "",
    desc: "Leak",
    subject: "Repair booked",
    body: "Hi Ada,",
    tenants: [{ name: "Ada", email: "ada@example.com" }],
  }, {
    env: { PLATFORM_NATIVE_INTRO: "1", PLATFORM_REAL_INTRO: "1" },
    now: morning,
    open: async () => ({ query: async () => [], branch: testBranchId }),
    store,
    notion: {
      async read() {
        return { status: "", payload: "" };
      },
      async write() {
        return true;
      },
    },
    mail: async () => ({ sent: true, messageId: "<intro@test>", gmailId: messageId, gmailThreadId: threadId }),
    lookupGmail: async () => {
      looked = true;
      return null;
    },
  });
  assert.equal(result.body.ok && result.body.status, "sent");
  assert.equal(looked, false);
});
