import {runtimeSchemaVerified} from "@/lib/platform/parallel/schema-ready";
import type { Query } from "@/lib/jobs/queries";
import { productionBranchId, assertShadowBranch } from "@/lib/platform/automations/types";
import { feedbackKind, rowKind, scoreKind, type FeedbackBusiness } from "@/lib/platform/feedback/copy";
import { plainFeedbackJobId } from "@/lib/platform/feedback/token";

export type QuoteState = "unquoted" | "quoted" | "none";
export type FollowState = "none" | "open" | "resolved";

export type FeedbackRow = {
  id: string;
  jobId: string;
  business: FeedbackBusiness;
  stars: number;
  score: number | null;
  comment: string;
  receivedAt: string;
  quoteState: QuoteState;
  followState: FollowState;
  address: string;
  followPlan: string;
  outcome: string;
};

type DbFeedback = {
  id: string;
  job_id: string;
  business: string;
  stars: number;
  score?: number | null;
  comment: string;
  received_at: string | Date;
  quote_state: string;
  follow_state: string;
  address: string;
  follow_plan?: string | null;
  outcome?: string | null;
};

const tableSql = `CREATE TABLE IF NOT EXISTS platform.feedback (
  id text PRIMARY KEY,
  job_id text NOT NULL,
  business text NOT NULL,
  stars integer NOT NULL,
  comment text NOT NULL DEFAULT '',
  received_at timestamptz NOT NULL DEFAULT now(),
  quote_state text NOT NULL DEFAULT 'none',
  follow_state text NOT NULL DEFAULT 'none',
  address text NOT NULL DEFAULT '',
  token_hash text UNIQUE,
  follow_plan text NOT NULL DEFAULT ''
)`;

function asState(value: string, allowed: readonly string[], fallback: string): string {
  return allowed.includes(value) ? value : fallback;
}

export function mapFeedback(row: DbFeedback): FeedbackRow {
  const business: FeedbackBusiness = row.business === "emporo" ? "emporo" : "emoro";
  return {
    id: row.id,
    jobId: row.job_id,
    business,
    stars: Number(row.stars),
    score: row.score == null ? null : Number(row.score),
    comment: row.comment ?? "",
    receivedAt: row.received_at instanceof Date ? row.received_at.toISOString() : String(row.received_at),
    quoteState: asState(row.quote_state, ["unquoted", "quoted", "none"], "none") as QuoteState,
    followState: asState(row.follow_state, ["none", "open", "resolved"], "none") as FollowState,
    address: row.address ?? "",
    followPlan: row.follow_plan ?? "",
    outcome: row.outcome || rowKind({ stars: Number(row.stars), score: row.score == null ? null : Number(row.score) }),
  };
}

export function reviewOutcome(score: number | null, stars: number): "good" | "neutral" | "bad" {
  const kind = score == null ? feedbackKind(stars) : scoreKind(score);
  if (kind === "good") return "good";
  if (kind === "mid") return "neutral";
  return "bad";
}

function refused(branchId: string): string {
  if (!branchId) return "The test database is not connected.";
  if (branchId.includes(productionBranchId)) return "Refusing the production database.";
  try {
    assertShadowBranch(branchId);
  } catch {
    return "Shadow runs only use the platform test branch.";
  }
  return "";
}

export async function ensureFeedbackTable(query: Query): Promise<void> {
  if(await runtimeSchemaVerified(query,"feedback"))return;
  await query(tableSql);
  await query(`ALTER TABLE platform.feedback ADD COLUMN IF NOT EXISTS follow_plan text NOT NULL DEFAULT ''`);
  await query(`ALTER TABLE platform.feedback ADD COLUMN IF NOT EXISTS score integer`);
  await query(`ALTER TABLE platform.feedback ADD COLUMN IF NOT EXISTS outcome text NOT NULL DEFAULT ''`);
  try {
    await query(`CREATE UNIQUE INDEX IF NOT EXISTS platform_feedback_job_uidx ON platform.feedback ((replace(lower(job_id), '-', '')))`);
  } catch {
    // Older duplicate rows stay readable. New submits still keep the first score for that job.
  }
}

