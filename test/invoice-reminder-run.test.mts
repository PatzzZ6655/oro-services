import assert from "node:assert/strict";
import test from "node:test";
import type { Query } from "@/lib/jobs/queries";
import { runInvoiceReminders } from "@/lib/platform/billing/invoice-reminder-run";

function isSchemaCatalogSql(sql: string): boolean {
  return sql.includes("information_schema") || sql.includes("pg_catalog") || sql.includes("pg_proc");
}

function cleanLegacyProbe(sql: string): void {
  if (isSchemaCatalogSql(sql)) return;
  if (sql.includes("WHERE false")) {
    throw Object.assign(new Error("column document_status does not exist"), { code: "42703" });
  }
}

function row(input: { id: string; number: string; business: "emoro" | "emporo"; test: boolean; due: string; issue?: string; sentAt?: string; reminded?: string; paid?: string; type?: string; messageId?: string; emailSubject?: string; notionStatus?: string; notionPaidDate?: string; jobStatus?: string }) {
  return {
    id: input.id,
    number: input.number,
    business: input.business,
    job_id: "job-1",
    is_test: input.test,
    property_address: input.test ? "TEST 1 Test Street" : "12 Real Street",
    issue_date: null,
    notion_status: input.notionStatus ?? "",
    notion_paid_date: input.notionPaidDate ?? "",
    job_status: input.jobStatus ?? "",
    sections: {
      invoiceType: input.type ?? "final",
      issueDate: input.issue ?? "2026-10-01",
      dueDate: input.due,
      paidAt: input.paid ?? "",
      reminderSentAt: input.reminded ?? "",
      gmailMessageId: input.messageId ?? "",
      emailSubject: input.emailSubject ?? "",
    },
    sent: true,
    sent_at: input.sentAt ?? null,
  };
}

test("automatic reminders send a TEST job only to the test inbox, and send nothing real while the switch is off", async () => {
  const sent: { to: string; cc: string }[] = [];
  const query = (async (sql: string) => {
    cleanLegacyProbe(sql);
    if (sql.includes("FROM platform.billing_docs d")) {
      return [
        row({ id: "11111111-1111-1111-1111-111111111111", number: "TEST_INV_S001", business: "emoro", test: true, due: "2026-11-01" }),
        row({ id: "22222222-2222-2222-2222-222222222222", number: "EMB_INV_0171", business: "emoro", test: false, due: "2026-11-01" }),
      ];
    }
    if (sql.includes("reminderSentAt") && sql.includes("UPDATE")) return [{ id: "11111111-1111-1111-1111-111111111111" }];
    return [];
  }) as Query;
  const summary = await runInvoiceReminders({
    query,
    env: {},
    today: "2026-12-20",
    dryRun: false,
    loadPm: async () => "jane@agency.com",
    send: async (message) => {
      sent.push({ to: message.to, cc: message.cc });
      return true;
    },
  });
  assert.deepEqual(sent, [{ to: "zhuyubskl@gmail.com", cc: "" }]);
  assert.equal(summary.sent, 1);
  assert.equal(summary.invoices.find((item) => item.number === "EMB_INV_0171")?.reason, "Make sends payment reminders");
  assert.equal(JSON.stringify(summary).includes("jane@agency.com"), false);
  assert.equal(JSON.stringify(summary).includes("Hi there"), false);
});

