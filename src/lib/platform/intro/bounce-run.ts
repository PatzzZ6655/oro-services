import { postTelegram, withJobsThread } from "@/lib/job-status/chase";
import { loadJob } from "@/lib/jobs-app/job-record";
import type { Query } from "@/lib/jobs/queries";
import { openBillingQuery } from "@/lib/platform/billing/quote-store";
import { productionBranchId, testBranchId } from "@/lib/platform/automations/types";
import { muteEmailKey, muteJobKey } from "@/lib/platform/contacts/mute";
import { bounceAlertText, bounceSmsKeyboard, parsePermanentBounce } from "@/lib/platform/intro/bounce";
import { fetchRecentBounceMail } from "@/lib/platform/intro/bounce-imap";
import { loadIntroBounce, markBounceAlerted, recordIntroBounce, type IntroBounce } from "@/lib/platform/intro/bounce-store";
import { ensureIntroSchema } from "@/lib/platform/intro/store";
import { isBusiness, type Business } from "@/lib/jobs-app/types";

export type BouncePoll = {
  dryRun: boolean;
  scanned: number;
  matched: number;
  alerted: number;
  jobs: { jobId: string; recipient: string; statusCode: string }[];
};

type SentIntro = { job_id: string; business: string; to_address: string | null; message_id: string | null };

async function openPollQuery(): Promise<Query | null> {
  const opened = await openBillingQuery().catch(() => null);
  if (!opened) return null;
  if (opened.branch === productionBranchId || opened.branch.includes(productionBranchId)) return null;
  if (opened.branch !== testBranchId) return null;
  return opened.query;
}

async function sentIntros(query: Query): Promise<SentIntro[]> {
  await ensureIntroSchema(query);
  return query<SentIntro>(
    `SELECT job_id, business, to_address, message_id FROM platform.intro_emails WHERE status = 'sent' ORDER BY sent_at DESC NULLS LAST LIMIT 200`,
  ).catch(() => []);
}

function matchIntro(sent: readonly SentIntro[], recipient: string, messageId: string): SentIntro | null {
  const id = messageId.replace(/[<>]/g, "").trim().toLowerCase();
  if (id) {
    const byId = sent.find((row) => (row.message_id ?? "").replace(/[<>]/g, "").trim().toLowerCase() === id);
    if (byId) return byId;
  }
  const email = muteEmailKey(recipient);
  return sent.find((row) => (row.to_address ?? "").split(",").some((part) => muteEmailKey(part) === email)) ?? null;
}

async function alertBounce(bounce: IntroBounce, address: string): Promise<boolean> {
  const token = process.env.TELEGRAM_BOT_TOKEN?.trim() ?? "";
  const chatId = process.env.TELEGRAM_ALERT_CHAT_ID?.trim() ?? "";
  if (!token || !chatId) return false;
  const body = withJobsThread("sendMessage", {
    chat_id: chatId,
    text: bounceAlertText({ address, recipient: bounce.recipient, statusCode: bounce.statusCode }),
    parse_mode: "HTML",
    disable_web_page_preview: true,
    reply_markup: bounceSmsKeyboard({ jobId: bounce.jobId, business: bounce.business }),
  });
  return postTelegram(token, "sendMessage", body, fetch);
}

export async function applyBounceMail(input: {
  raw: string;
  query: Query;
  dryRun?: boolean;
}): Promise<IntroBounce | null> {
  const parsed = parsePermanentBounce(input.raw);
  if (!parsed) return null;
  const sent = await sentIntros(input.query);
  const hit = matchIntro(sent, parsed.recipient, parsed.messageId);
  if (!hit || !isBusiness(hit.business)) return null;
  if (input.dryRun) {
    return {
      jobId: muteJobKey(hit.job_id),
      business: hit.business,
      recipient: parsed.recipient,
      statusCode: parsed.statusCode,
      detail: parsed.detail,
      bouncedAt: "",
      alertedAt: "",
    };
  }
  return recordIntroBounce({
    jobId: hit.job_id,
    business: hit.business,
    recipient: parsed.recipient,
    statusCode: parsed.statusCode,
    detail: parsed.detail,
    query: input.query,
  });
}

export async function pollIntroBounces(input: {
  dryRun?: boolean;
  query?: Query;
  mail?: string[];
} = {}): Promise<{ ok: true; poll: BouncePoll } | { ok: false; message: string }> {
  const query = input.query ?? await openPollQuery();
  if (!query) return { ok: false, message: "Refusing to write this database. Nothing was marked." };
  const mail = input.mail ?? await fetchRecentBounceMail();
  const poll: BouncePoll = { dryRun: input.dryRun === true, scanned: mail.length, matched: 0, alerted: 0, jobs: [] };
  for (const raw of mail) {
    const bounce = await applyBounceMail({ raw, query, dryRun: input.dryRun });
    if (!bounce) continue;
    poll.matched += 1;
    poll.jobs.push({ jobId: bounce.jobId, recipient: bounce.recipient, statusCode: bounce.statusCode });
    if (input.dryRun) continue;
    const stored = await loadIntroBounce(bounce.jobId, query);
    if (!stored || stored.alertedAt) continue;
    const business = isBusiness(stored.business) ? stored.business : "emoro";
    const loaded = await loadJob(business, stored.jobId).catch(() => null);
    const address = loaded && loaded.ok ? loaded.job.address : "";
    const sent = await alertBounce(stored, address).catch(() => false);
    if (sent) {
      await markBounceAlerted(stored.jobId, query);
      poll.alerted += 1;
    }
  }
  return { ok: true, poll };
}
