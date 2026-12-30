import {openN2AutomationGuard,reportN2AutomationHolds} from "@/lib/platform/cutover/n2-automation";
import {neonOnlyOn} from "@/lib/platform/cutover/flags";
import type { Query } from "@/lib/jobs/queries";
import { isDepartStyleTestJob } from "@/lib/jobs-app/leave-test";
import { platformSources } from "@/lib/platform/catalog";
import { sendGmailMessage } from "@/lib/gmail";
import {
  aftercareReminderDue,
  aftercareRealInbox,
  aftercareReminderLetter,
  aftercareReminderOpen,
  aftercareTestInbox,
  nativeAftercareRunEnabled,
  realAftercareEmailEnabled,
  warrantyStartForReminder,
} from "@/lib/platform/drive/aftercare-actions";

const notionVersion = "2025-09-03";

export type AftercareReminderSummary = {
  skipped: string;
  sent: number;
  failed: number;
  held?:number;
  warranties: { id: string; result: "sent" | "would send" | "skipped" | "failed"; reason?: string }[];
};

function plain(value: unknown): string {
  if (!value || typeof value !== "object") return "";
  const row = value as { rich_text?: { plain_text?: string }[]; title?: { plain_text?: string }[]; rollup?: { array?: { rich_text?: { plain_text?: string }[]; title?: { plain_text?: string }[] }[] } };
  const direct = row.rich_text ?? row.title ?? [];
  const fromDirect = direct.map((part) => part.plain_text ?? "").join("").trim();
  if (fromDirect) return fromDirect;
  const rolled = row.rollup?.array ?? [];
  return rolled.flatMap((item) => (item.rich_text ?? item.title ?? []).map((part) => part.plain_text ?? "")).join("").trim();
}

function dateStart(value: unknown): string {
  if (!value || typeof value !== "object") return "";
  const start = (value as { date?: { start?: unknown } }).date?.start;
  return typeof start === "string" ? start.slice(0, 10) : "";
}

function relationId(value: unknown): string {
  if (!value || typeof value !== "object") return "";
  const id = (value as { relation?: { id?: string }[] }).relation?.[0]?.id;
  return typeof id === "string" ? id : "";
}

async function claim(query: Query, notionId: string, today: string): Promise<boolean> {
  const rows = await query<{ id: string }>(
    `INSERT INTO platform.billing_events (doc_id, actor, action, detail)
     SELECT NULL, 'aftercare', 'reminded', $1::jsonb
     WHERE NOT EXISTS (
       SELECT 1 FROM platform.billing_events e
       WHERE e.action = 'reminded' AND e.detail->>'kind' = 'aftercare' AND e.detail->>'notionId' = $2
     )
     RETURNING id::text AS id`,
    [JSON.stringify({ kind: "aftercare", notionId, sentAt: today }), notionId],
  );
  return Boolean(rows[0]?.id);
}

async function remindOne(
  input: {
    env: Record<string, string | undefined>;
    today: string;
    dryRun: boolean;
    query: Query | null;
    send?: (message: { to: string; subject: string; text: string }) => Promise<boolean>;
  },
  summary: AftercareReminderSummary,
  row: { id: string; started: string; title: string; address: string },
): Promise<void> {
  if (!aftercareReminderDue(row.started, input.today)) {
    summary.warranties.push({ id: row.id, result: "skipped", reason: "not the reminder day" });
    return;
  }
  const testJob = isDepartStyleTestJob({ title: row.title, address: row.address });
  const realEmail = !testJob && realAftercareEmailEnabled(input.env);
  if (!testJob && !realEmail) {
    summary.warranties.push({ id: row.id, result: "skipped", reason: "real email is off" });
    return;
  }
  const letter = aftercareReminderLetter(row.address, realEmail);
  if (testJob && letter.to !== aftercareTestInbox) {
    summary.warranties.push({ id: row.id, result: "skipped", reason: "test recipient refused" });
    return;
  }
  if (!testJob && letter.to !== aftercareRealInbox) {
    summary.warranties.push({ id: row.id, result: "skipped", reason: "real recipient refused" });
    return;
  }
  if (input.dryRun) {
    summary.warranties.push({ id: row.id, result: "would send" });
    return;
  }
  const claimed = input.query ? await claim(input.query, row.id, input.today).catch(() => false) : false;
  if (!claimed) {
    summary.warranties.push({ id: row.id, result: "skipped", reason: "already reminded" });
    return;
  }
  const sent = input.send
    ? await input.send({ to: letter.to, subject: letter.subject, text: letter.text }).catch(() => false)
    : await sendGmailMessage({ to: letter.to, subject: letter.subject, text: letter.text }).catch(() => false);
  if (!sent) {
    summary.failed += 1;
    summary.warranties.push({ id: row.id, result: "failed", reason: "the email was not sent" });
    return;
  }
  summary.sent += 1;
  summary.warranties.push({ id: row.id, result: "sent" });
}

