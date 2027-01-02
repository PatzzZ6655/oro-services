import assert from "node:assert/strict";
import test from "node:test";
import type { Query } from "@/lib/jobs/queries";
import { testBranchId } from "@/lib/platform/automations/types";
import type { JobFields } from "@/lib/platform/jobs/edit";
import { recordJobEdit } from "@/lib/platform/jobs/shadow-record";
import { skippedNotTest } from "@/lib/platform/test-job";

const oldTimes = {
  scheduled_at: "2026-12-07T09:00",
  google_calendar_event_id: "",
  key_collect_date: "2026-12-01",
  key_collect_time: "09:00",
  key_collect_event_id: "",
  key_return_date: "2026-12-02",
  key_return_time: "11:00",
  key_return_event_id: "",
  waiting_follow_date: "2026-12-03",
  waiting_follow_time: "",
  waiting_event_id: "",
  email_thread_id: "thread",
};

function fields(extra: Partial<JobFields> = {}): JobFields {
  return {
    status: "Time Confirming",
    booked: "2026-12-08 10:00",
    description: "Leak",
    tenantName: "Jean",
    tenantPhone: "0430016655",
    tenantEmail: "jean@example.com",
    amount: "",
    keyCollectDate: "2026-12-09",
    keyCollectTime: "09:00",
    keyReturnDate: "2026-12-10",
    keyReturnTime: "11:00",
    waitingDate: "2026-12-11",
    waitingTime: "",
    ...extra,
  };
}

function edit(next: JobFields, eventId = "") {
  return {
    jobId: "42891037f9ca81d1bf29e36c8e79b070",
    business: "emoro" as const,
    who: "Pat",
    what: "Booked time",
    reason: "Move the visit",
    before: oldTimes.scheduled_at,
    after: next.booked,
    title: "TEST",
    address: "1 Test Street",
    fields: next,
    priority: "",
    contactState: "has_contact" as const,
    rework: false,
    scheduledEnd: "",
    calendarEventId: eventId,
    emailThreadId: "thread",
    pmEmail: "pm@example.com",
    propertyId: "",
  };
}

function queryFor(next: JobFields, eventId = ""): Query {
  let saved = false;
  return async (text) => {
    if(text.includes("n.nspname='workflow_rel' AND c.relname='receipt'"))return [{columns:0,receipt:false}] as never[];
    if (text.includes("SELECT scheduled_at")) {
      if (!saved) return [{ ...oldTimes, google_calendar_event_id: eventId }] as never[];
      return [{
        ...oldTimes,
        scheduled_at: next.booked,
        google_calendar_event_id: eventId,
        key_collect_date: next.keyCollectDate,
        key_collect_time: next.keyCollectTime,
        key_return_date: next.keyReturnDate,
        key_return_time: next.keyReturnTime,
        waiting_follow_date: next.waitingDate,
        waiting_follow_time: next.waitingTime,
      }] as never[];
    }
    if (text.includes("INSERT INTO platform.jobs (")) saved = true;
    return [];
  };
}

