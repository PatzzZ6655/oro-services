import type { Query } from "@/lib/jobs/queries";
import { dailyQueueScope } from "@/lib/jobs-app/daily-queue-scope";
import { isTestJob } from "@/lib/platform/test-job";
import { dedupeCalendar, googleTone, isPlatformCopy, type GoogleMatch, type VisitMatch } from "@/lib/jobs-app/calendar-dedupe";
import { placeholderContactName, placeholderContactPhone } from "@/lib/platform/automations/flows";
import { boardGroup } from "@/lib/job-status/map";
import { scheduleSmsHref } from "@/lib/jobs-app/schedule-sms";
import { unscheduledJob, visitIcon, visitIconMark } from "@/lib/jobs-app/calendar-phase2";
import { linkedJobFromDescription } from "@/lib/platform/calendar/own-event-shared";
import { melbourneOffset } from "@/lib/platform/calendar/zone";
import { mutedSet, mutePhoneKey, type ContactMute } from "@/lib/platform/contacts/mute";
import { isMappedNativeCopy, loadNativeBackupPages } from "@/lib/platform/cutover/native-copy";
import { SQL_JOB_EXCLUDE_STAGE2C_J } from "@/lib/platform/invoices/synthetic-isolation";

export function calendarViewEnabled(env: object = process.env): boolean {
  return (env as { PLATFORM_NATIVE_CALENDAR_VIEW?: string }).PLATFORM_NATIVE_CALENDAR_VIEW === "1";
}

export type CalendarCard = {
  id: string;
  kind: "visit" | "google";
  company: "emoro" | "emporo" | "personal" | "reminder";
  own?: boolean;
  workflowProtected?:boolean;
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
  contacts: CalendarJobContact[];
  smsHref: string;
  jobHref: string;
  mapsHref: string;
  icon: string;
};

export type CalendarJobContact = {
  name: string;
  phone: string;
  role?: string;
  note?: string;
};

