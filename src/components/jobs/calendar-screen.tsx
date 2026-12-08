"use client";

import Link from "next/link";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { JobsClientError, getJobs } from "@/components/jobs/api";
import { Screen } from "@/components/jobs/ui";
import type { CalendarCard } from "@/lib/jobs-app/calendar-feed";

type View = "agenda" | "month" | "week" | "3" | "2" | "1";

const views: { id: View; label: string; days: number }[] = [
  { id: "agenda", label: "Agenda", days: 14 },
  { id: "month", label: "Month", days: 42 },
  { id: "week", label: "Week", days: 7 },
  { id: "3", label: "3 day", days: 3 },
  { id: "2", label: "2 day", days: 2 },
  { id: "1", label: "Day", days: 1 },
];

const companyFill = { emoro: "#ea580c", emporo: "#2563eb", personal: "#94a3b8" } as const;

function melbourneOffset(day: string): string {
  const parts = new Intl.DateTimeFormat("en-CA", { timeZone: "Australia/Melbourne", timeZoneName: "longOffset" }).formatToParts(new Date(`${day}T02:00:00.000Z`));
  return (parts.find((part) => part.type === "timeZoneName")?.value ?? "GMT+11:00").replace("GMT", "") || "+11:00";
}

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

function dayLabel(day: string): string {
  return new Intl.DateTimeFormat("en-AU", { timeZone: "UTC", weekday: "short", day: "numeric" }).format(new Date(`${day}T00:00:00Z`));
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
  const [note, setNote] = useState("");
  const [open, setOpen] = useState<CalendarCard | null>(null);
  const [now, setNow] = useState(() => Date.now());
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
      const body = await getJobs<{ enabled: boolean; visits: CalendarCard[]; google: CalendarCard[]; googleError: string }>(`/jobs/api/calendar?from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}`);
      if (!body.enabled) {
        setNote("Calendar view is off.");
        setCards([]);
        return;
      }
      setNote(body.googleError);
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
    const timer = window.setInterval(() => setNow(Date.now()), 30_000);
    return () => window.clearInterval(timer);
  }, []);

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
  }, [view, span]);

  const nowDay = melbourneDay(now);
  const nowTop = (melbourneMinutes(now) / 60) * zoom;
  const off = note === "Calendar view is off.";

  return (
    <Screen title="Calendar" back={<Link href="/jobs" className="min-h-11 text-base font-semibold underline">Jobs</Link>}>
      <div className="flex gap-2 overflow-x-auto pb-1">
        {views.map((item) => (
          <button key={item.id} type="button" onClick={() => setView(item.id)} className={`min-h-11 shrink-0 rounded-full px-3 text-sm font-semibold ${view === item.id ? "bg-black text-white" : "border border-slate-300 bg-white"}`}>{item.label}</button>
        ))}
      </div>
      <div className="flex items-center justify-between">
        <button type="button" className="min-h-11 min-w-11 text-2xl" onClick={() => move(-1)} aria-label="Earlier">‹</button>
        <div className="text-center">
          <p className="text-base font-semibold">{rangeLabel(view, anchor, days)}</p>
          <button type="button" className="min-h-11 text-sm font-semibold text-brand-orange" onClick={() => setAnchor(today)}>Today</button>
        </div>
        <button type="button" className="min-h-11 min-w-11 text-2xl" onClick={() => move(1)} aria-label="Later">›</button>
      </div>
      {timed ? (
        <div className="flex items-center gap-3">
          <button type="button" className="min-h-11 min-w-11 rounded-full border border-slate-300 text-lg" onClick={() => changeZoom(zoom - 12)} aria-label="Zoom out">−</button>
          <p className="text-sm text-slate-600">{zoom >= 240 ? "Minutes" : zoom <= 16 ? "Whole day" : "Hours"}</p>
          <button type="button" className="min-h-11 min-w-11 rounded-full border border-slate-300 text-lg" onClick={() => changeZoom(zoom + 12)} aria-label="Zoom in">+</button>
        </div>
      ) : null}
      {note ? <p className="text-sm text-slate-600">{note}</p> : null}
      {off ? null : (
        <div ref={grid} className="touch-pan-y">
          {view === "agenda" ? <Agenda days={days} cards={cards} onOpen={setOpen} /> : null}
          {view === "month" ? <Month days={days} cards={cards} today={today} anchor={anchor} onOpen={setOpen} /> : null}
          {timed ? <TimeGrid days={days} cards={cards} today={today} zoom={zoom} nowDay={nowDay} nowTop={nowTop} onOpen={setOpen} /> : null}
        </div>
      )}
      {open ? <Detail card={open} onClose={() => setOpen(null)} /> : null}
    </Screen>
  );
}

