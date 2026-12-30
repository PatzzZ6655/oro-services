import {assertN2LegacyFinancialJobWrite,assertN2LegacyFinancialChildWrite} from "@/lib/platform/cutover/n2-financial-view";
import { notionPaidStatus } from "@/lib/platform/billing/invoice-paid";
import { listNotionInvoicesForJob } from "@/lib/platform/invoices/doc-source";
import type { InvoiceBusiness } from "@/lib/platform/invoices/numbering";
import { notionSentInvoiceStatus } from "@/lib/platform/invoices/sent-status";
import type { Query } from "@/lib/jobs/queries";
import { detectInvoiceSchemaCapability, invoiceReminderMarkAllowed, writeInvoiceWithLifecycle } from "@/lib/platform/invoices/lifecycle-write";
import { runQueryTransaction } from "@/lib/platform/invoices/query-transaction";
import { SQL_INVOICE_EXCLUDE_STAGE2C } from "@/lib/platform/invoices/synthetic-isolation";

const notionVersion = "2025-09-03";

/** Off unless the env is exactly 1. Ready-to-send stamps status and the job. It does not email. */
export function nativeReadyToSendEnabled(env: Record<string, string | undefined> = process.env): boolean {
  return env.PLATFORM_NATIVE_READY_TO_SEND === "1";
}

/** Off unless the env is exactly 1. A paid invoice PDF move also ticks PDF Moved. */
export function nativePdfMoveEnabled(env: Record<string, string | undefined> = process.env): boolean {
  return env.PLATFORM_NATIVE_PDF_MOVE === "1";
}

/** Off unless the env is exactly 1. Real final reminders stay with Make until this is on. */
export function nativeFinalReminderEnabled(env: Record<string, string | undefined> = process.env): boolean {
  return env.PLATFORM_NATIVE_FINAL_REMINDER === "1";
}

/**
 * Unset means the existing daily cron decides the hour.
 * A value 0–23 sends real final reminders only during that Melbourne hour.
 */
export function finalReminderHourOpen(now = new Date(), env: Record<string, string | undefined> = process.env): boolean {
  const raw = env.PLATFORM_NATIVE_REMINDER_HOUR?.trim() ?? "";
  if (!/^\d{1,2}$/.test(raw)) return true;
  const hour = Number(raw);
  if (hour < 0 || hour > 23) return true;
  const parts = new Intl.DateTimeFormat("en-GB", { timeZone: "Australia/Melbourne", hour: "2-digit", hourCycle: "h23" }).formatToParts(now);
  const current = Number(parts.find((part) => part.type === "hour")?.value ?? "");
  return current === hour;
}

/** Notion's checkbox for this invoice type. General uses the final box. */
export function pdfMovedField(type: string): string {
  if (type === "deposit") return "PDF Moved (deposit)";
  if (type === "stage1") return "PDF Moved (Stage 1)";
  if (type === "stage2") return "PDF Moved (Stage 2)";
  return "PDF Moved (final)";
}

/** Make moves a PDF when Status is a Paid label and PDF Moved is still clear. */
export function paidStatusShouldMove(status: string, alreadyMoved: boolean): boolean {
  if (alreadyMoved) return false;
  const name = status.trim();
  return name.startsWith("Paid (") || name === "Paid (Deposit)_Webhook";
}

export function notionReminderSentProperties(overdue: boolean): Record<string, unknown> {
  const properties: Record<string, unknown> = { "reminder send": { checkbox: true } };
  if (overdue) properties.Status = { select: { name: "Overdue" } };
  return properties;
}

