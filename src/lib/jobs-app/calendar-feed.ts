import type { Query } from "@/lib/jobs/queries";
import { isTestJob } from "@/lib/platform/test-job";
import { dedupeCalendar, googleTone, isPlatformCopy, type GoogleMatch, type VisitMatch } from "@/lib/jobs-app/calendar-dedupe";
import { placeholderContactName, placeholderContactPhone } from "@/lib/platform/automations/flows";
import { boardGroup } from "@/lib/job-status/map";
import { scheduleSmsHref } from "@/lib/jobs-app/schedule-sms";
import { unscheduledJob, visitIcon, visitIconMark } from "@/lib/jobs-app/calendar-phase2";
import { linkedJobFromDescription } from "@/lib/platform/calendar/own-event";
import { melbourneOffset } from "@/lib/platform/calendar/zone";

export function calendarViewEnabled(env: object = process.env): boolean {
  return (env as { PLATFORM_NATIVE_CALENDAR_VIEW?: string }).PLATFORM_NATIVE_CALENDAR_VIEW === "1";
}

export type CalendarCard = {
  id: string;
  kind: "visit" | "google";
  company: "emoro" | "emporo" | "personal" | "reminder";
  own?: boolean;
  eventId?: string;
  reminderCalendar?: "reminders" | "emoro" | "emporo";
  note?: string;
  accent: string;
  title: string;
  address: string;
  startMs: number;
  endMs: number;
  allDay: boolean;
  tenantName: string;
  tenantPhone: string;
  smsHref: string;
  jobHref: string;
  mapsHref: string;
  icon: string;
};

export type CalendarVisitRow = {
  job_id: string;
  business: string;
  status: string | null;
  contact_state: string | null;
  address: string | null;
  title: string | null;
  tenants: string | null;
  schedule_name: string | null;
  schedule_phone: string | null;
  job_event: string | null;
  scheduled_end: string | null;
  visit_id: string | null;
  visit_date: string | null;
  visit_time: string | null;
  visit_event: string | null;
  position: string | null;
};

export function visitInstant(date: string, time: string): number {
  const day = date.slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) return NaN;
  const clock = /^\d{2}:\d{2}$/.test(time) ? time : "00:00";
  return new Date(`${day}T${clock}:00${melbourneOffset(day)}`).getTime();
}

function clockOf(value: string): string {
  const match = /(\d{2}):(\d{2})/.exec(value);
  return match ? `${match[1]}:${match[2]}` : "";
}

function accent(status: string): string {
  const group = boardGroup(status);
  if (group === "contacting_tenant") return "#d97706";
  if (group === "scheduled") return "#059669";
  if (group === "to_invoice") return "#7c3aed";
  if (group === "bad_debt") return "#dc2626";
  if (group === "in_progress") return "#0f172a";
  return "#64748b";
}

function peopleOf(row: CalendarVisitRow): { name: string; phone: string }[] {
  const linked = (row.tenants ?? "").split("\n").flatMap((line) => {
    const [name = "", phone = ""] = line.split("\t");
    if (!name.trim() && !phone.trim()) return [];
    return [{ name: name.trim(), phone: phone.trim() }];
  });
  if (linked.length > 0) return linked;
  const name = (row.schedule_name ?? "").trim();
  const phone = (row.schedule_phone ?? "").trim();
  return name || phone ? [{ name, phone }] : [];
}

function shownPerson(people: { name: string; phone: string }[]): { name: string; phone: string } {
  const visible = people.find((person) => {
    if (person.name && placeholderContactName(person.name)) return false;
    if (person.phone && placeholderContactPhone(person.phone)) return false;
    return Boolean(person.name || person.phone);
  });
  return visible ?? { name: "", phone: "" };
}

