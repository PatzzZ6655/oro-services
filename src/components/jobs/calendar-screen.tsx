"use client";

import type { DragEvent } from "react";
import Link from "next/link";
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { CalendarDays, Check, EyeOff, Menu, PenLine, Search, X } from "lucide-react";
import { JobsClientError, getJobs, postJobs } from "@/components/jobs/api";
import { ActionHint } from "@/components/jobs/action-hint";
import { DeskNav } from "@/components/jobs/desk-nav";
import { CalendarJobMenu, JobPressButton } from "@/components/jobs/calendar-job-menu";
import { Screen, dateTimeFieldClass, fieldClass, webPageLinkProps } from "@/components/jobs/ui";
import type { CalendarCard, UnscheduledJob } from "@/lib/jobs-app/calendar-feed";
import { calendarDropDay, calendarDropStart } from "@/lib/jobs-app/calendar-drag";
import { calendarCallHref, calendarDisplayPhone, calendarMenuJob, type CalendarMenuJob } from "@/lib/jobs-app/calendar-menu";
import { TemporaryBadge } from "@/components/jobs/temporary-badge";
import { CallReturnPrompt, StepTriggerPrompt, writeCallPending } from "@/components/jobs/step-trigger";
import { calendarChangeStepKey } from "@/lib/jobs-app/step-library";
import { overlapLayout } from "@/lib/jobs-app/calendar-overlap";
import { travelGaps, type DayWeather } from "@/lib/jobs-app/calendar-phase2";
import { actionHint, calendarBadgeLabel } from "@/lib/job-action-hints";
import { applyCalendarBadge, calendarBadgeSupported, calendarHomeScreenApp, enableCalendarBadge } from "@/lib/jobs-app/calendar-badge";
import { calendarCompanyFill, calendarQueryMatch, calendarSources, durationLabel, holidayVisible, isoWeekNumber, melbourneGmtLabel, readHiddenCalendars, writeHiddenCalendars, type CalendarSource } from "@/lib/jobs-app/calendar-layout";
import { slotChoiceHint, slotChoiceLabel, slotChoices, slotConfirmLine, slotStatusLine, type SlotChoice, type SlotSituation } from "@/lib/job-status/slot-ask";
import { plusHour, reminderCalendarChoices, type ReminderCalendarKey } from "@/lib/platform/calendar/own-event-shared";
import { melbourneOffset } from "@/lib/platform/calendar/zone";

type View = "agenda" | "month" | "week" | "3" | "2" | "1";

const views: { id: View; label: string; days: number }[] = [
  { id: "agenda", label: "Agenda", days: 14 },
  { id: "month", label: "Month", days: 42 },
  { id: "week", label: "Week", days: 7 },
  { id: "3", label: "3 day", days: 3 },
  { id: "2", label: "2 day", days: 2 },
  { id: "1", label: "Day", days: 1 },
];

const companyFill = calendarCompanyFill;

type HolidayMark = { day: string; name: string; source?: "vic" | "china" };
type SlotJob = { id: string; business: "emoro" | "emporo"; address: string; tenant: string; status: string; phone: string; email: string; pmEmail: string };
type SlotDraft = {
  date: string;
  start: string;
  end: string;
  title: string;
  note: string;
  calendar: ReminderCalendarKey;
  job: SlotJob | null;
  situation: SlotSituation | null;
  when: string;
  choice: SlotChoice;
  confirm: boolean;
  confirmDelete: boolean;
  eventId: string;
};
type DragPayload = { kind: "job" | "visit" | "reminder"; id: string; business?: "emoro" | "emporo"; eventId?: string; calendar?: ReminderCalendarKey; title?: string; note?: string; address?: string; start?: string; end?: string };

function melbourneDay(ms: number): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Australia/Melbourne", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(ms));
}

function addDays(day: string, count: number): string {
  const [year, month, date] = day.split("-").map(Number);
  return new Date(Date.UTC(year, month - 1, date + count)).toISOString().slice(0, 10);
}

function addMonths(day: string, count: number): string {
  const [year, month, date] = day.split("-").map(Number);
  const next = new Date(Date.UTC(year, month - 1 + count, 1));
  const last = new Date(Date.UTC(next.getUTCFullYear(), next.getUTCMonth() + 1, 0)).getUTCDate();
  return new Date(Date.UTC(next.getUTCFullYear(), next.getUTCMonth(), Math.min(date, last))).toISOString().slice(0, 10);
}

function weekdayIndex(day: string): number {
  return new Date(`${day}T00:00:00Z`).getUTCDay();
}

function mondayOf(day: string): string {
  return addDays(day, -((weekdayIndex(day) + 6) % 7));
}

function monthDays(day: string): string[] {
  const first = `${day.slice(0, 7)}-01`;
  const start = mondayOf(first);
  return Array.from({ length: 42 }, (_, index) => addDays(start, index));
}

function clock(ms: number): string {
  return new Intl.DateTimeFormat("en-AU", { timeZone: "Australia/Melbourne", hour: "numeric", minute: "2-digit" }).format(new Date(ms));
}

function movedEnd(start: string, from = "", to = ""): string {
  if (!/^\d{2}:\d{2}$/.test(start) || !/^\d{2}:\d{2}$/.test(from) || !/^\d{2}:\d{2}$/.test(to)) return plusHour(start);
  const mins = (value: string) => Number(value.slice(0, 2)) * 60 + Number(value.slice(3));
  const duration = mins(to) - mins(from);
  const span = duration > 0 ? duration : 60;
  const next = (mins(start) + span) % (24 * 60);
  return `${String(Math.floor(next / 60)).padStart(2, "0")}:${String(next % 60).padStart(2, "0")}`;
}

