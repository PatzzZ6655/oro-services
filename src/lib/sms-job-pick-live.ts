import "server-only";

import { unstable_cache } from "next/cache";
import { readSmsPicks, type SmsPick } from "@/lib/sms-job-pick";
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
