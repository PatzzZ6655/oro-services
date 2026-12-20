import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { advanceChase, stopChase } from "@/lib/job-status/booking-apply";
import { bookingTargetStatus, replyTargetStatus } from "@/lib/job-status/booking-plan";
import { exactStatus } from "@/lib/job-status/edit";
import {
  boardGroup,
  mainStatusLabels,
  mapStatus,
  notionStatusOptions,
  renderOroCommonPy,
  requireStatus,
  smsStatuses,
  statusOptions,
} from "@/lib/job-status/map";
import { runReminderCheck } from "@/lib/job-status/reminders";
import type { Query } from "@/lib/jobs/queries";
import { overdueActions, overdueEligible } from "@/lib/platform/automations/flows";
import { smsJobStatuses } from "@/lib/sms-job-statuses";
import {
  applyChaseCallback,
  bookToken,
  chase2Sms,
  chase3Draft,
  chaseCallback,
  chaseDue,
  chaseEnabled,
  chaseShouldRemind,
  chaseKeyboard,
  chaseNextStatus,
  chasePageToken,
  chaseReminderText,
  chaseWaitMs,
  confirmBooking,
  insertChase,
  nextStepView,
  postTelegram,
  readBookToken,
  readChaseCallback,
  readChasePageToken,
  runChaseNag,
  shadowCalendar,
  testChasePhone,
  webhookAuthorized,
} from "@/lib/job-status/chase";

test("every Notion status option maps, and the label is the full option", () => {
  for (const business of ["emoro", "emporo"] as const) {
    for (const option of notionStatusOptions[business]) {
      const mapped = mapStatus(option);
      assert.ok(mapped, option);
      assert.equal(mapped.label, option);
      assert.equal(mapped.sub, option);
      if (mapped.sub.includes("Collect Key")) assert.equal(mapped.sub.endsWith("(Collect Key)"), true);
      assert.ok(mainStatusLabels[mapped.main].includes(" "));
      assert.equal(statusOptions.some((row) => row.label === option && row[business]), true);
    }
  }
  assert.equal(mapStatus("Collect Key"), null);
  assert.equal(mapStatus("Invoicing"), null);
  assert.throws(() => requireStatus("Invoicing (Final)"), /Unmapped Notion status/);
  assert.equal(statusOptions.find((option) => option.label === "Combined")?.emoro, false);
  assert.equal(statusOptions.find((option) => option.label === "Combined")?.emporo, true);
  assert.equal(statusOptions.find((option) => option.label === "Refund")?.emoro, true);
  assert.equal(statusOptions.find((option) => option.label === "Refund")?.emporo, false);
  assert.equal(statusOptions.find((option) => option.label === "Contacting Tenant (Waiting)")?.emporo, true);
  assert.equal(statusOptions.find((option) => option.label === "Bad Debt")?.emoro, true);
  assert.equal(statusOptions.find((option) => option.label === "Bad Debt")?.emporo, true);
  assert.equal(mapStatus("Bad Debt")?.main, "closed");
  assert.equal(smsJobStatuses.emoro.includes("Contacting Tenant (Waiting)"), true);
  assert.equal(smsJobStatuses.emporo.includes("Contacting Tenant (Waiting)"), true);
  assert.equal(smsJobStatuses.emporo.includes("Quoting (Collect Key)"), true);
  assert.equal(smsJobStatuses.emporo.includes("In Progress (Return Key)"), true);
  assert.deepEqual(smsStatuses("emoro"), smsJobStatuses.emoro);
});