function timeValue(ms: number): string {
  const parts = new Intl.DateTimeFormat("en-AU", { timeZone: "Australia/Melbourne", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).formatToParts(new Date(ms));
  const hour = parts.find((part) => part.type === "hour")?.value ?? "09";
  const minute = parts.find((part) => part.type === "minute")?.value ?? "00";
  return `${hour === "24" ? "00" : hour}:${minute}`;
}

function dayLabel(day: string): string {
  return new Intl.DateTimeFormat("en-AU", { timeZone: "UTC", weekday: "short", day: "numeric" }).format(new Date(`${day}T00:00:00Z`));
}

function monthTitle(day: string): string {
  return new Intl.DateTimeFormat("en-AU", { timeZone: "UTC", month: "long" }).format(new Date(`${day}T00:00:00Z`));
}

function rangeLabel(view: View, anchor: string, days: string[]): string {
  if (view === "month") {
    return new Intl.DateTimeFormat("en-AU", { timeZone: "UTC", month: "long", year: "numeric" }).format(new Date(`${anchor}T00:00:00Z`));
  }
  const first = days[0] ?? anchor;
  const last = days[days.length - 1] ?? first;
  const format = new Intl.DateTimeFormat("en-AU", { timeZone: "UTC", month: "short", day: "numeric" });
  if (first.slice(0, 7) === last.slice(0, 7)) {
    return new Intl.DateTimeFormat("en-AU", { timeZone: "UTC", month: "long", year: "numeric" }).format(new Date(`${first}T00:00:00Z`));
  }
  return `${format.format(new Date(`${first}T00:00:00Z`))} – ${format.format(new Date(`${last}T00:00:00Z`))}`;
}

function subscribeWide(onStoreChange: () => void) {
  const media = window.matchMedia("(min-width: 1100px)");
  media.addEventListener("change", onStoreChange);
  return () => media.removeEventListener("change", onStoreChange);
}

function wideCalendar(): boolean {
  return window.matchMedia("(min-width: 1100px)").matches;
}

function melbourneMinutes(ms: number): number {
  const parts = new Intl.DateTimeFormat("en-AU", { timeZone: "Australia/Melbourne", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).formatToParts(new Date(ms));
  return Number(parts.find((part) => part.type === "hour")?.value ?? 0) * 60 + Number(parts.find((part) => part.type === "minute")?.value ?? 0);
}

export function CalendarScreen() {
  const today = melbourneDay(Date.now());
  const [anchor, setAnchor] = useState(today);
  const [view, setView] = useState<View>("3");
  const [zoom, setZoom] = useState(56);
  const [cards, setCards] = useState<CalendarCard[]>([]);
  const [tray, setTray] = useState<UnscheduledJob[]>([]);
  const [weather, setWeather] = useState<DayWeather[]>([]);
  const [picked, setPicked] = useState("");
  const [note, setNote] = useState("");
  const [open, setOpen] = useState<CalendarCard | null>(null);
  const [menu, setMenu] = useState<CalendarMenuJob | null>(null);
  const [holidays, setHolidays] = useState<HolidayMark[]>([]);
  const [draft, setDraft] = useState<SlotDraft | null>(null);
  const [found, setFound] = useState<SlotJob[]>([]);
  const [refreshing, setRefreshing] = useState(false);
  const [now, setNow] = useState(() => Date.now());
  const [phoneMenu, setPhoneMenu] = useState(false);
  const [manageOpen, setManageOpen] = useState(false);
  const [searchOpen, setSearchOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [hidden, setHidden] = useState<CalendarSource[]>(() => readHiddenCalendars());
  const [badgeNote, setBadgeNote] = useState("");
  const [calendarPrompt, setCalendarPrompt] = useState<{ jobId: string; business: "emoro" | "emporo"; status: string; stepKey: string } | null>(null);
  const [callJob, setCallJob] = useState<{ jobId: string; business: "emoro" | "emporo" } | null>(null);
  useEffect(() => {
    const reveal = () => {
      try {
        for (let index = 0; index < sessionStorage.length; index += 1) {
          const key = sessionStorage.key(index) ?? "";
          if (!key.startsWith("oro.callReturn.")) continue;
          const parsed = JSON.parse(sessionStorage.getItem(key) || "null") as { jobId?: string; business?: string } | null;
          if (parsed?.jobId && (parsed.business === "emoro" || parsed.business === "emporo")) setCallJob({ jobId: parsed.jobId, business: parsed.business });
        }
      } catch {
        // Calendar still works without the call prompt.
      }
    };
    const onVisible = () => {
      if (document.visibilityState === "visible") reveal();
    };
    document.addEventListener("visibilitychange", onVisible);
    window.addEventListener("pageshow", reveal);
    window.addEventListener("focus", reveal);
    return () => {
      document.removeEventListener("visibilitychange", onVisible);
      window.removeEventListener("pageshow", reveal);
      window.removeEventListener("focus", reveal);
    };
  }, []);
  const wide = useSyncExternalStore(subscribeWide, wideCalendar, () => false);
  const grid = useRef<HTMLDivElement>(null);
  const gesture = useRef({ x: 0, y: 0, pinch: 0, pinched: false });
  const span = views.find((item) => item.id === view)?.days ?? 3;
  const days = useMemo(() => {
    if (view === "month") return monthDays(anchor);
    if (view === "week") return Array.from({ length: 7 }, (_, index) => addDays(mondayOf(anchor), index));
    return Array.from({ length: span }, (_, index) => addDays(anchor, index));
  }, [anchor, span, view]);
  const timed = view !== "agenda" && view !== "month";

  const load = useCallback(async () => {
    const from = new Date(`${days[0]}T00:00:00${melbourneOffset(days[0] ?? today)}`).toISOString();
    const last = addDays(days[days.length - 1] ?? anchor, 1);
    const to = new Date(`${last}T00:00:00${melbourneOffset(last)}`).toISOString();
    try {
      const body = await getJobs<{ enabled: boolean; visits: CalendarCard[]; google: CalendarCard[]; unscheduled?: UnscheduledJob[]; weather?: DayWeather[]; holidays?: HolidayMark[]; googleError: string }>(`/jobs/api/calendar?from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}`);
      if (!body.enabled) {
        setNote("Calendar view is off.");
        setCards([]);
        setTray([]);
        return;
      }
      setNote(body.googleError);
      setTray(body.unscheduled ?? []);
      setWeather(body.weather ?? []);
      setHolidays(body.holidays ?? []);
      setCards([...body.visits, ...body.google].sort((left, right) => left.startMs - right.startMs));
    } catch (reason) {
      setNote(reason instanceof JobsClientError ? reason.message : "The calendar could not be read.");
    }
  }, [anchor, days]);

  useEffect(() => {
    const timer = window.setTimeout(() => void load(), 0);
    return () => window.clearTimeout(timer);
  }, [load]);

  useEffect(() => {
    const html = document.documentElement;
    const body = document.body;
    const previousHtml = html.style.overscrollBehaviorY;
    const previousBody = body.style.overscrollBehaviorY;
    html.style.overscrollBehaviorY = "none";
    body.style.overscrollBehaviorY = "none";
    return () => {
      html.style.overscrollBehaviorY = previousHtml;
      body.style.overscrollBehaviorY = previousBody;
    };
  }, []);

  async function refresh() {
    setRefreshing(true);
    try {
      await load();
    } finally {
      setRefreshing(false);
    }
  }

  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 30_000);
    return () => window.clearInterval(timer);
  }, []);

  useEffect(() => {
    const update = () => {
      if (document.visibilityState === "hidden") return;
      if (calendarBadgeSupported()) void applyCalendarBadge();
    };
    update();
    document.addEventListener("visibilitychange", update);
    window.addEventListener("pageshow", update);
    return () => {
      document.removeEventListener("visibilitychange", update);
      window.removeEventListener("pageshow", update);
    };
  }, []);

  async function turnOnBadge() {
    const ok = await enableCalendarBadge();
    if (ok) {
      setBadgeNote("Today’s date is on the home-screen icon.");
      return;
    }
    setBadgeNote(calendarHomeScreenApp() ? "The date badge could not be set on this device." : "Open ORO Calendar from the home screen to put today’s date on the icon.");
  }

  function toggleSource(id: CalendarSource) {
    setHidden((current) => {
      const next = current.includes(id) ? current.filter((item) => item !== id) : [...current, id];
      writeHiddenCalendars(next);
      return next;
    });
  }

  function move(direction: number) {
    setAnchor((current) => (view === "month" ? addMonths(current, direction) : addDays(current, direction * span)));
    setOpen(null);
  }

  function changeZoom(next: number) {
    setZoom(Math.min(480, Math.max(8, Math.round(next))));
  }

  useEffect(() => {
    const node = grid.current;
    if (!node) return;
    const start = (event: TouchEvent) => {
      if (event.touches.length === 2) {
        const [a, b] = [event.touches[0], event.touches[1]];
        gesture.current.pinch = Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY);
      } else if (event.touches[0]) {
        gesture.current = { x: event.touches[0].clientX, y: event.touches[0].clientY, pinch: 0, pinched: false };
      }
    };
    const moveTouch = (event: TouchEvent) => {
      if (event.touches.length === 2 && gesture.current.pinch) {
        event.preventDefault();
        const [a, b] = [event.touches[0], event.touches[1]];
        const next = Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY);
        const ratio = next / gesture.current.pinch;
        if (ratio > 1.08 || ratio < 0.92) {
          gesture.current.pinched = true;
          setZoom((current) => Math.min(480, Math.max(8, Math.round(current * ratio))));
          gesture.current.pinch = next;
        }
      }
    };
    const end = (event: TouchEvent) => {
      const touch = event.changedTouches[0];
      if (touch && gesture.current.x && !gesture.current.pinched && event.touches.length === 0) {
        const dx = touch.clientX - gesture.current.x;
        const dy = touch.clientY - gesture.current.y;
        if (Math.abs(dx) > 56 && Math.abs(dx) > Math.abs(dy) * 1.4) move(dx < 0 ? 1 : -1);
      }
      gesture.current = { x: 0, y: 0, pinch: 0, pinched: false };
    };
    node.addEventListener("touchstart", start, { passive: true });
    node.addEventListener("touchmove", moveTouch, { passive: false });
    node.addEventListener("touchend", end);
    return () => {
      node.removeEventListener("touchstart", start);
      node.removeEventListener("touchmove", moveTouch);
      node.removeEventListener("touchend", end);
    };
  }, [view, span, wide]);

  function blankDraft(date: string, start: string, job: SlotJob | null = null): SlotDraft {
    return { date, start, end: plusHour(start), title: job?.address || "", note: "", calendar: "reminders", job, situation: null, when: "", choice: "remind", confirm: false, confirmDelete: false, eventId: "" };
  }

  async function attachJob(next: SlotDraft, job: SlotJob) {
    setDraft({ ...next, job, situation: null, choice: "remind", confirm: false });
    try {
      const facts = await getJobs<{ situation: SlotSituation; when: string; line: string; address: string; status: string; phone: string; tenantName: string; tenantEmail: string; pmEmail: string }>(`/jobs/api/calendar?slot=${encodeURIComponent(job.id)}&business=${job.business}`);
      setDraft((current) => current && current.job?.id === job.id ? {
        ...current,
        situation: facts.situation,
        when: facts.when,
        choice: "remind",
        confirm: false,
        job: { ...job, address: facts.address || job.address, status: facts.status || job.status, phone: facts.phone || job.phone, tenant: facts.tenantName || job.tenant, email: facts.tenantEmail, pmEmail: facts.pmEmail },
      } : current);
    } catch (reason) {
      setNote(reason instanceof JobsClientError ? reason.message : "The job could not be read.");
    }
  }

  function openSlot(date: string, start: string, job: SlotJob | null) {
    const next = blankDraft(date, start, job);
    setOpen(null);
    setDraft(next);
    if (job) void attachJob(next, job);
  }

  function jobFromTray(id: string): SlotJob | null {
    const job = tray.find((item) => item.id === id);
    if (!job) return null;
    return { id: job.id, business: job.business, address: job.address, tenant: "", status: job.status, phone: job.phone, email: "", pmEmail: "" };
  }

  function jobFromCard(card: CalendarCard): SlotJob | null {
    const match = card.jobHref.match(/\/jobs\/job\/([^?]+)\?business=(emoro|emporo)/);
    if (!match) return null;
    return { id: decodeURIComponent(match[1]!), business: match[2] as "emoro" | "emporo", address: card.address, tenant: card.tenantName, status: "", phone: card.tenantPhone, email: "", pmEmail: "" };
  }

  function readDrag(event: DragEvent<HTMLElement>): DragPayload | null {
    const raw = event.dataTransfer.getData("application/x-oro-drag") || event.dataTransfer.getData("text/plain");
    if (!raw) return picked ? { kind: "job", id: picked } : null;
    try {
      const parsed = JSON.parse(raw) as DragPayload;
      if (parsed.kind === "job" || parsed.kind === "visit" || parsed.kind === "reminder") return parsed;
    } catch {
      if (raw) return { kind: "job", id: raw };
    }
    return null;
  }

  function hourFromDrop(event: DragEvent<HTMLElement>, timedDrop: boolean): string {
    const rect = event.currentTarget.getBoundingClientRect();
    return calendarDropStart(event.clientY, rect.top, rect.height, timedDrop);
  }

  function dropPayload(day: string, start: string, payload: DragPayload) {
    if (payload.kind === "reminder") {
      void moveReminder(payload, day, start);
      return;
    }
    const job = payload.kind === "visit" && payload.business ? { id: payload.id, business: payload.business, address: payload.address || "", tenant: "", status: "", phone: "", email: "", pmEmail: "" } : jobFromTray(payload.id);
    openSlot(day, start, job);
  }

  function dropTrayAt(jobId: string, clientX: number, clientY: number) {
    const hit = document.elementFromPoint(clientX, clientY)?.closest("[data-drop-day]");
    if (!(hit instanceof HTMLElement)) return;
    const target = calendarDropDay(hit.dataset.dropDay, hit.dataset.dropTimed);
    if (!target) return;
    const rect = hit.getBoundingClientRect();
    dropPayload(target.day, calendarDropStart(clientY, rect.top, rect.height, target.timed), { kind: "job", id: jobId });
  }

  async function moveReminder(payload: DragPayload, day: string, start: string) {
    if (!payload.eventId || !payload.calendar) return;
    setNote("Moving the reminder");
    try {
      await postJobs("/jobs/api/calendar", {
        mode: "reminder",
        action: "move",
        eventId: payload.eventId,
        calendar: payload.calendar,
        title: payload.title || "Reminder",
        date: day,
        start,
        end: movedEnd(start, payload.start, payload.end),
        note: payload.note || "",
        address: payload.address || "",
      });
      setNote("Saved on the calendar. Nobody was notified.");
      await load();
    } catch (reason) {
      setNote(reason instanceof JobsClientError ? reason.message : "The reminder was not moved.");
    }
  }

  function dropOn(day: string, event: DragEvent<HTMLElement>, timedDrop: boolean) {
    event.preventDefault();
    const payload = readDrag(event);
    if (!payload) return;
    dropPayload(day, hourFromDrop(event, timedDrop), payload);
  }

  function showMenu(job: CalendarMenuJob) {
    setOpen(null);
    setDraft(null);
    setMenu(job);
  }

  function menuFromCard(card: CalendarCard): CalendarMenuJob | null {
    if(card.workflowProtected)return null;
    return calendarMenuJob({
      jobHref: card.jobHref,
      address: card.address,
      title: card.title,
      contacts: card.contacts?.length ? card.contacts : card.tenantPhone || card.tenantName ? [{ name: card.tenantName, phone: card.tenantPhone }] : [],
      smsHref: card.smsHref,
    });
  }

  function showCard(card: CalendarCard) {
    setMenu(null);
    if (card.own && card.eventId && card.reminderCalendar) {
      const job = jobFromCard(card);
      setOpen(null);
      setDraft({
        date: melbourneDay(card.startMs),
        start: timeValue(card.startMs),
        end: timeValue(card.endMs),
        title: card.title,
        note: card.note || "",
        calendar: card.reminderCalendar,
        job,
        situation: null,
        when: "",
        choice: "remind",
        confirm: false,
        confirmDelete: false,
        eventId: card.eventId,
      });
      if (job) void attachJob({
        date: melbourneDay(card.startMs),
        start: timeValue(card.startMs),
        end: timeValue(card.endMs),
        title: card.title,
        note: card.note || "",
        calendar: card.reminderCalendar,
        job,
        situation: null,
        when: "",
        choice: "remind",
        confirm: false,
        confirmDelete: false,
        eventId: card.eventId,
      }, job);
      return;
    }
    setDraft(null);
    setOpen(card);
  }

  function startDrag(event: DragEvent<HTMLElement>, card: CalendarCard) {
    const reminder: DragPayload | null = card.own && card.eventId && card.reminderCalendar
      ? { kind: "reminder", id: card.eventId, eventId: card.eventId, calendar: card.reminderCalendar, title: card.title, note: card.note, address: card.address, start: timeValue(card.startMs), end: timeValue(card.endMs) }
      : null;
    const job = jobFromCard(card);
    const payload: DragPayload | null = reminder ?? (card.kind === "visit" && job ? { kind: "visit", id: job.id, business: job.business, address: card.address } : null);
    if (!payload) return;
    const raw = JSON.stringify(payload);
    event.dataTransfer.setData("application/x-oro-drag", raw);
    event.dataTransfer.setData("text/plain", raw);
  }

  async function searchJobs(query: string) {
    try {
      const body = await getJobs<{ jobs?: SlotJob[] }>(`/jobs/api/schedule?q=${encodeURIComponent(query)}`);
      setFound((body.jobs ?? []).flatMap((job) => job.business === "emoro" || job.business === "emporo" ? [{ ...job, phone: "", email: "", pmEmail: "", tenant: job.tenant || "" }] : []));
    } catch {
      setFound([]);
    }
  }

  async function confirmDraft() {
    if (!draft) return;
    const booking = !draft.eventId && draft.job && draft.situation && draft.choice !== "remind";
    try {
      if (!booking) {
        if (!draft.title.trim()) {
          setNote("Add a title.");
          return;
        }
        await postJobs("/jobs/api/calendar", {
          mode: "reminder",
          action: draft.eventId ? "save" : "save",
          eventId: draft.eventId,
          calendar: draft.calendar,
          title: draft.title,
          date: draft.date,
          start: draft.start,
          end: draft.end,
          note: draft.note,
          address: draft.job?.address || "",
          jobId: draft.choice === "remind" ? draft.job?.id || "" : "",
          business: draft.choice === "remind" ? draft.job?.business || "" : "",
        });
        setNote("Saved on the calendar. Nobody was notified.");
      } else if (draft.job) {
        const action = draft.choice === "change" ? "change" : draft.choice === "add" ? "add" : "book";
        await postJobs("/jobs/api/schedule", {
          jobId: draft.job.id,
          business: draft.job.business,
          action,
          date: draft.date,
          time: draft.start,
          notify: true,
          phone: draft.job.phone,
          address: draft.job.address,
          tenantName: draft.job.tenant,
          tenantEmail: draft.job.email,
          pmEmail: draft.job.pmEmail,
          currentStatus: draft.job.status,
        });
        setNote("The time was saved through Schedule.");
        setCalendarPrompt({
          jobId: draft.job.id,
          business: draft.job.business,
          status: draft.job.status,
          stepKey: calendarChangeStepKey(action, draft.choice === "change" ? 1 : 0, /quot/i.test(draft.job.status)),
        });
      }
      setDraft(null);
      setPicked("");
      await load();
    } catch (reason) {
      setNote(reason instanceof JobsClientError ? reason.message : "That was not saved.");
    }
  }

  async function deleteDraft() {
    if (!draft?.eventId) return;
    try {
      await postJobs("/jobs/api/calendar", { mode: "reminder", action: "delete", eventId: draft.eventId, calendar: draft.calendar });
      setDraft(null);
      setNote("The reminder was deleted. Nobody was notified.");
      await load();
    } catch (reason) {
      setNote(reason instanceof JobsClientError ? reason.message : "The reminder was not deleted.");
    }
  }

  const nowDay = melbourneDay(now);
  const nowTop = (melbourneMinutes(now) / 60) * zoom;
  const off = note === "Calendar view is off.";
  const shownCards = cards.filter((card) => !(card.company === "emoro" || card.company === "emporo") || !hidden.includes(card.company)).filter((card) => calendarQueryMatch(query, card.title, card.address, card.tenantName));
  const shownTray = tray.filter((job) => !hidden.includes(job.business) && calendarQueryMatch(query, job.address, job.title));
  const shownHolidays = holidays.filter((item) => holidayVisible(item.source, hidden));
  const weekDay = days[0] ?? anchor;
  const gmtLabel = melbourneGmtLabel(weekDay);
  const todayNumber = today.slice(8).replace(/^0/, "");

  const trayRow = off || shownTray.length === 0 ? null : (
    <div className="flex touch-pan-x gap-2 overflow-x-auto pb-1 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden min-[1100px]:flex-wrap min-[1100px]:overflow-x-visible" aria-label="Unscheduled jobs">
      {shownTray.map((job) => (
        <JobPressButton
          key={job.id}
          job={calendarMenuJob({ jobId: job.id, business: job.business, address: job.address, title: job.title, phone: job.phone })}
          draggable
          touchDrag
          onDragStart={(event) => {
            const raw = JSON.stringify({ kind: "job", id: job.id });
            event.dataTransfer.setData("application/x-oro-drag", raw);
            event.dataTransfer.setData("text/plain", raw);
          }}
          onTouchDrop={(clientX, clientY) => dropTrayAt(job.id, clientX, clientY)}
          onOpen={() => setPicked((current) => current === job.id ? "" : job.id)}
          onMenu={showMenu}
          className={`min-h-11 shrink-0 rounded-full border px-3 text-left text-sm font-semibold ${picked === job.id ? "choice-btn choice-on border-black bg-black text-white" : "border-slate-300 bg-white"}`}
        >
          {job.address || job.title || "Job"}
        </JobPressButton>
      ))}
    </div>
  );

  const gridBlock = off ? null : (
    <div ref={grid} className={`touch-pan-y overscroll-y-none ${wide ? "" : "min-h-0 flex-1 overflow-auto"}`}>
      {view === "agenda" ? <Agenda days={days} cards={shownCards} weather={weather} holidays={shownHolidays} picked={picked} onOpen={showCard} onMenu={showMenu} menuFromCard={menuFromCard} onDrag={startDrag} onDay={(day) => openSlot(day, "09:00", picked ? jobFromTray(picked) : null)} onDrop={dropOn} /> : null}
      {view === "month" ? <Month days={days} cards={shownCards} weather={weather} holidays={shownHolidays} today={today} anchor={anchor} onOpen={showCard} onMenu={showMenu} menuFromCard={menuFromCard} onDrag={startDrag} onDay={(day) => openSlot(day, "09:00", picked ? jobFromTray(picked) : null)} onDrop={dropOn} /> : null}
      {timed ? <TimeGrid days={days} cards={shownCards} weather={weather} holidays={shownHolidays} today={today} zoom={zoom} nowDay={nowDay} nowTop={nowTop} nowMs={now} phone={!wide} gmtLabel={gmtLabel} onOpen={showCard} onMenu={showMenu} menuFromCard={menuFromCard} onDrag={startDrag} onEmpty={(day, start) => openSlot(day, start, picked ? jobFromTray(picked) : null)} onDrop={dropOn} /> : null}
    </div>
  );

  const overlays = (
    <>
      {draft ? <SlotForm draft={draft} jobs={found} sheet={!wide} onSearch={(next) => void searchJobs(next)} onChange={setDraft} onLink={(job) => void attachJob(draft, job)} onCancel={() => setDraft(null)} onConfirm={() => void confirmDraft()} onDelete={() => void deleteDraft()} /> : null}
      {open ? <Detail card={open} sheet={!wide} onClose={() => setOpen(null)} /> : null}
      {menu ? <CalendarJobMenu job={menu} onClose={() => setMenu(null)} /> : null}
      {manageOpen ? <ManageCalendars hidden={hidden} onToggle={toggleSource} onClose={() => setManageOpen(false)} /> : null}
    </>
  );

  if (!wide) {
    return (
      <main className="relative flex h-dvh w-full flex-col overflow-hidden bg-white text-black">
        <header className="shrink-0 px-4 pt-[max(0.5rem,env(safe-area-inset-top))]">
          <div className="flex items-center justify-between gap-2">
            <Link href="/jobs" className="min-h-11 text-sm font-semibold underline">Jobs</Link>
            <div className="flex items-center gap-1">
              <button type="button" className="flex min-h-11 min-w-11 items-center justify-center" aria-label="Search" onClick={() => setSearchOpen((current) => !current)}><Search className="h-5 w-5" /></button>
              <button type="button" className="flex min-h-11 min-w-11 items-center justify-center rounded-xl border border-slate-300 text-sm font-semibold" aria-label="Today" onClick={() => setAnchor(today)}>{todayNumber}</button>
            </div>
          </div>
          <div className="flex items-end justify-between gap-3 pb-2">
            <div>
              <p className="text-3xl font-semibold leading-none">{monthTitle(weekDay)}</p>
              <p className="mt-1 text-sm text-slate-500">Week {isoWeekNumber(weekDay)}</p>
            </div>
            <div className="flex items-center gap-1">
              <button type="button" className="min-h-11 min-w-11 text-2xl" onClick={() => move(-1)} aria-label="Earlier">‹</button>
              <button type="button" className="min-h-11 min-w-11 text-2xl" onClick={() => move(1)} aria-label="Later">›</button>
            </div>
          </div>
          {searchOpen ? <input value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Search jobs and events" className="mb-2 min-h-11 w-full rounded-2xl border border-black px-3 text-base" /> : null}
          {note ? <p className="pb-2 text-sm text-slate-600">{note}</p> : null}
          {callJob ? <CallReturnPrompt business={callJob.business} jobId={callJob.jobId} job={{ jobId: callJob.jobId, business: callJob.business, status: "" }} /> : null}
          {calendarPrompt ? (
            <StepTriggerPrompt
              business={calendarPrompt.business}
              jobId={calendarPrompt.jobId}
              job={{ jobId: calendarPrompt.jobId, business: calendarPrompt.business, status: calendarPrompt.status }}
              stepKey={calendarPrompt.stepKey}
              source="calendar"
              title="Log this calendar change?"
              outcomes={[{ id: "done", label: "Log step" }]}
              onSkip={() => setCalendarPrompt(null)}
            />
          ) : null}
          {trayRow}
          {picked ? <p className="pb-2 text-sm text-slate-600">Tap a day to choose what this time is. Nothing is saved yet.</p> : null}
        </header>
        {gridBlock}
        <div className="pointer-events-none absolute inset-x-0 bottom-0 z-20 flex items-end justify-between px-4 pb-[max(0.75rem,env(safe-area-inset-bottom))]">
          <button type="button" className="pointer-events-auto flex h-12 w-12 items-center justify-center rounded-full border border-slate-300 bg-white shadow-md" aria-label="Calendar menu" aria-expanded={phoneMenu} onClick={() => setPhoneMenu((current) => !current)}>
            <Menu className="h-5 w-5" />
          </button>
          <div className="pointer-events-auto flex items-center gap-1 rounded-full border border-slate-300 bg-white px-2 py-1 shadow-md">
            <button type="button" className="flex h-11 w-11 items-center justify-center" aria-label="Today" onClick={() => setAnchor(today)}><CalendarDays className="h-5 w-5" /></button>
            <button type="button" className="flex h-11 w-11 items-center justify-center" aria-label="New reminder" onClick={() => openSlot(today, timeValue(Date.now() + 60 * 60 * 1000), picked ? jobFromTray(picked) : null)}><PenLine className="h-5 w-5" /></button>
          </div>
        </div>
        {phoneMenu ? (
          <div className="absolute inset-0 z-30 bg-black/20" onClick={() => setPhoneMenu(false)}>
            <nav className="absolute bottom-[max(4.5rem,calc(env(safe-area-inset-bottom)+3.75rem))] left-4 max-h-[min(40rem,78dvh)] w-[min(18rem,calc(100%-2rem))] overflow-y-auto rounded-2xl border border-slate-200 bg-white shadow-xl" aria-label="Calendar menu" onClick={(event) => event.stopPropagation()}>
              <button type="button" className="flex min-h-12 w-full items-center px-4 text-left text-base font-semibold" onClick={() => { void turnOnBadge(); }}>{calendarBadgeLabel}</button>
              <p className="px-4 pb-2 text-xs leading-snug text-slate-500">{badgeNote || actionHint("calendarBadge")}</p>
              <button type="button" className="flex min-h-12 w-full items-center border-t border-slate-100 px-4 text-left text-base font-semibold" onClick={() => { setManageOpen(true); setPhoneMenu(false); }}>Manage calendars</button>
              {timed ? (
                <div className="flex items-center gap-2 border-t border-slate-100 px-4 py-2">
                  <button type="button" className="min-h-11 rounded-full border border-slate-300 px-3 text-sm font-semibold" onClick={() => changeZoom(zoom - 12)} aria-label="Fewer hours">Hours −</button>
                  <p className="text-sm text-slate-600">{zoom >= 240 ? "Minutes" : zoom <= 16 ? "Whole day" : "Hours"}</p>
                  <button type="button" className="min-h-11 rounded-full border border-slate-300 px-3 text-sm font-semibold" onClick={() => changeZoom(zoom + 12)} aria-label="More hours">Hours +</button>
                </div>
              ) : null}
              <button type="button" className="flex min-h-12 w-full items-center border-t border-slate-100 px-4 text-left text-base font-semibold" aria-label="Refresh" aria-busy={refreshing} disabled={refreshing} onClick={() => void refresh()}>{refreshing ? "…" : "Reload"}</button>
              {off ? null : <p className="px-4 pb-2 text-xs leading-snug text-slate-500">{actionHint("calendarHold")}</p>}
              {views.map((item) => (
                <button key={item.id} type="button" aria-pressed={view === item.id} onClick={() => { setView(item.id); setPhoneMenu(false); }} className={`choice-btn flex min-h-12 w-full items-center px-4 text-left text-base font-semibold ${view === item.id ? "choice-on bg-black text-white" : "border-t border-slate-100"}`}>{item.label}{view === item.id ? " ✓" : ""}</button>
              ))}
            </nav>
          </div>
        ) : null}
        {overlays}
      </main>
    );
  }

  return (
    <Screen wide title="Calendar" back={<Link href="/jobs" className="min-h-11 text-base font-semibold underline">Jobs</Link>}>
      <div className="hidden min-[1100px]:block"><DeskNav current="calendar" /></div>
      <div className="flex gap-2 overflow-x-auto pb-1 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
        {views.map((item) => (
          <button key={item.id} type="button" aria-pressed={view === item.id} onClick={() => setView(item.id)} className={`choice-btn min-h-11 shrink-0 rounded-full px-3 text-sm font-semibold ${view === item.id ? "choice-on bg-black text-white" : "border border-slate-300 bg-white"}`}>{item.label}</button>
        ))}
      </div>
      <div className="flex items-center justify-between">
        <button type="button" className="min-h-11 min-w-11 text-2xl" onClick={() => move(-1)} aria-label="Earlier">‹</button>
        <div className="text-center">
          <p className="text-base font-semibold">{rangeLabel(view, anchor, days)}</p>
          <button type="button" className="min-h-11 text-sm font-semibold text-black underline" onClick={() => setAnchor(today)}>Today</button>
        </div>
        <button type="button" className="min-h-11 min-w-11 text-2xl" onClick={() => move(1)} aria-label="Later">›</button>
      </div>
      <details className="text-sm">
        <summary className="min-h-11 cursor-pointer font-semibold">Calendar tools</summary>
        <div className="mt-2 flex flex-wrap items-start gap-3">
          {timed ? (
            <>
              <button type="button" className="min-h-11 rounded-full border border-slate-300 px-3 text-sm font-semibold" onClick={() => changeZoom(zoom - 12)} aria-label="Fewer hours">Hours −</button>
              <p className="mt-3 text-sm text-slate-600">{zoom >= 240 ? "Minutes" : zoom <= 16 ? "Whole day" : "Hours"}</p>
              <button type="button" className="min-h-11 rounded-full border border-slate-300 px-3 text-sm font-semibold" onClick={() => changeZoom(zoom + 12)} aria-label="More hours">Hours +</button>
            </>
          ) : null}
          <button type="button" className="min-h-11 rounded-full border border-slate-300 px-3 text-sm font-semibold" aria-label="Refresh" aria-busy={refreshing} disabled={refreshing} onClick={() => void refresh()}>{refreshing ? "…" : "Reload"}</button>
          <button type="button" className="min-h-11 rounded-full border border-slate-300 px-3 text-sm font-semibold" onClick={() => setManageOpen(true)}>Manage calendars</button>
          <button type="button" className="min-h-11 rounded-full border border-slate-300 px-3 text-sm font-semibold" onClick={() => { void turnOnBadge(); }}>{calendarBadgeLabel}</button>
        </div>
        {badgeNote ? <p className="mt-2 text-xs leading-snug text-neutral-500">{badgeNote}</p> : null}
        {off ? null : <p className="mt-2 text-xs leading-snug text-neutral-500">{actionHint("calendarHold")}</p>}
        <p className="mt-2 text-xs leading-snug text-neutral-500">{actionHint("calendarBadge")}</p>
      </details>
      <input value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Search jobs and events" className="min-h-11 w-full max-w-md rounded-2xl border border-slate-300 px-3 text-sm" />
      {note ? <p className="text-sm text-slate-600">{note}</p> : null}
      {trayRow}
      {picked ? <p className="text-sm text-slate-600">Tap a day to choose what this time is. Nothing is saved yet.</p> : null}
      {gridBlock}
      {overlays}
    </Screen>
  );
}