export function cardsFromRows(rows: readonly CalendarVisitRow[], testOnly: boolean): { visits: VisitMatch[]; cards: CalendarCard[] } {
  const visits: VisitMatch[] = [];
  const cards: CalendarCard[] = [];
  const seen = new Set<string>();
  for (const row of rows) {
    const date = (row.visit_date ?? "").slice(0, 10);
    const time = clockOf(row.visit_time ?? "");
    const startMs = visitInstant(date, time);
    if (!Number.isFinite(startMs)) continue;
    const id = (row.visit_id || `${row.job_id}-${date}`).trim();
    if (!id || seen.has(id)) continue;
    seen.add(id);
    const people = peopleOf(row);
    const phones = people.map((person) => person.phone);
    if (row.schedule_phone) phones.push(row.schedule_phone);
    const firstVisit = (row.position ?? "") === "1" || id.startsWith("scheduled:");
    const eventId = (row.visit_event ?? "").trim() || (firstVisit ? (row.job_event ?? "").trim() : "");
    const business = row.business === "emporo" ? "emporo" : "emoro";
    visits.push({ id, eventId, iCalUID: eventId.includes("@") ? eventId : "", startMs, address: row.address ?? "", allDay: !time, company: business });
    if (testOnly && !isTestJob(phones)) continue;
    const person = shownPerson(people);
    const endMs = firstVisit ? endInstant(startMs, row.scheduled_end ?? "", date) : startMs + 60 * 60 * 1000;
    const address = (row.address ?? "").trim();
    cards.push({
      id,
      kind: "visit",
      company: business,
      accent: accent(row.status ?? ""),
      title: address || (row.title ?? "").trim() || "Job",
      address,
      startMs,
      endMs,
      allDay: !time,
      tenantName: person.name,
      tenantPhone: person.phone,
      smsHref: scheduleSmsHref({
        status: row.status ?? "",
        vacant: row.contact_state === "vacant_key_pickup",
        tenantName: person.name,
        tenantEmail: "",
        tenantPhone: person.phone,
        pmName: "",
        pmPhone: "",
        brand: business === "emporo" ? "Emporo Plumbing" : "Emoro Building",
        address,
        jobId: row.job_id,
        business,
      }),
      jobHref: `/jobs/job/${row.job_id}?business=${business}`,
      mapsHref: address ? mapsHref(address) : "",
      icon: visitIconMark(visitIcon(row.status ?? "", `${row.title ?? ""} ${address}`)),
    });
  }
  return { visits, cards };
}

function endInstant(startMs: number, scheduledEnd: string, date: string): number {
  const time = clockOf(scheduledEnd);
  const day = /^\d{4}-\d{2}-\d{2}/.test(scheduledEnd) ? scheduledEnd.slice(0, 10) : date;
  const end = time ? visitInstant(day, time) : NaN;
  return Number.isFinite(end) && end > startMs ? end : startMs + 60 * 60 * 1000;
}

function mapsHref(address: string): string {
  return `https://www.google.com/maps/dir/?api=1&destination=${encodeURIComponent(address)}&travelmode=driving`;
}

/** Company and reminder events, minus a Google copy of a platform visit. Personal events still drop their own copies. */
export function googleCards(visits: readonly VisitMatch[], events: readonly GoogleMatch[]): CalendarCard[] {
  const visible = events.filter((event) => event.calendar === "reminders" || !isPlatformCopy(event, visits));
  const personal = dedupeCalendar(visits, visible.filter((event) => event.calendar === "primary"));
  const company = visible.filter((event) => event.calendar !== "primary");
  return [...company, ...personal].map((event) => {
    const linked = linkedJobFromDescription(event.description ?? "");
    const company = event.calendar === "reminders" ? "reminder" as const : googleTone(event, visits);
    const address = linked?.address || event.location.trim() || (event.summary.includes("_Schedule") ? event.summary.replace(/_Schedule (?:Created|Updated)\s*$/i, "").trim() : "");
    const reminderCalendar = event.calendar === "reminders" || event.calendar === "emoro" || event.calendar === "emporo" ? event.calendar : undefined;
    return {
      id: `g-${event.id}`,
      kind: "google" as const,
      company,
      accent: company === "personal" ? "#94a3b8" : company === "reminder" ? "#0f766e" : "#64748b",
      title: event.summary || address || "Calendar",
      address,
      startMs: event.startMs,
      endMs: event.endMs > event.startMs ? event.endMs : event.startMs + 60 * 60 * 1000,
      allDay: event.allDay,
      tenantName: "",
      tenantPhone: "",
      smsHref: "",
      jobHref: linked?.href ?? "",
      mapsHref: address ? mapsHref(address) : "",
      icon: "",
      own: event.own === true,
      eventId: event.id,
      reminderCalendar: event.own ? reminderCalendar : undefined,
      note: linked?.note ?? (event.description ?? ""),
    };
  });
}

