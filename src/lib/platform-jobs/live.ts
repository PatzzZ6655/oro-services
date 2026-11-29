import "server-only";
import { unstable_cache } from "next/cache";
import type { FetchLike } from "@/lib/platform/notion";
import { readNotionBoard, type BoardLoad } from "@/lib/platform-jobs/read";

export const boardCacheSeconds = 60;

async function loadBoard(today: string): Promise<BoardLoad> {
  const token = process.env.NOTION_TOKEN?.trim() ?? "";
  const fetchImpl: FetchLike = async (input, init) => {
    const first = await fetch(input, { ...init, cache: "no-store" });
    if (first.status !== 429) return first;
    await new Promise((resolve) => setTimeout(resolve, 500));
    return fetch(input, { ...init, cache: "no-store" });
  };
  const result = await readNotionBoard(token, today, fetchImpl);
  if (result.status === "ready") {
    const { jobCounts, notionCounts, unmapped } = result.read;
    console.info(
      `jobs board ready emoro=${jobCounts.emoro} emporo=${jobCounts.emporo} notionJobs=${notionCounts.jobs} notionContacts=${notionCounts.contacts} notionCustomers=${notionCounts.customers} notionInvoices=${notionCounts.invoices} unreadable=${result.unreadable.length} unmapped=${unmapped.length}`,
    );
  }
  return result;
}

export const loadCachedBoard = unstable_cache(loadBoard, ["platform-jobs-board"], {
  revalidate: boardCacheSeconds,
});
