import { productionBranchId } from "@/lib/platform/automations/types";
import { scheduleActions } from "@/lib/platform/automations/flows";
import type { ScheduleShadow, ScheduleTenant } from "@/lib/platform/automations/flows";
import { checked, dateEnd, dateStart, plain, rollupEmail, rollupText, selectName } from "@/lib/platform/fields";
import { cleanJobId } from "@/lib/jobs-app/webhooks";
import type { Business } from "@/lib/jobs-app/types";

const windowMs = 10 * 60 * 1000;
const maxHits = 30;
const hits = new Map<string, number[]>();

const sources: Record<string, Business> = {
  "e2a99c4d87e94f3da99f35d777781c32": "emoro",
  "e9b91037f9ca8388abb987e3f743cb6d": "emporo",
};

export function resetScheduleHookLimits(): void {
  hits.clear();
}

export function allowScheduleHook(key: string, now = Date.now()): boolean {
  const recent = (hits.get(key) ?? []).filter((time) => now - time < windowMs);
  if (recent.length >= maxHits) {
    hits.set(key, recent);
    return false;
  }
  recent.push(now);
  hits.set(key, recent);
  return true;
}

export function scheduleSecretOk(provided: string, expected: string): boolean {
  if (!expected || expected.length < 16 || provided.length !== expected.length) return false;
  let mismatch = 0;
  for (let index = 0; index < expected.length; index += 1) mismatch |= provided.charCodeAt(index) ^ expected.charCodeAt(index);
  return mismatch === 0;
}

function compactId(value: string): string {
  return value.replace(/-/g, "").toLowerCase();
}

function businessOf(header: string | null, parent: unknown): Business | null {
  const named = header?.trim().toLowerCase();
  if (named === "emoro" || named === "emporo") return named;
  if (!parent || typeof parent !== "object") return null;
  const row = parent as { database_id?: unknown; data_source_id?: unknown };
  const id = compactId(typeof row.data_source_id === "string" ? row.data_source_id : typeof row.database_id === "string" ? row.database_id : "");
  return sources[id] ?? null;
}

function property(properties: Record<string, unknown>, names: string[]): unknown {
  for (const name of names) {
    if (name in properties) return properties[name];
  }
  return undefined;
}

/** Read the page id and the properties Notion included. Does not call Notion. */
export function scheduleFromNotionHook(body: unknown, businessHeader: string | null): { ok: true; row: ScheduleShadow } | { ok: false; message: string } {
  if (!body || typeof body !== "object") return { ok: false, message: "That request was not valid." };
  const data = (body as { data?: unknown }).data;
  if (!data || typeof data !== "object") return { ok: false, message: "The page id was missing." };
  const page = data as { id?: unknown; parent?: unknown; properties?: unknown };
  const id = cleanJobId(typeof page.id === "string" ? page.id : "");
  if (!id) return { ok: false, message: "The page id was missing." };
  const business = businessOf(businessHeader, page.parent);
  if (!business) return { ok: false, message: "Say which business this database is." };
  const properties = page.properties && typeof page.properties === "object" ? (page.properties as Record<string, unknown>) : {};
  const scheduled = property(properties, ["Scheduled Date"]);
  const tenants: ScheduleTenant[] = [];
  return {
    ok: true,
    row: {
      id: id.replace(/-/g, ""),
      business,
      address: rollupText(property(properties, ["Property Address (rollup)", "Address Rollup"])),
      scheduledStart: dateStart(scheduled),
      scheduledEnd: dateEnd(scheduled),
      contactName: rollupText(property(properties, ["Contacts Name (Rollup)", "Tenant Name (rollup)", "Contacts Rollup"])),
      contactPhone: rollupText(property(properties, ["Contact Phone"])),
      tenants,
      jobDescription: plain(property(properties, ["Job Description"])),
      priority: selectName(property(properties, ["Priority Level"])),
      recipient: rollupEmail(property(properties, ["PM Email (rollup)", "Customer Email"])),
      calendarEventId: plain(property(properties, ["Google Calendar Event ID"])),
      emailThreadId: plain(property(properties, ["Email Thread ID"])),
      scheduleEmailSent: checked(property(properties, ["Scheduled Email Send"])),
    },
  };
}

export function planScheduleHook(row: ScheduleShadow) {
  return scheduleActions(row);
}

/** An empty URL or the production branch id records nothing. The endpoint still checks neon.branch_id before writing. */
export function scheduleRecordUrl(url: string): boolean {
  const next = url.trim();
  return Boolean(next) && !next.includes(productionBranchId);
}
