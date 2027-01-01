import {runtimeSchemaVerified} from "@/lib/platform/parallel/schema-ready";
import {openN2AutomationGuard,reportN2AutomationHolds,n2ObservationTime,type N2HoldObservation,type N2AutomationGuard} from "@/lib/platform/cutover/n2-automation";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import type { Business } from "@/lib/jobs-app/types";
import { sendIntroFromCompany } from "@/lib/gmail";
import { checked, notionId } from "@/lib/platform/fields";
import { sqlStatements, type Query } from "@/lib/jobs/queries";
import { openBillingQuery } from "@/lib/platform/billing/quote-store";
import { productionBranchId, testBranchId } from "@/lib/platform/automations/types";
import {
  completionBrand,
  completionHtml,
  completionInWindow,
  completionSubject,
  completionTestInbox,
  completionPlain,
  signedCompletionHtml,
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
  text?: string;
  html?: string;
  subject?: string;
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

type Row = { job_id: string; business: string; status: string; subject: string | null; html: string | null; message_id: string | null; to_address?: string | null;queued_at?:string|Date|null };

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
  if(await runtimeSchemaVerified(query,"completion"))return;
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
  clearEmailed?: () => Promise<boolean>;
  alreadyEmailed?: () => Promise<"yes" | "no" | "unknown">;
  resend?: boolean;
}): Promise<{ status: "sent" | "queued" | "skipped" | "refused"; to: string }> {
  if (!nativeCompletionAllowed(input.phones, input.env)) return { status: "refused", to: "" };
  const authorityGuard=await openN2AutomationGuard(input.query,input.env);
  if(await authorityGuard?.(input.letter.jobId))return {status:"refused",to:""};
  const to = completionRecipient(input.phones, input.letter.emails, input.env);
  if (!to) return { status: "skipped", to: "" };
  const realJob = !input.phones.some((phone) => isTestJob(phone));
  const now = input.now ?? new Date();
  const brand = completionBrand(input.letter.business);
  const subject = input.letter.subject?.trim() || completionSubject(input.letter.address, input.letter.business, { replyTo: input.letter.replyTo, vacant: input.letter.vacant });
  const html = input.letter.html?.trim() || completionHtml(input.letter);
  if (realJob && input.resend !== true) {
    const state = await (input.alreadyEmailed ?? (() => completionWasEmailed(input.letter.jobId)))();
    if (state !== "no") {
      console.info(`completion email skipped; Completion Emailed ${state === "yes" ? "is already ticked" : "could not be read"} for ${input.letter.jobId}`);
      return { status: "skipped", to: "" };
    }
  }
  const existing = await input.query<Row>(`SELECT job_id, business, status, subject, html, message_id FROM platform.completion_emails WHERE job_id = $1`, [input.letter.jobId]);
  if (input.resend === true && existing[0]) {
    await input.query(
      `UPDATE platform.completion_emails SET status = 'queued', subject = $2, html = $3, to_address = $4 WHERE job_id = $1`,
      [input.letter.jobId, subject, html, to],
    );
  } else if (existing[0]?.status === "sent" || (realJob && existing[0]?.status === "queued")) {
    console.info(`completion email skipped; a native email is already ${existing[0]?.status} for ${input.letter.jobId}`);
    return { status: "skipped", to };
  }
  if (!existing[0]) {
    await input.query(
      `INSERT INTO platform.completion_emails (job_id, business, status, subject, html, message_id, to_address, queued_at) VALUES ($1, $2, 'queued', $3, $4, $5, $6, now()) ON CONFLICT (job_id) DO NOTHING`,
      [input.letter.jobId, input.letter.business, subject, html, input.letter.replyTo, to],
    );
  }
  const mark = input.markEmailed ?? completionTick(input.letter.jobId);
  const clear = input.clearEmailed ?? completionUntick(input.letter.jobId);
  if (realJob) await mark().catch(() => false);
  if (!completionInWindow(now)) return { status: "queued", to };
  return sendQueued({
    jobId: input.letter.jobId,
    business: input.letter.business,
    query: input.query,authorityGuard,
    mail: input.mail ?? sendIntroFromCompany,
    markEmailed: realJob ? (async () => true) : mark,
    clearEmailed: realJob ? clear : undefined,
    fallback: { subject, html, replyTo: input.letter.replyTo, fromName: brand.name, alias: brand.alias },
  });
}

