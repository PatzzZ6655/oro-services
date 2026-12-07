import { readFileSync } from "node:fs";
import { join } from "node:path";

import type { Business } from "@/lib/jobs-app/types";
import { sqlStatements, type Query } from "@/lib/jobs/queries";
import { sendIntroFromCompany } from "@/lib/gmail";
import { checked, emailText, notionId, phoneText, plain, rollupEmail } from "@/lib/platform/fields";
import { openBillingQuery } from "@/lib/platform/billing/quote-store";
import { productionBranchId, testBranchId } from "@/lib/platform/automations/types";
import { completionBrand } from "@/lib/platform/completion/plan";
import {
  nativePmReviewAllowed,
  pmReviewBand,
  pmReviewInWindow,
  pmReviewLetter,
  pmReviewLink,
  pmReviewSubject,
  pmReviewTestInbox,
  scheduleMessageId,
  tenantThanksLetter,
  tenantThanksSubject,
} from "@/lib/platform/pm-review/plan";

type FetchLike = typeof fetch;

export type PmReviewMail = {
  to: string;
  cc?: string;
  subject: string;
  text: string;
  html: string;
  fromName: string;
  alias: string;
  inReplyTo?: string;
  references?: string;
};

type Row = {
  job_id: string;
  business: string;
  status: string;
  score: number;
  comment: string | null;
  subject: string | null;
  body: string | null;
  reply_to: string | null;
};

function ensureSql(): string[] {
  return sqlStatements(readFileSync(join(process.cwd(), "db/migrations/033_pm_review_emails.sql"), "utf8"));
}

export async function ensurePmReviewTable(query: Query): Promise<void> {
  for (const statement of ensureSql()) await query(statement);
}

export async function openPmReviewQuery(): Promise<{ query: Query; branch: string } | { refused: string }> {
  const opened = await openBillingQuery();
  if (!opened || opened.branch === productionBranchId || opened.branch !== testBranchId) {
    return { refused: "Refusing to write this database. Nothing was sent." };
  }
  await ensurePmReviewTable(opened.query);
  return opened;
}

async function deliver(input: {
  row: Row;
  query: Query;
  mail: (message: PmReviewMail) => Promise<{ sent: boolean; messageId: string }>;
}): Promise<boolean> {
  const business: Business = input.row.business === "emporo" ? "emporo" : "emoro";
  const brand = completionBrand(business);
  const mailed = await input.mail({
    to: pmReviewTestInbox,
    subject: input.row.subject ?? "",
    text: input.row.body ?? "",
    html: (input.row.body ?? "").replace(/\n/g, "<br>"),
    fromName: brand.name,
    alias: brand.alias,
    inReplyTo: input.row.reply_to || undefined,
    references: input.row.reply_to || undefined,
  });
  if (!mailed.sent) {
    await input.query(`UPDATE platform.pm_review_emails SET status = 'queued' WHERE job_id = $1 AND status = 'sending'`, [input.row.job_id]);
    return false;
  }
  await input.query(`UPDATE platform.pm_review_emails SET status = 'sent', sent_at = now() WHERE job_id = $1`, [input.row.job_id]);
  return true;
}

async function claimAndSend(jobId: string, query: Query, mail: (message: PmReviewMail) => Promise<{ sent: boolean; messageId: string }>): Promise<boolean> {
  const claimed = await query<Row>(
    `UPDATE platform.pm_review_emails SET status = 'sending' WHERE job_id = $1 AND status = 'queued' RETURNING job_id, business, status, score, comment, subject, body, reply_to`,
    [jobId],
  );
  const row = claimed[0];
  if (!row) return false;
  return deliver({ row, query, mail });
}

export async function placePmReview(input: {
  jobId: string;
  business: Business;
  address: string;
  score: number;
  comment: string;
  phones: readonly string[];
  vacant: boolean;
  pmEmail: string;
  tenantName: string;
  tenantEmail: string;
  tenantReply: string;
  scheduleReply: string;
  env?: object;
  now?: Date;
  query: Query;
  mail?: (message: PmReviewMail) => Promise<{ sent: boolean; messageId: string }>;
}): Promise<{ status: "refused" | "skipped" | "already" | "queued" | "sent" }> {
  const env = input.env ?? process.env;
  if (!nativePmReviewAllowed(input.phones, env)) return { status: "refused" };
  const band = pmReviewBand(input.score);
  if (band === "none") return { status: "skipped" };
  if (band === "tenant" && !input.tenantEmail.includes("@")) return { status: "skipped" };
  if (band === "pm" && (input.vacant || !input.pmEmail.includes("@"))) return { status: "skipped" };
  await ensurePmReviewTable(input.query);
  const jobId = input.jobId.trim();
  const existing = await input.query<Row>(`SELECT job_id, status FROM platform.pm_review_emails WHERE job_id = $1`, [jobId]);
  if (existing[0]) return { status: "already" };
  const replyTo = scheduleMessageId(band === "tenant" ? input.tenantReply : input.scheduleReply);
  const letter = band === "tenant"
    ? tenantThanksLetter({ name: input.tenantName, address: input.address, comment: input.comment, business: input.business })
    : pmReviewLetter({
      address: input.address,
      score: input.score,
      comment: input.comment,
      link: pmReviewLink({ jobId, business: input.business, address: input.address }, env),
      business: input.business,
    });
  const subject = band === "tenant"
    ? tenantThanksSubject(input.address, input.business, replyTo)
    : pmReviewSubject(input.address, replyTo);
  const now = input.now ?? new Date();
  const inserted = await input.query<Row>(
    `INSERT INTO platform.pm_review_emails (job_id, business, status, score, comment, subject, body, reply_to, queued_at)
     VALUES ($1, $2, 'queued', $3, $4, $5, $6, $7, now())
     ON CONFLICT (job_id) DO NOTHING
     RETURNING job_id`,
    [jobId, input.business, input.score, input.comment.trim().slice(0, 500), subject, letter.text, replyTo],
  );
  if (!inserted[0]) return { status: "already" };
  if (!pmReviewInWindow(now)) return { status: "queued" };
  const mail = input.mail ?? sendIntroFromCompany;
  const sent = await claimAndSend(jobId, input.query, mail);
  return { status: sent ? "sent" : "queued" };
}

