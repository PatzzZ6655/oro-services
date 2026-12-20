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
  now?: Date;
  query: Query | null;
  fetchImpl: typeof fetch;
  send?: (message: { to: string; subject: string; text: string }) => Promise<boolean>;
}): Promise<AftercareReminderSummary> {
  if (!nativeAftercareRunEnabled(input.env)) return { skipped: "off", sent: 0, failed: 0, warranties: [] };
  if (!aftercareReminderOpen(input.now ?? new Date())) return { skipped: "outside 07:30-17:30", sent: 0, failed: 0, warranties: [] };
  if (!input.query) return { skipped: "no database", sent: 0, failed: 0, warranties: [] };
  const token = input.env.NOTION_TOKEN?.trim() ?? "";
  const start = warrantyStartForReminder(input.today);
  if (!start) return { skipped: "no date", sent: 0, failed: 0, warranties: [] };
  const { neonPrimaryOn } = await import("@/lib/platform/cutover/flags");
  const { neonOwnsJob } = await import("@/lib/platform/cutover/source");
  const ownedDue = neonPrimaryOn(input.env) && input.query
    ? await input.query<{ notion_id: string; start_date: string | null; title: string | null; address: string | null; created_at: string | Date | null }>(
      `SELECT w.notion_id, w.start_date, j.title, j.address, j.notion_created_at AS created_at
       FROM platform.warranties w
       JOIN platform.jobs j ON j.notion_id = w.job_id
       WHERE w.start_date = $1`,
      [start],
    ).catch(() => [])
    : [];
  const ownedIds = new Set(ownedDue.filter((row) => neonOwnsJob(row.created_at, input.env)).map((row) => row.notion_id.replace(/-/g, "")));
  if (!token && ownedIds.size === 0) return { skipped: "no notion", sent: 0, failed: 0, warranties: [] };
  const summary: AftercareReminderSummary = { skipped: "", sent: 0, failed: 0, warranties: [] };
  for (const row of ownedDue) {
    if (!neonOwnsJob(row.created_at, input.env)) continue;
    await remindOne(input, summary, {
      id: row.notion_id,
      started: (row.start_date ?? "").slice(0, 10),
      title: row.title ?? "",
      address: row.address ?? "",
    });
  }
  if (!token) return summary;
  const response = await input.fetchImpl(`https://api.notion.com/v1/data_sources/${platformSources.emoro.warranties}/query`, {
    method: "POST",
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json", "notion-version": notionVersion },
    body: JSON.stringify({ page_size: 20, filter: { property: "Start Date", date: { equals: start } } }),
    signal: AbortSignal.timeout(20_000),
  });
  if (!response.ok) return { skipped: "warranty read failed", sent: 0, failed: 0, warranties: [] };
  const json = (await response.json()) as { results?: { id?: string; properties?: Record<string, unknown> }[] };
  for (const page of json.results ?? []) {
    const id = page.id ?? "";
    if (ownedIds.has(id.replace(/-/g, ""))) continue;
    const properties = page.properties ?? {};
    const jobId = relationId(properties.Job);
    const jobResponse = jobId ? await input.fetchImpl(`https://api.notion.com/v1/pages/${jobId}`, {
      headers: { authorization: `Bearer ${token}`, "notion-version": notionVersion },
      signal: AbortSignal.timeout(20_000),
    }) : null;
    const jobJson = jobResponse?.ok ? (await jobResponse.json()) as { properties?: Record<string, unknown> } : null;
    const jobProps = jobJson?.properties ?? {};
    await remindOne(input, summary, {
      id,
      started: dateStart(properties["Start Date"]),
      title: plain(jobProps.Job),
      address: plain(properties["Property (rollup)"]) || plain(jobProps["Property Address (rollup)"]) || plain(jobProps.Address),
    });
  }
  return summary;
}
