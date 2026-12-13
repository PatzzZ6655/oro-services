import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { findMissedSteps, missedStepButton, type MissedJob } from "@/lib/platform/aftercare/monitor";
import { missedOccurrence, missedStepReplyMarkup, muteButton, readMuteToken, withoutDismissed, dismissalKey } from "@/lib/platform/aftercare/mute";
import { runMissedSteps } from "@/lib/platform/aftercare/run";
import { actionHint } from "@/lib/job-action-hints";
import type { Query } from "@/lib/jobs/queries";

const secret = "telegram-webhook-secret";
const now = Date.parse("2026-12-13T00:00:00Z");

function job(patch: Partial<MissedJob> & Pick<MissedJob, "id" | "status">): MissedJob {
  return {
    business: "emoro",
    address: "15 Beresford Cl, Doncaster East",
    scheduledDate: "",
    since: "2026-12-01",
    completedDate: "",
    hasInvoice: false,
    invoiceIssueDate: "",
    invoicePaid: false,
    ...patch,
  };
}

test("a mute link is signed, expires, and does not use a bot callback", () => {
  const claim = { jobId: "job-1", kind: "leave" as const, occurrence: "visit-9" };
  const button = muteButton(claim, secret, now);
  assert.ok(button);
  assert.equal(button.text, "不再提醒");
  assert.match(button.url, /^https:\/\/www\.orosvc\.com\/remind\/mute\?t=/);
  const token = new URL(button.url).searchParams.get("t") ?? "";
  assert.deepEqual(readMuteToken(token, secret, now), claim);
  assert.equal(readMuteToken(token, secret, now + 31 * 24 * 60 * 60 * 1000), null);
  assert.equal(readMuteToken(`${token}x`, secret, now), null);
  assert.equal(muteButton(claim, "short", now), null);
  const route = readFileSync(new URL("../src/app/api/platform/missed-steps/route.ts", import.meta.url), "utf8");
  assert.equal(route.includes("callback_data"), false);
  assert.equal(route.includes("missedStepReplyMarkup"), true);
  const open = missedStepButton("job-1", "emoro");
  const markup = missedStepReplyMarkup({ ...claim, button: open }, secret, now);
  assert.deepEqual(markup.inline_keyboard[0]?.[0], open);
  assert.equal(markup.inline_keyboard[0]?.[1]?.text, "不再提醒");
  assert.equal(markup.inline_keyboard[0]?.[1]?.url, button.url);
  assert.equal(missedStepReplyMarkup({ ...claim, button: open }, "short", now).inline_keyboard[0]?.length, 1);
  const page = readFileSync(new URL("../src/app/remind/mute/page.tsx", import.meta.url), "utf8");
  assert.equal(page.includes("INSERT"), false);
  assert.equal(page.includes("已不再提醒"), true);
  assert.equal(actionHint("muteConfirm"), "只停这一次提醒。不改工单，不改发票。");
});

test("dismissing one visit or invoice does not mute the next one", () => {
  const leave = job({ id: "job-leave", status: "In Progress", scheduledDate: "2026-12-01", latestVisitDate: "2026-12-01", visitRecorded: false, visitId: "visit-1" });
  const next = { ...leave, visitId: "visit-2", latestVisitDate: "2026-12-12" };
  const unpaid = job({ id: "job-unpaid", status: "Invoicing (final)", hasInvoice: true, invoiceIssueDate: "2026-10-01", invoicePaid: false, invoiceId: "inv-1", invoiceStatus: "Sent" });
  const later = { ...unpaid, invoiceId: "inv-2", invoiceIssueDate: "2026-10-20" };
  const alerts = findMissedSteps([leave, unpaid], "2026-12-13");
  assert.equal(alerts.find((alert) => alert.kind === "leave")?.occurrence, missedOccurrence(leave, "leave"));
  assert.equal(alerts.find((alert) => alert.kind === "unpaid")?.occurrence, "inv-1");
  const dismissed = new Set([dismissalKey(leave.id, "leave", "visit-1"), dismissalKey(unpaid.id, "unpaid", "inv-1")]);
  assert.deepEqual(withoutDismissed(alerts, dismissed).map((alert) => alert.kind), []);
  const again = findMissedSteps([next, later], "2026-12-13");
  assert.deepEqual(withoutDismissed(again, dismissed).map((alert) => alert.occurrence), ["visit-2", "inv-2"]);
});

test("a dry run returns the keyboard a real send would post and does not send", async () => {
  const sent: string[] = [];
  const query = (async () => [{
    id: "job-leave",
    business: "emoro",
    address: "15 Beresford Cl, Doncaster East",
    status: "In Progress",
    scheduled_at: "2026-12-04",
    completed_at: "",
    created_at: "2026-12-01",
    has_invoice: false,
    issue_date: "",
    invoice_status: "",
    paid: false,
    latest_visit: "2026-12-04",
    visit_id: "",
    visit_state: "open",
    invoice_id: "",
  }]) as Query;
  const result = await runMissedSteps({
    query,
    today: "2026-12-13",
    dryRun: true,
    env: { TELEGRAM_WEBHOOK_SECRET: secret, NOTION_TOKEN: "" },
    send: async (alert) => {
      sent.push(alert.jobId);
      return true;
    },
  });
  assert.equal(result.sent, 0);
  assert.deepEqual(sent, []);
  const row = result.alerts[0]?.reply_markup?.inline_keyboard[0] ?? [];
  assert.equal(row[0]?.text, "Open job");
  assert.equal(row[1]?.text, "不再提醒");
  assert.match(row[1]?.url ?? "", /\/remind\/mute\?t=/);
  assert.equal(result.alerts[0]?.occurrence, "sched:2026-12-04");
});