test("booking transitions stay inside the current stage and use an existing status", () => {
  const actions = [
    ["book", 1],
    ["change", 1],
    ["add", 2],
    ["cancel", 1],
    ["cancel", 0],
  ] as const;
  for (const business of ["emoro", "emporo"] as const) {
    for (const option of statusOptions) {
      for (const [action, visitsLeft] of actions) {
        const next = bookingTargetStatus(business, action, visitsLeft, option.label);
        if (!option[business]) {
          assert.equal(next, null, `${business} ${option.label}`);
          continue;
        }
        assert.equal(exactStatus(business, next ?? ""), next);
        assert.equal(mapStatus(next ?? "")?.main, option.main, `${business} ${action} ${option.label}`);
        assert.equal(notionStatusOptions[business].includes(next as never), true);
      }
    }
  }
  assert.equal(bookingTargetStatus("emoro", "book", 1, "Contacting Tenant 1"), "Scheduled");
  assert.equal(bookingTargetStatus("emporo", "change", 1, "Contacting Tenant 2"), "Scheduled");
  assert.equal(bookingTargetStatus("emoro", "cancel", 1, "Scheduled"), "Scheduled");
  assert.equal(bookingTargetStatus("emoro", "cancel", 0, "Scheduled"), "Time Confirming");
  assert.equal(bookingTargetStatus("emporo", "cancel", 0, "Time Confirming"), "Time Confirming");
  assert.equal(bookingTargetStatus("emporo", "book", 1, "Quoting (Contacting Tenant)"), "Quoting (Scheduled)");
  assert.equal(bookingTargetStatus("emoro", "cancel", 0, "Quoting"), "Quoting (Time Confirming)");
  assert.equal(bookingTargetStatus("emporo", "add", 2, "Quoting (Scheduled)"), "Quoting (Scheduled)");
  assert.equal(bookingTargetStatus("emoro", "book", 1, "In Progress"), "In Progress (Scheduled)");
  assert.equal(bookingTargetStatus("emporo", "cancel", 0, "In Progress (Scheduled)"), "In Progress (Time Confirming)");
  assert.equal(bookingTargetStatus("emoro", "book", 1, "Aftercare"), "Aftercare (Scheduled)");
  assert.equal(bookingTargetStatus("emoro", "change", 1, "Aftercare"), "Aftercare (Scheduled)");
  assert.equal(bookingTargetStatus("emoro", "change", 1, "Variation 1"), "Variation 1");
  assert.equal(bookingTargetStatus("emporo", "cancel", 0, "Aftercare (Contacting Tenant)"), "Aftercare (Time Confirming)");
  assert.equal(bookingTargetStatus("emoro", "change", 1, "Awaiting Approval"), "Awaiting Approval");
  assert.equal(bookingTargetStatus("emporo", "cancel", 0, "Quoting (Collect Key)"), "Quoting (Collect Key)");
  assert.equal(bookingTargetStatus("emoro", "cancel", 0, "Job Key Appointing"), "Job Key Appointing");
  assert.equal(bookingTargetStatus("emoro", "book", 1, "New Work Order"), "New Work Order");
  assert.equal(bookingTargetStatus("emoro", "change", 1, "In Progress (Purchase Material)"), "In Progress (Purchase Material)");
  assert.equal(bookingTargetStatus("emporo", "add", 2, "In Progress (Collect Key)"), "In Progress (Collect Key)");
  assert.equal(bookingTargetStatus("emoro", "cancel", 0, "Return Visit"), "Return Visit");
  assert.equal(bookingTargetStatus("emporo", "change", 1, "Mark as Job Finish"), "Mark as Job Finish");
  assert.equal(bookingTargetStatus("emoro", "cancel", 0, "Invoicing (final)"), "Invoicing (final)");
  assert.equal(bookingTargetStatus("emporo", "cancel", 0, "Complete"), "Complete");
  assert.equal(bookingTargetStatus("emoro", "book", 1, "Bad Debt"), "Bad Debt");
  assert.equal(bookingTargetStatus("emporo", "cancel", 0, "Cancelled"), "Cancelled");
  assert.equal(bookingTargetStatus("emoro", "book", 1, "Combined"), null);
  assert.equal(replyTargetStatus("emoro", "Contacting Tenant 2"), "Time Confirming");
  assert.equal(replyTargetStatus("emporo", "Quoting (Contacting Tenant)"), "Quoting (Time Confirming)");
  assert.equal(replyTargetStatus("emoro", "In Progress"), "In Progress (Time Confirming)");
  assert.equal(replyTargetStatus("emporo", "Aftercare"), "Aftercare (Time Confirming)");
  assert.equal(replyTargetStatus("emoro", "Scheduled"), null);
  assert.equal(replyTargetStatus("emporo", "Contacting Tenant (Waiting)"), null);
});