async function sendQueued(input: {
  jobId: string;
  business: Business;
  query: Query;
  mail: (message: CompletionMail) => Promise<{ sent: boolean; messageId: string }>;
  markEmailed: () => Promise<boolean>;
  clearEmailed?: () => Promise<boolean>;
  fallback: { subject: string; html: string; replyTo: string; fromName: string; alias: string };
  authorityGuard?:N2AutomationGuard|null;
}): Promise<{ status: "sent" | "queued" | "skipped"; to: string }> {
  if(await input.authorityGuard?.(input.jobId))return {status:"queued",to:""};
  const claimed = await input.query<Row>(
    `UPDATE platform.completion_emails SET status = 'sending' WHERE job_id = $1 AND status = 'queued' RETURNING job_id, business, status, subject, html, message_id, to_address`,
    [input.jobId],
  );
  const row = claimed[0];
  if (!row) return { status: "skipped", to: completionTestInbox };
  const to = row.to_address || completionTestInbox;
  const reply = row.message_id || input.fallback.replyTo;
  const text = completionPlain(row.html || input.fallback.html);
  const mailed = await input.mail({
    to,
    subject: row.subject || input.fallback.subject,
    text,
    html: signedCompletionHtml(text, input.business),
    fromName: input.fallback.fromName,
    alias: input.fallback.alias,
    inReplyTo: reply || undefined,
    references: reply || undefined,
  });
  if (!mailed.sent) {
    await input.query(`UPDATE platform.completion_emails SET status = 'failed' WHERE job_id = $1 AND status = 'sending'`, [input.jobId]);
    await input.clearEmailed?.().catch(() => false);
    console.info(`completion email was not sent; Completion Emailed was cleared for ${input.jobId}`);
    return { status: "queued", to };
  }
  await input.markEmailed();
  await input.query(`UPDATE platform.completion_emails SET status = 'sent', sent_at = now() WHERE job_id = $1`, [input.jobId]);
  return { status: "sent", to };
}

export async function flushCompletionEmails(input: {
  dryRun?: boolean;
  fixtureHoldCapture?:boolean;
  query: Query;
  mail?: (message: CompletionMail) => Promise<{ sent: boolean; messageId: string }>;
  markEmailed?: (jobId: string) => Promise<boolean>;
} ): Promise<{ dryRun: boolean; queued: number; sent: number; held?:number; jobs: { jobId: string; to: string; subject: string }[] }> {
  const authorityGuard=await openN2AutomationGuard(input.query,process.env,input.fixtureHoldCapture===true,true);
  const rows = await input.query<Row>(`SELECT job_id, business, status, subject, html, message_id, queued_at FROM platform.completion_emails WHERE status = 'queued' ORDER BY queued_at`);
  const jobs = rows.map((row) => ({ jobId: row.job_id, to: completionTestInbox, subject: row.subject ?? "" }));
  let sent = 0,held=0;
  for (const row of rows) {
    const dueAt=n2ObservationTime(row.queued_at);
    const observation:N2HoldObservation={flow:"completion",eventIdentity:JSON.stringify([row.job_id,dueAt]),dueAt,dryRun:input.dryRun===true};
    if(await authorityGuard?.(row.job_id,observation)){held++;continue}
    if(input.dryRun)continue;
    const business: Business = row.business === "emporo" ? "emporo" : "emoro";
    const brand = completionBrand(business);
    const result = await sendQueued({
      jobId: row.job_id,
      business,
      query: input.query,authorityGuard:authorityGuard?jobId=>authorityGuard(jobId,observation):null,
      mail: input.mail ?? sendIntroFromCompany,
      markEmailed: () => (input.markEmailed ? input.markEmailed(row.job_id) : Promise.resolve(true)),
      clearEmailed: completionUntick(row.job_id),
      fallback: { subject: row.subject ?? "", html: row.html ?? "", replyTo: row.message_id ?? "", fromName: brand.name, alias: brand.alias },
    });
    if (result.status === "sent") sent += 1;
  }
  return { dryRun: input.dryRun===true, queued: rows.length, sent, jobs,...reportN2AutomationHolds("completion",held) };
}

