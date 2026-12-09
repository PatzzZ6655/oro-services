import { readFileSync } from "node:fs";
import { join } from "node:path";

import type { Business } from "@/lib/jobs-app/types";
import { sendIntroFromCompany } from "@/lib/gmail";
import { notionId } from "@/lib/platform/fields";
import { sqlStatements, type Query } from "@/lib/jobs/queries";
import { openBillingQuery } from "@/lib/platform/billing/quote-store";
import { productionBranchId, testBranchId } from "@/lib/platform/automations/types";
import {
  completionBrand,
  completionHtml,
  completionInWindow,
  completionSubject,
  completionTestInbox,
  completionText,
  nativeCompletionAllowed,
} from "@/lib/platform/completion/plan";
import { realMailTo, realSwitchOn } from "@/lib/platform/real-switch";
import { isTestJob } from "@/lib/platform/test-job";

const notionVersion = "2025-09-03";

type FetchLike = typeof fetch;

export type CompletionLetter = {
  jobId: string;
  business: Business;
  address: string;
  names: string[];
  vacant: boolean;
  replyTo: string;
  emails?: readonly string[];
};

export type CompletionMail = {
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

type Row = { job_id: string; business: string; status: string; subject: string | null; html: string | null; message_id: string | null; to_address?: string | null };

function completionRecipient(phones: readonly string[], emails: readonly string[] | undefined, env: object | undefined): string {
  return realMailTo({
    testJob: phones.some((phone) => isTestJob(phone)),
    real: realSwitchOn(env ?? process.env, "completion"),
    addresses: emails ?? [],
    testInbox: completionTestInbox,
  });
}

function headers(secret: string): Record<string, string> {
  return { authorization: `Bearer ${secret}`, "content-type": "application/json", "notion-version": notionVersion };
}

async function ensure(query: Query): Promise<void> {
  const source = readFileSync(join(process.cwd(), "db/migrations/031_completion_emails.sql"), "utf8");
  for (const statement of sqlStatements(source)) await query(statement);
  await query(`ALTER TABLE platform.completion_emails ADD COLUMN IF NOT EXISTS to_address text NOT NULL DEFAULT ''`);
}

export async function queueCompletionEmail(input: {
  phones: readonly string[];
  env?: object;
  letter: CompletionLetter;
  now?: Date;
  query: Query;
  mail?: (message: CompletionMail) => Promise<{ sent: boolean; messageId: string }>;
  markEmailed?: () => Promise<boolean>;
}): Promise<{ status: "sent" | "queued" | "skipped" | "refused"; to: string }> {
  if (!nativeCompletionAllowed(input.phones, input.env)) return { status: "refused", to: "" };
  const to = completionRecipient(input.phones, input.letter.emails, input.env);
  if (!to) return { status: "skipped", to: "" };
  const now = input.now ?? new Date();
  const brand = completionBrand(input.letter.business);
  const subject = completionSubject(input.letter.address, input.letter.business);
  const html = completionHtml(input.letter);
  const existing = await input.query<Row>(`SELECT job_id, business, status, subject, html, message_id FROM platform.completion_emails WHERE job_id = $1`, [input.letter.jobId]);
  if (existing[0]?.status === "sent") return { status: "skipped", to };
  if (!existing[0]) {
    await input.query(
      `INSERT INTO platform.completion_emails (job_id, business, status, subject, html, message_id, to_address, queued_at) VALUES ($1, $2, 'queued', $3, $4, $5, $6, now()) ON CONFLICT (job_id) DO NOTHING`,
      [input.letter.jobId, input.letter.business, subject, html, input.letter.replyTo, to],
    );
  }
  if (!completionInWindow(now)) return { status: "queued", to };
  return sendQueued({
    jobId: input.letter.jobId,
    query: input.query,
    mail: input.mail ?? sendIntroFromCompany,
    markEmailed: input.markEmailed ?? (async () => true),
    fallback: { subject, html, replyTo: input.letter.replyTo, fromName: brand.name, alias: brand.alias },
  });
}

async function sendQueued(input: {
  jobId: string;
  query: Query;
  mail: (message: CompletionMail) => Promise<{ sent: boolean; messageId: string }>;
  markEmailed: () => Promise<boolean>;
  fallback: { subject: string; html: string; replyTo: string; fromName: string; alias: string };
}): Promise<{ status: "sent" | "queued" | "skipped"; to: string }> {
  const claimed = await input.query<Row>(
    `UPDATE platform.completion_emails SET status = 'sending' WHERE job_id = $1 AND status = 'queued' RETURNING job_id, business, status, subject, html, message_id, to_address`,
    [input.jobId],
  );
  const row = claimed[0];
  if (!row) return { status: "skipped", to: completionTestInbox };
  const to = row.to_address || completionTestInbox;
  const reply = row.message_id || input.fallback.replyTo;
  const mailed = await input.mail({
    to,
    subject: row.subject || input.fallback.subject,
    text: completionText(row.html || input.fallback.html),
    html: row.html || input.fallback.html,
    fromName: input.fallback.fromName,
    alias: input.fallback.alias,
    inReplyTo: reply || undefined,
    references: reply || undefined,
  });
  if (!mailed.sent) {
    await input.query(`UPDATE platform.completion_emails SET status = 'queued' WHERE job_id = $1 AND status = 'sending'`, [input.jobId]);
    return { status: "queued", to };
  }
  await input.markEmailed();
  await input.query(`UPDATE platform.completion_emails SET status = 'sent', sent_at = now() WHERE job_id = $1`, [input.jobId]);
  return { status: "sent", to };
}

export async function flushCompletionEmails(input: {
  dryRun?: boolean;
  query: Query;
  mail?: (message: CompletionMail) => Promise<{ sent: boolean; messageId: string }>;
  markEmailed?: (jobId: string) => Promise<boolean>;
} ): Promise<{ dryRun: boolean; queued: number; sent: number; jobs: { jobId: string; to: string; subject: string }[] }> {
  const rows = await input.query<Row>(`SELECT job_id, business, status, subject, html, message_id FROM platform.completion_emails WHERE status = 'queued' ORDER BY queued_at`);
  const jobs = rows.map((row) => ({ jobId: row.job_id, to: completionTestInbox, subject: row.subject ?? "" }));
  if (input.dryRun) return { dryRun: true, queued: rows.length, sent: 0, jobs };
  let sent = 0;
  for (const row of rows) {
    const business: Business = row.business === "emporo" ? "emporo" : "emoro";
    const brand = completionBrand(business);
    const result = await sendQueued({
      jobId: row.job_id,
      query: input.query,
      mail: input.mail ?? sendIntroFromCompany,
      markEmailed: () => (input.markEmailed ? input.markEmailed(row.job_id) : Promise.resolve(true)),
      fallback: { subject: row.subject ?? "", html: row.html ?? "", replyTo: row.message_id ?? "", fromName: brand.name, alias: brand.alias },
    });
    if (result.status === "sent") sent += 1;
  }
  return { dryRun: false, queued: rows.length, sent, jobs };
}

export async function openCompletionQuery(): Promise<{ query: Query; branch: string } | { refused: string }> {
  const opened = await openBillingQuery();
  if (!opened || opened.branch === productionBranchId || opened.branch !== testBranchId) {
    return { refused: "Refusing to write this database. Nothing was sent." };
  }
  await ensure(opened.query);
  return opened;
}

export function completionTick(jobId: string, fetchImpl: FetchLike = fetch): () => Promise<boolean> {
  const secret = process.env.NOTION_TOKEN?.trim() ?? "";
  return async () => {
    if (!secret) return false;
    const response = await fetchImpl(`https://api.notion.com/v1/pages/${notionId(jobId)}`, {
      method: "PATCH",
      headers: { authorization: `Bearer ${secret}`, "content-type": "application/json", "notion-version": notionVersion },
      body: JSON.stringify({ properties: { "Completion Emailed": { checkbox: true } } }),
      cache: "no-store",
      signal: AbortSignal.timeout(20_000),
    });
    return response.ok;
  };
}
