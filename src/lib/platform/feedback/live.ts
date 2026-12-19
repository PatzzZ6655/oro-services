import "server-only";
import { neon } from "@neondatabase/serverless";
import { databaseConnectionString } from "@/lib/jobs/connection";
import type { Query } from "@/lib/jobs/queries";
import { productionBranchId } from "@/lib/platform/automations/types";
import { siteUrl } from "@/lib/content";
import { leaveFeedbackCopy, quietHours, testFeedbackJob, type FeedbackBusiness, type FeedbackCopy } from "@/lib/platform/feedback/copy";
import { planFollowUp, restoreFollowUp } from "@/lib/platform/feedback/job-status";
import { sendFollowAlert, sendGoodReviewAlert } from "@/lib/platform/feedback/telegram-live";
import { listFeedback, loadFeedbackByJob, markFeedbackQuoted, markFeedbackResolved, saveFeedback, setFollowPlan, type FeedbackRow } from "@/lib/platform/feedback/store";
import { feedbackSecret, feedbackTokenHash, signFeedbackToken } from "@/lib/platform/feedback/token";

async function open(): Promise<{ query: Query; branch: string } | { note: string }> {
  const url = process.env.PLATFORM_DATABASE_URL?.trim() ?? "";
  if (!url) return { note: "The test database is not connected." };
  if (url.includes(productionBranchId)) return { note: "Refusing the production database." };
  const sql = neon(databaseConnectionString(url));
  const query: Query = async (text, params = []) => (await sql.query(text, params)) as never[];
  const found = await query<{ branch: string | null }>(`SELECT current_setting('neon.branch_id', true) AS branch`);
  return { query, branch: found[0]?.branch ?? "" };
}

export function feedbackLink(input: { jobId: string; business: FeedbackBusiness; address: string }, origin = siteUrl): string {
  const token = signFeedbackToken(input, feedbackSecret());
  if (!token) return "";
  return `${origin}/rate/${token}`;
}

export function testJobPreview(origin = siteUrl): FeedbackCopy & { link: string } {
  const link = feedbackLink(testFeedbackJob, origin) || "The rating link is not ready.";
  return { ...leaveFeedbackCopy({ business: testFeedbackJob.business, address: testFeedbackJob.address, link }), link };
}

export async function loadPublicFeedback(jobId: string): Promise<FeedbackRow | null> {
  try {
    const opened = await open();
    if ("note" in opened) return null;
    return await loadFeedbackByJob(jobId, opened.query);
  } catch {
    return null;
  }
}

export async function loadFeedback(): Promise<{ rows: FeedbackRow[]; note: string }> {
  try {
    const opened = await open();
    if ("note" in opened) return { rows: [], note: opened.note };
    const rows = await listFeedback(opened.query, opened.branch);
    return { rows, note: "The test database is connected." };
  } catch {
    return { rows: [], note: "The test database is not connected." };
  }
}

export async function recordPublicFeedback(input: {
  id: string;
  jobId: string;
  business: FeedbackBusiness;
  score: number;
  comment: string;
  address: string;
  token: string;
}): Promise<{ ok: true; already: boolean } | { ok: false; message: string }> {
  try {
    const opened = await open();
    if ("note" in opened) return { ok: false, message: opened.note };
    const saved = await saveFeedback(
      { ...input, tokenHash: feedbackTokenHash(input.token) },
      opened.query,
      opened.branch,
    );
    if (!saved.ok) return saved;
    if (saved.row.followState === "open" && !saved.already) {
      const timing = quietHours(new Date(saved.row.receivedAt));
      const planned = await planFollowUp(
        { jobId: input.jobId, business: input.business, address: input.address, queued: timing.queued },
        opened.query,
        opened.branch,
      );
      if (planned.ok) {
        await setFollowPlan(saved.row.id, planned.plan, opened.query);
        if (planned.plan !== "already") {
          try {
            await sendFollowAlert({
              jobId: input.jobId,
              business: input.business,
              address: input.address,
              stars: saved.row.score ?? saved.row.stars,
              score: saved.row.score,
              comment: saved.row.comment,
              receivedAt: saved.row.receivedAt,
            }, opened.query, opened.branch);
          } catch {
            console.info("Telegram alert was not delivered.");
          }
        }
      }
    }
    if (!saved.already && saved.row.score != null) {
      try {
        const { offerPmReview } = await import("@/lib/platform/pm-review/run");
        await offerPmReview({
          jobId: input.jobId,
          business: input.business,
          address: input.address || saved.row.address,
          score: saved.row.score,
          comment: saved.row.comment,
        });
      } catch {
        // The score is already stored. A missed property-manager letter can be flushed later only if it was queued.
      }
      if (saved.row.score >= 8) {
        try {
          await sendGoodReviewAlert({
            address: input.address || saved.row.address,
            score: saved.row.score,
            comment: saved.row.comment,
          });
        } catch {
          console.info("Telegram alert was not delivered.");
        }
      }
    }
    return { ok: true, already: saved.already };
  } catch {
    return { ok: false, message: "The feedback was not saved." };
  }
}

export async function quoteFeedback(id: string): Promise<{ quoted: boolean; reason: string }> {
  try {
    const opened = await open();
    if ("note" in opened) return { quoted: false, reason: opened.note };
    const row = await markFeedbackQuoted(id, opened.query, opened.branch);
    return row ? { quoted: true, reason: "已引用" } : { quoted: false, reason: "That review was not waiting to be quoted." };
  } catch {
    return { quoted: false, reason: "The test database did not save this." };
  }
}

export async function resolveFeedback(id: string): Promise<{ resolved: boolean; reason: string }> {
  try {
    const opened = await open();
    if ("note" in opened) return { resolved: false, reason: opened.note };
    const row = await markFeedbackResolved(id, opened.query, opened.branch);
    if (!row) return { resolved: false, reason: "That job was not waiting for a follow-up." };
    await restoreFollowUp(row.jobId, opened.query, opened.branch);
    return { resolved: true, reason: "已解决" };
  } catch {
    return { resolved: false, reason: "The test database did not save this." };
  }
}