test("a real job is not reminded even when the invoice switch is on", async () => {
  const sent: { to: string; cc: string }[] = [];
  const query = (async (sql: string) => {
    cleanLegacyProbe(sql);
    if (sql.includes("FROM platform.billing_docs d")) {
      return [row({ id: "22222222-2222-2222-2222-222222222222", number: "EMB_INV_0171", business: "emoro", test: false, due: "2026-11-01" })];
    }
    if (sql.includes("UPDATE") && sql.includes("reminderSentAt")) return [{ id: "22222222-2222-2222-2222-222222222222" }];
    return [];
  }) as Query;
  const preview = await runInvoiceReminders({
    query,
    env: { PLATFORM_INVOICE_LIVE: "1" },
    today: "2026-12-20",
    dryRun: true,
    loadPm: async () => "jane@agency.com",
    send: async (message) => {
      sent.push({ to: message.to, cc: message.cc });
      return true;
    },
  });
  assert.equal(sent.length, 0);
  assert.equal(preview.invoices[0]?.result, "skipped");
  assert.equal(preview.invoices[0]?.reason, "Make sends payment reminders");
  const live = await runInvoiceReminders({
    query,
    env: { PLATFORM_INVOICE_LIVE: "1" },
    today: "2026-12-20",
    dryRun: false,
    loadPm: async () => "jane@agency.com",
    send: async (message) => {
      sent.push({ to: message.to, cc: message.cc });
      return true;
    },
  });
  assert.equal(sent.length, 0);
  assert.equal(live.sent, 0);
  assert.equal(live.invoices[0]?.reason, "Make sends payment reminders");
  const off = await runInvoiceReminders({
    query,
    env: {},
    today: "2026-12-20",
    dryRun: false,
    loadPm: async () => "jane@agency.com",
    send: async () => {
      sent.push({ to: "should-not", cc: "" });
      return true;
    },
  });
  assert.equal(off.sent, 0);
  assert.equal(off.invoices[0]?.reason, "Make sends payment reminders");
  assert.equal(sent.length, 0);
});

test("a reminder uses the issue date plus 45 days when the due date is not 30 days after issue", async () => {
  const sent: string[] = [];
  const query = (async (sql: string) => {
    cleanLegacyProbe(sql);
    if (sql.includes("FROM platform.billing_docs d")) {
      return [
        row({ id: "33333333-3333-3333-3333-333333333333", number: "TEST_INV_S010", business: "emoro", test: true, issue: "2026-10-01", due: "2026-12-20" }),
        row({ id: "44444444-4444-4444-4444-444444444444", number: "TEST_INV_S011", business: "emoro", test: true, issue: "2026-11-10", due: "2026-11-17" }),
        row({ id: "55555555-5555-5555-5555-555555555555", number: "TEST_INV_S012", business: "emoro", test: true, issue: "", due: "2026-10-08", sentAt: "2026-10-01T16:00:00.000Z" }),
      ];
    }
    if (sql.includes("UPDATE") && sql.includes("reminderSentAt")) return [{ id: "claimed" }];
    return [];
  }) as Query;
  const summary = await runInvoiceReminders({
    query,
    env: {},
    today: "2026-12-20",
    dryRun: false,
    loadPm: async () => "jane@agency.com",
    send: async (message) => {
      sent.push(message.subject);
      return true;
    },
  });
  assert.equal(sent.length, 2);
  assert.equal(sent.some((subject) => subject.includes("TEST_INV_S010")), true);
  assert.equal(sent.filter((subject) => subject.includes("TEST_INV_S012")).length, 1);
  assert.equal(sent.some((subject) => subject.includes("TEST_INV_S011")), false);
  assert.equal(summary.invoices.find((item) => item.number === "TEST_INV_S011")?.reason, "not due yet");
  assert.equal(summary.invoices.find((item) => item.number === "TEST_INV_S012")?.result, "sent");
});

test("a stage invoice is reminded once, 14 days after the issue date, and a deposit is never reminded", async () => {
  const sent: { to: string; cc: string; subject: string; text: string; inReplyTo?: string }[] = [];
  const stage = row({
    id: "66666666-6666-6666-6666-666666666666",
    number: "TEST_INV_S018",
    business: "emoro",
    test: true,
    type: "stage1",
    issue: "2026-12-12",
    due: "2026-12-19",
    messageId: "<stage@mail>",
    emailSubject: "Stage 1 Tax Invoice for Job 1 Test Street_12 Dec 2026_Emoro Building",
  });
  const deposit = row({ id: "77777777-7777-7777-7777-777777777777", number: "TEST_INV_S017", business: "emoro", test: true, type: "deposit", issue: "2026-10-01", due: "2026-10-31" });
  const query = (async (sql: string) => {
    cleanLegacyProbe(sql);
    if (sql.includes("FROM platform.billing_docs d")) return [stage, deposit];
    if (sql.includes("UPDATE") && sql.includes("reminderSentAt")) return [{ id: "claimed" }];
    return [];
  }) as Query;
  const early = await runInvoiceReminders({
    query,
    env: {},
    today: "2026-12-25",
    dryRun: false,
    loadPm: async () => "jane@agency.com",
    send: async (message) => {
      sent.push(message);
      return true;
    },
  });
  assert.equal(sent.length, 0);
  assert.equal(early.invoices.find((item) => item.number === "TEST_INV_S018")?.reason, "not due yet");
  assert.equal(early.invoices.find((item) => item.number === "TEST_INV_S017")?.reason, "deposit is not reminded");
  const due = await runInvoiceReminders({
    query,
    env: {},
    today: "2026-12-26",
    dryRun: false,
    loadPm: async () => "jane@agency.com",
    send: async (message) => {
      sent.push(message);
      return true;
    },
  });
  assert.equal(sent.length, 1);
  assert.equal(sent[0]?.to, "zhuyubskl@gmail.com");
  assert.equal(sent[0]?.cc, "");
  assert.equal(sent[0]?.inReplyTo, "<stage@mail>");
  assert.equal(sent[0]?.subject.startsWith("Re: Stage 1 Tax Invoice"), true);
  assert.equal(sent[0]?.text.includes("This reminder is for the Stage 1 payment."), true);
  assert.equal(sent[0]?.text.includes("Dear Jean"), false);
  assert.equal(due.sent, 1);
  assert.equal(JSON.stringify(due).includes("jane@agency.com"), false);
});