function fill(card: CalendarCard): string {
  return companyFill[card.company];
}

function weatherLine(weather: DayWeather[], day: string): string {
  const row = weather.find((item) => item.day === day);
  return row ? `${row.label} ${row.high}°` : "";
}

function holidayLine(holidays: HolidayMark[], day: string): string {
  return holidays.filter((item) => item.day === day).map((item) => item.name).join(" · ");
}

function cardDrag(card: CalendarCard): boolean {
  return !card.workflowProtected&&(card.kind === "visit" || card.own === true);
}

function Agenda({ days, cards, weather, holidays, picked, onOpen, onMenu, menuFromCard, onDrag, onDay, onDrop }: { days: string[]; cards: CalendarCard[]; weather: DayWeather[]; holidays: HolidayMark[]; picked: string; onOpen: (card: CalendarCard) => void; onMenu: (job: CalendarMenuJob) => void; menuFromCard: (card: CalendarCard) => CalendarMenuJob | null; onDrag: (event: DragEvent<HTMLElement>, card: CalendarCard) => void; onDay: (day: string) => void; onDrop: (day: string, event: DragEvent<HTMLElement>, timed: boolean) => void }) {
  const groups = days.flatMap((day) => {
    const items = cards.filter((card) => melbourneDay(card.startMs) === day);
    return items.length || picked ? [{ day, items }] : [];
  });
  if (groups.length === 0) return <p className="text-base text-slate-600">Nothing on these days.</p>;
  return (
    <div className="flex flex-col gap-4">
      {groups.map((group) => {
        const gaps = travelGaps(group.items);
        return (
          <section key={group.day} data-drop-day={group.day} data-drop-timed="0" onDragOver={(event) => event.preventDefault()} onDrop={(event) => onDrop(group.day, event, false)}>
            <h2 className="text-sm font-semibold text-slate-500">{dayLabel(group.day)}{weatherLine(weather, group.day) ? ` · ${weatherLine(weather, group.day)}` : ""}</h2>
            {holidayLine(holidays, group.day) ? <p className="text-[11px] text-slate-400">{holidayLine(holidays, group.day)}</p> : null}
            <button type="button" className="mt-1 min-h-11 text-sm font-semibold underline" onClick={() => onDay(group.day)}>Add a reminder</button>
            <ul className="mt-2 flex flex-col gap-2">
              {group.items.map((card) => {
                const gap = gaps.find((item) => item.beforeId === card.id);
                return (
                  <li key={card.id}>
                    {gap ? <p className="pb-1 text-xs text-slate-500">{gap.minutes} min travel</p> : null}
                    <JobPressButton job={menuFromCard(card)} draggable={cardDrag(card)} onDragStart={(event) => onDrag(event, card)} onOpen={() => onOpen(card)} onMenu={onMenu} className="w-full rounded-2xl bg-white px-3 py-3 text-left shadow-sm" style={{ boxShadow: `inset 4px 0 0 ${fill(card)}` }}>
                      <span className="block text-sm text-slate-500">{card.allDay ? "All day" : clock(card.startMs)}</span>
                      <span className="block text-base font-semibold">{card.icon ? `${card.icon} ` : ""}{card.title}</span>
                      {card.address && card.address !== card.title ? <span className="block text-sm text-slate-600">{card.address}</span> : null}
                    </JobPressButton>
                  </li>
                );
              })}
            </ul>
          </section>
        );
      })}
    </div>
  );
}

