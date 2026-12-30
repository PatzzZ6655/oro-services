import {openN2AggregateRuntime} from "@/lib/platform/cutover/n2-runtime";
import {loadN2RoutedJobs} from "@/lib/sms-reply-jobs";
import "server-only";
import { unstable_cache } from "next/cache";
import { melbourneToday } from "@/lib/jobs-app/jobs-today";
import { listDeskNotionJobs } from "@/lib/sms-reply-jobs";
import { neonPrimaryOn } from "@/lib/platform/cutover/flags";
import { listNeonDeskJobs } from "@/lib/platform/cutover/neon-jobs";
import { chooseDeskJobs } from "@/lib/platform/cutover/source";
import { buildPortalOverview, type PortalOverview } from "@/lib/internal/portal-overview";

export const portalOverviewCacheSeconds = 60;

async function loadPortalOverview(): Promise<PortalOverview> {
  const today = melbourneToday();
  try {
    const n2=await openN2AggregateRuntime();
    if(n2)return buildPortalOverview(await loadN2RoutedJobs(n2),today,true);
    if (!process.env.NOTION_TOKEN?.trim()) return buildPortalOverview([], today, false);
    const load = async (business: "emoro" | "emporo") => {
      const notionJobs = await listDeskNotionJobs(business);
      if (!neonPrimaryOn()) return notionJobs;
      const copied = await listNeonDeskJobs(business).catch(() => []);
      return chooseDeskJobs(notionJobs, copied);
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
