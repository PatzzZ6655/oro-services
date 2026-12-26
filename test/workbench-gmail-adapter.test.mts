import assert from "node:assert/strict";
import test from "node:test";
import {
  createGmailAdapter,
  dedupeGmailMessages,
  extractWorkOrderNumber,
  normalizeGmailMessage,
  type GmailRawMessage,
  type GmailReadClient,
} from "@/lib/platform/workbench/connectors/gmail-adapter";

const window = {
  windowStart: "2026-12-19T00:00:00.000Z",
  windowEnd: "2026-12-26T02:00:00.000Z",
  cursorToken: "",
};

function message(patch: Partial<GmailRawMessage> & Pick<GmailRawMessage, "id">): GmailRawMessage {
  return {
    threadId: "thread-1",
    from: "agency@example.com",
    to: "info.emoro@orosvc.com",
    subject: "Work order EMB-1001 at 12 River St",
    snippet: "Please attend the leak.",
    body: "Please attend the leak at 12 River St.",
    occurredAt: "2026-12-26T00:20:00.000Z",
    ...patch,
  };
}

test("gmail adapter dedupes seen message IDs and extracts work order plus payload hash", async () => {
  const inbox = [message({ id: "msg-1" }), message({ id: "msg-1" }), message({ id: "msg-2", subject: "Follow up EMB-1001" })];
  assert.deepEqual(dedupeGmailMessages(inbox, ["msg-1"]).map((row) => row.id), ["msg-2"]);
  assert.equal(extractWorkOrderNumber("Please quote EMB-1001 today"), "EMB-1001");
  assert.equal(extractWorkOrderNumber("Work order: EMP-2002"), "EMP-2002");
  assert.match(normalizeGmailMessage(message({ id: "msg-addr", subject: "Quote for 5 Smith St, Collingwood VIC 3066" }), "emoro").address ?? "", /5 Smith St/);

  const normalized = normalizeGmailMessage(message({ id: "msg-1" }), "emoro");
  assert.equal(normalized.threadId, "thread-1");
  assert.equal(normalized.workOrderNumber, "EMB-1001");
  assert.equal(normalized.payloadHash.length, 64);
  assert.equal(normalized.source, "gmail");

  const client: GmailReadClient = {
    configured: true,
    async listWindow() {
      return inbox;
    },
  };
  const adapter = createGmailAdapter({ business: "emoro", client });
  const first = await adapter.fetchWindow(window);
  assert.equal(first.ok, true);
  assert.equal(first.writesExternal, false);
  assert.equal(first.evidence.length, 2);
  const second = await adapter.fetchWindow({ ...window, seenIds: first.seenIds });
  assert.equal(second.evidence.length, 0);
});

test("expired Gmail history 404 falls back to a time-window resync", async () => {
  let windowReads = 0;
  const client: GmailReadClient = {
    configured: true,
    async listWindow() {
      windowReads += 1;
      return [message({ id: "msg-resync" })];
    },
    async listHistory() {
      return { ok: false, status: 404, error: "history expired" };
    },
  };
  const adapter = createGmailAdapter({ business: "emoro", client });
  const result = await adapter.fetchWindow({ ...window, cursorToken: "expired-history" });
  assert.equal(result.ok, true);
  assert.equal(result.historyExpired, true);
  assert.equal(result.usedHistory, false);
  assert.equal(windowReads, 1);
  assert.equal(result.evidence[0]?.externalId, "msg-resync");
  assert.equal(result.nextCursorToken, "");
});

test("missing Gmail credentials fail gracefully as unconfigured and stale", async () => {
  const adapter = createGmailAdapter({
    business: "emoro",
    client: { configured: false, async listWindow() { return []; } },
  });
  const result = await adapter.fetchWindow(window);
  assert.equal(result.ok, false);
  assert.equal(result.status, "unconfigured");
  assert.equal(result.dataStale, true);
  assert.equal(result.writesExternal, false);
});

test("a Gmail read error stays stale and does not throw", async () => {
  const adapter = createGmailAdapter({
    business: "emoro",
    client: {
      configured: true,
      async listWindow() {
        throw new Error("imap timeout");
      },
    },
  });
  const result = await adapter.fetchWindow(window);
  assert.equal(result.ok, false);
  assert.equal(result.status, "error");
  assert.equal(result.dataStale, true);
  assert.match(result.error, /imap timeout/);
});
