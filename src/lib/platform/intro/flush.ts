import {openN2AutomationGuard,reportN2AutomationHolds,n2ObservationTime,type N2HoldObservation} from "@/lib/platform/cutover/n2-automation";
import { openBillingQuery } from "@/lib/platform/billing/quote-store";
import { productionBranchId, testBranchId } from "@/lib/platform/automations/types";
import { sendIntroFromCompany } from "@/lib/gmail";
import { melbourneIntroStamp, payloadSender } from "@/lib/platform/intro/plan";
import { deliverClaimed, type IntroDeps, type IntroNotion } from "@/lib/platform/intro/send";
import { ensureIntroSchema, sqlIntroStore, type IntroStore } from "@/lib/platform/intro/store";

export type IntroFlush = {
  dryRun: boolean;
  queued: number;
  sent: number;
  skipped: number;
  failed: number;
  held?: number;
  jobs: { jobId: string; to: string; subject: string }[];
};

export async function flushNativeIntros(deps: IntroDeps & { dryRun?: boolean;fixtureHoldCapture?:boolean } = {}): Promise<{ ok: true; flush: IntroFlush } | { ok: false; message: string }> {
  const opened = await (deps.open ?? openBillingQuery)();
  if (!opened || opened.branch === productionBranchId || opened.branch !== testBranchId) {
    return { ok: false, message: "Refusing to write this database. Nothing was sent." };
  }
  const authorityGuard=await openN2AutomationGuard(opened.query,deps.env,deps.fixtureHoldCapture===true,true);
  if (!deps.store) await ensureIntroSchema(opened.query);
  const store: IntroStore = deps.store ?? sqlIntroStore(opened.query);
  const notion: IntroNotion = deps.notion ?? (await import("@/lib/platform/intro/send")).notionIntro(deps.fetchImpl);
  const mail = deps.mail ?? sendIntroFromCompany;
  const stamp = melbourneIntroStamp(deps.now ?? new Date());
  const queued = await store.listQueued();
  const flush: IntroFlush = { dryRun: deps.dryRun === true, queued: queued.length, sent: 0, skipped: 0, failed: 0, jobs: [] };
  let held=0;
  for (const row of queued) {
    flush.jobs.push({ jobId: row.jobId, to: row.toAddress, subject: row.subject });
    const dueAt=n2ObservationTime(row.queuedAt);
    const observation:N2HoldObservation={flow:"intro",eventIdentity:JSON.stringify([row.jobId,dueAt]),dueAt,dryRun:deps.dryRun===true};
    if(await authorityGuard?.(row.jobId,observation)){held++;continue}
    if (deps.dryRun) continue;
    const page = await notion.read(row.jobId);
    if (page?.status === "sent" || (page?.status === "queued" && payloadSender(page.payload) !== "platform")) {
      if (page.status === "sent") await store.update(row.jobId, { status: "sent" });
      flush.skipped += 1;
      continue;
    }
    const result = await deliverClaimed({
      jobId: row.jobId,
      business: row.business,
      draft: row,
      stamp,
      store,
      notion,
      mail,authorityGuard:authorityGuard?jobId=>authorityGuard(jobId,observation):null,
    });
    if (result.body.ok && result.body.status === "sent") flush.sent += 1;
    else if(result.status===409)held++;
    else if (!result.body.ok) flush.failed += 1;
    else flush.skipped += 1;
  }
  return { ok: true, flush: {...flush,...reportN2AutomationHolds("intro",held)} };
}
