import { connection } from "next/server";
import { jobsJson, requireJobsUser } from "@/lib/jobs-app/guard";
import { loadContactDryRun } from "@/lib/platform/contacts/dry-run-load";

export const maxDuration = 60;

/** Read-only. Nothing is written to Google Contacts or Notion. */
export async function GET(request: Request) {
  await connection();
  const denied = await requireJobsUser(request);
  if (denied) return denied;
  try {
    const preview = await loadContactDryRun(fetch);
    return jobsJson({ ok: true, ...preview });
  } catch {
    return jobsJson({ ok: false, message: "The contact preview could not be read. Nothing was changed." }, 502);
  }
}
