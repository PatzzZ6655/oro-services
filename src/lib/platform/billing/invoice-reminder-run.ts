import {openN2AutomationGuard,reportN2AutomationHolds,n2ObservationTime} from "@/lib/platform/cutover/n2-automation";
import {neonOnlyOn} from "@/lib/platform/cutover/flags";
import { siteUrl } from "@/lib/content";
import type { Query } from "@/lib/jobs/queries";
import { isDepartStyleTestJob } from "@/lib/jobs-app/leave-test";
import { listFinalUnpaidInvoices, listSyncedStageInvoices, claimInvoiceReminder, claimSyncedStageReminder, recordInvoiceReminder, releaseInvoiceReminder, releaseSyncedStageReminder, setPlatformJobStatus } from "@/lib/platform/billing/invoice-doc";
import { invoiceSentSeen } from "@/lib/platform/billing/invoice-mail";
import { invoiceStatusWriteAllowed } from "@/lib/platform/invoices/sent-status";
import { patchJob } from "@/lib/jobs-app/job-record";
import { classifyReminder, notionStageSent, reminderEmail, reminderSendTarget, stageInvoiceSettled, stageReminderEmail, stageReminderFrom, stageReminderSubject, type ReminderCandidate } from "@/lib/platform/billing/invoice-reminder";
import { invoiceLive, stageRemindersLive } from "@/lib/platform/test-job";
import { listNotionInvoicesForJob } from "@/lib/platform/invoices/doc-source";
import { finalReminderHourOpen, nativeFinalReminderEnabled, tickNotionReminder } from "@/lib/platform/invoices/make-file";
import { invoiceCountsAsPaid } from "@/lib/platform/aftercare/monitor";
import { invoiceChaseStillAllowed, invoiceReminderMarkAllowed } from "@/lib/platform/invoices/lifecycle-write";
import { invoiceRowExcludedFromChasing, readInvoiceLifecycleView } from "@/lib/platform/invoices/lifecycle-read";
import type { QuoteCompany } from "@/lib/platform/billing/quote-mail";

/** Not added to vercel.json. The VM calls this once a day. */
export const invoiceReminderCron = {
  path: "/api/platform/invoice-reminders",
  method: "POST",
  header: "Authorization: Bearer $CRON_SECRET",
  schedule: "0 9 * * *",
  timezone: "Australia/Melbourne",
  dryRun: "POST the same URL with JSON {\"dry_run\":true}. Nothing is sent.",
  openClaw: `TZ=Australia/Melbourne cron '0 9 * * *' curl -fsS -X POST -H "Authorization: Bearer $CRON_SECRET" -H "content-type: application/json" -d '{"dry_run":false}' ${siteUrl}/api/platform/invoice-reminders`,
};

export type ReminderSummary = {
  today: string;
  dryRun: boolean;
  sent: number;
  skipped: number;
  failed: number;
  held?:number;
  invoices: { number: string; result: "sent" | "would send" | "skipped" | "failed"; reason?: string }[];
};

function textOf(value: unknown): string {
  return typeof value === "string" ? value : "";
}

function asBusiness(value: string): QuoteCompany | "" {
  return value === "emoro" || value === "emporo" ? value : "";
}

