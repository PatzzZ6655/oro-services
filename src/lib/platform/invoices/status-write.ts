import type { Query } from "@/lib/jobs/queries";
import type { Business } from "@/lib/jobs-app/types";
import { invoiceStatusAllowed, invoiceStatusIsPaid, invoiceStatusJobStatus } from "@/lib/jobs-app/invoice-status";
import { confirmedInvoicePaidDate } from "@/lib/platform/billing/invoice-paid";
import { setPlatformJobStatus } from "@/lib/platform/billing/invoice-doc";
import { openBillingQuery } from "@/lib/platform/billing/quote-store";
import { productionBranchId, testBranchId } from "@/lib/platform/automations/types";
import { neonOwnsJobId } from "@/lib/platform/cutover/owned-check";
import { enqueueNotionBackup } from "@/lib/platform/cutover/outbox";
import { invoiceStatusWriteAllowed } from "@/lib/platform/invoices/sent-status";
import { listNotionInvoicesForJob } from "@/lib/platform/invoices/doc-source";
import type { NotionInvoiceRow } from "@/lib/platform/invoices/notion-draft";
import { patchJob } from "@/lib/jobs-app/job-record";
import { writeInvoiceWithLifecycle } from "@/lib/platform/invoices/lifecycle-write";

const notionVersion = "2025-09-03";

export type InvoiceStatusWrite = {
  ok: boolean;
  message: string;
  status: string;
  jobStatus: string;
  owned: boolean;
};

function copyBranch(branch: string): boolean {
  if (!branch || branch === productionBranchId || branch.includes(productionBranchId)) return false;
  return branch === testBranchId || branch.includes(testBranchId);
}

async function openCopy(): Promise<{ query: Query; branch: string } | null> {
  const opened = await openBillingQuery().catch(() => null);
  if (!opened || !copyBranch(opened.branch)) return null;
  return opened;
}

function invoiceProperties(status: string, paidDate: string | null): Record<string, unknown> {
  const properties: Record<string, unknown> = { Status: { select: { name: status } } };
  if (paidDate === null) properties["Paid Date"] = { date: null };
  else if (paidDate) properties["Paid Date"] = { date: { start: paidDate } };
  return properties;
}

async function notionInvoicePageForStatus(input: {
  business: Business;
  jobId: string;
  number: string;
  pageId: string;
  token: string;
  fetchImpl: typeof fetch;
}): Promise<NotionInvoiceRow | null> {
  const rows = await listNotionInvoicesForJob({
    business: input.business,
    jobId: input.jobId,
    type: "",
    token: input.token,
    fetchImpl: input.fetchImpl,
  }).catch(() => []);
  const matches = rows.filter((row) => row.number === input.number.trim());
  if (matches.length !== 1) return null;
  const found = matches[0].pageId;
  const supplied = input.pageId.trim();
  return supplied && supplied.replace(/-/g, "") !== found.replace(/-/g, "") ? null : matches[0];
}

async function patchNotionInvoice(pageId: string, properties: Record<string, unknown>, token: string, fetchImpl: typeof fetch): Promise<boolean> {
  if (!token || !pageId) return false;
  const response = await fetchImpl(`https://api.notion.com/v1/pages/${pageId}`, {
    method: "PATCH",
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json", "notion-version": notionVersion },
    body: JSON.stringify({ properties }),
    signal: AbortSignal.timeout(20_000),
  }).catch(() => null);
  return Boolean(response?.ok);
}

export async function writeOwnedInvoiceStatus(input: {
  query: Query;
  business: Business;
  notionId: string;
  status: string;
  paidDate: string | null;
}): Promise<{ ok: boolean; reason: string }> {
  const written = await writeInvoiceWithLifecycle({
    query: input.query,
    notionId: input.notionId,
    business: input.business,
    status: input.status,
    paidDate: input.paidDate,
    source: input.paidDate ? "manual_paid" : "manual_status",
    mode: "status_only",
    legacyWrite: async (resolvedNotionId, query) => {
      const updated = await query<{ notion_id: string; business: string | null }>(
        `UPDATE platform.invoices
         SET status = $3, paid_date = $4
         WHERE business = $2
           AND (notion_id = $1 OR replace(notion_id, '-', '') = replace($1, '-', ''))
         RETURNING notion_id, business`,
        [resolvedNotionId, input.business, input.status, input.paidDate],
      );
      if (updated.length === 0) throw new Error("missing invoice");
    },
  });
  if (written.reason === "invoice_not_found" || written.reason === "entity_conflict") {
    return { ok: false, reason: written.reason };
  }
  if (written.action === "keep" && written.reason !== "pending_unchanged") {
    return { ok: false, reason: written.reason };
  }
  return { ok: true, reason: written.reason };
}