/** Marks reminder_send for an owned invoice inside one locked transaction. A rejection rolls back and never clears another workflow's committed mark. */
export async function markOwnedInvoiceReminder(query: Query, notionId: string, business: string): Promise<boolean> {
  if(business!=="emoro"&&business!=="emporo")return false;
  try{await assertN2LegacyFinancialChildWrite({kind:"invoice",pageId:notionId,business,query})}catch{return false}
  try {
    return await runQueryTransaction(query, async (tx) => {
      const locked = await tx<{ notion_id: string; reminder_send: boolean | null }>(
        `SELECT notion_id, reminder_send FROM platform.invoices
         WHERE business = $2
           AND (notion_id = $1 OR replace(notion_id, '-', '') = replace($1, '-', ''))
           AND ${SQL_INVOICE_EXCLUDE_STAGE2C}
         FOR UPDATE`,
        [notionId, business],
      );
      if (locked.length !== 1 || !locked[0]?.notion_id) {
        throw Object.assign(new Error("invoice reminder mark rejected"), { code: "A2_REMINDER_REJECTED" });
      }
      const canonicalId = locked[0].notion_id;
      const capability = await detectInvoiceSchemaCapability(tx);
      if (capability === "partial_or_invalid") {
        throw Object.assign(new Error("invoice reminder mark rejected"), { code: "A2_REMINDER_REJECTED" });
      }
      if (capability === "full_lifecycle") {
        await tx(
          `SELECT notion_id FROM platform.invoice_lifecycle_review WHERE notion_id = $1 FOR UPDATE`,
          [canonicalId],
        );
      }
      if (!(await invoiceReminderMarkAllowed(tx, canonicalId, business))) {
        throw Object.assign(new Error("invoice reminder mark rejected"), { code: "A2_REMINDER_REJECTED" });
      }
      if (locked[0].reminder_send === true) {
        if (!(await invoiceReminderMarkAllowed(tx, canonicalId, business))) {
          throw Object.assign(new Error("invoice reminder mark rejected"), { code: "A2_REMINDER_REJECTED" });
        }
        return true;
      }
      const marked = await tx<{ notion_id: string }>(
        `UPDATE platform.invoices SET reminder_send = true
         WHERE business = $2
           AND notion_id = $1
           AND coalesce(reminder_send, false) IS NOT TRUE
           AND lower(coalesce(status, '')) NOT LIKE 'paid%'
           AND coalesce(paid_date, '') = ''
         RETURNING notion_id`,
        [canonicalId, business],
      );
      if (marked.length !== 1) {
        throw Object.assign(new Error("invoice reminder mark rejected"), { code: "A2_REMINDER_REJECTED" });
      }
      if (!(await invoiceReminderMarkAllowed(tx, canonicalId, business))) {
        throw Object.assign(new Error("invoice reminder mark rejected"), { code: "A2_REMINDER_REJECTED" });
      }
      return true;
    });
  } catch (error) {
    const code = error && typeof error === "object" && "code" in error ? String((error as { code?: string }).code ?? "") : "";
    if (code === "A2_REMINDER_REJECTED") return false;
    throw error;
  }
}

/** Ticks reminder send, and sets Overdue for a final payment reminder. A missing page is left alone. */
export async function tickNotionReminder(input: {
  business: InvoiceBusiness;
  jobId: string;
  number: string;
  type: string;
  overdue: boolean;
  token: string;
  fetchImpl: typeof fetch;
}): Promise<boolean> {
  try{await assertN2LegacyFinancialJobWrite({jobId:input.jobId,business:input.business})}catch{return false}
  if (!input.token || !input.number.trim()) return false;
  const rows = await listNotionInvoicesForJob({
    business: input.business,
    jobId: input.jobId,
    type: input.type,
    token: input.token,
    fetchImpl: input.fetchImpl,
  }).catch(() => []);
  const page = rows.find((row) => row.number === input.number.trim());
  if (!page) return false;
  const properties = notionReminderSentProperties(input.overdue);
  const { neonOwnsJobId } = await import("@/lib/platform/cutover/owned-check");
  if (await neonOwnsJobId(input.jobId)) {
    const { openBillingQuery } = await import("@/lib/platform/billing/quote-store");
    const { enqueueNotionBackup } = await import("@/lib/platform/cutover/outbox");
    const opened = await openBillingQuery().catch(() => null);
    if (!opened) return false;
    if (!(await markOwnedInvoiceReminder(opened.query, page.pageId, input.business))) return false;
    await enqueueNotionBackup({
      kind: "invoice",
      business: input.business,
      notionId: page.pageId,
      payload: { properties, number: input.number },
      subject: { number: input.number },
      query: opened.query,
    });
    return true;
  }
  const response = await input.fetchImpl(`https://api.notion.com/v1/pages/${page.pageId}`, {
    method: "PATCH",
    headers: { authorization: `Bearer ${input.token}`, "content-type": "application/json", "notion-version": notionVersion },
    body: JSON.stringify({ properties }),
    signal: AbortSignal.timeout(20_000),
  });
  return response.ok;
}

export function notionPaidProperties(type: string, paidDate: string): Record<string, unknown> {
  return {
    Status: { select: { name: notionPaidStatus(type) } },
    "Paid Date": { date: { start: paidDate } },
  };
}

/** Undo returns the sent status for this type and clears Paid Date. */
export function notionUndoPaidProperties(type: string): Record<string, unknown> {
  return {
    Status: { select: { name: notionSentInvoiceStatus(type) } },
    "Paid Date": { date: null },
  };
}