test("a booked time change is planned from the time stored before the save", async () => {
  const previousSync = process.env.CALENDAR_SYNC_ENABLED;
  const previousId = process.env.GOOGLE_CALENDAR_CLIENT_ID;
  const previousSecret = process.env.GOOGLE_CALENDAR_CLIENT_SECRET;
  const previousToken = process.env.GOOGLE_CALENDAR_REFRESH_TOKEN;
  const previousGuard = process.env.PLATFORM_TEST_ONLY_JOBS;
  process.env.CALENDAR_SYNC_ENABLED = "1";
  process.env.GOOGLE_CALENDAR_CLIENT_ID = "cal-client";
  process.env.GOOGLE_CALENDAR_CLIENT_SECRET = "cal-secret";
  process.env.GOOGLE_CALENDAR_REFRESH_TOKEN = "refresh-token-value";
  delete process.env.PLATFORM_TEST_ONLY_JOBS;
  const urls: string[] = [];
  const original = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    urls.push(`${init?.method ?? "GET"} ${String(input)}`);
    if (String(input).includes("oauth2")) return Response.json({ access_token: "ya29.test" });
    return Response.json({ id: "evt-new" });
  }) as typeof fetch;
  const heard: string[] = [];
  const info = console.info;
  console.info = (...args: unknown[]) => {
    heard.push(args.map((item) => String(item)).join(" "));
  };
  try {
    const next = fields();
    const created = await recordJobEdit(edit(next), queryFor(next), testBranchId);
    assert.equal(created.recorded, true);
    assert.match(created.reason, /Nothing was sent/);
    const work = created.drafts?.find((item) => item.kind === "work");
    assert.equal(work?.effect, "move");
    assert.equal(work?.sends, false);
    assert.equal(work?.writesNotion, false);
    assert.equal(created.drafts?.find((item) => item.kind === "collect")?.effect, "move");
    assert.equal(created.drafts?.find((item) => item.kind === "return")?.effect, "move");
    assert.equal(created.drafts?.find((item) => item.kind === "waiting")?.effect, "move");
    assert.equal(urls.some((url) => url.startsWith("POST ") && url.endsWith("/events")), true);

    urls.length = 0;
    const updated = await recordJobEdit(edit(next, "evt-1"), queryFor(next, "evt-1"), testBranchId);
    assert.equal(updated.drafts?.find((item) => item.kind === "work")?.effect, "move");
    assert.equal(urls.some((url) => url.startsWith("PATCH ") && url.includes("/events/evt-1")), true);

    urls.length = 0;
    const same = fields({
      booked: "2026-12-08 10:00",
      keyCollectDate: "2026-12-01",
      keyCollectTime: "09:00",
      keyReturnDate: "2026-12-02",
      keyReturnTime: "11:00",
      waitingDate: "2026-12-03",
      waitingTime: "",
    });
    const unchanged = await recordJobEdit(edit(same), (async (text: string) => {
      if(text.includes("n.nspname='workflow_rel' AND c.relname='receipt'"))return [{columns:0,receipt:false}] as never[];
      if (text.includes("SELECT scheduled_at")) return [{ ...oldTimes, scheduled_at: "2026-12-08T10:00" }] as never[];
      return [];
    }) as Query, testBranchId);
    assert.equal(unchanged.drafts?.some((item) => item.effect !== "keep"), false);
    assert.equal(unchanged.reason.includes("time change"), false);
    assert.equal(urls.length, 0);

    urls.length = 0;
    heard.length = 0;
    const other = fields({ tenantPhone: "0400111222" });
    const skipped = await recordJobEdit(edit(other), queryFor(other), testBranchId);
    assert.equal(skipped.drafts?.find((item) => item.kind === "work")?.effect, "move");
    assert.equal(skipped.drafts?.every((item) => item.sends === false), true);
    assert.equal(urls.length, 0);
    assert.equal(heard.includes(skippedNotTest), true);
  } finally {
    globalThis.fetch = original;
    console.info = info;
    if (previousSync === undefined) delete process.env.CALENDAR_SYNC_ENABLED;
    else process.env.CALENDAR_SYNC_ENABLED = previousSync;
    if (previousId === undefined) delete process.env.GOOGLE_CALENDAR_CLIENT_ID;
    else process.env.GOOGLE_CALENDAR_CLIENT_ID = previousId;
    if (previousSecret === undefined) delete process.env.GOOGLE_CALENDAR_CLIENT_SECRET;
    else process.env.GOOGLE_CALENDAR_CLIENT_SECRET = previousSecret;
    if (previousToken === undefined) delete process.env.GOOGLE_CALENDAR_REFRESH_TOKEN;
    else process.env.GOOGLE_CALENDAR_REFRESH_TOKEN = previousToken;
    if (previousGuard === undefined) delete process.env.PLATFORM_TEST_ONLY_JOBS;
    else process.env.PLATFORM_TEST_ONLY_JOBS = previousGuard;
  }
});
