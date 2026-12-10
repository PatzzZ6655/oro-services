import { cleanJobDetails, jobDetailStoredText, type JobDetails } from "@/lib/jobs-app/job-details";
import { testBranchId } from "@/lib/platform/automations/types";
import { openBillingQuery } from "@/lib/platform/billing/quote-store";

const empty = { area: "", time: "", visits: "" } as const;

/** Intro chips saved on the copy branch. Another database, or a missing row, leaves them blank. */
export async function loadIntroDetails(jobId: string): Promise<JobDetails> {
  const id = jobId.trim();
  if (!id) return { ...empty };
  try {
    const opened = await openBillingQuery();
    if (!opened || opened.branch !== testBranchId) return { ...empty };
    const rows = await opened.query<{ detail_area: string | null; detail_time: string | null; detail_visits: string | null }>(
      `SELECT detail_area, detail_time, detail_visits FROM platform.jobs WHERE replace(notion_id, '-', '') = replace($1, '-', '') LIMIT 1`,
      [id],
    );
    const row = rows[0];
    return cleanJobDetails({
      area: row?.detail_area ?? "",
      time: row?.detail_time ?? "",
      visits: row?.detail_visits ?? "",
    });
  } catch {
    return { ...empty };
  }
}

/** Remember the intro chips on the copy row. A failed write does not block the email or the text. */
export async function saveIntroDetails(jobId: string, details: JobDetails): Promise<void> {
  const id = jobId.trim();
  if (!id) return;
  const chosen = cleanJobDetails(details);
  try {
    const opened = await openBillingQuery();
    if (!opened || opened.branch !== testBranchId) return;
    await opened.query(
      `UPDATE platform.jobs SET detail_area = $2, detail_time = $3, detail_visits = $4 WHERE replace(notion_id, '-', '') = replace($1, '-', '')`,
      [id, chosen.area, jobDetailStoredText(chosen.time), jobDetailStoredText(chosen.visits)],
    );
  } catch {
    return;
  }
}
