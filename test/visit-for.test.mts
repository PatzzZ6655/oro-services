import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { applyBooking } from "@/lib/job-status/booking-apply";
import { bookingMail } from "@/lib/job-status/booking-plan";
import { loadStoredVisits, scheduleMailAllowed } from "@/lib/job-status/visit-for";
import type { Query } from "@/lib/jobs/queries";

const inbox = "zhuyubskl@gmail.com";
const phone = "0430016655";

const visit = { id: "visit-2", date: "2026-12-14", time: "09:00", place: "" as const, eventId: "" };

test("a visit defaults to the tenant, a neighbour visit emails only that address, and no email sends nothing", () => {
  const base = {
    action: "add" as const,
    introduced: true,
    notify: true,
    slot: { date: "2026-12-14", time: "09:00" },
    address: "TEST 1 Test Street",
    greeting: "Test",
    tenantEmail: inbox,
    pmEmail: inbox,
    business: "emoro" as const,
    brand: "Emoro Building",
    before: [],
    next: [visit],
  };
  const tenant = bookingMail(base);
  assert.equal(tenant?.to, inbox);
  assert.equal(tenant?.send, true);
  const neighbour = bookingMail({ ...base, audience: "neighbour", neighbourEmail: inbox, mentionTenant: true });
  assert.equal(neighbour?.to, inbox);
  assert.equal(neighbour?.cc, "");
  assert.match(neighbour?.body ?? "", /Test at the property knows about this visit/);
  assert.equal((neighbour?.body ?? "").includes(inbox), false);
  const plain = bookingMail({ ...base, audience: "neighbour", neighbourEmail: inbox, mentionTenant: false });
  assert.equal((plain?.body ?? "").includes("knows about this visit"), false);
  const none = bookingMail({ ...base, audience: "none", notify: true });
  assert.equal(none?.send, false);
  assert.equal(none?.to, "");
  assert.equal(scheduleMailAllowed(phone, inbox), true);
  assert.equal(scheduleMailAllowed(phone, "someone@example.com"), false);
});

test("visit for is one chip row with Skip, and tenants are not written onto a property", () => {
  const panel = readFileSync(new URL("../src/components/jobs/booking-panel.tsx", import.meta.url), "utf8");
  assert.match(panel, /Visit for/);
  assert.match(panel, /Neighbour/);
  assert.match(panel, /No email/);
  assert.match(panel, />\s*Skip\s*</);
  assert.equal(panel.includes("Make"), false);
  assert.equal(panel.includes("Notion"), false);
  const saved = readFileSync(new URL("../src/lib/job-status/booking-apply.ts", import.meta.url), "utf8");
  assert.equal(saved.includes("platform.properties"), false);
  assert.equal(saved.includes("INSERT INTO platform.job_tenants"), false);
});

test("a missing visit-for column saves a tenant booking and keeps the later visit", async () => {
  const inserted: unknown[][] = [];
  const sent: { to: string; text: string }[] = [];
  const query = (async (sql: string, params: unknown[] = []) => {
    if(sql.includes("n.nspname='workflow_rel' AND c.relname='receipt'"))return [{columns:0,receipt:false}] as never[];
    if (sql.includes("ALTER") || sql.includes("audience") || sql.includes("neighbour_email") || sql.includes("mention_tenant")) {
      throw new Error("column missing");
    }
    if (sql.includes("SELECT") && sql.includes("platform.job_visits")) {
      return [
        { id: "v1", visit_date: "2026-12-01", visit_time: "09:00", event_id: "" },
        { id: "v2", visit_date: "2026-12-20", visit_time: "10:00", event_id: "" },
      ];
    }
    if (sql.includes("INSERT INTO platform.job_visits")) {
      inserted.push(params);
      return [];
    }
    if (sql.includes("DELETE FROM platform.job_visits") && !sql.includes("INSERT")) {
      return [];
    }
    return [];
  }) as Query;
  const listed = await loadStoredVisits(query, "job-1");
  assert.equal(listed.columns, false);
  assert.deepEqual(listed.visits.map((visit) => visit.date), ["2026-12-01", "2026-12-20"]);
  const previous = process.env.CALENDAR_SYNC_ENABLED;
  delete process.env.CALENDAR_SYNC_ENABLED;
  try {
    const saved = await applyBooking({
      query,
      jobId: "job-1",
      business: "emoro",
      action: "add",
      date: "2026-12-14",
      time: "09:00",
      notify: true,
      phone,
      address: "TEST 1 Test Street",
      tenantName: "Test",
      tenantEmail: inbox,
      pmEmail: inbox,
      actor: "pat",
      visitFor: "neighbour",
      neighbourEmail: inbox,
      mentionTenant: true,
      sendMail: async (mail) => {
        sent.push({ to: mail.to, text: mail.text });
        return true;
      },
    });
    assert.equal(saved.ok, true);
    const dates = inserted.flatMap((params) => params.map((value) => String(value)));
    assert.equal(dates.includes("2026-12-01"), true);
    assert.equal(dates.includes("2026-12-20"), true);
    assert.equal(dates.includes("2026-12-14"), true);
    assert.equal(sent.length, 1);
    assert.equal(sent[0]?.to, inbox);
    assert.equal(sent[0]?.text.includes("knows about this visit"), false);
  } finally {
    if (previous === undefined) delete process.env.CALENDAR_SYNC_ENABLED;
    else process.env.CALENDAR_SYNC_ENABLED = previous;
  }
});