function Month({ days, cards, weather, holidays, today, anchor, onOpen, onMenu, menuFromCard, onDrag, onDay, onDrop }: { days: string[]; cards: CalendarCard[]; weather: DayWeather[]; holidays: HolidayMark[]; today: string; anchor: string; onOpen: (card: CalendarCard) => void; onMenu: (job: CalendarMenuJob) => void; menuFromCard: (card: CalendarCard) => CalendarMenuJob | null; onDrag: (event: DragEvent<HTMLElement>, card: CalendarCard) => void; onDay: (day: string) => void; onDrop: (day: string, event: DragEvent<HTMLElement>, timed: boolean) => void }) {
  const names = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
  return (
    <div>
      <div className="grid grid-cols-7 gap-1 pb-1">
        {names.map((name) => <p key={name} className="text-center text-[10px] font-semibold text-slate-400">{name}</p>)}
      </div>
      <div className="grid grid-cols-7 gap-1">
        {days.map((day) => (
          <div key={day} data-drop-day={day} data-drop-timed="0" onDragOver={(event) => event.preventDefault()} onDrop={(event) => onDrop(day, event, false)} className={`min-h-16 rounded-lg border p-1 ${day === today ? "border-black" : "border-slate-200"} ${day.slice(0, 7) === anchor.slice(0, 7) ? "bg-white" : "bg-slate-50"}`}>
            <button type="button" className="text-xs" onClick={() => onDay(day)}>{day.slice(8)}{weatherLine(weather, day) ? ` ${weather.find((item) => item.day === day)?.label.slice(0, 1) ?? ""}` : ""}</button>
            {holidayLine(holidays, day) ? <p className="truncate text-[9px] text-slate-400">{holidayLine(holidays, day)}</p> : null}
            {cards.filter((card) => melbourneDay(card.startMs) === day).slice(0, 3).map((card) => (
              <JobPressButton key={card.id} job={menuFromCard(card)} draggable={cardDrag(card)} onDragStart={(event) => onDrag(event, card)} onOpen={() => onOpen(card)} onMenu={onMenu} className="mt-1 block w-full truncate rounded px-1 text-left text-[10px] text-white" style={{ background: fill(card) }}>{card.icon} {card.title}</JobPressButton>
            ))}
          </div>
        ))}
      </div>
    </div>
  );
}