function fill(card: CalendarCard): string {
  return companyFill[card.company];
}

function Agenda({ days, cards, onOpen }: { days: string[]; cards: CalendarCard[]; onOpen: (card: CalendarCard) => void }) {
  const groups = days.flatMap((day) => {
    const items = cards.filter((card) => melbourneDay(card.startMs) === day);
    return items.length ? [{ day, items }] : [];
  });
  if (groups.length === 0) return <p className="text-base text-slate-600">Nothing on these days.</p>;
  return (
    <div className="flex flex-col gap-4">
      {groups.map((group) => (
        <section key={group.day}>
          <h2 className="text-sm font-semibold text-slate-500">{dayLabel(group.day)}</h2>
          <ul className="mt-2 flex flex-col gap-2">
            {group.items.map((card) => (
              <li key={card.id}>
                <button type="button" onClick={() => onOpen(card)} className="w-full rounded-2xl bg-white px-3 py-3 text-left shadow-sm" style={{ boxShadow: `inset 4px 0 0 ${fill(card)}` }}>
                  <span className="block text-sm text-slate-500">{card.allDay ? "All day" : clock(card.startMs)}</span>
                  <span className="block text-base font-semibold">{card.title}</span>
                </button>
              </li>
            ))}
          </ul>
        </section>
      ))}
    </div>
  );
}

function Month({ days, cards, today, anchor, onOpen }: { days: string[]; cards: CalendarCard[]; today: string; anchor: string; onOpen: (card: CalendarCard) => void }) {
  const names = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
  return (
    <div>
      <div className="grid grid-cols-7 gap-1 pb-1">
        {names.map((name) => <p key={name} className="text-center text-[10px] font-semibold text-slate-400">{name}</p>)}
      </div>
      <div className="grid grid-cols-7 gap-1">
        {days.map((day) => (
          <div key={day} className={`min-h-16 rounded-lg border p-1 ${day === today ? "border-brand-orange" : "border-slate-200"} ${day.slice(0, 7) === anchor.slice(0, 7) ? "bg-white" : "bg-slate-50"}`}>
            <p className="text-xs">{day.slice(8)}</p>
            {cards.filter((card) => melbourneDay(card.startMs) === day).slice(0, 3).map((card) => (
              <button key={card.id} type="button" onClick={() => onOpen(card)} className="mt-1 block w-full truncate rounded px-1 text-left text-[10px] text-white" style={{ background: fill(card) }}>{card.title}</button>
            ))}
          </div>
        ))}
      </div>
    </div>
  );
}