/** One internal note on the reminder day. TEST warranties only, and only to the test inbox. */
export async function runAftercareReminders(input: {
  env: Record<string, string | undefined>;
  today: string;
  dryRun: boolean;
  fixtureHoldCapture?:boolean;
  now?: Date;
  query: Query | null;
  fetchImpl: typeof fetch;
  send?: (message: { to: string; subject: string; text: string }) => Promise<boolean>;
}): Promise<AftercareReminderSummary> {
  if (!nativeAftercareRunEnabled(input.env)) return { skipped: "off", sent: 0, failed: 0, warranties: [] };
  if (!aftercareReminderOpen(input.now ?? new Date())) return { skipped: "outside 07:30-17:30", sent: 0, failed: 0, warranties: [] };
  if (!input.query) return { skipped: "no database", sent: 0, failed: 0, warranties: [] };
  const authorityGuard=await openN2AutomationGuard(input.query,input.env,input.fixtureHoldCapture===true,true);
  const onlyNeon=neonOnlyOn(input.env);
  const token = onlyNeon?"":input.env.NOTION_TOKEN?.trim() ?? "";
  const start = warrantyStartForReminder(input.today);
  if (!start) return { skipped: "no date", sent: 0, failed: 0, warranties: [] };
  const { neonPrimaryOn } = await import("@/lib/platform/cutover/flags");
  const { neonOwnsJob } = await import("@/lib/platform/cutover/source");
  if(authorityGuard&&!onlyNeon&&!token)throw Error("N2 mixed warranty source unavailable");
  const ownedDue = (neonPrimaryOn(input.env)||authorityGuard||onlyNeon) && input.query
    ? await input.query<{ notion_id: string; job_id:string; start_date: string | null; title: string | null; address: string | null; created_at: string | Date | null }>(
      `SELECT w.notion_id, w.start_date, j.title, j.address, j.notion_created_at AS created_at,w.job_id
       FROM platform.warranties w
       JOIN platform.jobs j ON j.notion_id = w.job_id
       WHERE w.start_date = $1`,
      [start],
    ).catch(e=>{if(authorityGuard)throw e;return []})
    : [];
  const ownedIds = new Set(ownedDue.filter((row) => onlyNeon||neonOwnsJob(row.created_at, input.env)).map((row) => row.notion_id.replace(/-/g, "")));
  if (!token && ownedIds.size === 0&&!authorityGuard) return { skipped: "no notion", sent: 0, failed: 0, warranties: [] };
  const summary: AftercareReminderSummary = { skipped: "", sent: 0, failed: 0, warranties: [] };
  const held=new Set<string>();
  const candidates:{id:string;started:string;title:string;address:string}[]=[];
  const isHeld=async(jobId:string|undefined,id:string)=>{
   if(await authorityGuard?.(jobId,{flow:"warranty-reminder",eventIdentity:JSON.stringify([id,start,input.today]),dryRun:input.dryRun})){
    const key=id.replace(/-/g,"");
    if(!held.has(key))summary.warranties.push({id,result:"skipped",reason:"n2_authority_review"});
    held.add(key);return true;
   }return false;
  };
  for (const row of ownedDue) {
    if(await isHeld(row.job_id,row.notion_id))continue;
    if (!onlyNeon&&!neonOwnsJob(row.created_at, input.env)) continue;
    candidates.push({id:row.notion_id,started:(row.start_date??"").slice(0,10),title:row.title??"",address:row.address??""});
  }
  // N2 consumes a verified complete legacy batch before any email/claim.
  // Keep the former non-N2 behavior, including first-page size and order.
  if(!authorityGuard){for(const row of candidates)await remindOne(input,summary,row);candidates.length=0;}
  if(token){
   let cursor="";
   for(let pageNumber=0;pageNumber<(authorityGuard?20:1);pageNumber++){
    const response = await input.fetchImpl(`https://api.notion.com/v1/data_sources/${platformSources.emoro.warranties}/query`, {
      method: "POST", headers: { authorization: `Bearer ${token}`, "content-type": "application/json", "notion-version": notionVersion },
      body: JSON.stringify({page_size:authorityGuard?100:20,filter:{property:"Start Date",date:{equals:start}},...(cursor?{start_cursor:cursor}:{})}),signal:AbortSignal.timeout(20_000),
    });
    if(!response.ok){if(authorityGuard)throw Error("N2 warranty source unavailable");return {...summary,skipped:"warranty read failed"}}
    const json=await response.json() as {results?:{id?:string;properties?:Record<string,unknown>}[];has_more?:boolean;next_cursor?:string|null};
    if(authorityGuard&&(!Array.isArray(json.results)||typeof json.has_more!=="boolean"))throw Error("N2 warranty pagination invalid");
    for(const page of json.results??[]){
      const id=page.id??"";
      if(ownedIds.has(id.replace(/-/g,"")))continue;
      const properties=page.properties??{};
      const jobId=relationId(properties.Job);
      if(await isHeld(jobId,id))continue;
      const jobResponse=jobId?await input.fetchImpl(`https://api.notion.com/v1/pages/${jobId}`,{headers:{authorization:`Bearer ${token}`,"notion-version":notionVersion},signal:AbortSignal.timeout(20_000)}):null;
      if(authorityGuard&&!jobResponse?.ok)throw Error("N2 warranty job proof unavailable");
      const jobJson=jobResponse?.ok?await jobResponse.json() as {properties?:Record<string,unknown>}:null;
      const jobProps=jobJson?.properties??{};
      const row={id,started:dateStart(properties["Start Date"]),title:plain(jobProps.Job),address:plain(properties["Property (rollup)"])||plain(jobProps["Property Address (rollup)"])||plain(jobProps.Address)};
      if(authorityGuard)candidates.push(row);else await remindOne(input,summary,row);
    }
    if(!json.has_more||!authorityGuard)break;
    if(!json.next_cursor||json.next_cursor===cursor||pageNumber===19)throw Error("N2 warranty cursor incomplete");
    cursor=json.next_cursor;
   }
  }
  const seen=new Set<string>();
  for(const row of candidates){const key=row.id.replace(/-/g,"");if(!key||seen.has(key))throw Error("N2 warranty duplicate identity");seen.add(key)}
  for(const row of candidates)await remindOne(input,summary,row);
  return {...summary,...reportN2AutomationHolds("warranty-reminder",held.size)};
}
