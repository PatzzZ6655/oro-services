import { calendarOAuthClient } from "@/lib/platform/calendar/write";
import type { Query } from "@/lib/jobs/queries";

const tokenUrl = "https://oauth2.googleapis.com/token";
const gmailIdPattern = /^[0-9a-f]{15,20}$/i;

export type GmailIds = { id: string; threadId: string };

type GmailEnv = {
  GOOGLE_GMAIL_CLIENT_ID?: string;
  GOOGLE_GMAIL_CLIENT_SECRET?: string;
  GOOGLE_GMAIL_REFRESH_TOKEN?: string;
  GOOGLE_CALENDAR_CLIENT_ID?: string;
  GOOGLE_CALENDAR_CLIENT_SECRET?: string;
  GOOGLE_CLIENT_ID?: string;
  GOOGLE_CLIENT_SECRET?: string;
};

/** Gmail's users.messages id. An RFC Message-ID does not match. */
export function gmailApiId(value: string): string {
  const trimmed = value.trim();
  return gmailIdPattern.test(trimmed) ? trimmed.toLowerCase() : "";
}

/**
 * A header for In-Reply-To / References.
 * A Gmail API id is dropped. An RFC Message-ID is wrapped in angle brackets.
 * Any other token is left as stored so older drafts keep their value.
 */
export function smtpReplyHeader(value: string): string {
  const trimmed = value.trim();
  if (!trimmed || gmailApiId(trimmed)) return "";
  if (!trimmed.includes("@")) return trimmed;
  const bare = trimmed.replace(/^<|>$/g, "");
  if (!bare.includes("@") || /\s/.test(bare) || bare.includes("<") || bare.includes(">")) return "";
  return `<${bare}>`;
}

/** Prefer an RFC Message-ID. Fall back to a non-Gmail token. */
export function smtpThreadId(...values: (string | null | undefined)[]): string {
  const headers = values.map((value) => smtpReplyHeader(value ?? "")).filter(Boolean);
  return headers.find((header) => header.includes("@")) || headers[0] || "";
}

export async function ensureGmailIdColumns(query: Query): Promise<void> {
  await query(`ALTER TABLE platform.jobs ADD COLUMN IF NOT EXISTS email_msg_id text`);
  await query(`ALTER TABLE platform.jobs ADD COLUMN IF NOT EXISTS rfc_message_id text`);
  await query(`ALTER TABLE platform.intro_emails ADD COLUMN IF NOT EXISTS gmail_message_id text NOT NULL DEFAULT ''`);
  await query(`ALTER TABLE platform.intro_emails ADD COLUMN IF NOT EXISTS gmail_thread_id text NOT NULL DEFAULT ''`);
}

/** The header our own SMTP replies should use for this job. */
export async function storedSmtpThread(query: Query, jobId: string, ...extra: (string | null | undefined)[]): Promise<string> {
  await ensureGmailIdColumns(query).catch(() => undefined);
  const rows = await query<{ rfc_message_id: string | null; email_thread_id: string | null; email_msg_id: string | null }>(
    `SELECT rfc_message_id, email_thread_id, email_msg_id FROM platform.jobs WHERE notion_id = $1 LIMIT 1`,
    [jobId],
  ).catch(() => []);
  const row = rows[0];
  return smtpThreadId(...extra, row?.rfc_message_id, row?.email_msg_id, row?.email_thread_id);
}

function gmailCredentials(env: GmailEnv): { clientId: string; clientSecret: string; refreshToken: string } | null {
  const refreshToken = env.GOOGLE_GMAIL_REFRESH_TOKEN?.trim() ?? "";
  if (!refreshToken) return null;
  const dedicated = {
    clientId: env.GOOGLE_GMAIL_CLIENT_ID?.trim() || "",
    clientSecret: env.GOOGLE_GMAIL_CLIENT_SECRET?.trim() || "",
  };
  const client = dedicated.clientId && dedicated.clientSecret ? dedicated : calendarOAuthClient(env);
  if (!client.clientId || !client.clientSecret) return null;
  return { clientId: client.clientId, clientSecret: client.clientSecret, refreshToken };
}

async function gmailAccessToken(env: GmailEnv | NodeJS.ProcessEnv, fetchImpl: typeof fetch): Promise<string> {
  const creds = gmailCredentials(env as GmailEnv);
  if (!creds) return "";
  const response = await fetchImpl(tokenUrl, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded", Accept: "application/json" },
    body: new URLSearchParams({
      client_id: creds.clientId,
      client_secret: creds.clientSecret,
      refresh_token: creds.refreshToken,
      grant_type: "refresh_token",
    }),
    cache: "no-store",
    signal: AbortSignal.timeout(10_000),
  });
  if (!response.ok) return "";
  const json = (await response.json()) as { access_token?: unknown };
  return typeof json.access_token === "string" ? json.access_token : "";
}

/**
 * Gmail's users.messages.list. The query is `rfc822msgid:<header>`.
 * The token must be for the mailbox that sent the intro (GMAIL_USER). SMTP does not return these ids.
 */
export async function lookupGmailByRfc822(rfc: string, options?: {
  fetchImpl?: typeof fetch;
  env?: GmailEnv;
  token?: string;
}): Promise<GmailIds | null> {
  const header = smtpReplyHeader(rfc);
  if (!header.includes("@")) return null;
  const fetchImpl = options?.fetchImpl ?? fetch;
  const env = options?.env ?? process.env;
  const token = options?.token || await gmailAccessToken(env, fetchImpl);
  if (!token) return null;
  const query = `rfc822msgid:${header}`;
  const listed = await fetchImpl(
    `https://gmail.googleapis.com/gmail/v1/users/me/messages?maxResults=1&q=${encodeURIComponent(query)}`,
    { headers: { authorization: `Bearer ${token}`, accept: "application/json" }, cache: "no-store", signal: AbortSignal.timeout(15_000) },
  );
  if (!listed.ok) return null;
  const json = (await listed.json()) as { messages?: { id?: unknown; threadId?: unknown }[] };
  const first = json.messages?.[0];
  const id = gmailApiId(typeof first?.id === "string" ? first.id : "");
  let threadId = gmailApiId(typeof first?.threadId === "string" ? first.threadId : "");
  if (!id) return null;
  if (!threadId) {
    const message = await fetchImpl(
      `https://gmail.googleapis.com/gmail/v1/users/me/messages/${id}?format=minimal`,
      { headers: { authorization: `Bearer ${token}`, accept: "application/json" }, cache: "no-store", signal: AbortSignal.timeout(15_000) },
    );
    if (message.ok) {
      const body = (await message.json()) as { threadId?: unknown };
      threadId = gmailApiId(typeof body.threadId === "string" ? body.threadId : "");
    }
  }
  return { id, threadId };
}
