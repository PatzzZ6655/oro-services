import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import type { Business } from "@/lib/jobs-app/types";
import { signedCallback, readSignedCallback, postTelegram } from "@/lib/job-status/chase";
import { sqlStatements, type Query } from "@/lib/jobs/queries";
import { sendIntroFromCompany } from "@/lib/gmail";
import { checked, notionId, phoneText, plain, rollupEmail } from "@/lib/platform/fields";
import { openBillingQuery } from "@/lib/platform/billing/quote-store";
import { productionBranchId, testBranchId } from "@/lib/platform/automations/types";
import { completionBrand } from "@/lib/platform/completion/plan";
import {
  nativePmReviewAllowed,
  pmReviewAlertText,
  pmReviewBand,
  pmReviewInWindow,
  pmReviewLetter,
  pmReviewLink,
  pmReviewSubject,
  pmReviewTestInbox,
  scheduleMessageId,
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
  callback_id: string | null;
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

function newCallbackId(): string {
  return randomBytes(8).toString("hex");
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
    `UPDATE platform.pm_review_emails SET status = 'sending' WHERE job_id = $1 AND status = 'queued' RETURNING job_id, business, status, score, comment, subject, body, reply_to, callback_id`,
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
  scheduleReply: string;
  env?: object;
  now?: Date;
  query: Query;
  mail?: (message: PmReviewMail) => Promise<{ sent: boolean; messageId: string }>;
  alert?: (text: string, callbackData: string) => Promise<boolean>;
}): Promise<{ status: "refused" | "skipped" | "already" | "asked" | "queued" | "sent" | "held" }> {
  const env = input.env ?? process.env;
  if (!nativePmReviewAllowed(input.phones, env)) return { status: "refused" };
  const band = pmReviewBand(input.score);
  if (band === "none" || input.vacant || !input.pmEmail.includes("@")) return { status: "skipped" };
  await ensurePmReviewTable(input.query);
  const jobId = input.jobId.trim();
  const existing = await input.query<Row>(`SELECT job_id, status FROM platform.pm_review_emails WHERE job_id = $1`, [jobId]);
  if (existing[0]) return { status: "already" };
  const replyTo = scheduleMessageId(input.scheduleReply);
  const link = pmReviewLink({ jobId, business: input.business, address: input.address }, env);
  const letter = pmReviewLetter({ address: input.address, score: input.score, comment: input.comment, link, business: input.business });
  const subject = pmReviewSubject(input.address, replyTo);
  const callbackId = newCallbackId();
  const now = input.now ?? new Date();
  const ask = band === "ask";
  const queued = !ask && !pmReviewInWindow(now);
  const status = ask ? "asked" : "queued";
  const inserted = await input.query<Row>(
    `INSERT INTO platform.pm_review_emails (job_id, business, status, score, comment, subject, body, reply_to, callback_id, queued_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, now())
     ON CONFLICT (job_id) DO NOTHING
     RETURNING job_id`,
    [jobId, input.business, status, input.score, input.comment.trim().slice(0, 500), subject, letter.text, replyTo, ask ? callbackId : ""],
  );
  if (!inserted[0]) return { status: "already" };
  if (ask) {
    const secret = ((env as { TELEGRAM_WEBHOOK_SECRET?: string }).TELEGRAM_WEBHOOK_SECRET ?? "").trim();
    const told = secret.length >= 16 && input.alert
      ? await input.alert(pmReviewAlertText({ address: input.address, score: input.score, comment: input.comment }), signedCallback("ps", callbackId, secret))
      : false;
    if (!told) {
      await input.query(`UPDATE platform.pm_review_emails SET status = 'held' WHERE job_id = $1 AND status = 'asked'`, [jobId]);
      return { status: "held" };
    }
    return { status: "asked" };
  }
  if (queued) return { status: "queued" };
  const mail = input.mail ?? sendIntroFromCompany;
  const sent = await claimAndSend(jobId, input.query, mail);
  return { status: sent ? "sent" : "queued" };
}

export async function flushPmReviewEmails(input: {
  dryRun?: boolean;
  query: Query;
  mail?: (message: PmReviewMail) => Promise<{ sent: boolean; messageId: string }>;
}): Promise<{ dryRun: boolean; queued: number; sent: number }> {
  const rows = await input.query<Row>(`SELECT job_id, business, status, score, comment, subject, body, reply_to, callback_id FROM platform.pm_review_emails WHERE status = 'queued' ORDER BY queued_at`);
  if (input.dryRun) return { dryRun: true, queued: rows.length, sent: 0 };
  const mail = input.mail ?? sendIntroFromCompany;
  let sent = 0;
  for (const row of rows) {
    if (await claimAndSend(row.job_id, input.query, mail)) sent += 1;
  }
  return { dryRun: false, queued: rows.length, sent };
}