export type CalendarVisitRow = {
  job_id: string;
  business: string;
  status: string | null;
  contact_state: string | null;
  address: string | null;
  title: string | null;
  tenants: string | null;
  contacts?: string | null;
  contact_party?: string | null;
  customer_name?: string | null;
  customer_phone?: string | null;
  muted_phones?: string | null;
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

type ListedPerson = { name: string; phone: string; role: string; note: string };

function parsePeople(blob: string, fallbackRole: string, withRole = false): ListedPerson[] {
  return (blob ?? "").split("\n").flatMap((line) => {
    const [name = "", phone = "", role = "", note = ""] = line.split("\t");
    if (!name.trim() && !phone.trim()) return [];
    return [{
      name: name.trim(),
      phone: phone.trim(),
      role: (withRole ? role : fallbackRole).trim().toLowerCase() || fallbackRole,
      note: withRole ? note.trim() : "",
    }];
  });
}

function muteList(row: CalendarVisitRow): ContactMute[] {
  return (row.muted_phones ?? "").split(",").flatMap((value) => {
    const phone = value.trim();
    return phone ? [{ kind: "phone" as const, value: phone }] : [];
  });
}

function livePhone(phone: string, muted: Set<string>): string {
  const trimmed = phone.trim();
  if (!trimmed || placeholderContactPhone(trimmed)) return "";
  const key = mutePhoneKey(trimmed);
  if (key && muted.has(key)) return "";
  return trimmed;
}

function livePeople(people: readonly ListedPerson[], muted: Set<string>): CalendarJobContact[] {
  const seen = new Set<string>();
  const list: CalendarJobContact[] = [];
  for (const person of people) {
    if (person.name && placeholderContactName(person.name)) continue;
    if (person.phone && !livePhone(person.phone, muted)) continue;
    const phone = livePhone(person.phone, muted);
    const name = person.name.trim();
    if (!name && !phone) continue;
    const key = mutePhoneKey(phone) || name.toLocaleLowerCase();
    if (!key || seen.has(key)) continue;
    seen.add(key);
    const item: CalendarJobContact = { name, phone };
    if (person.role === "other") {
      item.role = "other";
      if (person.note) item.note = person.note;
    }
    list.push(item);
  }
  return list;
}

function callable(people: readonly CalendarJobContact[]): CalendarJobContact[] {
  return people.filter((person) => person.phone);
}

function vacantJob(row: CalendarVisitRow): boolean {
  const party = (row.contact_party ?? "").trim().toLowerCase();
  return row.contact_state === "vacant_key_pickup" || party === "vacant";
}

function ownerDirect(row: CalendarVisitRow): boolean {
  const party = (row.contact_party ?? "").trim().toLowerCase();
  return party === "landlord" || party === "owner";
}

function customerPerson(row: CalendarVisitRow): ListedPerson[] {
  const name = (row.customer_name ?? "").trim();
  const phone = (row.customer_phone ?? "").trim();
  return name || phone ? [{ name, phone, role: "customer", note: "" }] : [];
}

function schedulePerson(row: CalendarVisitRow): ListedPerson[] {
  const name = (row.schedule_name ?? "").trim();
  const phone = (row.schedule_phone ?? "").trim();
  return name || phone ? [{ name, phone, role: "tenant", note: "" }] : [];
}

function uniqueContacts(people: readonly CalendarJobContact[]): CalendarJobContact[] {
  const seen = new Set<string>();
  const list: CalendarJobContact[] = [];
  for (const person of people) {
    const key = mutePhoneKey(person.phone) || person.name.trim().toLocaleLowerCase();
    if (!key || seen.has(key)) continue;
    seen.add(key);
    list.push(person);
  }
  return list;
}

/** Temporary contacts first, then the existing tenant / owner / PM fallback. One row per phone. */
export function calendarJobContacts(row: CalendarVisitRow): CalendarJobContact[] {
  const muted = mutedSet(muteList(row), "phone");
  const linked = parsePeople(row.contacts ?? "", "tenant", true);
  const temporary = livePeople(linked.filter((person) => person.role === "other"), muted);
  const tenants = livePeople([
    ...parsePeople(row.tenants ?? "", "tenant"),
    ...linked.filter((person) => person.role === "tenant" || person.role === ""),
  ], muted);
  const owners = livePeople(linked.filter((person) => person.role === "owner"), muted);
  const customer = livePeople(customerPerson(row), muted);
  const schedule = livePeople(schedulePerson(row), muted);
  const pick = (...groups: CalendarJobContact[][]) => {
    for (const group of groups) {
      if (callable(group).length > 0) return group;
    }
    return groups.find((group) => group.length > 0) ?? [];
  };
  const fallback = vacantJob(row)
    ? pick(customer, owners, schedule)
    : ownerDirect(row)
      ? pick(owners, customer, tenants, schedule)
      : pick(tenants, owners, schedule, customer);
  return uniqueContacts([...temporary, ...fallback]);
}

function rawPhones(row: CalendarVisitRow): string[] {
  return [
    ...parsePeople(row.tenants ?? "", "tenant").map((person) => person.phone),
    ...parsePeople(row.contacts ?? "", "tenant", true).map((person) => person.phone),
    (row.schedule_phone ?? "").trim(),
    (row.customer_phone ?? "").trim(),
  ].filter(Boolean);
}

function shownPerson(people: { name: string; phone: string }[]): { name: string; phone: string } {
  const visible = people.find((person) => person.phone) ?? people.find((person) => person.name);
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
    const contacts = calendarJobContacts(row);
    const permanent = contacts.filter((contact) => contact.role !== "other");
    const phones = rawPhones(row);
    const firstVisit = (row.position ?? "") === "1" || id.startsWith("scheduled:");
    const eventId = (row.visit_event ?? "").trim() || (firstVisit ? (row.job_event ?? "").trim() : "");
    const business = row.business === "emporo" ? "emporo" : "emoro";
    visits.push({ id, eventId, iCalUID: eventId.includes("@") ? eventId : "", startMs, address: row.address ?? "", allDay: !time, company: business });
    if (testOnly && !isTestJob(phones)) continue;
    const person = shownPerson(permanent);
    const vacant = vacantJob(row);
    const pm = livePeople(customerPerson(row), mutedSet(muteList(row), "phone"))[0] ?? { name: "", phone: "" };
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
      contacts,
      smsHref: scheduleSmsHref({
        status: row.status ?? "",
        vacant,
        tenantName: vacant ? "" : person.name,
        tenantEmail: "",
        tenantPhone: vacant ? "" : person.phone,
        pmName: pm.name,
        pmPhone: pm.phone,
        brand: business === "emporo" ? "Emporo Plumbing" : "Emoro Building",
        address,
        jobId: row.job_id,
        business,
        tenants: vacant ? undefined : callable(permanent),
        temporaryContacts: contacts.filter((contact) => contact.role === "other"),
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
      contacts: [],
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
      COALESCE(j.contact_party, '') AS contact_party,
      COALESCE(j.scheduled_end, '') AS scheduled_end, COALESCE(j.google_calendar_event_id, '') AS job_event,
      COALESCE(j.schedule_contact_name, '') AS schedule_name, COALESCE(j.schedule_contact_phone, '') AS schedule_phone,
      COALESCE(cust.name, '') AS customer_name, COALESCE(cust.phone, '') AS customer_phone,
      COALESCE((SELECT string_agg(btrim(t.name) || chr(9) || COALESCE(t.phone, ''), E'\\n') FROM platform.job_tenants t WHERE t.job_id = v.job_id), '') AS tenants,
      COALESCE((SELECT string_agg(btrim(ct.name) || chr(9) || COALESCE(ct.phone, '') || chr(9) || COALESCE(jc.role, '') || chr(9) || replace(replace(COALESCE(jc.note, ''), chr(9), ' '), chr(10), ' '), E'\\n')
        FROM platform.job_contacts jc JOIN platform.contacts ct ON ct.notion_id = jc.contact_id
        WHERE jc.job_id = v.job_id AND jc.role IN ('tenant', 'owner', 'other')), '') AS contacts
    FROM platform.job_visits v
    JOIN platform.jobs j ON j.notion_id = v.job_id
    LEFT JOIN platform.contacts cust ON cust.notion_id = j.customer_id
    WHERE v.visit_date >= $1 AND v.visit_date <= $2 AND btrim(v.visit_date) <> ''
    UNION ALL
    SELECT 'scheduled:' || j.notion_id, j.notion_id, substring(j.scheduled_at from 1 for 10),
      CASE WHEN j.scheduled_at ~ '[0-9]{2}:[0-9]{2}' THEN substring(j.scheduled_at from 12 for 5) ELSE '' END,
      COALESCE(j.google_calendar_event_id, ''), '1',
      j.business, COALESCE(j.address, ''), COALESCE(j.title, ''),
      COALESCE(NULLIF(j.status_raw, ''), NULLIF(j.status, ''), ''), COALESCE(j.contact_state, ''),
      COALESCE(j.contact_party, ''),
      COALESCE(j.scheduled_end, ''), COALESCE(j.google_calendar_event_id, ''),
      COALESCE(j.schedule_contact_name, ''), COALESCE(j.schedule_contact_phone, ''),
      COALESCE(cust.name, ''), COALESCE(cust.phone, ''),
      COALESCE((SELECT string_agg(btrim(t.name) || chr(9) || COALESCE(t.phone, ''), E'\\n') FROM platform.job_tenants t WHERE t.job_id = j.notion_id), ''),
      COALESCE((SELECT string_agg(btrim(ct.name) || chr(9) || COALESCE(ct.phone, '') || chr(9) || COALESCE(jc.role, '') || chr(9) || replace(replace(COALESCE(jc.note, ''), chr(9), ' '), chr(10), ' '), E'\\n')
        FROM platform.job_contacts jc JOIN platform.contacts ct ON ct.notion_id = jc.contact_id
        WHERE jc.job_id = j.notion_id AND jc.role IN ('tenant', 'owner', 'other')), '')
    FROM platform.jobs j
    LEFT JOIN platform.contacts cust ON cust.notion_id = j.customer_id
    WHERE substring(j.scheduled_at from 1 for 10) >= $1 AND substring(j.scheduled_at from 1 for 10) <= $2
      AND ${SQL_JOB_EXCLUDE_STAGE2C_J}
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
      COALESCE(c.name, '') AS customer,
      COALESCE(NULLIF(j.status_raw, ''), NULLIF(j.status, ''), '') AS status, COALESCE(j.scheduled_at, '') AS scheduled,
      COALESCE((SELECT string_agg(COALESCE(t.phone, ''), ',') FROM platform.job_tenants t WHERE t.job_id = j.notion_id), '') AS phones,
      (SELECT count(*) FROM platform.job_visits v WHERE v.job_id = j.notion_id AND btrim(v.visit_date) <> '')::text AS visits
    FROM platform.jobs j
    LEFT JOIN platform.contacts c ON c.notion_id = j.customer_id
    WHERE COALESCE(j.scheduled_at, '') = ''
      AND COALESCE(j.inactive, false) = false
      AND ${SQL_JOB_EXCLUDE_STAGE2C_J}`;

export async function loadUnscheduled(query: Query, testOnly: boolean): Promise<UnscheduledJob[]> {
  const rows = await query<{ id: string; business: string; address: string; title: string; customer: string; status: string; scheduled: string; phones: string; visits: string }>(unscheduledSql);
  const backupPages = await loadNativeBackupPages(query);
  return rows.flatMap((row) => {
    if (isMappedNativeCopy(row.id, backupPages)) return [];
    const phones = (row.phones ?? "").split(",").map((phone) => phone.trim()).filter(Boolean);
    if (testOnly && !isTestJob(phones)) return [];
    if (!testOnly && dailyQueueScope({title: row.title, customer: row.customer, address: row.address, status: row.status}) !== "work") return [];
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
  const rows = await query<CalendarVisitRow>(visitSql, [fromDay, toDay]);
  const backupPages = await loadNativeBackupPages(query);
  return rows.filter((row) => !isMappedNativeCopy(row.job_id, backupPages));
}
