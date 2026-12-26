"use client";

import { useState, type FormEvent } from "react";
import { bookingCardStatusLabel } from "@/lib/platform/bookings/card/lifecycle";
import type { BookingPublicView, BookingSlotWindow } from "@/lib/platform/bookings/card/types";

type SlotDraft = { date: string; start: string; end: string };

const emptySlot = (): SlotDraft => ({ date: "", start: "", end: "" });

function brandTone(brand: string): { accent: string; bar: string; chip: string } {
  if (brand === "Emporo Plumbing") {
    return { accent: "text-brand-blue", bar: "bg-brand-blue", chip: "bg-blue-50 text-brand-blue" };
  }
  return { accent: "text-[#8a6a1f]", bar: "bg-[#c4a35a]", chip: "bg-[#f8f1de] text-[#8a6a1f]" };
}

function toIso(date: string, time: string): string {
  if (!date || !time) return "";
  return `${date}T${time}:00`;
}

export function BookingCardUnavailable({ message }: { message: string }) {
  return (
    <main className="mx-auto flex min-h-dvh max-w-lg flex-col justify-center bg-white px-5 py-10">
      <p className="text-sm font-semibold tracking-wide text-slate-500">ORO Services</p>
      <h1 className="mt-3 text-2xl font-semibold text-slate-950">Booking unavailable</h1>
      <p className="mt-3 text-base text-slate-600">{message}</p>
    </main>
  );
}