function TimeGrid({ days, cards, weather, holidays, today, zoom, nowDay, nowTop, nowMs, phone, gmtLabel, onOpen, onMenu, menuFromCard, onDrag, onEmpty, onDrop }: { days: string[]; cards: CalendarCard[]; weather: DayWeather[]; holidays: HolidayMark[]; today: string; zoom: number; nowDay: string; nowTop: number; nowMs: number; phone: boolean; gmtLabel: string; onOpen: (card: CalendarCard) => void; onMenu: (job: CalendarMenuJob) => void; menuFromCard: (card: CalendarCard) => CalendarMenuJob | null; onDrag: (event: DragEvent<HTMLElement>, card: CalendarCard) => void; onEmpty: (day: string, start: string) => void; onDrop: (day: string, event: DragEvent<HTMLElement>, timed: boolean) => void }) {
  const scroller = useRef<HTMLDivElement>(null);
  const lastZoom = useRef(zoom);
  const step = zoom >= 360 ? 5 : zoom >= 160 ? 15 : 60;
  const marks = Array.from({ length: Math.ceil((24 * 60) / step) }, (_, index) => index * step).filter((minute) => minute < 24 * 60);
  useEffect(() => {
    const node = scroller.current;
    if (!node) return;
    if (lastZoom.current !== zoom && lastZoom.current > 0) {
      node.scrollTop *= zoom / lastZoom.current;
      lastZoom.current = zoom;
      return;
    }
    lastZoom.current = zoom;
    if (!days.includes(today)) return;
    node.scrollTop = Math.max(0, (melbourneMinutes(Date.now()) / 60) * zoom - 80);
  }, [days, today, zoom]);
  return (
    <div ref={scroller} className={phone ? "h-full overflow-auto overscroll-y-auto bg-white pb-20" : "max-h-[70vh] overflow-auto overscroll-y-auto rounded-2xl border border-slate-200 bg-white"}>
      <div className="sticky top-0 z-10 grid border-b border-slate-200 bg-white" style={{ gridTemplateColumns: `${phone ? "3.25rem" : "3rem"} repeat(${days.length}, minmax(${phone ? "0" : "5.5rem"}, 1fr))` }}>
        <p className="px-1 py-2 text-[10px] leading-tight text-slate-400">{phone ? gmtLabel.replace(" Melbourne", "") : ""}</p>
        {days.map((day) => (
          <button key={day} type="button" onClick={() => onEmpty(day, "09:00")} className={`px-1 py-2 text-center text-xs font-semibold ${day === today ? "text-black" : ""}`}>
            {phone ? (
              <>
                <span className="block text-[10px] font-semibold text-slate-500">{new Intl.DateTimeFormat("en-AU", { timeZone: "UTC", weekday: "short" }).format(new Date(`${day}T00:00:00Z`))}</span>
                <span className={`mx-auto mt-1 flex h-7 w-7 items-center justify-center rounded-full ${day === today ? "bg-black text-white" : ""}`}>{day.slice(8).replace(/^0/, "")}</span>
              </>
            ) : dayLabel(day)}
            {weatherLine(weather, day) ? <span className="block font-normal text-slate-500">{weatherLine(weather, day)}</span> : null}
            {holidayLine(holidays, day) ? <span className="block text-[10px] font-normal text-slate-400">{holidayLine(holidays, day)}</span> : null}
          </button>
        ))}
      </div>
      <div className="grid border-b border-slate-100" style={{ gridTemplateColumns: `${phone ? "3.25rem" : "3rem"} repeat(${days.length}, minmax(${phone ? "0" : "5.5rem"}, 1fr))` }}>
        <p className="px-1 py-1 text-[10px] text-slate-400">All day</p>
        {days.map((day) => (
          <div key={day} className="flex flex-col gap-1 border-l border-slate-100 p-1">
            {cards.filter((card) => card.allDay && melbourneDay(card.startMs) === day).map((card) => (
              <JobPressButton key={card.id} job={menuFromCard(card)} onOpen={() => onOpen(card)} onMenu={onMenu} className="truncate rounded px-1 text-left text-[10px] text-white" style={{ background: fill(card) }}>{card.title}</JobPressButton>
            ))}
          </div>
        ))}
      </div>
      <div className="grid" style={{ gridTemplateColumns: `${phone ? "3.25rem" : "3rem"} repeat(${days.length}, minmax(${phone ? "0" : "5.5rem"}, 1fr))` }}>
        <div className="relative" style={{ height: zoom * 24 }}>
          {marks.filter((minute) => minute % 60 === 0 || (zoom >= 360 ? minute % 5 === 0 : zoom >= 160 && minute % 15 === 0)).map((minute) => (
            <p key={minute} className="absolute right-1 -translate-y-1/2 text-[10px] text-slate-400" style={{ top: (minute / 60) * zoom }}>{String(Math.floor(minute / 60)).padStart(2, "0")}:{String(minute % 60).padStart(2, "0")}</p>
          ))}
          {days.includes(nowDay) ? <p className="absolute right-0 z-20 -translate-y-1/2 rounded-full bg-red-600 px-1 text-[10px] font-semibold text-white" style={{ top: nowTop }}>{new Intl.DateTimeFormat("en-AU", { timeZone: "Australia/Melbourne", hour: "numeric", minute: "2-digit", hourCycle: "h23" }).format(new Date(nowMs))}</p> : null}
        </div>
        {days.map((day) => (
          <div key={day} data-drop-day={day} data-drop-timed="1" onDragOver={(event) => event.preventDefault()} onDrop={(event) => onDrop(day, event, true)} onClick={(event) => { if ((event.target as HTMLElement).closest("button")) return; const rect = event.currentTarget.getBoundingClientRect(); const hour = Math.min(23, Math.max(0, Math.floor(((event.clientY - rect.top) / rect.height) * 24))); onEmpty(day, `${String(hour).padStart(2, "0")}:00`); }} className="relative border-l border-slate-100" style={{ height: zoom * 24 }}>
            {marks.map((minute) => <div key={minute} className={`absolute right-0 left-0 border-t ${minute % 60 === 0 ? "border-slate-200" : "border-slate-100"}`} style={{ top: (minute / 60) * zoom }} />)}
            {(() => {
              const dayCards = cards.filter((card) => melbourneDay(card.startMs) === day && !card.allDay);
              const placed = new Map(overlapLayout(dayCards.map((card) => {
                const start = melbourneMinutes(card.startMs);
                const end = Math.max(start + 15, melbourneMinutes(card.endMs));
                return { id: card.id, start, end };
              })).map((item) => [item.id, item]));
              return dayCards.map((card) => {
                const start = melbourneMinutes(card.startMs);
                const end = Math.max(start + 15, melbourneMinutes(card.endMs));
                const box = placed.get(card.id);
                const gap = travelGaps(dayCards).find((item) => item.beforeId === card.id);
                return (
                  <JobPressButton key={card.id} job={menuFromCard(card)} draggable={cardDrag(card)} onDragStart={(event) => onDrag(event, card)} onOpen={() => onOpen(card)} onMenu={onMenu} className="absolute overflow-hidden rounded-md border border-white px-1 text-left text-xs leading-4 text-white" style={{ top: (start / 60) * zoom, height: Math.max(18, ((end - start) / 60) * zoom), left: `calc(${(box?.left ?? 0) * 100}% + 2px)`, width: `calc(${(box?.width ?? 1) * 100}% - 4px)`, zIndex: box?.z ?? 1, background: fill(card), boxShadow: `inset 3px 0 0 ${card.accent}` }}>
                    {gap ? <span className="block text-[10px] text-white/80">{gap.minutes} min</span> : null}
                    {card.icon ? `${card.icon} ` : ""}{card.title}
                  </JobPressButton>
                );
              });
            })()}
            {day === nowDay ? <div className="absolute right-0 left-0 z-10 h-0.5 bg-red-600" style={{ top: nowTop }} aria-label="Now"><span className="absolute -top-1 -left-1 h-2.5 w-2.5 rounded-full bg-red-600" /></div> : null}
          </div>
        ))}
      </div>
    </div>
  );
}

