import { readFileSync } from "node:fs";
import { join } from "node:path";

import { sqlStatements, type Query } from "@/lib/jobs/queries";
import type { Business } from "@/lib/jobs-app/types";

export type IntroStatus = "queued" | "sending" | "sent" | "skipped" | "failed";

export type IntroRecord = {
  jobId: string;
  business: Business;
  status: IntroStatus;
  subject: string;
  body: string;
  html: string;
  payload: string;
  toAddress: string;
  messageId: string;
  gmailMessageId?: string;
  gmailThreadId?: string;
};

export type IntroStore = {
  read(jobId: string): Promise<IntroRecord | null>;
  insert(row: IntroRecord): Promise<boolean>;
  claim(jobId: string): Promise<IntroRecord | null>;
  update(jobId: string, patch: { status: IntroStatus; messageId?: string; gmailMessageId?: string; gmailThreadId?: string; subject?: string; body?: string; html?: string; payload?: string }): Promise<void>;
  listQueued(): Promise<IntroRecord[]>;
};

type Stored = {
  job_id: string;
  business: string;
  status: string;
  subject: string | null;
  body: string | null;
  html: string | null;
  payload: string | null;
  to_address: string | null;
  message_id: string | null;
  gmail_message_id?: string | null;
  gmail_thread_id?: string | null;
};

function asRecord(row: Stored): IntroRecord | null {
  if (row.business !== "emoro" && row.business !== "emporo") return null;
  const status = row.status;
  if (status !== "queued" && status !== "sending" && status !== "sent" && status !== "skipped" && status !== "failed") return null;
  return {
    jobId: row.job_id,
    business: row.business,
    status,
    subject: row.subject ?? "",
    body: row.body ?? "",
    html: row.html ?? "",
    payload: row.payload ?? "",
    toAddress: row.to_address ?? "",
    messageId: row.message_id ?? "",
    gmailMessageId: row.gmail_message_id ?? "",
    gmailThreadId: row.gmail_thread_id ?? "",
  };
}

const columns = "job_id, business, status, subject, body, html, payload, to_address, message_id, gmail_message_id, gmail_thread_id";

export async function ensureIntroSchema(query: Query): Promise<void> {
  const source = readFileSync(join(process.cwd(), "db/migrations/028_intro_emails.sql"), "utf8");
  for (const statement of sqlStatements(source)) await query(statement);
  const extra = readFileSync(join(process.cwd(), "db/migrations/038_gmail_message_ids.sql"), "utf8");
  for (const statement of sqlStatements(extra)) await query(statement);
}

export function sqlIntroStore(query: Query): IntroStore {
  return {
    async read(jobId) {
      const rows = await query<Stored>(`SELECT ${columns} FROM platform.intro_emails WHERE job_id = $1`, [jobId]);
      return rows[0] ? asRecord(rows[0]) : null;
    },
    async insert(row) {
      const rows = await query<{ job_id: string }>(
        `INSERT INTO platform.intro_emails (job_id, business, status, subject, body, html, payload, to_address, message_id, queued_at, native_source)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, now(), 'platform')
         ON CONFLICT (job_id) DO NOTHING
         RETURNING job_id`,
        [row.jobId, row.business, row.status, row.subject, row.body, row.html, row.payload, row.toAddress, row.messageId],
      );
      return Boolean(rows[0]?.job_id);
    },
    async claim(jobId) {
      const rows = await query<Stored>(
        `UPDATE platform.intro_emails SET status = 'sending' WHERE job_id = $1 AND status = 'queued' RETURNING ${columns}`,
        [jobId],
      );
      return rows[0] ? asRecord(rows[0]) : null;
    },
    async update(jobId, patch) {
      await query(
        `UPDATE platform.intro_emails
         SET status = $2,
             message_id = CASE WHEN $3 <> '' THEN $3 ELSE message_id END,
             subject = CASE WHEN $4 <> '' THEN $4 ELSE subject END,
             body = CASE WHEN $5 <> '' THEN $5 ELSE body END,
             html = CASE WHEN $6 <> '' THEN $6 ELSE html END,
             payload = CASE WHEN $7 <> '' THEN $7 ELSE payload END,
             gmail_message_id = CASE WHEN $8 <> '' THEN $8 ELSE gmail_message_id END,
             gmail_thread_id = CASE WHEN $9 <> '' THEN $9 ELSE gmail_thread_id END,
             sent_at = CASE WHEN $2 = 'sent' THEN now() ELSE sent_at END
         WHERE job_id = $1`,
        [jobId, patch.status, patch.messageId ?? "", patch.subject ?? "", patch.body ?? "", patch.html ?? "", patch.payload ?? "", patch.gmailMessageId ?? "", patch.gmailThreadId ?? ""],
      );
    },
    async listQueued() {
      const rows = await query<Stored>(
        `SELECT ${columns} FROM platform.intro_emails WHERE status = 'queued' AND native_source = 'platform' ORDER BY queued_at`,
      );
      return rows.flatMap((row) => {
        const record = asRecord(row);
        return record ? [record] : [];
      });
    },
  };
}