export async function openCompletionQuery(): Promise<{ query: Query; branch: string } | { refused: string }> {
  const opened = await openBillingQuery();
  if (!opened || opened.branch === productionBranchId || opened.branch !== testBranchId) {
    return { refused: "Refusing to write this database. Nothing was sent." };
  }
  await ensure(opened.query);
  return opened;
}

function completionBox(jobId: string, ticked: boolean, fetchImpl: FetchLike): () => Promise<boolean> {
  const secret = process.env.NOTION_TOKEN?.trim() ?? "";
  return async () => {
    const { neonOwnsJobId } = await import("@/lib/platform/cutover/owned-check");
    if (await neonOwnsJobId(jobId)) {
      const { enqueueNotionBackup } = await import("@/lib/platform/cutover/outbox");
      const opened = await openBillingQuery().catch(() => null);
      if (!opened) return false;
      await enqueueNotionBackup({
        kind: "job",
        notionId: jobId,
        payload: { properties: { "Completion Emailed": { checkbox: ticked } } },
        query: opened.query,
      });
      return true;
    }
    if (!secret) return false;
    const response = await fetchImpl(`https://api.notion.com/v1/pages/${notionId(jobId)}`, {
      method: "PATCH",
      headers: headers(secret),
      body: JSON.stringify({ properties: { "Completion Emailed": { checkbox: ticked } } }),
      cache: "no-store",
      signal: AbortSignal.timeout(20_000),
    });
    return response.ok;
  };
}

export function completionTick(jobId: string, fetchImpl: FetchLike = fetch): () => Promise<boolean> {
  return completionBox(jobId, true, fetchImpl);
}

export function completionUntick(jobId: string, fetchImpl: FetchLike = fetch): () => Promise<boolean> {
  return completionBox(jobId, false, fetchImpl);
}

/** yes when Make or this app already ticked the job. unknown when Notion could not be read. */
export async function completionWasEmailed(jobId: string, fetchImpl: FetchLike = fetch): Promise<"yes" | "no" | "unknown"> {
  const { neonOwnsJobId } = await import("@/lib/platform/cutover/owned-check");
  if (await neonOwnsJobId(jobId)) {
    const opened = await openBillingQuery().catch(() => null);
    if (!opened) return "unknown";
    const rows = await opened.query<{ status: string | null }>(
      `SELECT status FROM platform.completion_emails WHERE replace(job_id, '-', '') = replace($1, '-', '') LIMIT 1`,
      [jobId],
    ).catch(() => []);
    return rows[0]?.status === "sent" ? "yes" : "no";
  }
  const secret = process.env.NOTION_TOKEN?.trim() ?? "";
  const id = notionId(jobId);
  if (!secret || !id) return "unknown";
  try {
    const response = await fetchImpl(`https://api.notion.com/v1/pages/${id}`, {
      headers: headers(secret),
      cache: "no-store",
      signal: AbortSignal.timeout(20_000),
    });
    if (!response.ok) return "unknown";
    const json = (await response.json()) as { properties?: Record<string, unknown> };
    return checked(json.properties?.["Completion Emailed"]) ? "yes" : "no";
  } catch {
    return "unknown";
  }
}
