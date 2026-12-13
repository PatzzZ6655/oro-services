import { connection } from "next/server";
import { jobsJson, requireJobsUser } from "@/lib/jobs-app/guard";
import { loadContactDryRun } from "@/lib/platform/contacts/dry-run-load";
import { loadContactsAccountLine } from "@/lib/platform/contacts/grant-email-read";
import { notionId } from "@/lib/platform/fields";
import { contactsSyncLive, runContactSyncOne } from "@/lib/platform/contacts/sync-live";

export const maxDuration = 60;

/** Read-only. Nothing is written to Google Contacts or Notion. */
export async function GET(request: Request) {
  await connection();
  const denied = await requireJobsUser(request);
  if (denied) return denied;
  try {
    const preview = await loadContactDryRun(fetch);
    const account = await loadContactsAccountLine(fetch).catch(() => "");
    return jobsJson({ ok: true, syncLive: contactsSyncLive(), account, ...preview });
  } catch {
    return jobsJson({ ok: false, message: "The contact preview could not be read. Nothing was changed." }, 502);
  }
}

/** Creates one contact, and only when CONTACTS_SYNC_LIVE is exactly 1. */
export async function POST(request: Request) {
  await connection();
  const denied = await requireJobsUser(request);
  if (denied) return denied;
  if (!contactsSyncLive()) return jobsJson({ ok: false, message: "Saving contacts is switched off. Nothing was written." }, 403);
  const body = (await request.json().catch(() => null)) as { confirm?: unknown; notionId?: unknown } | null;
  const id = notionId(typeof body?.notionId === "string" ? body.notionId : "");
  if (body?.confirm !== true || !/^[0-9a-f]{32}$/.test(id)) return jobsJson({ ok: false, message: "Confirm one contact before saving. Nothing was written." }, 400);
  try {
    const saved = await runContactSyncOne(id, fetch);
    return jobsJson(saved, saved.ok ? 200 : 403);
  } catch {
    return jobsJson({ ok: false, message: "The contact was not saved. Nothing else was changed." }, 502);
  }
}