test("a real stage reminder goes to the property manager only when the stage switch is on, and a real final stays with Make", async () => {
  const sent: { to: string; cc: string; text: string }[] = [];
  const query = (async (sql: string) => {
    cleanLegacyProbe(sql);
    if (sql.includes("FROM platform.billing_docs d")) {
      return [
        row({ id: "88888888-8888-8888-8888-888888888888", number: "EMB_INV_S018", business: "emoro", test: false, type: "stage2", issue: "2026-12-01", due: "2026-12-08" }),
        row({ id: "99999999-9999-9999-9999-999999999999", number: "EMB_INV_0171", business: "emoro", test: false, type: "final", issue: "2026-10-01", due: "2026-10-31" }),
      ];
    }
    if (sql.includes("UPDATE") && sql.includes("reminderSentAt")) return [{ id: "claimed" }];
    return [];
  }) as Query;
  const off = await runInvoiceReminders({
    query,
    env: { PLATFORM_INVOICE_LIVE: "1" },
    today: "2026-12-20",
    dryRun: false,
    loadPm: async () => "jane@agency.com",
    send: async (message) => {
      sent.push(message);
      return true;
    },
  });
  assert.equal(sent.length, 0);
  assert.equal(off.invoices.find((item) => item.number === "EMB_INV_S018")?.reason, "stage reminders are off");
  assert.equal(off.invoices.find((item) => item.number === "EMB_INV_0171")?.reason, "Make sends payment reminders");
  const on = await runInvoiceReminders({
    query,
    env: { PLATFORM_STAGE_REMINDERS: "1" },
    today: "2026-12-20",
    dryRun: false,
    loadPm: async () => "jane@agency.com",
    send: async (message) => {
      sent.push(message);
      return true;
    },
  });
  assert.equal(sent.length, 1);
  assert.equal(sent[0]?.to, "jane@agency.com");
  assert.equal(sent[0]?.cc, "");
  assert.equal(sent[0]?.text.includes("This reminder is for the Stage 2 payment."), true);
  assert.equal(on.invoices.find((item) => item.number === "EMB_INV_0171")?.reason, "Make sends payment reminders");
  const again = await runInvoiceReminders({
    query: (async (sql: string) => {
      if (sql.includes("FROM platform.billing_docs d")) {
        return [row({ id: "88888888-8888-8888-8888-888888888888", number: "EMB_INV_S018", business: "emoro", test: false, type: "stage2", issue: "2026-12-01", due: "2026-12-08", reminded: "2026-12-20" })];
      }
      return [];
    }) as Query,
    env: { PLATFORM_STAGE_REMINDERS: "1" },
    today: "2026-12-21",
    dryRun: false,
    loadPm: async () => "jane@agency.com",
    send: async (message) => {
      sent.push(message);
      return true;
    },
  });
  assert.equal(sent.length, 1);
  assert.equal(again.invoices[0]?.reason, "already reminded");
});

