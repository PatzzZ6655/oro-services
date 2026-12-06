import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { bricksAcceptanceMatches, bricksInclusiveAmount, bricksQuoteBody, bricksSendTarget, parseBricksAgent } from "@/lib/platform/billing/bricks";
import { quoteTestRecipient } from "@/lib/platform/billing/quote-mail";
import { deliverQuoteReply } from "@/lib/platform/billing/quote-send";
import { acceptFromBricks, markShadowQuoteSent, undoBricksAcceptance, undoManualAcceptance } from "@/lib/platform/billing/quote-store";
import { testBranchId } from "@/lib/platform/automations/types";
import type { Query } from "@/lib/jobs/queries";

const request = {
  from: "Agency Name <reply@bricksandagent.com>",
  subject: "Quote request (1000000001) - TEST 1 Test Street. Reference Number: AU1TEST",
  body: "Please quote.\nhttps://trade.bricksandagent.com/external/overview/test-job",
};

test("B+A subjects and bodies yield the job number, reference, and trade link", () => {
  const quote = parseBricksAgent(request);
  assert.equal(quote?.kind, "request");
  assert.equal(quote?.jobNumber, "1000000001");
  assert.equal(quote?.reference, "AU1TEST");
  assert.equal(quote?.tradeUrl, "https://trade.bricksandagent.com/external/overview/test-job");
  const reminder = parseBricksAgent({
    from: "reply@bricksandagent.com",
    subject: "Reminder to provide a quote at TEST 1 Test Street. Reference Number: AU1TEST",
    body: "",
  });
  assert.equal(reminder?.kind, "reminder");
  assert.equal(reminder?.reference, "AU1TEST");
  const accepted = parseBricksAgent({
    from: "reply@bricksandagent.com",
    subject: "QUOTE ACCEPTED: A Work Order is now available for the job (1000000001)",
    body: "",
  });
  assert.equal(accepted?.kind, "accepted");
  assert.equal(accepted?.jobNumber, "1000000001");
  const order = parseBricksAgent({
    from: "reply@bricksandagent.com",
    subject: "Work order for the job (1000000001) at TEST 1 Test Street",
    body: "",
  });
  assert.equal(order?.kind, "work-order");
  assert.equal(parseBricksAgent({ from: "pm@example.com", subject: "Please quote the tap", body: "Tap" }), null);
});

test("a B+A reply uses the agency lines and a GST-inclusive amount", () => {
  assert.equal(bricksInclusiveAmount("150.00"), "$165.00");
  assert.equal(bricksInclusiveAmount("1500.00"), "$1,650.00");
  const body = bricksQuoteBody({ company: "emoro", amountEx: "150.00", comments: "We will replace the kitchen tap." });
  assert.equal(body.text.startsWith("Quote Amount: $165.00\nComments: [We will replace the kitchen tap.]"), true);
  assert.match(body.text, /Emoro Building/);
  const lines = body.text.split("\n");
  assert.equal(lines[0], "Quote Amount: $165.00");
  assert.equal(lines[1], "Comments: [We will replace the kitchen tap.]");
  assert.equal(/tenant/i.test(body.text), false);
});

test("a TEST B+A send goes to the test inbox and never to bricksandagent.com", async () => {
  const target = bricksSendTarget({ testJob: true, flagOn: true });
  assert.equal("to" in target && target.to, quoteTestRecipient);
  assert.equal("intended" in target && target.intended, "reply@bricksandagent.com");
  assert.equal("blocked" in bricksSendTarget({ testJob: false, flagOn: true }), true);
  assert.equal("blocked" in bricksSendTarget({ testJob: true, flagOn: false }), true);
  const sentTo: string[] = [];
  const sent = await deliverQuoteReply({
    env: { PLATFORM_BILLING_SHADOW: "1" },
    job: { address: "TEST 1 Test Street" },
    company: "emporo",
    kind: "email",
    address: "TEST 1 Test Street",
    subject: request.subject,
    threadId: "thread-ba",
    scope: "We will replace the tap.",
    amount: "150.00",
    bricks: true,
    send: async (message) => {
      sentTo.push(message.to);
      assert.equal(message.to.includes("bricksandagent.com"), false);
      assert.equal(message.cc, "");
      assert.match(message.text, /^Quote Amount: /);
      assert.equal(message.inReplyTo, "thread-ba");
      return true;
    },
  });
  assert.equal(sent.sent, true);
  assert.deepEqual(sentTo, [quoteTestRecipient]);
  let calls = 0;
  const blocked = await deliverQuoteReply({
    env: { PLATFORM_BILLING_SHADOW: "1" },
    job: { address: "9 Hill Court" },
    company: "emoro",
    kind: "email",
    address: "9 Hill Court",
    subject: request.subject,
    threadId: "thread-ba",
    bricks: true,
    send: async () => {
      calls += 1;
      return true;
    },
  });
  assert.equal(blocked.sent, false);
  assert.equal(calls, 0);
});

