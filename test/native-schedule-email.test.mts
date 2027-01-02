import assert from "node:assert/strict";
import test from "node:test";
import { applyBooking } from "@/lib/job-status/booking-apply";
import type { Query } from "@/lib/jobs/queries";
import { planNativeScheduleEmail, scheduleChoiceFields, scheduleKey } from "@/lib/platform/schedule/native-mail";
import { nativeScheduleEmail } from "@/lib/platform/test-job";

const inbox = "zhuyubskl@gmail.com";
const copy = "zhuyubskl@hotmail.com";
const phone = "0430016655";

test("the native schedule email stays off unless the flag is exactly 1", () => {
  assert.equal(nativeScheduleEmail({}), false);
  assert.equal(nativeScheduleEmail({ PLATFORM_NATIVE_SCHEDULE_EMAIL: "yes" }), false);
  assert.equal(nativeScheduleEmail({ PLATFORM_NATIVE_SCHEDULE_EMAIL: "1" }), true);
});

test("tenant mail follows the schedule letter, a neighbour can mention the tenant, and no email sends nothing", () => {
  const now = new Date("2026-12-01T00:00:00.000Z");
  const start = "2026-12-20T00:00:00.000Z";
  const end = "2026-12-20T01:00:00.000Z";
  const common = {
    business: "emoro" as const,
    address: "TEST 1 Test Street",
    tenantNames: ["Test"],
    tenantEmails: [inbox],
    pmEmail: copy,
    neighbourEmail: inbox,
    mentionTenant: false,
    start,
    end,
    phone,
    now,
  };
  const first = planNativeScheduleEmail({ ...common, audience: "tenant" });
  assert.equal(first.send, true);
  assert.equal(first.to, inbox);
  assert.equal(first.cc, "");
  assert.equal(first.bcc, "");
  assert.equal(first.subject, "Repair Request At TEST 1 Test Street – Emoro Building");
  assert.match(first.text, /Hi Test,/);
  assert.match(first.text, /We have scheduled our visit to TEST 1 Test Street/);
  assert.match(first.text, /24 hours beforehand/);
  const update = planNativeScheduleEmail({ ...common, audience: "tenant", lastScheduleEmailed: "2026-12-20 11:00|" });
  assert.equal(update.cc, "");
  assert.equal(update.bcc, "");
  assert.match(update.text, /changed our visit/);
  const neighbour = planNativeScheduleEmail({ ...common, audience: "neighbour", mentionTenant: true });
  assert.equal(neighbour.to, inbox);
  assert.equal(neighbour.cc, "");
  assert.match(neighbour.text, /Hi there,/);
  assert.match(neighbour.text, /Test at the property knows about this visit/);
  const plain = planNativeScheduleEmail({ ...common, audience: "neighbour", mentionTenant: false });
  assert.equal(plain.text.includes("knows about this visit"), false);
  const none = planNativeScheduleEmail({ ...common, audience: "none" });
  assert.equal(none.send, false);
  assert.match(none.scheduleKey, /\|/);
  assert.equal(scheduleKey(start, end).includes("|"), true);
  const refused = planNativeScheduleEmail({ ...common, audience: "tenant", tenantEmails: ["someone@example.com"], pmEmail: "" });
  assert.equal(refused.send, false);
  assert.equal(scheduleChoiceFields.audience, "Schedule audience");
  assert.equal(scheduleChoiceFields.neighbourEmail, "Schedule neighbour email");
  assert.equal(scheduleChoiceFields.mentionTenant, "Schedule mention tenant");
  const copyOnly = planNativeScheduleEmail({ ...common, audience: "neighbour", neighbourEmail: copy, mentionTenant: true, pmEmail: "info.emoro@orosvc.com" });
  assert.equal(copyOnly.send, true);
  assert.equal(copyOnly.to, copy);
  assert.equal(copyOnly.cc, "");
  assert.equal(copyOnly.bcc, "");
  const real = planNativeScheduleEmail({ ...common, phone: "", audience: "tenant" });
  assert.equal(real.cc, copy);
  assert.equal(real.bcc, "info.emoro@orosvc.com");
});

test("a TEST booking sends the native letter only to a test inbox, and blocks every other address", async () => {
  const sent: { to: string; cc: string; bcc?: string; text: string }[] = [];
  const sql: string[] = [];
  const query = (async (text: string) => {
    if(text.includes("n.nspname='workflow_rel' AND c.relname='receipt'"))return [{columns:0,receipt:false}] as never[];
    sql.push(text);
    if (text.includes("SELECT") && text.includes("platform.job_visits") && !text.includes("audience")) {
      return [{ id: "v1", visit_date: "2026-12-01", visit_time: "09:00", event_id: "" }];
    }
    return [];
  }) as Query;
  const previous = process.env.CALENDAR_SYNC_ENABLED;
  delete process.env.CALENDAR_SYNC_ENABLED;
  const base = {
    query,
    jobId: "job-1",
    business: "emoro" as const,
    action: "book" as const,
    date: "2026-12-20",
    time: "09:00",
    notify: false,
    phone,
    address: "TEST 1 Test Street",
    tenantName: "Test",
    pmEmail: copy,
    actor: "pat",
    visitFor: "tenant" as const,
  };
  try {
    const saved = await applyBooking({
      ...base,
      tenantEmail: inbox,
      sendMail: async (mail) => {
        sent.push({ to: mail.to, cc: mail.cc, bcc: mail.bcc, text: mail.text });
        return true;
      },
    });
    assert.equal(saved.ok, true);
    assert.equal(saved.mailed, true);
    assert.match(saved.message, /The tenant email was sent/);
    assert.equal(sent.length, 1);
    assert.equal(sent[0]?.to, inbox);
    assert.equal(sent[0]?.cc, "");
    assert.equal(sent[0]?.bcc ?? "", "");
    assert.match(sent[0]?.text ?? "", /We have scheduled our visit to TEST 1 Test Street/);
    assert.equal(sql.some((row) => row.includes("Last Schedule Emailed")), false);
    sent.length = 0;
    const blocked = await applyBooking({
      ...base,
      tenantEmail: "someone@example.com",
      sendMail: async (mail) => {
        sent.push({ to: mail.to, cc: mail.cc, bcc: mail.bcc, text: mail.text });
        return true;
      },
    });
    assert.equal(blocked.mailed, false);
    assert.match(blocked.message, /No email was sent/);
    assert.equal(sent.length, 0);
  } finally {
    if (previous === undefined) delete process.env.CALENDAR_SYNC_ENABLED;
    else process.env.CALENDAR_SYNC_ENABLED = previous;
  }
});