/** Saves one invoice status. Recent owned jobs write the copy database and queue the Notion backup. Older jobs stay on Notion. */
export async function writeInvoiceStatus(input: {
  business: Business;
  jobId: string;
  title: string;
  pageId: string;
  number: string;
  invoiceType: string;
  status: string;
  currentStatus?: string;
  completeJob?: boolean;
  paidOn?: string;
  token: string;
  fetchImpl: typeof fetch;
}): Promise<InvoiceStatusWrite> {
  const status = input.status.trim();
  const fail = (message: string): InvoiceStatusWrite => ({ ok: false, message, status: "", jobStatus: "", owned: false });
  if (!status) return fail("Choose a status. Nothing was changed.");
  const paid = invoiceStatusIsPaid(status);
  const paidDate = paid ? confirmedInvoicePaidDate(input.paidOn ?? "") : null;
  if (paid && !paidDate) return fail("Choose the actual payment date. Nothing was changed.");
  const properties = invoiceProperties(status, paid ? paidDate : null);
  const owned = await neonOwnsJobId(input.jobId);
  const target = await notionInvoicePageForStatus({
    business: input.business,
    jobId: input.jobId,
    number: input.number,
    pageId: input.pageId,
    token: input.token,
    fetchImpl: input.fetchImpl,
  });
  if (!target) return fail("This invoice could not be uniquely verified. Nothing was changed.");
  const pageId = target.pageId;
  const invoiceType = target.invoiceType || "general";
  if (input.currentStatus?.trim() !== target.status.trim()) return fail("The invoice status changed. Refresh and review the current record.");
  if (invoiceStatusIsPaid(target.status) || target.paidDate?.trim()) return fail("This invoice has recorded payment evidence. Use the dedicated payment review instead.");
  if (!invoiceStatusAllowed(input.business, invoiceType, status, target.status)) return fail("That status is not used for this invoice. Nothing was changed.");
  if (owned) {
    const opened = await openCopy();
    if (!opened) return fail("The copy database is not connected. Nothing was changed.");
    const id = pageId;
    if (!id) return fail("This invoice could not be found. Nothing was changed.");
    try {
      const written = await writeOwnedInvoiceStatus({
        query: opened.query,
        business: input.business,
        notionId: id,
        status,
        paidDate: paid ? paidDate : null,
      });
      if (written.reason === "invoice_not_found") {
        return fail("This invoice could not be found. Nothing was changed.");
      }
      if (!written.ok) {
        return fail("The invoice status was not saved. Nothing was changed.");
      }
    } catch {
      return fail("The invoice status was not saved. Nothing was changed.");
    }
    await enqueueNotionBackup({
      kind: "invoice",
      business: input.business,
      notionId: id,
      payload: { properties, number: input.number },
      subject: { number: input.number },
      query: opened.query,
    });
  } else {
    const wrote = await patchNotionInvoice(pageId, properties, input.token, input.fetchImpl);
    if (!wrote) return fail("The invoice status was not saved. Nothing was changed.");
  }

  const nextJob = invoiceStatusJobStatus(invoiceType, status, input.completeJob === true);
  let jobStatus = "";
  if (nextJob) {
    const opened = await openCopy();
    const previous = opened
      ? await setPlatformJobStatus({ query: opened.query, jobId: input.jobId, business: input.business, title: input.title, status: nextJob, protectComplete: true }).catch(() => "")
      : "";
    const changed = Boolean(invoiceStatusWriteAllowed(previous, nextJob) && previous !== nextJob);
    const jobWritten = changed ? await patchJob(input.jobId, { Status: { select: { name: nextJob } } }, input.fetchImpl).catch(() => false) : previous === nextJob;
    if (jobWritten || previous === nextJob) jobStatus = nextJob;
  }
  const jobLine = nextJob
    ? jobStatus
      ? ` The job is ${jobStatus}.`
      : " The job status was not updated."
    : "";
  return {
    ok: true,
    message: `Status is ${status}.${jobLine}`.trim(),
    status,
    jobStatus,
    owned,
  };
}