export async function flushPmReviewEmails(input: {
  dryRun?: boolean;
  query: Query;
  mail?: (message: PmReviewMail) => Promise<{ sent: boolean; messageId: string }>;
}): Promise<{ dryRun: boolean; queued: number; sent: number }> {
  const rows = await input.query<Row>(`SELECT job_id, business, status, score, comment, subject, body, reply_to FROM platform.pm_review_emails WHERE status = 'queued' ORDER BY queued_at`);
  if (input.dryRun) return { dryRun: true, queued: rows.length, sent: 0 };
  const mail = input.mail ?? sendIntroFromCompany;
  let sent = 0;
  for (const row of rows) {
    if (await claimAndSend(row.job_id, input.query, mail)) sent += 1;
  }
  return { dryRun: false, queued: rows.length, sent };
}

const notionVersion = "2025-09-03";

export async function loadPmReviewFacts(business: Business, jobId: string, fetchImpl: FetchLike = fetch): Promise<{
  phones: string[];
  vacant: boolean;
  pmEmail: string;
  tenantName: string;
  tenantEmail: string;
  tenantReply: string;
  scheduleReply: string;
} | null> {
  const secret = process.env.NOTION_TOKEN?.trim() ?? "";
  const id = notionId(jobId);
  if (!secret || !id) return null;
  const headers = { authorization: `Bearer ${secret}`, "content-type": "application/json", "notion-version": notionVersion };
  const page = await fetchImpl(`https://api.notion.com/v1/pages/${id}`, { headers, cache: "no-store", signal: AbortSignal.timeout(20_000) });
  if (!page.ok) return null;
  const job = (await page.json().catch(() => null)) as { properties?: Record<string, unknown> } | null;
  if (!job?.properties) return null;
  const source = business === "emporo" ? "60491037-f9ca-82cd-b1ef-072c1552caee" : "8df4fd74-0cdb-426e-8c42-d45038551b7d";
  const relation = business === "emporo" ? "Jobs (Plumbing)" : "Jobs";
  const listed = await fetchImpl(`https://api.notion.com/v1/data_sources/${source}/query`, {
    method: "POST",
    headers,
    body: JSON.stringify({
      page_size: 10,
      filter: { property: relation, relation: { contains: id } },
    }),
    cache: "no-store",
    signal: AbortSignal.timeout(20_000),
  });
  const people = listed.ok ? ((await listed.json().catch(() => null)) as { results?: { properties?: Record<string, unknown> }[] } | null) : null;
  const peopleRows = people?.results ?? [];
  const phones = peopleRows.map((row) => phoneText(row.properties?.Phone)).filter(Boolean);
  const tenant = peopleRows.find((row) => emailText(row.properties?.Email).includes("@"));
  const pm = rollupEmail(job.properties["PM Email (rollup)"]) || rollupEmail(job.properties["Customer Email"]) || rollupEmail(job.properties["PM Email"]);
  return {
    phones,
    vacant: checked(job.properties["Vacant Collect Keys"]),
    pmEmail: pm,
    tenantName: plain(tenant?.properties?.Name),
    tenantEmail: emailText(tenant?.properties?.Email),
    tenantReply: plain(job.properties["Email Msg ID"]),
    scheduleReply: plain(job.properties["Email Thread ID"]),
  };
}

export async function readSharedReview(jobId: string): Promise<{ business: Business; address: string; score: number; comment: string } | null> {
  const opened = await openPmReviewQuery();
  if ("refused" in opened) return null;
  try {
  const rows = await opened.query<{ business: string; address: string | null; score: number | null; comment: string | null }>(
    `SELECT business, address, score, comment FROM platform.feedback
     WHERE replace(job_id, '-', '') = $1 AND score IS NOT NULL
     ORDER BY received_at DESC LIMIT 1`,
    [notionId(jobId)],
  );
  const row = rows[0];
  if (!row || row.score == null) return null;
  return {
    business: row.business === "emporo" ? "emporo" : "emoro",
    address: row.address ?? "",
    score: Number(row.score),
    comment: row.comment ?? "",
  };
  } catch {
    return null;
  }
}

export async function offerPmReview(input: {
  jobId: string;
  business: Business;
  address: string;
  score: number;
  comment: string;
  env?: object;
  fetchImpl?: FetchLike;
}): Promise<{ status: string }> {
  const env = input.env ?? process.env;
  if ((env as { PLATFORM_NATIVE_PM_REVIEW_EMAIL?: string }).PLATFORM_NATIVE_PM_REVIEW_EMAIL !== "1") return { status: "refused" };
  const facts = await loadPmReviewFacts(input.business, input.jobId, input.fetchImpl ?? fetch);
  if (!facts || !nativePmReviewAllowed(facts.phones, env)) return { status: "refused" };
  const opened = await openPmReviewQuery();
  if ("refused" in opened) return { status: "refused" };
  return placePmReview({
    ...input,
    phones: facts.phones,
    vacant: facts.vacant,
    pmEmail: facts.pmEmail,
    tenantName: facts.tenantName,
    tenantEmail: facts.tenantEmail,
    tenantReply: facts.tenantReply,
    scheduleReply: facts.scheduleReply,
    env,
    query: opened.query,
  });
}