test("a QUOTE ACCEPTED email accepts the latest quote and Undo removes only that mark", async () => {
  assert.equal(bricksAcceptanceMatches(
    { from: "reply@bricksandagent.com", subject: "QUOTE ACCEPTED: A Work Order is now available for the job (1000000001)" },
    { jobNumber: "1000000001", reference: "" },
  ), true);
  assert.equal(bricksAcceptanceMatches(
    { from: "reply@bricksandagent.com", subject: "QUOTE ACCEPTED: A Work Order is now available for the job (1000000001)" },
    { jobNumber: "999", reference: "AU1TEST" },
  ), false);
  assert.equal(bricksAcceptanceMatches(
    { from: "pm@example.com", subject: "OK" },
    { jobNumber: "1000000001", reference: "" },
  ), false);
  const events: { action: string; detail: string }[] = [];
  const query = (async (text: string, params: unknown[] = []) => {
    if (text.includes("bricks-undo") && text.includes("SELECT")) {
      return events.filter((event) => event.action === "bricks-undo").map((event) => ({ id: "undo" })) as never[];
    }
    if (text.includes("SELECT id::text AS id FROM platform.billing_docs")) return [{ id: "doc-1" }] as never[];
    if (text.includes("action = 'accepted' LIMIT 1")) {
      return events.filter((event) => event.action === "accepted").map(() => ({ id: "event-1" })) as never[];
    }
    if (text.includes("INSERT INTO platform.billing_events") && text.includes("accepted")) {
      events.push({ action: "accepted", detail: String(params[1]) });
      return [] as never[];
    }
    if (text.includes("detail->>'emailId'")) return [{ email_id: "mail-1" }] as never[];
    if (text.startsWith("DELETE")) {
      events.splice(0, events.length);
      return [] as never[];
    }
    if (text.includes("'bricks-undo'")) {
      events.push({ action: "bricks-undo", detail: String(params[1] ?? "") });
      return [] as never[];
    }
    return [] as never[];
  }) as Query;
  const saved = await acceptFromBricks({
    env: { PLATFORM_BILLING_SHADOW: "1" },
    job: { address: "TEST 1 Test Street" },
    jobId: "job-1",
    emailId: "mail-1",
    at: "2026-12-06T12:00:00.000Z",
    query,
    branchId: testBranchId,
  });
  assert.equal(saved.accepted, true);
  assert.match(events[0]?.detail ?? "", /bricks-agent/);
  assert.match(events[0]?.detail ?? "", /mail-1/);
  const undone = await undoBricksAcceptance({
    env: { PLATFORM_BILLING_SHADOW: "1" },
    job: { address: "TEST 1 Test Street" },
    jobId: "job-1",
    query,
    branchId: testBranchId,
  });
  assert.equal(undone.undone, true);
  const again = await acceptFromBricks({
    env: { PLATFORM_BILLING_SHADOW: "1" },
    job: { address: "TEST 1 Test Street" },
    jobId: "job-1",
    emailId: "mail-1",
    at: "2026-12-06T12:05:00.000Z",
    query,
    branchId: testBranchId,
  });
  assert.equal(again.reason, "undone");
  const manual: { action: string; detail: string }[] = [{ action: "accepted", detail: JSON.stringify({ source: "manual" }) }, { action: "accepted", detail: JSON.stringify({ source: "bricks-agent", emailId: "mail-9" }) }];
  const manualQuery = (async (text: string) => {
    if (text.includes("SELECT id::text AS id FROM platform.billing_docs")) return [{ id: "doc-1" }] as never[];
    if (text.includes("<> 'bricks-agent'")) {
      const kept = manual.filter((event) => event.detail.includes("bricks-agent"));
      manual.splice(0, manual.length, ...kept);
      return [] as never[];
    }
    return [] as never[];
  }) as Query;
  const removed = await undoManualAcceptance({
    env: { PLATFORM_BILLING_SHADOW: "1" },
    job: { address: "TEST 1 Test Street" },
    jobId: "job-1",
    query: manualQuery,
    branchId: testBranchId,
  });
  assert.equal(removed.undone, true);
  assert.equal(manual.length, 1);
  assert.match(manual[0]?.detail ?? "", /bricks-agent/);
  const sent = await markShadowQuoteSent({
    env: { PLATFORM_BILLING_SHADOW: "1" },
    job: { address: "TEST 1 Test Street" },
    jobId: "job-1",
    query: (async (text: string) => {
      if (text.includes("SELECT id::text AS id, number")) return [{ id: "doc-1", number: "" }] as never[];
      if (text.includes("RETURNING next - 1")) return [{ allocated: 4 }] as never[];
      if (text.includes("SET status = 'sent'")) return [] as never[];
      if (text.includes("'sent'")) return [] as never[];
      return [] as never[];
    }) as Query,
    branchId: testBranchId,
  });
  assert.equal(sent.updated, true);
  assert.equal(sent.number, "TEST_Q_S004");
  assert.equal(sent.number.startsWith("EMB_Q_"), false);
  const noted: string[] = [];
  const kept = await markShadowQuoteSent({
    env: { PLATFORM_BILLING_SHADOW: "1" },
    job: { address: "TEST 1 Test Street" },
    jobId: "job-1",
    query: (async (text: string, params: unknown[] = []) => {
      noted.push(text);
      if (text.includes("SELECT id::text AS id, number")) return [{ id: "doc-1", number: "", note: "TEST_Q_S002" }] as never[];
      if (text.includes("SET number")) {
        assert.equal(params[1], "TEST_Q_S002");
        return [] as never[];
      }
      return [] as never[];
    }) as Query,
    branchId: testBranchId,
  });
  assert.equal(kept.number, "TEST_Q_S002");
  assert.equal(noted.some((text) => text.includes("status = 'sent'")), false);
  assert.equal(noted.some((text) => text.includes("RETURNING next - 1")), false);
  const migrate = readFileSync(new URL("../src/lib/platform/parallel/migrate.ts", import.meta.url), "utf8");
  assert.equal(migrate.includes("026_platform_billing_agency"), false);
});