test("board colours follow the approved status model", () => {
  assert.equal(boardGroup("Time Confirming"), "contacting_tenant");
  assert.equal(boardGroup("Quoting (Time Confirming)"), "contacting_tenant");
  assert.equal(boardGroup("In Progress (Time Confirming)"), "contacting_tenant");
  assert.equal(boardGroup("Aftercare (Time Confirming)"), "contacting_tenant");
  assert.equal(boardGroup("Scheduled"), "scheduled");
  assert.equal(boardGroup("Quoting (Scheduled)"), "scheduled");
  assert.equal(boardGroup("In Progress (Scheduled)"), "scheduled");
  assert.equal(boardGroup("Aftercare (Scheduled)"), "scheduled");
  assert.equal(boardGroup("In Progress (Contacting Tenant)"), "contacting_tenant");
  assert.equal(boardGroup("In Progress (Purchase Material)"), "in_progress");
  assert.equal(boardGroup("Bad Debt"), "bad_debt");
  assert.equal(boardGroup("Overdued"), null);
  assert.equal(boardGroup("Complete"), null);
  for (const option of statusOptions) {
    assert.equal(boardGroup(option.label) === "bad_debt", option.label === "Bad Debt");
  }
});

test("the OpenClaw copy matches the map and is not a deploy", () => {
  const file = readFileSync(new URL("../openclaw/oro_common.py", import.meta.url), "utf8");
  assert.equal(file, renderOroCommonPy());
  assert.match(file, /Not deployed/);
  assert.match(file, /In Progress \(Collect Key\)/);
  assert.equal(file.includes("\"Collect Key\""), false);
});

