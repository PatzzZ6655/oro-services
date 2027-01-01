import {runtimeSchemaVerified} from "@/lib/platform/parallel/schema-ready";
import {openN2AutomationGuard,reportN2AutomationHolds,n2ObservationTime,type N2HoldObservation,type N2AutomationGuard} from "@/lib/platform/cutover/n2-automation";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { automaticEmailContact } from "@/lib/jobs-app/temporary-contact";
import type { Business } from "@/lib/jobs-app/types";
import { withoutScreenshotNote } from "@/lib/jobs-app/tenant-text";
import { sqlStatements, type Query } from "@/lib/jobs/queries";
import { emailBodyHtml } from "@/lib/email-signature";
import { sendIntroFromCompany } from "@/lib/gmail";
import { postTelegram } from "@/lib/job-status/chase";
import { checked, emailText, notionId, phoneText, plain, rollupEmail } from "@/lib/platform/fields";
import { openBillingQuery } from "@/lib/platform/billing/quote-store";
import { productionBranchId, testBranchId } from "@/lib/platform/automations/types";
import { realSwitchOn } from "@/lib/platform/real-switch";
import { isTestJob } from "@/lib/platform/test-job";
import { completionBrand } from "@/lib/platform/completion/plan";
import {
  lowScoreAlert,
  lowScoreButton,
  lowScoreReminderDue,
  nativePmReviewAllowed,
  nativePmReviewEnabled,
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
  kind?: string | null;
  phone?: string | null;
  to_address?: string | null;
  queued_at?: string | Date | null;
  reminded_at?: string | Date | null;
  handled_at?: string | Date | null;
};

export type LowAlert = { text: string; sound: true; preview: false; button: string };

function ensureSql(): string[] {
  return sqlStatements(readFileSync(join(process.cwd(), "db/migrations/033_pm_review_emails.sql"), "utf8"));
}