async function patchInvoicePage(input: {
  business: InvoiceBusiness;
  jobId: string;
  number: string;
  token: string;
  fetchImpl: typeof fetch;
  properties: Record<string, unknown>;
}): Promise<boolean> {
  try{await assertN2LegacyFinancialJobWrite({jobId:input.jobId,business:input.business})}catch{return false}
  if (!input.token || !input.number.trim()) return false;
  const rows = await listNotionInvoicesForJob({
    business: input.business,
    jobId: input.jobId,
    type: "",
    token: input.token,
    fetchImpl: input.fetchImpl,
  }).catch(() => []);
  const page = rows.find((row) => row.number === input.number.trim());
  if (!page) return false;
  const { neonOwnsJobId } = await import("@/lib/platform/cutover/owned-check");
  if (await neonOwnsJobId(input.jobId)) {
    const { openBillingQuery } = await import("@/lib/platform/billing/quote-store");
    const { enqueueNotionBackup } = await import("@/lib/platform/cutover/outbox");
    const opened = await openBillingQuery().catch(() => null);
    if (!opened) return false;
    const status = typeof (input.properties.Status as { select?: { name?: string } } | undefined)?.select?.name === "string"
      ? (input.properties.Status as { select: { name: string } }).select.name
      : "";
    const paid = (input.properties["Paid Date"] as { date?: { start?: string } | null } | undefined)?.date;
    const paidDate = paid && typeof paid.start === "string" ? paid.start.slice(0, 10) : input.properties["Paid Date"] === undefined ? null : "";
    if (status) {
      const nextPaidDate = paidDate === null ? page.paidDate ?? null : paidDate || null;
      const written = await writeInvoiceWithLifecycle({
        query: opened.query,
        notionId: page.pageId,
        business: input.business,
        status,
        paidDate: nextPaidDate,
        source: /^paid\b/i.test(status) ? "manual_paid" : "manual_status",
        reminderSend: "Reminder Send" in input.properties || "reminder send" in input.properties,
        mode: "status_only",
        legacyWrite: async (resolvedNotionId, query) => {
          await query(
            `UPDATE platform.invoices SET
               status = CASE WHEN $3 <> '' THEN $3 ELSE status END,
               paid_date = CASE WHEN $4::text IS NULL THEN paid_date ELSE NULLIF($4, '') END,
               reminder_send = CASE WHEN $5 THEN true ELSE reminder_send END
             WHERE business = $6
               AND (notion_id = $1 OR replace(notion_id, '-', '') = replace($2, '-', ''))
             RETURNING notion_id, business`,
            [resolvedNotionId, resolvedNotionId, status, paidDate, "Reminder Send" in input.properties || "reminder send" in input.properties, input.business],
          );
        },
      });
      if (written.action === "keep" && written.reason !== "pending_unchanged") return false;
    } else {
      await opened.query(
        `UPDATE platform.invoices SET
           reminder_send = CASE WHEN $3 THEN true ELSE reminder_send END
         WHERE notion_id = $1 OR replace(notion_id, '-', '') = replace($2, '-', '')`,
        [page.pageId, page.pageId, "Reminder Send" in input.properties || "reminder send" in input.properties],
      );
    }
    await enqueueNotionBackup({
      kind: "invoice",
      business: input.business,
      notionId: page.pageId,
      payload: { properties: input.properties, number: input.number },
      subject: { number: input.number },
      query: opened.query,
    });
    return true;
  }
  const response = await input.fetchImpl(`https://api.notion.com/v1/pages/${page.pageId}`, {
    method: "PATCH",
    headers: { authorization: `Bearer ${input.token}`, "content-type": "application/json", "notion-version": notionVersion },
    body: JSON.stringify({ properties: input.properties }),
    signal: AbortSignal.timeout(20_000),
  });
  return response.ok;
}

/** Writes the Paid status and Paid Date for this invoice type. */
export function writeNotionPaid(input: {
  business: InvoiceBusiness;
  jobId: string;
  number: string;
  type: string;
  paidDate: string;
  token: string;
  fetchImpl: typeof fetch;
}): Promise<boolean> {
  return patchInvoicePage({ ...input, properties: notionPaidProperties(input.type, input.paidDate) });
}

/** Restores the sent status and clears Paid Date. */
export function writeNotionUnpaid(input: {
  business: InvoiceBusiness;
  jobId: string;
  number: string;
  type: string;
  token: string;
  fetchImpl: typeof fetch;
}): Promise<boolean> {
  return patchInvoicePage({ ...input, properties: notionUndoPaidProperties(input.type) });
}

/** Ticks PDF Moved so a second run, including Make, does not move the file again. */
export async function tickPdfMoved(input: {
  business: InvoiceBusiness;
  jobId: string;
  number: string;
  type: string;
  token: string;
  fetchImpl: typeof fetch;
}): Promise<boolean> {
  try{await assertN2LegacyFinancialJobWrite({jobId:input.jobId,business:input.business})}catch{return false}
  if (!input.token || !input.number.trim()) return false;
  const rows = await listNotionInvoicesForJob({
    business: input.business,
    jobId: input.jobId,
    type: input.type,
    token: input.token,
    fetchImpl: input.fetchImpl,
  }).catch(() => []);
  const page = rows.find((row) => row.number === input.number.trim());
  if (!page) return false;
  const response = await input.fetchImpl(`https://api.notion.com/v1/pages/${page.pageId}`, {
    method: "PATCH",
    headers: { authorization: `Bearer ${input.token}`, "content-type": "application/json", "notion-version": notionVersion },
    body: JSON.stringify({ properties: { [pdfMovedField(input.type)]: { checkbox: true } } }),
    signal: AbortSignal.timeout(20_000),
  });
  return response.ok;
}