function ManageCalendars({ hidden, onToggle, onClose }: { hidden: CalendarSource[]; onToggle: (id: CalendarSource) => void; onClose: () => void }) {
  return (
    <div className="fixed inset-0 z-40 bg-white pt-[max(0.75rem,env(safe-area-inset-top))] text-black">
      <section className="mx-auto flex h-full w-full max-w-md flex-col px-4 pb-[max(1rem,env(safe-area-inset-bottom))]" aria-label="Manage calendars">
        <div className="mb-4 grid grid-cols-[2.75rem_1fr_2.75rem] items-center">
          <button type="button" className="flex h-11 w-11 items-center justify-center rounded-full border border-slate-300" aria-label="Close" onClick={onClose}><X className="h-5 w-5" /></button>
          <p className="text-center text-lg font-semibold">Manage calendars</p>
          <span />
        </div>
        <ul className="flex flex-col">
          {calendarSources.map((source) => {
            const off = hidden.includes(source.id);
            return (
              <li key={source.id}>
                <button type="button" aria-pressed={!off} onClick={() => onToggle(source.id)} className={`choice-btn flex min-h-14 w-full items-center gap-3 px-1 text-left text-base font-semibold ${off ? "text-slate-400" : "text-black"}`}>
                  <span className="h-3.5 w-3.5 rounded-sm" style={{ background: source.fill }} />
                  <span className="flex-1">{source.label}</span>
                  {off ? <EyeOff className="h-5 w-5" aria-label="Hidden" /> : null}
                </button>
              </li>
            );
          })}
        </ul>
      </section>
    </div>
  );
}