export async function ensurePmReviewTable(query: Query): Promise<void> {
  if(await runtimeSchemaVerified(query,"pmReview"))return;
  for (const statement of ensureSql()) await query(statement);
  await query(`ALTER TABLE platform.pm_review_emails ADD COLUMN IF NOT EXISTS to_address text NOT NULL DEFAULT ''`);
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
    to: input.row.to_address || pmReviewTestInbox,
    subject: input.row.subject ?? "",
    text: input.row.body ?? "",
    html: emailBodyHtml(input.row.body ?? "", business),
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

async function claimAndSend(jobId: string, query: Query, mail: (message: PmReviewMail) => Promise<{ sent: boolean; messageId: string }>,authorityGuard?:N2AutomationGuard|null): Promise<boolean> {
  if(await authorityGuard?.(jobId))return false;
  const claimed = await query<Row>(
    `UPDATE platform.pm_review_emails SET status = 'sending' WHERE job_id = $1 AND status = 'queued' RETURNING job_id, business, status, score, comment, subject, body, reply_to, kind, phone, to_address`,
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
  work?: string;
  env?: object;
  now?: Date;
  query: Query;
  mail?: (message: PmReviewMail) => Promise<{ sent: boolean; messageId: string }>;
  alert?: (message: LowAlert) => Promise<boolean>;
}): Promise<{ status: "refused" | "skipped" | "already" | "queued" | "sent" | "alerted" }> {
  const env = input.env ?? process.env;
  const band = pmReviewBand(input.score);
  const emails = nativePmReviewAllowed(input.phones, env);
  const lowScore = band === "none" && nativePmReviewEnabled(env);
  if (!emails && !lowScore) return { status: "refused" };
  if (band === "tenant" && !input.tenantEmail.includes("@")) return { status: "skipped" };
  if (band === "pm" && (input.vacant || !input.pmEmail.includes("@"))) return { status: "skipped" };
  const jobId = input.jobId.trim();
  const authorityGuard=await openN2AutomationGuard(input.query,input.env);
  if(await authorityGuard?.(jobId))return {status:"refused"};
  await ensurePmReviewTable(input.query);
  const existing = await input.query<Row>(`SELECT job_id, status FROM platform.pm_review_emails WHERE job_id = $1`, [jobId]);
  if (existing[0]) return { status: "already" };
  const now = input.now ?? new Date();
  if (band === "none") {
    const phone = input.phones.find((item) => item.trim()) ?? "";
    const text = lowScoreAlert({ address: input.address, score: input.score, comment: input.comment, phone });
    const inserted = await input.query<Row>(
      `INSERT INTO platform.pm_review_emails (job_id, business, status, score, comment, subject, body, reply_to, kind, phone, queued_at)
       VALUES ($1, $2, 'pending', $3, $4, '', $5, '', 'low', $6, now())
       ON CONFLICT (job_id) DO NOTHING
       RETURNING job_id`,
      [jobId, input.business, input.score, input.comment.trim().slice(0, 500), text, phone],
    );
    if (!inserted[0]) return { status: "already" };
    const told = input.alert ? await input.alert({ text, sound: true, preview: false, button: lowScoreButton(jobId) }) : false;
    if (!told) return { status: "queued" };
    await input.query(`UPDATE platform.pm_review_emails SET status = 'alerted' WHERE job_id = $1 AND status = 'pending'`, [jobId]);
    return { status: "alerted" };
  }
  const replyTo = scheduleMessageId(band === "tenant" ? input.tenantReply : input.scheduleReply);
  const letter = band === "tenant"
    ? tenantThanksLetter({ name: input.tenantName, address: input.address, comment: input.comment, business: input.business })
    : pmReviewLetter({
      address: input.address,
      score: input.score,
      comment: input.comment,
      link: pmReviewLink({ jobId, business: input.business, address: input.address }, env),
      business: input.business,
      work: input.work,
    });
  const subject = band === "tenant"
    ? tenantThanksSubject(input.address, input.business, replyTo)
    : pmReviewSubject(input.address, replyTo);
  const real = realSwitchOn(env, "pmReview") && !input.phones.some((phone) => isTestJob(phone));
  const toAddress = real ? (band === "pm" ? input.pmEmail.trim() : input.tenantEmail.trim()) : pmReviewTestInbox;
  const inserted = await input.query<Row>(
    `INSERT INTO platform.pm_review_emails (job_id, business, status, score, comment, subject, body, reply_to, kind, phone, to_address, queued_at)
     VALUES ($1, $2, 'queued', $3, $4, $5, $6, $7, $8, '', $9, now())
     ON CONFLICT (job_id) DO NOTHING
     RETURNING job_id`,
    [jobId, input.business, input.score, input.comment.trim().slice(0, 500), subject, letter.text, replyTo, band, toAddress],
  );
  if (!inserted[0]) return { status: "already" };
  if (!pmReviewInWindow(now)) return { status: "queued" };
  const mail = input.mail ?? sendIntroFromCompany;
  const sent = await claimAndSend(jobId, input.query, mail,authorityGuard);
  return { status: sent ? "sent" : "queued" };
}

async function pushLowScore(input: {
  row: Row;
  reminder: boolean;
  query: Query;
  alert?: (message: LowAlert) => Promise<boolean>;
}): Promise<boolean> {
  const stored = input.row.body ?? "";
  const text = stored || lowScoreAlert({ address: "", score: Number(input.row.score), comment: input.row.comment ?? "", phone: input.row.phone ?? "" });
  const message = input.reminder ? text.replace("😟 <b>Low score</b>", "🔔 <b>Low score still open</b>") : text;
  const button = lowScoreButton(input.row.job_id);
  const told = input.alert ? await input.alert({ text: message, sound: true, preview: false, button }) : false;
  if (!told) return false;
  if (input.reminder) {
    await input.query(`UPDATE platform.pm_review_emails SET reminded_at = now() WHERE job_id = $1 AND reminded_at IS NULL`, [input.row.job_id]);
  } else {
    await input.query(`UPDATE platform.pm_review_emails SET status = 'alerted' WHERE job_id = $1 AND status = 'pending'`, [input.row.job_id]);
  }
  return true;
}

export async function flushPmReviewEmails(input: {
  dryRun?: boolean;
  fixtureHoldCapture?:boolean;
  now?: Date;
  query: Query;
  mail?: (message: PmReviewMail) => Promise<{ sent: boolean; messageId: string }>;
  alert?: (message: LowAlert) => Promise<boolean>;
}): Promise<{ dryRun: boolean; queued: number; sent: number; reminded: number; held?:number }> {
  const authorityGuard=await openN2AutomationGuard(input.query,process.env,input.fixtureHoldCapture===true,true);
  const now = input.now ?? new Date();
  const rows = await input.query<Row>(`SELECT job_id, business, status, score, comment, subject, body, reply_to, kind, phone, queued_at, reminded_at, handled_at FROM platform.pm_review_emails WHERE status = 'queued' ORDER BY queued_at`);
  const lows = await input.query<Row>(`SELECT job_id, business, status, score, comment, subject, body, reply_to, kind, phone, queued_at, reminded_at, handled_at FROM platform.pm_review_emails WHERE kind = 'low' AND status IN ('pending', 'alerted') AND handled_at IS NULL`);
  const due = lows.filter((row) => {
    if (row.status === "pending") return true;
    if (row.reminded_at) return false;
    const queued = row.queued_at instanceof Date ? row.queued_at : new Date(String(row.queued_at ?? ""));
    return Number.isFinite(queued.getTime()) && lowScoreReminderDue(queued, now);
  });
  let held=0;
  const mail = input.mail ?? sendIntroFromCompany;
  let sent = 0;
  for (const row of rows) {
    const dueAt=n2ObservationTime(row.queued_at);
    const observation:N2HoldObservation={flow:"pm-review",eventIdentity:JSON.stringify([row.job_id,dueAt]),dueAt,dryRun:input.dryRun===true};
    if(await authorityGuard?.(row.job_id,observation)){held++;continue}
    if(!input.dryRun&&await claimAndSend(row.job_id, input.query, mail,authorityGuard?jobId=>authorityGuard(jobId,observation):null)) sent += 1;
  }
  let reminded = 0;
  for (const row of due) {
    const dueAt=n2ObservationTime(row.queued_at);
    const observation:N2HoldObservation={flow:"low-score",eventIdentity:JSON.stringify([row.job_id,dueAt,row.status]),dueAt:row.status==="pending"?dueAt:null,dryRun:input.dryRun===true};
    if(await authorityGuard?.(row.job_id,observation)){held++;continue}
    if(input.dryRun||await pushLowScore({ row, reminder: row.status === "alerted", query: input.query, alert: input.alert })) reminded += 1;
  }
  return { dryRun: input.dryRun===true, queued: rows.length, sent, reminded,...reportN2AutomationHolds("pm-review",held) };
}

export async function lowScoreHandledAllowed(data:string):Promise<boolean>{
 const match=/^hd\.low\.([0-9a-f]{32})$/.exec(data.trim());
 if(!match)return true;
 const opened=await openPmReviewQuery();if("refused" in opened)return false;
 const guard=await openN2AutomationGuard(opened.query);
 return !(await guard?.(match[1]));
}

export async function markLowScoreHandled(data: string): Promise<void> {
  const match = /^hd\.low\.([0-9a-f]{32})$/.exec(data.trim());
  if (!match) return;
  const opened = await openPmReviewQuery();
  if ("refused" in opened) return;
  const guard=await openN2AutomationGuard(opened.query);
  if(await guard?.(match[1]))return;
  await opened.query(
    `UPDATE platform.pm_review_emails SET status = 'handled', handled_at = now() WHERE replace(job_id, '-', '') = $1 AND kind = 'low' AND handled_at IS NULL`,
    [match[1]],
  );
}

export async function listLowScores(query: Query): Promise<Row[]> {
  await ensurePmReviewTable(query);
  return query<Row>(`SELECT job_id, business, status, score, comment, subject, body, reply_to, kind, phone, queued_at, reminded_at, handled_at FROM platform.pm_review_emails WHERE kind = 'low' ORDER BY queued_at DESC`);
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
  work: string;
} | null> {
  const { neonOwnsJobId } = await import("@/lib/platform/cutover/owned-check");
  if (await neonOwnsJobId(jobId)) {
    const { loadNeonJob } = await import("@/lib/platform/cutover/neon-jobs");
    const job = await loadNeonJob(business, jobId);
    if (!job) return null;
    return {
      phones: job.contacts.map((contact) => contact.phone).filter(Boolean),
      vacant: job.vacant,
      pmEmail: job.pmEmail,
      tenantName: automaticEmailContact(job.contacts, "tenant")?.name ?? automaticEmailContact(job.contacts, "owner")?.name ?? "",
      tenantEmail: automaticEmailContact(job.contacts, "tenant")?.email ?? automaticEmailContact(job.contacts, "owner")?.email ?? "",
      tenantReply: job.emailMsgId ?? "",
      scheduleReply: "",
      work: withoutScreenshotNote(job.description),
    };
  }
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
  const { loadContactMutes } = await import("@/lib/platform/contacts/mute-store");
  const { emailIsMuted, skipMutedEmails } = await import("@/lib/platform/contacts/mute");
  const mutes = await loadContactMutes(id).catch(() => []);
  const tenantEmails = skipMutedEmails(peopleRows.map((row) => emailText(row.properties?.Email)), mutes);
  const tenant = peopleRows.find((row) => {
    const email = emailText(row.properties?.Email);
    return email.includes("@") && !emailIsMuted(email, mutes);
  });
  const pm = rollupEmail(job.properties["PM Email (rollup)"]) || rollupEmail(job.properties["Customer Email"]) || rollupEmail(job.properties["PM Email"]);
  return {
    phones,
    vacant: checked(job.properties["Vacant Collect Keys"]),
    pmEmail: pm,
    tenantName: plain(tenant?.properties?.Name),
    tenantEmail: tenantEmails[0] ?? "",
    tenantReply: plain(job.properties["Email Msg ID"]),
    scheduleReply: plain(job.properties["Email Thread ID"]),
    work: withoutScreenshotNote(plain(job.properties["Job Description"]) || plain(job.properties.Job)),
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
  if (!facts) return { status: "refused" };
  if (pmReviewBand(input.score) !== "none" && !nativePmReviewAllowed(facts.phones, env)) return { status: "refused" };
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
    work: facts.work,
    env,
    query: opened.query,
    alert: defaultLowAlert(env),
  });
}

export function defaultLowAlert(env: object = process.env): (message: LowAlert) => Promise<boolean> {
  const record = env as { TELEGRAM_BOT_TOKEN?: string; TELEGRAM_ALERT_CHAT_ID?: string };
  const token = record.TELEGRAM_BOT_TOKEN?.trim() ?? "";
  const chatId = record.TELEGRAM_ALERT_CHAT_ID?.trim() ?? "";
  return async (message) => {
    if (!token || !chatId) return false;
    return postTelegram(token, "sendMessage", {
      chat_id: chatId,
      text: message.text,
      parse_mode: "HTML",
      disable_notification: false,
      disable_web_page_preview: true,
      reply_markup: { inline_keyboard: [[{ text: "✅ 已处理", callback_data: message.button }]] },
    }, fetch);
  };
}