test("a chase waits 24 hours inside the day, and the third step is only an email draft", async () => {
  assert.equal(chaseEnabled({}), false);
  assert.equal(chaseEnabled({ TELEGRAM_ALERTS_ENABLED: "1" }), false);
  assert.equal(chaseEnabled({ CHASE_REMINDERS_ENABLED: "1", TELEGRAM_ALERTS_ENABLED: "1" }), true);
  assert.equal(chaseNextStatus(1), "Contacting Tenant 1");
  assert.equal(chaseNextStatus(2), "Contacting Tenant 2");
  assert.equal(chaseNextStatus(3), "Contacting Tenant 3 Cc PM");
  assert.equal(chaseNextStatus(2, "Quoting (Contacting Tenant)"), "Quoting (Contacting Tenant)");
  assert.equal(chaseNextStatus(3, "In Progress (Contacting Tenant)"), "In Progress (Contacting Tenant)");
  assert.equal(chaseNextStatus(2, "Aftercare (Contacting Tenant)"), "Aftercare (Contacting Tenant)");
  assert.equal(chaseNextStatus(1, "Contacting Tenant 0"), "Contacting Tenant 1");
  const calls: string[] = [];
  const query: Query = async (text) => {
    calls.push(text.replace(/\s+/g, " ").trim());
    if (text.includes("platform.job_tenants")) return [{ phone: "0430016655" }] as never[];
    if (text.includes("stopped_at IS NULL") && text.trim().startsWith("SELECT")) {
      return [{
        id: "chase-1",
        step: 1,
        status_snapshot: "Aftercare (Contacting Tenant)",
        phone: "0430016655",
        tenant_name: "Lumi",
        address: "1 Test Street",
        brand: "Emoro Building",
        pm_email: "",
        thread_id: "",
        subject: "",
        flow: "emergency",
      }] as never[];
    }
    return [] as never[];
  };
  const advanced = await advanceChase({ query, jobId: "job-1", business: "emoro", phone: "0430016655", currentStatus: "Aftercare (Contacting Tenant)" });
  assert.equal(advanced.status, "Aftercare (Contacting Tenant)");
  assert.equal(calls.some((sql) => sql.includes("UPDATE platform.jobs")), false);
  const stopped = await stopChase({ query, jobId: "job-1", phone: "0430016655" });
  assert.equal(stopped.ok, true);
  assert.match(calls.at(-1) ?? "", /SET stopped_at = now\(\)/);
  assert.equal(calls.some((sql) => sql.includes("UPDATE platform.jobs")), false);
  const now = new Date("2026-12-01T07:00:00.000Z");
  const dayAgo = new Date(now.getTime() - chaseWaitMs).toISOString();
  const recent = new Date(now.getTime() - chaseWaitMs + 60_000).toISOString();
  assert.equal(chaseDue(dayAgo, "Contacting Tenant 1", "Contacting Tenant 1", now), true);
  assert.equal(chaseDue(recent, "Contacting Tenant 1", "Contacting Tenant 1", now), false);
  assert.equal(chaseDue(dayAgo, "Time Confirming", "Contacting Tenant 1", now), false);
  assert.equal(chaseDue(dayAgo, "Contacting Tenant 1", "Contacting Tenant 1", new Date("2026-12-01T10:00:00.000Z")), false);
  const sms = chase2Sms({ name: "Lumi", brand: "Emoro Building", address: "TEST 1 Test Street" });
  assert.match(sms, /Hi Lumi,\n\nPat from Emoro Building again/);
  assert.equal(sms.includes(testChasePhone), false);
  const draft = chase3Draft({ name: "Lumi", brand: "Emoro Building", address: "TEST 1 Test Street", subject: "Repair Request At TEST 1 Test Street – Emoro Building", threadId: "thread-1", pmEmail: "pm@example.com" });
  assert.equal(draft.sends, false);
  assert.equal(draft.subject, "Re: Repair Request At TEST 1 Test Street – Emoro Building");
  assert.equal(draft.inReplyTo, "thread-1");
  assert.equal(draft.cc, "pm@example.com");
  const calendar = shadowCalendar({ address: "TEST 1 Test Street", start: "2026-12-02T00:00:00.000Z" });
  assert.equal(calendar.created, false);
  const secret = "chase-secret-value";
  const id = "ab".repeat(8);
  const data = chaseCallback("book", id, secret);
  assert.equal(readChaseCallback(data, secret)?.kind, "book");
  assert.equal(readChaseCallback(data, "other-secret-value"), null);
  assert.equal(readChaseCallback(chaseCallback("next", id, secret), secret)?.kind, "next");
  assert.equal(readChaseCallback(chaseCallback("replied", id, secret), secret)?.kind, "replied");
  const token = bookToken("job-1", secret, Date.now() + 60_000);
  assert.equal(readBookToken(token, secret)?.jobId, "job-1");
  assert.equal(readBookToken(bookToken("job-1", secret, Date.now() - 1000), secret), null);
  const page = chasePageToken({ jobId: "job-1", chaseId: id, kind: "next", step: 2 }, secret, Date.now() + 60_000);
  assert.equal(readChasePageToken(page, secret)?.kind, "next");
  assert.equal(readChasePageToken(page, secret, Date.now() + 120_000), null);
  assert.equal(webhookAuthorized("chase-secret-value", secret), true);
  assert.equal(webhookAuthorized("chase-secret-other", secret), false);
  const booked = confirmBooking({ address: "TEST 1 Test Street", start: "2026-12-02T09:00" });
  assert.equal(booked.status, "Scheduled");
  assert.equal(confirmBooking({ address: "TEST 1 Test Street", start: "2026-12-02T09:00", status: "Quoting", business: "emporo" }).status, "Quoting (Scheduled)");
  assert.equal(booked.calendar.created, false);
  assert.equal(booked.writesNotion, false);
  assert.equal(booked.sends, false);
  const email = nextStepView({
    jobId: "job-1",
    step: 2,
    statusSnapshot: "Contacting Tenant 1",
    phone: testChasePhone,
    tenantName: "Lumi",
    address: "TEST 1 Test Street",
    brand: "Emoro Building",
    pmEmail: "pm@example.com",
    threadId: "thread-1",
    subject: "Repair Request At TEST 1 Test Street – Emoro Building",
  });
  assert.equal(email.kind, "email");
  if (email.kind === "email") {
    assert.equal(email.draft.sends, false);
    assert.equal(email.draft.inReplyTo, "thread-1");
    assert.equal(email.nextStatus, "Contacting Tenant 3 Cc PM");
    assert.equal(email.draft.subject.startsWith("Re:"), true);
  }
  const saved = insertChase({ jobId: "job-1", step: 1, status: "Contacting Tenant 0", phone: testChasePhone, tenantName: "Lumi", address: "TEST 1 Test Street", brand: "Emoro Building" });
  assert.match(saved.text, /platform\.tenant_chases/);
  assert.equal(saved.text.toLowerCase().includes("notion"), false);
  assert.equal(saved.nextStatus, "Contacting Tenant 1");
  assert.equal(saved.sends, false);
  assert.equal(saved.params.includes(testChasePhone), true);
});

