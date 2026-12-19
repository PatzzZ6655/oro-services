import "server-only";
import { unstable_cache } from "next/cache";
import { melbourneToday } from "@/lib/jobs-app/jobs-today";
import { listDeskNotionJobs } from "@/lib/sms-reply-jobs";
import { neonPrimaryOn } from "@/lib/platform/cutover/flags";
import { listNeonDeskJobs } from "@/lib/platform/cutover/neon-jobs";
import { buildPortalOverview, type PortalOverview } from "@/lib/internal/portal-overview";

export const portalOverviewCacheSeconds = 60;

async function loadPortalOverview(): Promise<PortalOverview> {
  const today = melbourneToday();
  if (!process.env.NOTION_TOKEN?.trim()) return buildPortalOverview([], today, false);
  try {
    const load = async (business: "emoro" | "emporo") => {
      if (neonPrimaryOn()) {
        const copied = await listNeonDeskJobs(business).catch(() => []);
        if (copied.length > 0) return copied;
      }
      return listDeskNotionJobs(business);
    };
    const [emoro, emporo] = await Promise.all([load("emoro"), load("emporo")]);
    return buildPortalOverview([...emoro, ...emporo], today, true);
  } catch {
    return buildPortalOverview([], today, false);
  }
}

/** Same Notion read as the desktop job list, cached. Nothing is written. */
export const loadCachedPortalOverview = unstable_cache(loadPortalOverview, ["staff-portal-overview"], {
  revalidate: portalOverviewCacheSeconds,
});