export async function sendAskedPmReview(input: {
  callbackId: string;
  query: Query;
  mail?: (message: PmReviewMail) => Promise<{ sent: boolean; messageId: string }>;
}): Promise<"missing" | "already" | "sent" | "queued"> {
  const found = await input.query<Row>(
    `SELECT job_id, business, status, score, comment, subject, body, reply_to, callback_id FROM platform.pm_review_emails WHERE callback_id = $1`,
    [input.callbackId],
  );
  const row = found[0];
  if (!row) return "missing";
  if (row.status === "sent") return "already";
  if (row.status !== "asked") return "already";
  await input.query(`UPDATE platform.pm_review_emails SET status = 'queued' WHERE job_id = $1 AND status = 'asked'`, [row.job_id]);
  const sent = await claimAndSend(row.job_id, input.query, input.mail ?? sendIntroFromCompany);
  return sent ? "sent" : "queued";
}

export function defaultPmAlert(env: object = process.env): (text: string, callbackData: string) => Promise<boolean> {
  const record = env as { TELEGRAM_BOT_TOKEN?: string; TELEGRAM_ALERT_CHAT_ID?: string };
  const token = record.TELEGRAM_BOT_TOKEN?.trim() ?? "";
  const chatId = record.TELEGRAM_ALERT_CHAT_ID?.trim() ?? "";
  return async (text, callbackData) => {
    if (!token || !chatId) return false;
    return postTelegram(token, "sendMessage", {
      chat_id: chatId,
      text,
      parse_mode: "HTML",
      disable_notification: true,
      disable_web_page_preview: true,
      reply_markup: { inline_keyboard: [[{ text: "Send to PM", callback_data: callbackData }]] },
    }, fetch);
  };
}

type CallbackQuery = { id?: unknown; data?: unknown; message?: { message_id?: unknown; text?: unknown; chat?: { id?: unknown } } };

export async function applyPmReviewCallback(input: {
  update: unknown;
  secret: string;
  expectedChatId: string;
  query: Query;
  mail?: (message: PmReviewMail) => Promise<{ sent: boolean; messageId: string }>;
  send: (method: string, body: Record<string, unknown>) => Promise<boolean>;
}): Promise<"ignored" | "chat" | "unknown" | "sent" | "already"> {
  if (!input.update || typeof input.update !== "object") return "ignored";
  const query = (input.update as { callback_query?: CallbackQuery }).callback_query;
  if (!query || typeof query.data !== "string" || typeof query.id !== "string") return "ignored";
  const parsed = readSignedCallback(query.data, input.secret, ["ps"]);
  if (!parsed) return "ignored";
  const chat = query.message?.chat?.id;
  const chatId = typeof chat === "number" || typeof chat === "string" ? String(chat) : "";
  if (!input.expectedChatId || chatId !== input.expectedChatId) {
    await input.send("answerCallbackQuery", { callback_query_id: query.id, text: "未授权" });
    return "chat";
  }
  const result = await sendAskedPmReview({ callbackId: parsed.id, query: input.query, mail: input.mail });
  const note = result === "sent" ? "Sent" : result === "already" ? "Already sent" : "Not sent";
  await input.send("answerCallbackQuery", { callback_query_id: query.id, text: note });
  const messageId = typeof query.message?.message_id === "number" ? query.message.message_id : null;
  if (messageId !== null && (result === "sent" || result === "already")) {
    const text = typeof query.message?.text === "string" ? query.message.text : "";
    const next = text.includes("✅ 已处理") ? text : `${text.trim()}\n✅ 已处理`;
    await input.send("editMessageText", {
      chat_id: input.expectedChatId,
      message_id: messageId,
      text: next,
      disable_web_page_preview: true,
      reply_markup: { inline_keyboard: [] },
    });
  }
  if (result === "missing") return "unknown";
  if (result === "sent") return "sent";
  return "already";
}

const notionVersion = "2025-09-03";

export async function loadPmReviewFacts(business: Business, jobId: string, fetchImpl: FetchLike = fetch): Promise<{
  phones: string[];
  vacant: boolean;
  pmEmail: string;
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
  const phones = (people?.results ?? []).map((row) => phoneText(row.properties?.Phone)).filter(Boolean);
  const pm = rollupEmail(job.properties["PM Email (rollup)"]) || rollupEmail(job.properties["Customer Email"]) || rollupEmail(job.properties["PM Email"]);
  return {
    phones,
    vacant: checked(job.properties["Vacant Collect Keys"]),
    pmEmail: pm,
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
    scheduleReply: facts.scheduleReply,
    env,
    query: opened.query,
    alert: defaultPmAlert(env),
  });
}