test("a chase reminder stays inside the allow-list and never sends from the test", async () => {
  const secret = "chase-secret-value";
  const id = "cd".repeat(8);
  let queries = 0;
  let sends = 0;
  const alertsOnly = await runChaseNag({
    env: { TELEGRAM_ALERTS_ENABLED: "1", TELEGRAM_BOT_TOKEN: "test-token", TELEGRAM_ALERT_CHAT_ID: "99", TELEGRAM_WEBHOOK_SECRET: secret },
    query: async () => {
      queries += 1;
      return [];
    },
    send: async () => {
      sends += 1;
      return true;
    },
  });
  assert.equal(alertsOnly.reason, "disabled");
  assert.equal(queries, 0);
  assert.equal(sends, 0);
  const quiet = await runChaseNag({
    env: { CHASE_REMINDERS_ENABLED: "1", TELEGRAM_BOT_TOKEN: "test-token", TELEGRAM_ALERT_CHAT_ID: "99", TELEGRAM_WEBHOOK_SECRET: secret },
    now: new Date("2026-12-01T10:00:00.000Z"),
    query: async () => {
      queries += 1;
      return [];
    },
    send: async () => {
      sends += 1;
      return true;
    },
  });
  assert.equal(quiet.reason, "done");
  assert.equal(quiet.sent, 0);
  assert.equal(queries, 1);
  assert.equal(sends, 0);
  const off = await runChaseNag({
    env: {},
    query: async () => {
      queries += 1;
      return [];
    },
    send: async () => {
      sends += 1;
      return true;
    },
  });
  assert.equal(off.reason, "disabled");
  assert.equal(sends, 0);
  const sent: Record<string, unknown>[] = [];
  const due = await runChaseNag({
    env: { CHASE_REMINDERS_ENABLED: "1", TELEGRAM_BOT_TOKEN: "test-token", TELEGRAM_ALERT_CHAT_ID: "99", TELEGRAM_WEBHOOK_SECRET: secret },
    now: new Date("2026-12-01T07:00:00.000Z"),
    query: (async (text: string) => {
      if (text.startsWith("UPDATE")) return [];
      return [{
        id,
        step: 1,
        status_snapshot: "Contacting Tenant 0",
        recorded_at: "2026-11-30T06:00:00.000Z",
        phone: testChasePhone,
        tenant_name: "Lumi",
        address: "TEST 1 Test Street",
        reminded_at: null,
        status_now: "Contacting Tenant 0",
      }];
    }) as Query,
    send: async (_method, body) => {
      sent.push(body);
      return true;
    },
  });
  assert.equal(due.sent, 1);
  assert.match(String(sent[0]?.text), /TEST 1 Test Street/);
  assert.match(String(sent[0]?.text), /Lumi/);
  assert.match(String(sent[0]?.text), new RegExp(testChasePhone));
  assert.equal(JSON.stringify(sent).includes("api.telegram.org"), false);
  const keys = chaseKeyboard(id, secret).inline_keyboard.flat();
  assert.deepEqual(keys.map((button) => button.text), ["还没回", "已回复，时间待确定", "约好了"]);
  assert.equal(readChaseCallback(keys[0]?.callback_data ?? "", secret)?.kind, "next");
  assert.equal(readChaseCallback(keys[1]?.callback_data ?? "", secret)?.kind, "replied");
  assert.equal(readChaseCallback(keys[2]?.callback_data ?? "", secret)?.kind, "book");
  assert.match(chaseReminderText({ step: 1, address: "TEST 1 Test Street", tenantName: "Lumi", phone: testChasePhone }), /还没回/);
  const opened: { method: string; body: Record<string, unknown> }[] = [];
  const reminder = "联系租客 · 第 1 次还没回\nTEST 1 Test Street\n租客：Lumi\n电话：0430016655";
  const book = await applyChaseCallback({
    update: { callback_query: { id: "q1", data: chaseCallback("book", id, secret), message: { message_id: 11, text: reminder, chat: { id: 99 } } } },
    secret,
    expectedChatId: "99",
    origin: "https://www.orosvc.com",
    now: Date.parse("2026-12-20T03:00:00.000Z"),
    lookup: async () => ({
      jobId: "job-1",
      step: 1,
      statusSnapshot: "Contacting Tenant 0",
      phone: testChasePhone,
      tenantName: "Lumi",
      address: "TEST 1 Test Street",
      brand: "Emoro Building",
      pmEmail: "pm@example.com",
      threadId: "thread-1",
      subject: "Repair Request At TEST 1 Test Street – Emoro Building",
    }),
    send: async (method, body) => {
      opened.push({ method, body });
      return true;
    },
  });
  assert.equal(book, "book");
  assert.equal(opened.some((call) => call.method === "sendMessage"), false);
  const bookEdit = opened.find((call) => call.method === "editMessageText")?.body;
  assert.equal(String(bookEdit?.text).includes("https://"), false);
  assert.equal(bookEdit?.disable_web_page_preview, true);
  assert.match(String(bookEdit?.text), /✅ 已处理/);
  const bookButton = (bookEdit?.reply_markup as { inline_keyboard: { text: string; url?: string }[][] }).inline_keyboard[0]?.[0];
  assert.equal(bookButton?.text, "约好了");
  assert.match(bookButton?.url ?? "", /https:\/\/www\.orosvc\.com\/jobs\/schedule\?job=job-1&t=/);
  const repliedUrls: string[] = [];
  let replied = false;
  const marked = await applyChaseCallback({
    update: { callback_query: { id: "q3", data: chaseCallback("replied", id, secret), message: { chat: { id: 99 } } } },
    secret,
    expectedChatId: "99",
    origin: "https://www.orosvc.com",
    lookup: async () => ({
      jobId: "job-1",
      step: 1,
      statusSnapshot: "Contacting Tenant 0",
      phone: testChasePhone,
      tenantName: "Lumi",
      address: "TEST 1 Test Street",
      brand: "Emoro Building",
      pmEmail: "",
      threadId: "",
      subject: "",
    }),
    onReplied: async () => {
      replied = true;
    },
    send: async (method, body) => {
      if (method === "sendMessage") repliedUrls.push(String(body.text));
      return true;
    },
  });
  assert.equal(marked, "replied");
  assert.equal(replied, true);
  assert.deepEqual(repliedUrls, []);
  const blocked = await applyChaseCallback({
    update: { callback_query: { id: "q2", data: chaseCallback("next", id, secret), message: { chat: { id: 5 } } } },
    secret,
    expectedChatId: "99",
    origin: "https://www.orosvc.com",
    lookup: async () => null,
    send: async (_method, body) => {
      assert.equal(body.text, "未授权");
      assert.equal(body.url, undefined);
      return true;
    },
  });
  assert.equal(blocked, "chat");
  let ignoredSends = 0;
  const ignored = await applyChaseCallback({
    update: { callback_query: { id: "q3", data: "ok." + id + "0123456789abcdef", message: { chat: { id: 99 } } } },
    secret,
    expectedChatId: "99",
    origin: "https://www.orosvc.com",
    lookup: async () => null,
    send: async () => {
      ignoredSends += 1;
      return true;
    },
  });
  assert.equal(ignored, "ignored");
  assert.equal(ignoredSends, 0);
  let called = "";
  const posted = await postTelegram("test-token", "sendMessage", { chat_id: "99", text: "hi" }, (async (input: RequestInfo | URL) => {
    called = String(input);
    return new Response("ok");
  }) as typeof fetch);
  assert.equal(posted, true);
  assert.equal(called, "https://api.telegram.org/bottest-token/sendMessage");
  const flagged = overdueEligible({
    id: "emb",
    business: "emoro",
    invoiceNumber: "EMB_INV_0113",
    status: "Sent (Final Tax Invoice)",
    issueDate: "2026-09-23",
    address: "1 Test Street",
    pmEmail: "pm@example.com",
    reminderSent: false,
    needsFollowUp: true,
  }, "2026-11-07T12:08:00.000Z");
  assert.equal(flagged, true);
  const actions = overdueActions({
    id: "emb",
    business: "emoro",
    invoiceNumber: "EMB_INV_0113",
    status: "Sent (Final Tax Invoice)",
    issueDate: "2026-09-23",
    address: "1 Test Street",
    pmEmail: "pm@example.com",
    reminderSent: false,
    needsFollowUp: true,
  }, "2026-11-07T12:08:00.000Z");
  assert.equal(actions[0]?.type, "email");
  assert.equal(actions.some((action) => action.payload.field === "Status"), false);
});

