import assert from "node:assert/strict";
import test from "node:test";
import { closeOnlyConfirmed, createCloseOnlyController, ownerPageFetchJson } from "@/lib/platform/gmail-production/owner-page-transport";

test("owner page transport times out a hung fetch and a hung body", async () => {
  const hungFetch = (() => new Promise(() => undefined)) as unknown as typeof fetch;
  const fetchHang = await ownerPageFetchJson("/hang", { mode: "runner_start" }, { timeoutMs: 20, fetchImpl: hungFetch });
  assert.equal(fetchHang.body.reason, "request_timeout");

  const hungBody = (async () => ({
    status: 200,
    json: () => new Promise(() => undefined),
  })) as unknown as typeof fetch;
  const bodyHang = await ownerPageFetchJson("/hang-body", {}, { timeoutMs: 20, fetchImpl: hungBody });
  assert.equal(bodyHang.body.reason, "request_timeout");
});

test("owner page close-only retries after failure and confirms only explicit close evidence", async () => {
  let calls = 0;
  const controller = createCloseOnlyController(async () => {
    calls += 1;
    if (calls === 1) return { status: 500, body: { ok: false } };
    return {
      status: 200,
      body: {
        ok: true,
        sessionTerminal: true,
        gates: [
          { business: "emoro", sendEnabled: false, revoked: true },
          { business: "emporo", sendEnabled: false, revoked: true },
        ],
      },
    };
  });
  const failed = await controller.close("11111111-1111-4111-8111-111111111111");
  assert.equal(closeOnlyConfirmed(failed), false);
  const retried = await controller.close("11111111-1111-4111-8111-111111111111");
  assert.equal(closeOnlyConfirmed(retried), true);
  assert.equal(calls, 2);
});

test("lost runner_start claim response stays on the close path and does not send", async () => {
  let sends = 0;
  const claim = await ownerPageFetchJson("/internal/api/platform/stage2cd", { mode: "runner_start" }, {
    timeoutMs: 20,
    fetchImpl: (async () => new Promise(() => undefined)) as unknown as typeof fetch,
  });
  if (claim.status !== 200 || claim.body.ok !== true) {
    const closed = await ownerPageFetchJson("/close", {}, {
      fetchImpl: (async () => new Response(JSON.stringify({
        ok: true,
        sessionTerminal: true,
        gates: [
          { business: "emoro", sendEnabled: false, revoked: true },
          { business: "emporo", sendEnabled: false, revoked: true },
        ],
      }), { status: 200 })) as typeof fetch,
    });
    assert.equal(closeOnlyConfirmed(closed), true);
  } else {
    sends += 1;
  }
  assert.equal(sends, 0);
});