function TimeGrid({ days, cards, today, zoom, nowDay, nowTop, onOpen }: { days: string[]; cards: CalendarCard[]; today: string; zoom: number; nowDay: string; nowTop: number; onOpen: (card: CalendarCard) => void }) {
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
    <div ref={scroller} className="max-h-[70vh] overflow-auto rounded-2xl border border-slate-200 bg-white">
      <div className="sticky top-0 z-10 grid border-b border-slate-200 bg-white" style={{ gridTemplateColumns: `3rem repeat(${days.length}, minmax(5.5rem, 1fr))` }}>
        <div />
        {days.map((day) => <p key={day} className={`px-1 py-2 text-center text-xs font-semibold ${day === today ? "text-brand-orange" : ""}`}>{dayLabel(day)}</p>)}
      </div>
      <div className="grid border-b border-slate-100" style={{ gridTemplateColumns: `3rem repeat(${days.length}, minmax(5.5rem, 1fr))` }}>
        <p className="px-1 py-1 text-[10px] text-slate-400">All day</p>
        {days.map((day) => (
          <div key={day} className="flex flex-col gap-1 border-l border-slate-100 p-1">
            {cards.filter((card) => card.allDay && melbourneDay(card.startMs) === day).map((card) => (
              <button key={card.id} type="button" onClick={() => onOpen(card)} className="truncate rounded px-1 text-left text-[10px] text-white" style={{ background: fill(card) }}>{card.title}</button>
            ))}
          </div>
        ))}
      </div>
      <div className="grid" style={{ gridTemplateColumns: `3rem repeat(${days.length}, minmax(5.5rem, 1fr))` }}>
        <div className="relative" style={{ height: zoom * 24 }}>
          {marks.filter((minute) => minute % 60 === 0 || (zoom >= 360 ? minute % 5 === 0 : zoom >= 160 && minute % 15 === 0)).map((minute) => (
            <p key={minute} className="absolute right-1 -translate-y-1/2 text-[10px] text-slate-400" style={{ top: (minute / 60) * zoom }}>{String(Math.floor(minute / 60)).padStart(2, "0")}:{String(minute % 60).padStart(2, "0")}</p>
          ))}
        </div>
        {days.map((day) => (
          <div key={day} className="relative border-l border-slate-100" style={{ height: zoom * 24 }}>
            {marks.map((minute) => <div key={minute} className={`absolute right-0 left-0 border-t ${minute % 60 === 0 ? "border-slate-200" : "border-slate-100"}`} style={{ top: (minute / 60) * zoom }} />)}
            {cards.filter((card) => melbourneDay(card.startMs) === day && !card.allDay).map((card) => {
              const start = melbourneMinutes(card.startMs);
              const end = Math.max(start + 15, melbourneMinutes(card.endMs));
              return (
                <button key={card.id} type="button" onClick={() => onOpen(card)} className="absolute inset-x-1 overflow-hidden rounded-md px-1 text-left text-xs leading-4 text-white" style={{ top: (start / 60) * zoom, height: Math.max(18, ((end - start) / 60) * zoom), background: fill(card), boxShadow: `inset 3px 0 0 ${card.accent}` }}>
                  {card.title}
                </button>
              );
            })}
            {day === nowDay ? <div className="absolute right-0 left-0 z-10 h-0.5 bg-red-600" style={{ top: nowTop }} aria-label="Now"><span className="absolute -top-1 -left-1 h-2.5 w-2.5 rounded-full bg-red-600" /></div> : null}
          </div>
        ))}
      </div>
    </div>
  );
}

function Detail({ card, onClose }: { card: CalendarCard; onClose: () => void }) {
  const company = card.company === "emporo" ? "Emporo" : card.company === "personal" ? "Personal" : "Emoro";
  return (
    <section className="rounded-2xl border border-slate-200 bg-white px-4 py-4 shadow-sm">
      <p className="text-xs font-semibold tracking-wide text-slate-500 uppercase">{company}</p>
      <p className="mt-1 text-lg font-semibold">{card.title}</p>
      <p className="mt-1 text-sm text-slate-600">{card.allDay ? "All day" : `${clock(card.startMs)} – ${clock(card.endMs)}`}</p>
      {card.mapsHref ? <a className="mt-3 block text-base font-semibold underline" href={card.mapsHref}>{card.address || "Directions"}</a> : null}
      {card.tenantName ? <p className="mt-2">{card.tenantName}</p> : null}
      {card.tenantPhone ? <a className="block underline" href={`tel:${card.tenantPhone}`}>{card.tenantPhone}</a> : null}
      {card.smsHref ? <a className="mt-2 block font-semibold underline" href={card.smsHref}>Text</a> : null}
      {card.jobHref ? <Link className="mt-2 block font-semibold underline" href={card.jobHref}>Open job</Link> : null}
      <button type="button" className="mt-3 min-h-11 underline" onClick={onClose}>Close</button>
    </section>
  );
}
