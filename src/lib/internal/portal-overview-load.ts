import "server-only";
import { unstable_cache } from "next/cache";
import { melbourneToday } from "@/lib/jobs-app/jobs-today";
import { listDeskNotionJobs } from "@/lib/sms-reply-jobs";
import { buildPortalOverview, type PortalOverview } from "@/lib/internal/portal-overview";

export const portalOverviewCacheSeconds = 60;

async function loadPortalOverview(): Promise<PortalOverview> {
  const today = melbourneToday();
  if (!process.env.NOTION_TOKEN?.trim()) return buildPortalOverview([], today, false);
  try {
    const [emoro, emporo] = await Promise.all([listDeskNotionJobs("emoro"), listDeskNotionJobs("emporo")]);
    return buildPortalOverview([...emoro, ...emporo], today, true);
  } catch {
    return buildPortalOverview([], today, false);
  }
}

/** Same Notion read as the desktop job list, cached. Nothing is written. */
export const loadCachedPortalOverview = unstable_cache(loadPortalOverview, ["staff-portal-overview"], {
  revalidate: portalOverviewCacheSeconds,
});