export async function saveFeedback(
  input: { id: string; jobId: string; business: FeedbackBusiness; stars?: number; score?: number | null; comment: string; address: string; tokenHash: string },
  query: Query | null,
  branchId: string,
): Promise<{ ok: true; row: FeedbackRow; already: boolean } | { ok: false; message: string }> {
  const reason = refused(branchId);
  if (reason || !query) return { ok: false, message: reason || "The test database is not connected." };
  const scored = input.score != null;
  if (scored) {
    if (!Number.isInteger(input.score) || (input.score as number) < 0 || (input.score as number) > 10) return { ok: false, message: "Tap a score from 0 to 10." };
  } else if (!Number.isInteger(input.stars) || (input.stars as number) < 1 || (input.stars as number) > 5) {
    return { ok: false, message: "Tap a star from 1 to 5." };
  }
  const stars = scored ? (input.score as number) : (input.stars as number);
  const score = scored ? (input.score as number) : null;
  const kind = scored ? scoreKind(score as number) : feedbackKind(stars);
  const quoteState: QuoteState = kind === "good" ? "unquoted" : "none";
  const followState: FollowState = kind === "follow-up" ? "open" : "none";
  const comment = input.comment.trim().slice(0, 500);
  const outcome = reviewOutcome(score, stars);
  await ensureFeedbackTable(query);
  const priorJob = await loadFeedbackByJob(input.jobId, query);
  if (priorJob) return { ok: true, row: priorJob, already: true };
  const inserted = await query<DbFeedback>(
    `INSERT INTO platform.feedback (id, job_id, business, stars, comment, quote_state, follow_state, address, token_hash, score, outcome)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
     ON CONFLICT DO NOTHING
     RETURNING id, job_id, business, stars, score, comment, received_at, quote_state, follow_state, address, follow_plan, outcome`,
    [input.id, input.jobId, input.business, stars, comment, quoteState, followState, input.address.slice(0, 160), input.tokenHash, score, outcome],
  );
  const row = inserted[0];
  if (row) return { ok: true, row: mapFeedback(row), already: false };
  const existing = await query<DbFeedback>(
    `SELECT id, job_id, business, stars, score, comment, received_at, quote_state, follow_state, address, follow_plan, outcome
     FROM platform.feedback WHERE token_hash = $1 OR replace(lower(job_id), '-', '') = $2
     ORDER BY received_at ASC LIMIT 1`,
    [input.tokenHash, plainFeedbackJobId(input.jobId)],
  );
  const prior = existing[0];
  if (!prior) return { ok: false, message: "The feedback was not saved." };
  return { ok: true, row: mapFeedback(prior), already: true };
}

export async function loadFeedbackByJob(jobId: string, query: Query): Promise<FeedbackRow | null> {
  await ensureFeedbackTable(query);
  const rows = await query<DbFeedback>(
    `SELECT id, job_id, business, stars, score, comment, received_at, quote_state, follow_state, address, follow_plan, outcome
     FROM platform.feedback WHERE replace(lower(job_id), '-', '') = $1
     ORDER BY received_at ASC LIMIT 1`,
    [plainFeedbackJobId(jobId)],
  );
  return rows[0] ? mapFeedback(rows[0]) : null;
}

export async function listFeedback(query: Query, branchId: string): Promise<FeedbackRow[]> {
  if (refused(branchId)) return [];
  await ensureFeedbackTable(query);
  const rows = await query<DbFeedback>(
    `SELECT id, job_id, business, stars, score, comment, received_at, quote_state, follow_state, address, follow_plan, outcome
     FROM platform.feedback ORDER BY received_at DESC`,
  );
  return rows.map(mapFeedback);
}

export async function markFeedbackQuoted(id: string, query: Query, branchId: string): Promise<FeedbackRow | null> {
  if (refused(branchId)) return null;
  await ensureFeedbackTable(query);
  const rows = await query<DbFeedback>(
    `UPDATE platform.feedback SET quote_state = 'quoted'
     WHERE id = $1 AND quote_state = 'unquoted'
     RETURNING id, job_id, business, stars, score, comment, received_at, quote_state, follow_state, address, follow_plan, outcome`,
    [id],
  );
  return rows[0] ? mapFeedback(rows[0]) : null;
}

export async function setFollowPlan(id: string, plan: string, query: Query): Promise<void> {
  await query(`UPDATE platform.feedback SET follow_plan = $2 WHERE id = $1`, [id, plan]);
}

export async function resolveOpenFeedback(jobId: string, query: Query, branchId: string): Promise<number> {
  if (refused(branchId)) return 0;
  await ensureFeedbackTable(query);
  const rows = await query<{ id: string }>(
    `UPDATE platform.feedback SET follow_state = 'resolved' WHERE job_id = $1 AND follow_state = 'open' RETURNING id`,
    [jobId],
  );
  return rows.length;
}

export async function markFeedbackResolved(id: string, query: Query, branchId: string): Promise<FeedbackRow | null> {
  if (refused(branchId)) return null;
  await ensureFeedbackTable(query);
  const rows = await query<DbFeedback>(
    `UPDATE platform.feedback SET follow_state = 'resolved'
     WHERE id = $1 AND follow_state = 'open'
     RETURNING id, job_id, business, stars, score, comment, received_at, quote_state, follow_state, address, follow_plan, outcome`,
    [id],
  );
  return rows[0] ? mapFeedback(rows[0]) : null;
}

export type FeedbackFilter = "all" | "good" | "mid" | "follow-up" | "resolved" | "unquoted" | "quoted";

export function feedbackMatches(row: FeedbackRow, filter: FeedbackFilter): boolean {
  if (filter === "good") return rowKind(row) === "good";
  if (filter === "mid") return rowKind(row) === "mid";
  if (filter === "follow-up") return row.followState === "open";
  if (filter === "resolved") return row.followState === "resolved";
  if (filter === "unquoted") return row.quoteState === "unquoted";
  if (filter === "quoted") return row.quoteState === "quoted";
  return true;
}