export function BookingCardPage({ token, initial }: { token: string; initial: BookingPublicView }) {
  const [view, setView] = useState(initial);
  const [slots, setSlots] = useState<SlotDraft[]>([emptySlot()]);
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  if (!view.available) return <BookingCardUnavailable message={view.message} />;

  const tone = brandTone(view.brand);
  const place = view.propertyAddress || view.propertySuburb;
  const suburbAlreadyShown = Boolean(
    view.propertySuburb && place.toLowerCase().includes(view.propertySuburb.toLowerCase()),
  );

  function updateSlot(index: number, patch: Partial<SlotDraft>) {
    setSlots((current) => current.map((slot, slotIndex) => (slotIndex === index ? { ...slot, ...patch } : slot)));
  }

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!view.available) return;
    setBusy(true);
    setError("");
    const windows: BookingSlotWindow[] = [];
    for (const slot of slots) {
      const start = toIso(slot.date, slot.start);
      const end = toIso(slot.date, slot.end || slot.start);
      if (!start) {
        setBusy(false);
        setError("Choose a date and time for each preferred window.");
        return;
      }
      windows.push({ start, end });
    }
    try {
      const response = await fetch(`/api/b/${encodeURIComponent(token)}/reschedule`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ slots: windows, reason }),
      });
      const payload = (await response.json().catch(() => null)) as { ok?: boolean; message?: string; view?: BookingPublicView } | null;
      if (!response.ok || !payload?.view) {
        setError(payload?.message || "That reschedule request could not be saved.");
        return;
      }
      setView(payload.view);
    } catch {
      setError("That reschedule request could not be saved.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <main className="mx-auto min-h-dvh max-w-lg bg-white px-5 py-8 text-slate-900">
      <div className={`h-1.5 w-16 rounded-full ${tone.bar}`} />
      <p className="mt-5 text-sm font-semibold tracking-wide text-slate-500">ORO Services</p>
      <h1 className={`mt-2 text-2xl font-semibold ${tone.accent}`}>{view.brand}</h1>
      <p className="mt-1 text-sm text-slate-600">{view.legalName}</p>
      <p className="mt-4 text-base text-slate-800">{view.greeting},</p>

      <section className="mt-6 rounded-2xl border border-slate-200 bg-slate-50 p-4">
        <div className="flex items-center justify-between gap-3">
          <p className="text-xs font-semibold uppercase tracking-wide text-slate-500">Appointment</p>
          <span className={`rounded-full px-3 py-1 text-xs font-semibold ${tone.chip}`}>{bookingCardStatusLabel(view.state)}</span>
        </div>
        <p className="mt-3 text-lg font-semibold leading-7">{view.whenLabel}</p>
        <p className="mt-1 text-sm text-slate-600">Melbourne time</p>
        {place ? <p className="mt-3 text-sm text-slate-700">{place}</p> : null}
        {view.propertySuburb && !suburbAlreadyShown ? (
          <p className="text-sm text-slate-500">{view.propertySuburb}</p>
        ) : null}
        {view.agencyCompanyName ? <p className="mt-2 text-sm text-slate-600">Work for {view.agencyCompanyName}</p> : null}
      </section>

      <section className="mt-6">
        <h2 className="text-base font-semibold">Work</h2>
        <div className="mt-2 space-y-1 text-sm leading-6 text-slate-700">
          {view.workLines.length === 0 ? <p>Work as listed on this booking.</p> : view.workLines.map((line) => <p key={line}>{line}</p>)}
        </div>
      </section>

      <section className="mt-6 rounded-2xl border border-slate-200 p-4">
        <h2 className="text-base font-semibold">Changing this time</h2>
        <p className="mt-2 text-sm leading-6 text-slate-600">{view.notice}</p>
      </section>

      {view.pendingRequest ? (
        <section className="mt-6 rounded-2xl border border-amber-200 bg-amber-50 p-4">
          <h2 className="text-base font-semibold">Reschedule request received</h2>
          <p className="mt-2 text-sm text-slate-700">Your current booked time stays in place until the office confirms a change.</p>
          <ul className="mt-3 space-y-1 text-sm text-slate-700">
            {view.pendingRequest.requestedSlots.map((slot) => (
              <li key={`${slot.start}-${slot.end}`}>{slot.whenLabel}</li>
            ))}
          </ul>
          {view.pendingRequest.reason ? <p className="mt-3 text-sm text-slate-600">{view.pendingRequest.reason}</p> : null}
        </section>
      ) : null}

      {view.canRequestReschedule ? (
        <section className="mt-6 rounded-2xl border border-slate-200 p-4">
          <h2 className="text-base font-semibold">Request Reschedule</h2>
          <p className="mt-2 text-sm text-slate-600">Offer up to three preferred times. The booked visit does not change until the office confirms.</p>
          <form className="mt-4 space-y-4" onSubmit={submit}>
            {slots.map((slot, index) => (
              <fieldset key={index} className="rounded-xl border border-slate-200 p-3">
                <legend className="px-1 text-sm font-medium">Preferred time {index + 1}</legend>
                <label className="mt-2 block text-sm font-medium">
                  Date
                  <input className="mt-1 w-full rounded-xl border border-slate-300 px-3 py-3 text-base" type="date" value={slot.date} onChange={(event) => updateSlot(index, { date: event.target.value })} required />
                </label>
                <div className="mt-3 grid grid-cols-2 gap-3">
                  <label className="block text-sm font-medium">
                    From
                    <input className="mt-1 w-full rounded-xl border border-slate-300 px-3 py-3 text-base" type="time" value={slot.start} onChange={(event) => updateSlot(index, { start: event.target.value })} required />
                  </label>
                  <label className="block text-sm font-medium">
                    To
                    <input className="mt-1 w-full rounded-xl border border-slate-300 px-3 py-3 text-base" type="time" value={slot.end} onChange={(event) => updateSlot(index, { end: event.target.value })} />
                  </label>
                </div>
              </fieldset>
            ))}
            {slots.length < 3 ? (
              <button className="min-h-11 text-sm font-semibold underline" type="button" onClick={() => setSlots((current) => [...current, emptySlot()])}>
                Add another preferred time
              </button>
            ) : null}
            <label className="block text-sm font-medium">
              Note <span className="font-normal text-slate-500">(optional)</span>
              <textarea className="mt-1 w-full rounded-xl border border-slate-300 px-3 py-3 text-base" value={reason} onChange={(event) => setReason(event.target.value)} rows={3} />
            </label>
            <button className="w-full rounded-xl bg-black px-4 py-3 text-base font-semibold text-white disabled:opacity-40" disabled={busy} type="submit">
              {busy ? "Sending request…" : "Send reschedule request"}
            </button>
          </form>
          {error ? <p className="mt-3 text-sm text-red-700">{error}</p> : null}
        </section>
      ) : null}
    </main>
  );
}
