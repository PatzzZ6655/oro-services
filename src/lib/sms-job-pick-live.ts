import "server-only";

import { unstable_cache } from "next/cache";
import { findSmsPick, readSmsPickById, readSmsPicks, type SmsPick } from "@/lib/sms-job-pick";
import type { FetchLike } from "@/lib/platform/notion";

export type SmsPickLoad = { ok: true; jobs: SmsPick[] } | { ok: false; message: string };

async function loadSmsPicksLive(): Promise<SmsPickLoad> {
  const token = process.env.NOTION_TOKEN?.trim() ?? "";
  if (!token) return { ok: false, message: "Jobs database not connected." };
  const fetchImpl: FetchLike = async (input, init) => {
    const first = await fetch(input, { ...init, cache: "no-store" });
    if (first.status !== 429) return first;
    await new Promise((resolve) => setTimeout(resolve, 500));
    return fetch(input, { ...init, cache: "no-store" });
  };
  try {
    return { ok: true, jobs: await readSmsPicks(token, fetchImpl) };
  } catch {
    return { ok: false, message: "The job list could not be loaded." };
  }
}

/** One read of both job databases, reused for a minute. Query only. */
export const loadSmsPicks = unstable_cache(loadSmsPicksLive, ["sms-job-picks"], { revalidate: 60 });

/** The cached list first, then one live page read. A missing row is not a one-tenant draft. */
export async function resolveSmsPick(id: string): Promise<{ job: SmsPick | null; message: string }> {
  const key = id.trim();
  if (!key) return { job: null, message: "" };
  const loaded = await loadSmsPicks().catch(() => ({ ok: false as const, message: "The job list could not be loaded." }));
  const listed = loaded.ok ? findSmsPick(loaded.jobs, key) : null;
  if (listed) return { job: listed, message: "" };
  const token = process.env.NOTION_TOKEN?.trim() ?? "";
  const live = token ? await readSmsPickById(key, token).catch(() => null) : null;
  if (live) return { job: live, message: "" };
  return { job: null, message: loaded.ok ? "That job was not found." : loaded.message };
}