export async function runInvoiceReminders(input: {
  query: Query;
  env: object;
  today: string;
  dryRun: boolean;
  fixtureHoldCapture?:boolean;
  loadPm: (business: QuoteCompany, jobId: string) => Promise<string>;
  send: (message: { to: string; cc: string; bcc?: string; subject: string; text: string; company: QuoteCompany; inReplyTo?: string; references?: string }) => Promise<boolean>;
}): Promise<ReminderSummary> {
  const authorityGuard=await openN2AutomationGuard(input.query,input.env,input.fixtureHoldCapture===true,true);
  let held=0;
  const live = invoiceLive(input.env);
  const stageReminders = stageRemindersLive(input.env);
  const finalLive = nativeFinalReminderEnabled(input.env as Record<string, string | undefined>);
  const hourOpen = finalReminderHourOpen(new Date(), input.env as Record<string, string | undefined>);
  const from = stageReminderFrom(input.env);
  const rows = await listFinalUnpaidInvoices(input.query);
  const synced = await listSyncedStageInvoices(input.query).catch(e => {if(authorityGuard)throw e;return []});
  const summary: ReminderSummary = { today: input.today, dryRun: input.dryRun, sent: 0, skipped: 0, failed: 0, invoices: [] };
  const notionToken = neonOnlyOn(input.env)?"":(input.env as { NOTION_TOKEN?: string }).NOTION_TOKEN?.trim() ?? "";
  const notionPages = new Map<string, { number: string; status: string; paidDate: string }[]>();
  async function livePayment(business: QuoteCompany, jobId: string, number: string): Promise<{ status: string; paidDate: string } | null> {
    if (!notionToken || !jobId) return null;
    const key = `${business}:${jobId}`;
    if (!notionPages.has(key)) {
      const pages = await listNotionInvoicesForJob({ business, jobId, type: "", token: notionToken, fetchImpl: fetch }).catch(() => []);
      notionPages.set(key, pages.map((page) => ({ number: page.number, status: page.status, paidDate: page.paidDate ?? "" })));
    }
    return notionPages.get(key)?.find((page) => page.number === number) ?? null;
  }
  const copied = synced.flatMap((row) => {
    const type = row.invoice_type === "Stage 1" ? "stage1" : row.invoice_type === "Stage 2" ? "stage2" : "";
    if (!type) return [];
    const reminded = row.reminded === true || row.reminded === "t" || row.reminded === "true";
    return [{
      id: row.id,
      number: row.number,
      business: row.business,
      job_id: row.job_id,
      is_test: false as boolean | string | null,
      property_address: (row.property_address ?? "").trim() || (row.title ?? ""),
      sections: { invoiceType: type, issueDate: (row.issue_date ?? "").slice(0, 10), paidAt: "", reminderSentAt: reminded ? "sent" : "" },
      issue_date: row.issue_date,
      sent: notionStageSent(row.notion_status ?? "", type),
      sent_at: null as string | Date | null,
      notion_status: row.notion_status,
      notion_paid_date: row.notion_paid_date,
      job_status: row.job_status,
      source: "notion" as const,
      pm_email: row.pm_email ?? "",
    }];
  });
  for (const raw of [...rows.map((row) => ({ ...row, source: "doc" as const, pm_email: "" })), ...copied]) {
    const sections = raw.sections && typeof raw.sections === "object" ? raw.sections as Record<string, unknown> : {};
    const business = asBusiness(raw.business);
    const number = (raw.number ?? "").trim() || textOf(sections.invoiceNumber);
    if (!business || !number) continue;
    if(await authorityGuard?.(raw.job_id,{flow:"invoice-reminder",eventIdentity:JSON.stringify([raw.source,raw.id,number,n2ObservationTime(raw.issue_date),textOf(sections.invoiceType)]),dryRun:input.dryRun||(!live&&!stageReminders&&!finalLive)})){held++;summary.skipped++;summary.invoices.push({number,result:"skipped",reason:"n2_authority_review"});continue}
    const address = (raw.property_address ?? "").trim() || textOf(sections.address);
    const testJob = raw.is_test === true || raw.is_test === "t" || raw.is_test === "true" || /^TEST_INV_/.test(number) || isDepartStyleTestJob({ title: address, address, phones: [] });
    const candidate: ReminderCandidate = {
      id: raw.id,
      number,
      business,
      jobId: raw.job_id,
      address,
      issueDate: textOf(sections.issueDate) || (raw.issue_date ? String(raw.issue_date).slice(0, 10) : ""),
      sentAt: raw.sent_at instanceof Date ? raw.sent_at.toISOString() : typeof raw.sent_at === "string" ? raw.sent_at : "",
      type: textOf(sections.invoiceType) || "final",
      sent: invoiceSentSeen(raw.sent),
      paid: Boolean(textOf(sections.paidAt)),
      reminded: Boolean(textOf(sections.reminderSentAt)),
      testJob,
      messageId: textOf(sections.gmailMessageId),
      emailSubject: textOf(sections.emailSubject),
      source: raw.source,
      pmEmail: raw.pm_email,
      notionStatus: textOf(raw.notion_status),
      notionPaidDate: textOf(raw.notion_paid_date),
    };
    const storedStatus = candidate.notionStatus ?? "";
    const storedPaidDate = candidate.notionPaidDate ?? "";
    const storedReview = textOf((raw as { review_state?: unknown }).review_state);
    const pagePaid = await livePayment(business, candidate.jobId, number).catch(() => null);
    if (pagePaid) {
      const liveWouldErase = invoiceCountsAsPaid(storedStatus, storedPaidDate) && !invoiceCountsAsPaid(pagePaid.status, pagePaid.paidDate);
      const pendingProtected = storedReview === "pending_manual_review" || storedReview === "manually_adjudicated";
      if (!liveWouldErase && !pendingProtected) {
        candidate.notionStatus = pagePaid.status;
        candidate.notionPaidDate = pagePaid.paidDate;
      }
    }
    const view = readInvoiceLifecycleView({
      status: candidate.notionStatus ?? "",
      paidDate: candidate.notionPaidDate ?? "",
      reviewState: storedReview,
      documentStatus: textOf((raw as { document_status?: unknown }).document_status) || null,
      deliveryStatus: textOf((raw as { delivery_status?: unknown }).delivery_status) || null,
      paymentStatus: textOf((raw as { payment_status?: unknown }).payment_status) || null,
    }, input.env as Record<string, string | undefined>);
    candidate.notionStatus = view.status;
    candidate.notionPaidDate = view.paidDate;
    const paidLike = invoiceCountsAsPaid(candidate.notionStatus ?? "", candidate.notionPaidDate ?? "");
    if (!paidLike && (view.chaseExcluded || invoiceRowExcludedFromChasing({
      notion_status: candidate.notionStatus,
      notion_paid_date: candidate.notionPaidDate,
      invoicePresent: Boolean((raw as { invoice_notion_id?: string | null }).invoice_notion_id) || raw.source === "notion",
      review_state: storedReview,
    }))) {
      summary.skipped += 1;
      summary.invoices.push({ number, result: "skipped", reason: "pending_manual_review" });
      continue;
    }
    candidate.paid = stageInvoiceSettled({
      paidAt: textOf(sections.paidAt),
      notionStatus: candidate.notionStatus ?? "",
      notionPaidDate: candidate.notionPaidDate ?? "",
      jobStatus: textOf(raw.job_status),
      type: candidate.type,
    });
    const decision = classifyReminder(candidate, input.today, live, stageReminders, from, finalLive, hourOpen);
    if (decision.action === "skip") {
      summary.skipped += 1;
      summary.invoices.push({ number, result: "skipped", reason: decision.reason });
      console.info("invoice reminder skipped", number, decision.reason);
      continue;
    }
    const stage = candidate.type === "stage1" || candidate.type === "stage2";
    const pmEmail = candidate.testJob ? "" : candidate.pmEmail?.trim() || await input.loadPm(business, candidate.jobId).catch(() => "");
    const who = reminderSendTarget({ testJob: candidate.testJob, live, business, pmEmail, stage, finalLive });
    if ("blocked" in who) {
      summary.skipped += 1;
      summary.invoices.push({ number, result: "skipped", reason: who.blocked.startsWith("This job has no") ? "no property manager email" : "not sent" });
      console.info("invoice reminder skipped", number, "no property manager email");
      continue;
    }
    if (candidate.testJob && (who.to !== "zhuyubskl@gmail.com" || who.cc !== "" || who.bcc !== "")) {
      summary.skipped += 1;
      summary.invoices.push({ number, result: "skipped", reason: "test recipient refused" });
      continue;
    }
    if (input.dryRun) {
      summary.invoices.push({ number, result: "would send" });
      continue;
    }
    const notion = candidate.source === "notion";
    const matchedInvoiceId = textOf((raw as { invoice_notion_id?: unknown }).invoice_notion_id);
    const chaseInput = {
      business,
      notionId: notion ? candidate.id : (matchedInvoiceId || undefined),
      number,
      unmatchedOk: !notion && !matchedInvoiceId,
    };
    if (!(await invoiceChaseStillAllowed(input.query, chaseInput))) {
      summary.skipped += 1;
      summary.invoices.push({ number, result: "skipped", reason: "pending_manual_review" });
      continue;
    }
    if (notion && !(await invoiceReminderMarkAllowed(input.query, candidate.id, business))) {
      summary.skipped += 1;
      summary.invoices.push({ number, result: "skipped", reason: "pending_manual_review" });
      continue;
    }
    const claimed = notion
      ? await claimSyncedStageReminder({ query: input.query, notionId: candidate.id, number, sentAt: input.today }).catch(() => false)
      : await claimInvoiceReminder({ query: input.query, id: candidate.id, sentAt: input.today }).catch(() => false);
    if (!claimed) {
      summary.skipped += 1;
      summary.invoices.push({ number, result: "skipped", reason: "already reminded" });
      continue;
    }
    if (!(await invoiceChaseStillAllowed(input.query, chaseInput))) {
      if (notion) await releaseSyncedStageReminder({ query: input.query, notionId: candidate.id, sentAt: input.today }).catch(() => undefined);
      else await releaseInvoiceReminder({ query: input.query, id: candidate.id, sentAt: input.today }).catch(() => undefined);
      summary.skipped += 1;
      summary.invoices.push({ number, result: "skipped", reason: "pending_manual_review" });
      continue;
    }
    if (!(await invoiceChaseStillAllowed(input.query, chaseInput))) {
      if (notion) await releaseSyncedStageReminder({ query: input.query, notionId: candidate.id, sentAt: input.today }).catch(() => undefined);
      else await releaseInvoiceReminder({ query: input.query, id: candidate.id, sentAt: input.today }).catch(() => undefined);
      summary.skipped += 1;
      summary.invoices.push({ number, result: "skipped", reason: "pending_manual_review" });
      continue;
    }
    const mail = stage && (candidate.type === "stage1" || candidate.type === "stage2")
      ? stageReminderEmail({ business, number, address: candidate.address, stage: candidate.type })
      : reminderEmail({ business, number, address: candidate.address });
    const thread = stage ? stageReminderSubject({ fallback: mail.subject, emailSubject: candidate.emailSubject ?? "", messageId: candidate.messageId ?? "" }) : { subject: mail.subject, inReplyTo: "", references: "" };
    const sent = await input.send({ to: who.to, cc: who.cc, bcc: who.bcc, subject: thread.subject, text: mail.text, company: business, inReplyTo: thread.inReplyTo, references: thread.references }).catch(() => false);
    if (!sent) {
      if (notion) await releaseSyncedStageReminder({ query: input.query, notionId: candidate.id, sentAt: input.today }).catch(() => undefined);
      else await releaseInvoiceReminder({ query: input.query, id: candidate.id, sentAt: input.today }).catch(() => undefined);
      summary.failed += 1;
      summary.invoices.push({ number, result: "failed", reason: "the email was not sent" });
      continue;
    }
    if (!notion) await recordInvoiceReminder({ query: input.query, id: candidate.id, sentAt: input.today }).catch(() => undefined);
    const token = notionToken;
    await tickNotionReminder({
      business,
      jobId: candidate.jobId,
      number,
      type: candidate.type,
      overdue: !stage,
      token,
      fetchImpl: fetch,
    }).catch(() => false);
    if (stage) {
      summary.sent += 1;
      summary.invoices.push({ number, result: "sent" });
      continue;
    }
    const beforeOverdue = await setPlatformJobStatus({ query: input.query, jobId: candidate.jobId, business, title: candidate.address || number, status: "Overdued", protectComplete: true }).catch(() => null);
    if (beforeOverdue && invoiceStatusWriteAllowed(beforeOverdue, "Overdued") && beforeOverdue !== "Overdued") {
      await patchJob(candidate.jobId, { Status: { select: { name: "Overdued" } } }).catch(() => false);
    }
    summary.sent += 1;
    summary.invoices.push({ number, result: "sent" });
  }
  return {...summary,...reportN2AutomationHolds("invoice-reminder",held)};
}