function Detail({ card, sheet, onClose }: { card: CalendarCard; sheet: boolean; onClose: () => void }) {
  const company = card.company === "emporo" ? "Emporo" : card.company === "personal" ? "Personal" : card.company === "reminder" ? "ORO Reminders" : "Emoro";
  const body = (
    <section className={`bg-white px-4 py-4 ${sheet ? "w-full rounded-t-2xl pb-[max(1rem,env(safe-area-inset-bottom))]" : "rounded-2xl border border-slate-200 shadow-sm"}`}>
      <p className="text-xs font-semibold tracking-wide text-slate-500 uppercase">{company}</p>
      <p className="mt-1 text-lg font-semibold">{card.title}</p>
      <p className="mt-1 text-sm text-slate-600">{card.allDay ? "All day" : `${clock(card.startMs)} – ${clock(card.endMs)}`}</p>
      {card.mapsHref ? <a className="mt-3 block text-base font-semibold underline" href={card.mapsHref} {...webPageLinkProps(card.mapsHref)}>{card.address || "Directions"}</a> : null}
      {card.tenantName ? <p className="mt-2">{card.tenantName}</p> : null}
      {(card.contacts?.length ? card.contacts : card.tenantPhone ? [{ name: card.tenantName, phone: card.tenantPhone }] : []).filter((contact) => contact.phone).map((contact) => {
        const href = calendarCallHref(contact.phone);
        const label = [contact.name, calendarDisplayPhone(contact.phone)].filter(Boolean).join(" · ");
        const row = (
          <>
            {contact.role === "other" ? <TemporaryBadge business={card.company === "emporo" ? "emporo" : "emoro"} note={contact.note} /> : null}
            {label ? <span>{label}</span> : null}
          </>
        );
        return href
          ? <a key={`${contact.role ?? ""}-${contact.phone}`} className="mt-1 flex flex-wrap items-center gap-2 underline" href={href}>{row}</a>
          : <span key={`${contact.role ?? ""}-${contact.phone}`} className="mt-1 flex flex-wrap items-center gap-2">{row}</span>;
      })}
      {card.smsHref ? <a className="mt-2 block font-semibold underline" href={card.smsHref}>Text</a> : null}
      {card.jobHref ? <Link className="mt-2 block font-semibold underline" href={card.jobHref}>Open job</Link> : null}
      <button type="button" className="mt-3 min-h-11 underline" onClick={onClose}>Close</button>
    </section>
  );
  if (!sheet) return body;
  return <div className="fixed inset-0 z-40 flex items-end bg-black/30" onClick={onClose}><div onClick={(event) => event.stopPropagation()}>{body}</div></div>;
}