test("a stage invoice already 14 days overdue before the cutoff is skipped, and a synced one is reminded after the cutoff", async () => {
  const sent: { to: string; cc: string; text: string }[] = [];
  const query = (async (sql: string) => {
    cleanLegacyProbe(sql);
    if (sql.includes("FROM platform.invoices") && sql.includes("business = $1")) {
      return [{ notion_id: "notion-stage-1", status: "Send (Stage 1 Tax Invoice)", paid_date: "" }];
    }
    if (sql.includes("FROM platform.invoices i") && sql.includes("r.review_state") && sql.includes("i.business = $1")) {
      return [{ notion_id: "notion-stage-1", business: "emoro", status: "Send (Stage 1 Tax Invoice)", paid_date: "", review_state: null }];
    }
    if (sql.includes("i.notion_id, i.business, i.status")) {
      return [{ notion_id: "notion-stage-1", business: "emoro", status: "Send (Stage 1 Tax Invoice)", paid_date: "", review_state: null }];
    }
    if (sql.includes("FROM platform.invoices i")) {
      return [{
        id: "notion-stage-1",
        number: "EMB_INV_0401",
        business: "emoro",
        job_id: "job-synced",
        property_address: "9 Synced Street",
        title: "9 Synced Street",
        issue_date: "2026-11-30",
        notion_status: "Send (Stage 1 Tax Invoice)",
        notion_paid_date: "",
        job_status: "Invoicing (Stage 1)",
        invoice_type: "Stage 1",
        pm_email: "jean@agency.com",
        reminded: false,
      }];
    }
    if (sql.includes("FROM platform.billing_docs d")) {
      return [
        row({ id: "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa", number: "EMB_INV_0301", business: "emoro", test: false, type: "stage1", issue: "2026-11-01", due: "2026-11-08" }),
        row({ id: "bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb", number: "EMB_INV_0302", business: "emoro", test: false, type: "stage1", issue: "2026-11-30", due: "2026-12-07", notionStatus: "Paid (Stage 1)" }),
        row({ id: "cccccccc-cccc-cccc-cccc-cccccccccccc", number: "EMB_INV_0303", business: "emoro", test: false, type: "stage2", issue: "2026-11-30", due: "2026-12-07", jobStatus: "Invoicing (Stage 2)_received" }),
      ];
    }
    if (sql.includes("notionId")) return [{ id: "claimed-synced" }];
    if (sql.includes("UPDATE") && sql.includes("reminderSentAt")) return [{ id: "claimed" }];
    return [];
  }) as Query;
  const summary = await runInvoiceReminders({
    query,
    env: { PLATFORM_STAGE_REMINDERS: "1" },
    today: "2026-12-20",
    dryRun: false,
    loadPm: async () => "other@agency.com",
    send: async (message) => {
      sent.push(message);
      return true;
    },
  });
  assert.equal(summary.invoices.find((item) => item.number === "EMB_INV_0301")?.reason, "before the stage reminder cutoff");
  assert.equal(summary.invoices.find((item) => item.number === "EMB_INV_0302")?.reason, "paid");
  assert.equal(summary.invoices.find((item) => item.number === "EMB_INV_0303")?.reason, "paid");
  assert.equal(sent.length, 1);
  assert.equal(sent[0]?.to, "jean@agency.com");
  assert.equal(sent[0]?.cc, "");
  assert.equal(sent[0]?.text.includes("This reminder is for the Stage 1 payment."), true);
  assert.equal(summary.invoices.find((item) => item.number === "EMB_INV_0401")?.result, "sent");
});

test("a matched invoice whose number or link changes after listing is rejected with zero sends", async () => {
  const sent: string[] = [];
  const query = (async (sql: string) => {
    cleanLegacyProbe(sql);
    if (isSchemaCatalogSql(sql)) return [];
    if (sql.includes("FROM platform.billing_docs d")) {
      return [{
        ...row({ id: "11111111-1111-1111-1111-111111111111", number: "TEST_INV_S001", business: "emoro", test: true, due: "2026-11-01" }),
        invoice_notion_id: "matched-invoice",
        notion_status: "Sent (Final Tax Invoice)",
      }];
    }
    if (sql.includes("FROM platform.invoices")) return [];
    if (sql.includes("UPDATE") && sql.includes("reminderSentAt")) return [{ id: "11111111-1111-1111-1111-111111111111" }];
    return [];
  }) as Query;
  const summary = await runInvoiceReminders({
    query,
    env: {},
    today: "2026-12-20",
    dryRun: false,
    loadPm: async () => "",
    send: async (message) => {
      sent.push(message.to);
      return true;
    },
  });
  assert.equal(sent.length, 0);
  assert.equal(summary.sent, 0);
});