const visitSql = `SELECT v.id AS visit_id, v.job_id, v.visit_date, v.visit_time, v.event_id AS visit_event, v.position::text AS position,
      j.business, COALESCE(j.address, '') AS address, COALESCE(j.title, '') AS title,
      COALESCE(NULLIF(j.status_raw, ''), NULLIF(j.status, ''), '') AS status, COALESCE(j.contact_state, '') AS contact_state,
      COALESCE(j.scheduled_end, '') AS scheduled_end, COALESCE(j.google_calendar_event_id, '') AS job_event,
      COALESCE(j.schedule_contact_name, '') AS schedule_name, COALESCE(j.schedule_contact_phone, '') AS schedule_phone,
      COALESCE((SELECT string_agg(btrim(t.name) || chr(9) || COALESCE(t.phone, ''), E'\\n') FROM platform.job_tenants t WHERE t.job_id = v.job_id), '') AS tenants
    FROM platform.job_visits v
    JOIN platform.jobs j ON j.notion_id = v.job_id
    WHERE v.visit_date >= $1 AND v.visit_date <= $2 AND btrim(v.visit_date) <> ''
    UNION ALL
    SELECT 'scheduled:' || j.notion_id, j.notion_id, substring(j.scheduled_at from 1 for 10),
      CASE WHEN j.scheduled_at ~ '[0-9]{2}:[0-9]{2}' THEN substring(j.scheduled_at from 12 for 5) ELSE '' END,
      COALESCE(j.google_calendar_event_id, ''), '1',
      j.business, COALESCE(j.address, ''), COALESCE(j.title, ''),
      COALESCE(NULLIF(j.status_raw, ''), NULLIF(j.status, ''), ''), COALESCE(j.contact_state, ''),
      COALESCE(j.scheduled_end, ''), COALESCE(j.google_calendar_event_id, ''),
      COALESCE(j.schedule_contact_name, ''), COALESCE(j.schedule_contact_phone, ''),
      COALESCE((SELECT string_agg(btrim(t.name) || chr(9) || COALESCE(t.phone, ''), E'\\n') FROM platform.job_tenants t WHERE t.job_id = j.notion_id), '')
    FROM platform.jobs j
    WHERE substring(j.scheduled_at from 1 for 10) >= $1 AND substring(j.scheduled_at from 1 for 10) <= $2
      AND NOT EXISTS (SELECT 1 FROM platform.job_visits v WHERE v.job_id = j.notion_id AND btrim(v.visit_date) <> '')`;

export type UnscheduledJob = {
  id: string;
  business: "emoro" | "emporo";
  address: string;
  title: string;
  status: string;
  phone: string;
};

const unscheduledSql = `SELECT j.notion_id AS id, j.business, COALESCE(j.address, '') AS address, COALESCE(j.title, '') AS title,
      COALESCE(NULLIF(j.status_raw, ''), NULLIF(j.status, ''), '') AS status, COALESCE(j.scheduled_at, '') AS scheduled,
      COALESCE((SELECT string_agg(COALESCE(t.phone, ''), ',') FROM platform.job_tenants t WHERE t.job_id = j.notion_id), '') AS phones,
      (SELECT count(*) FROM platform.job_visits v WHERE v.job_id = j.notion_id AND btrim(v.visit_date) <> '')::text AS visits
    FROM platform.jobs j
    WHERE COALESCE(j.scheduled_at, '') = ''`;

export async function loadUnscheduled(query: Query, testOnly: boolean): Promise<UnscheduledJob[]> {
  const rows = await query<{ id: string; business: string; address: string; title: string; status: string; scheduled: string; phones: string; visits: string }>(unscheduledSql);
  return rows.flatMap((row) => {
    const phones = (row.phones ?? "").split(",").map((phone) => phone.trim()).filter(Boolean);
    if (testOnly && !isTestJob(phones)) return [];
    if (!unscheduledJob(row.status ?? "", row.scheduled ?? "", Number(row.visits ?? "0"))) return [];
    if (row.business !== "emoro" && row.business !== "emporo") return [];
    return [{
      id: row.id,
      business: row.business,
      address: (row.address ?? "").trim(),
      title: (row.title ?? "").trim(),
      status: row.status ?? "",
      phone: phones[0] ?? "",
    }];
  });
}

export async function loadVisitRows(query: Query, fromDay: string, toDay: string): Promise<CalendarVisitRow[]> {
  return query<CalendarVisitRow>(visitSql, [fromDay, toDay]);
}