test("an emergency chase pings at night once, then once more at 08:00, and a normal chase stays quiet", async () => {
  const night = new Date("2026-12-01T10:30:00.000Z");
  const stillNight = new Date("2026-12-01T11:30:00.000Z");
  const beforeEight = new Date("2026-12-01T20:00:00.000Z");
  const morning = new Date("2026-12-01T21:00:00.000Z");
  const laterMorning = new Date("2026-12-01T22:00:00.000Z");
  const recorded = "2026-12-01T08:00:00.000Z";
  assert.equal(chaseShouldRemind({ flow: "emergency", recordedAt: recorded, statusNow: "Contacting Tenant 0", snapshot: "Contacting Tenant 0", now: night }), true);
  assert.equal(chaseShouldRemind({ flow: "tenant", recordedAt: "2026-11-30T06:00:00.000Z", statusNow: "Contacting Tenant 0", snapshot: "Contacting Tenant 0", now: night }), false);
  assert.equal(chaseShouldRemind({ flow: "emergency", recordedAt: recorded, remindedAt: night.toISOString(), statusNow: "Contacting Tenant 0", snapshot: "Contacting Tenant 0", now: stillNight }), false);
  assert.equal(chaseShouldRemind({ flow: "emergency", recordedAt: recorded, remindedAt: night.toISOString(), statusNow: "Contacting Tenant 0", snapshot: "Contacting Tenant 0", now: beforeEight }), false);
  assert.equal(chaseShouldRemind({ flow: "emergency", recordedAt: recorded, remindedAt: night.toISOString(), statusNow: "Contacting Tenant 0", snapshot: "Contacting Tenant 0", now: morning }), true);
  assert.equal(chaseShouldRemind({ flow: "emergency", recordedAt: recorded, remindedAt: morning.toISOString(), statusNow: "Contacting Tenant 0", snapshot: "Contacting Tenant 0", now: laterMorning }), false);
  const daytime = new Date("2026-12-01T02:30:00.000Z");
  assert.equal(chaseShouldRemind({ flow: "emergency", recordedAt: "2026-12-01T00:00:00.000Z", statusNow: "Contacting Tenant 0", snapshot: "Contacting Tenant 0", now: daytime }), true);
  assert.equal(chaseShouldRemind({ flow: "emergency", recordedAt: "2026-12-01T00:00:00.000Z", remindedAt: daytime.toISOString(), statusNow: "Contacting Tenant 0", snapshot: "Contacting Tenant 0", now: new Date("2026-12-01T05:00:00.000Z") }), false);

  const secret = "chase-secret-value";
  const env = { CHASE_REMINDERS_ENABLED: "1", TELEGRAM_BOT_TOKEN: "test-token", TELEGRAM_ALERT_CHAT_ID: "99", TELEGRAM_WEBHOOK_SECRET: secret };
  const row = (flow: string, remindedAt: string | null) => ({
    id: "ef".repeat(8),
    step: 1,
    status_snapshot: "Contacting Tenant 0",
    recorded_at: flow === "emergency" ? recorded : "2026-11-30T06:00:00.000Z",
    phone: testChasePhone,
    tenant_name: "Lumi",
    address: "TEST 1 Test Street",
    reminded_at: remindedAt,
    status_now: "Contacting Tenant 0",
    flow,
  });
  const run = async (flow: string, now: Date, remindedAt: string | null) => {
    let updates = 0;
    let sends = 0;
    const result = await runChaseNag({
      env,
      now,
      query: (async (text: string) => {
        if (text.startsWith("UPDATE")) {
          updates += 1;
          return [];
        }
        return [row(flow, remindedAt)];
      }) as Query,
      send: async () => {
        sends += 1;
        return true;
      },
    });
    return { sent: result.sent, sends, updates };
  };
  const first = await run("emergency", night, null);
  assert.equal(first.sent, 1);
  assert.equal(first.updates, 1);
  const repeat = await run("emergency", stillNight, night.toISOString());
  assert.equal(repeat.sent, 0);
  assert.equal(repeat.updates, 0);
  const normal = await run("tenant", night, null);
  assert.equal(normal.sent, 0);
  assert.equal(normal.updates, 0);
  const catchUp = await run("emergency", morning, night.toISOString());
  assert.equal(catchUp.sent, 1);
  const after = await run("emergency", laterMorning, morning.toISOString());
  assert.equal(after.sent, 0);
  assert.equal(after.updates, 0);

  let keyQueries = 0;
  let nightSends = 0;
  const check = await runReminderCheck({
    env,
    now: night,
    query: (async (text: string) => {
      if (text.includes("c.flow IN")) keyQueries += 1;
      if (text.includes("FROM platform.tenant_chases c")) return [row("tenant", null), row("emergency", null)];
      return [];
    }) as Query,
    send: async () => {
      nightSends += 1;
      return true;
    },
  });
  assert.equal(check.keys, 0);
  assert.equal(keyQueries, 0);
  assert.equal(nightSends, 1);
  assert.equal(check.chase, 1);
});