function SlotForm({ draft, jobs, sheet, onSearch, onChange, onLink, onCancel, onConfirm, onDelete }: {
  draft: SlotDraft;
  jobs: SlotJob[];
  sheet: boolean;
  onSearch: (query: string) => void;
  onChange: (next: SlotDraft) => void;
  onLink: (job: SlotJob) => void;
  onCancel: () => void;
  onConfirm: () => void;
  onDelete: () => void;
}) {
  const choices = draft.job && draft.situation && !draft.eventId ? slotChoices(draft.situation) : [];
  const confirm = draft.job && draft.situation
    ? slotConfirmLine({ choice: draft.choice, situation: draft.situation, address: draft.job.address, greeting: draft.job.tenant.split(/\s+/)[0] || "there", tenantEmail: draft.job.email, pmEmail: draft.job.pmEmail, business: draft.job.business, date: draft.date, time: draft.start })
    : slotConfirmLine({ choice: "remind", situation: "none", address: "", greeting: "", tenantEmail: "", pmEmail: "", business: "emoro", date: draft.date, time: draft.start });
  const form = (
    <form className={`flex flex-col gap-3 bg-white p-4 ${sheet ? "h-full overflow-auto pb-[max(1rem,env(safe-area-inset-bottom))]" : "rounded-2xl border border-black"}`} onSubmit={(event) => { event.preventDefault(); onChange({ ...draft, confirm: true, confirmDelete: false }); }}>
      {sheet ? (
        <div className="grid grid-cols-[2.75rem_1fr_2.75rem] items-center">
          <button type="button" className="flex h-11 w-11 items-center justify-center rounded-full border border-slate-300" aria-label="Close" onClick={onCancel}><X className="h-5 w-5" /></button>
          <p className="text-center text-lg font-semibold">{draft.eventId ? "Reminder" : "New reminder"}</p>
          <button type="submit" className="flex h-11 w-11 items-center justify-center rounded-full bg-black text-white" aria-label="Save"><Check className="h-5 w-5" /></button>
        </div>
      ) : (
        <p className="text-lg font-semibold">{draft.eventId ? "Reminder" : "New reminder"}</p>
      )}
      <label className="text-sm font-semibold">Title
        <input required value={draft.title} onChange={(event) => onChange({ ...draft, title: event.target.value, confirm: false })} className={fieldClass} />
      </label>
      <p className="text-sm text-slate-600">{draft.start} → {draft.end} · {durationLabel(draft.start, draft.end)}</p>
      <div className="grid grid-cols-2 gap-2">
        <label className="text-sm font-semibold">Start
          <input type="time" value={draft.start} onChange={(event) => onChange({ ...draft, start: event.target.value, end: plusHour(event.target.value), confirm: false })} className={dateTimeFieldClass} />
        </label>
        <label className="text-sm font-semibold">End
          <input type="time" value={draft.end} onChange={(event) => onChange({ ...draft, end: event.target.value, confirm: false })} className={dateTimeFieldClass} />
        </label>
      </div>
      <label className="text-sm font-semibold">Date
        <input type="date" value={draft.date} onChange={(event) => onChange({ ...draft, date: event.target.value, confirm: false })} className={dateTimeFieldClass} />
      </label>
      <p className="text-sm text-slate-600">{melbourneGmtLabel(draft.date)}</p>
      <label className="text-sm font-semibold">Note
        <textarea value={draft.note} onChange={(event) => onChange({ ...draft, note: event.target.value, confirm: false })} className={fieldClass} />
      </label>
      <label className="text-sm font-semibold">Calendar
        <select value={draft.calendar} onChange={(event) => onChange({ ...draft, calendar: event.target.value as ReminderCalendarKey, confirm: false })} className={fieldClass}>
          {reminderCalendarChoices.map((choice) => <option key={choice.key} value={choice.key}>{choice.label}</option>)}
        </select>
      </label>
      {!draft.eventId ? (
        <div className="flex flex-col gap-2">
          <label className="text-sm font-semibold">Link job
            <input onChange={(event) => onSearch(event.target.value)} className={fieldClass} placeholder="Address or tenant" />
          </label>
          {draft.job ? <p className="text-sm font-semibold">{draft.job.address}</p> : null}
          <div className="flex flex-col">
            {jobs.slice(0, 8).map((job) => (
              <button key={job.id} type="button" className="min-h-11 text-left text-sm underline" onClick={() => onLink(job)}>{job.address || job.tenant}</button>
            ))}
          </div>
          {draft.situation ? <p className="text-sm">{slotStatusLine(draft.situation, draft.when)}</p> : null}
          {choices.map((choice) => (
            <div key={choice} className="flex flex-col">
              <button type="button" aria-pressed={draft.choice === choice} className={`choice-btn min-h-11 rounded-full border px-3 text-left text-sm font-semibold ${draft.choice === choice ? "choice-on border-black bg-black text-white" : "border-slate-300"}`} onClick={() => onChange({ ...draft, choice, confirm: false })}>{slotChoiceLabel(choice, draft.situation ?? "none", draft.when)}</button>
              <ActionHint id={slotChoiceHint(choice, draft.situation ?? "none")} />
            </div>
          ))}
        </div>
      ) : null}
      {draft.confirm ? (
        <div className="flex flex-col gap-1">
          <p className="text-sm">{confirm}</p>
          <button type="button" className="min-h-11 w-fit rounded-full bg-black px-4 font-semibold text-white" onClick={onConfirm}>Confirm</button>
          <ActionHint id="reminderSave" />
        </div>
      ) : (
        <div className="flex flex-col gap-1">
          <button type="submit" className="min-h-11 w-fit rounded-full bg-black px-4 font-semibold text-white">Save</button>
          <ActionHint id="reminderSave" />
        </div>
      )}
      {draft.eventId ? (
        <div className="flex flex-col gap-1">
          {draft.confirmDelete ? (
            <button type="button" className="min-h-11 w-fit font-semibold underline" onClick={onDelete}>Delete this reminder</button>
          ) : (
            <button type="button" className="min-h-11 w-fit font-semibold underline" onClick={() => onChange({ ...draft, confirmDelete: true })}>Delete</button>
          )}
          <ActionHint id="reminderDelete" />
        </div>
      ) : null}
      <button type="button" className="min-h-11 w-fit underline" onClick={onCancel}>Cancel</button>
    </form>
  );
  if (!sheet) return form;
  return <div className="fixed inset-0 z-40 bg-white pt-[max(0.5rem,env(safe-area-inset-top))]">{form}</div>;
}
