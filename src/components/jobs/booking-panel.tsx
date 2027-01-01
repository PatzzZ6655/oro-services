"use client";

import { useState } from "react";
import { bookDayChips, bookTimeChips, bookingConfirmAllowed, bookingSummary, realBookingTapMessage, suggestBookSlot, type BookSlot } from "@/lib/job-status/book-slot";
import { cleanVisitFor, type VisitFor } from "@/lib/job-status/visit-for-choice";
import { actionLabel, bookingActions, scheduleLine, selectUniqueVisit, type BookingAction } from "@/lib/job-status/booking-plan";
import { ActionHint } from "@/components/jobs/action-hint";
import { flowCard, flowHint, flowLabel, flowPillLater, flowPillNext, flowTitle } from "@/components/jobs/flow-style";
import { bookingSaveHint } from "@/lib/job-action-hints";
import { isTestJob } from "@/lib/platform/test-job";
import { dateTimeFieldClass, JobsButton } from "@/components/jobs/ui";

export type PanelVisit = { id: string; date: string; time: string; eventId?: string; audience?: VisitFor; neighbourEmail?: string; mentionTenant?: boolean };

const visitForChoices: { id: VisitFor; label: string }[] = [
  { id: "tenant", label: "Tenant" },
  { id: "neighbour", label: "Neighbour" },
  { id: "none", label: "No email" },
];

const chip = (on: boolean) =>
  `choice-btn ${on ? `${flowPillNext} choice-on` : flowPillLater}`;

export function BookingPanel({
  jobId,
  business,
  address,
  tenantName,
  phone,
  tenantEmail = "",
  pmEmail = "",
  threadId = "",
  status = "",
  visits = [],
  token = "",
  readOnly,
  onConfirmed,
  initialAction = "",
  calendarSync = false,
  calendarReal = false,
  scheduleMail = false,
  realBooking = false,
  vacant = false,
  neighbourInvolved = false,
}: {
  jobId: string;
  business: "emoro" | "emporo";
  address: string;
  tenantName: string;
  phone: string;
  tenantEmail?: string;
  pmEmail?: string;
  threadId?: string;
  status?: string;
  visits?: PanelVisit[];
  token?: string;
  readOnly?: boolean;
  onConfirmed?: (stamp: string) => void;
  initialAction?: BookingAction | "";
  calendarSync?: boolean;
  calendarReal?: boolean;
  scheduleMail?: boolean;
  realBooking?: boolean;
  vacant?: boolean;
  neighbourInvolved?: boolean;
}) {
  const testJob = isTestJob(phone);
  const calendar = calendarSync && (testJob || calendarReal);
  const mail = testJob || scheduleMail;
  const booked = visits.some((visit) => /^\d{4}-\d{2}-\d{2}$/.test(visit.date));
  const actions = bookingActions(booked);
  const locked = readOnly ?? !bookingConfirmAllowed(phone).allowed;
  const defaultVisitFor: VisitFor = vacant ? "none" : neighbourInvolved ? "neighbour" : "tenant";
  const [action, setAction] = useState<BookingAction | "">(initialAction);
  const [visitId, setVisitId] = useState(selectUniqueVisit(visits,"")?.id ?? "");
  const suggested = suggestBookSlot({ scheduled: visits[0] ? `${visits[0].date}${visits[0].time ? `T${visits[0].time}` : ""}` : "" });
  const [slot, setSlot] = useState<BookSlot>(action === "add" ? suggestBookSlot({}) : suggested);
  const [notify, setNotify] = useState(false);
  const [visitFor, setVisitFor] = useState<VisitFor>(defaultVisitFor);
  const [neighbourEmail, setNeighbourEmail] = useState("");
  const [mentionTenant, setMentionTenant] = useState(false);
  const [pending, setPending] = useState(false);
  const [message, setMessage] = useState("");
  const days = bookDayChips();
  const selected = selectUniqueVisit(visits,visitId);
  const requiresVisit = action === "change" || action === "cancel";

  function explainLocked() {
    setMessage(realBookingTapMessage);
  }

  function open(next: BookingAction) {
    setAction(next);
    setMessage("");
    setNotify(false);
    const current = selectUniqueVisit(visits,visitId);
    if (next === "add" || !current) {
      setSlot(suggestBookSlot({}));
      setVisitFor(defaultVisitFor);
      setNeighbourEmail("");
      setMentionTenant(false);
    } else {
      setSlot({ date: current.date, time: /^\d{2}:\d{2}$/.test(current.time) || current.time === "morning" || current.time === "afternoon" ? current.time : "" });
      setVisitFor(cleanVisitFor(current.audience));
      setNeighbourEmail(current.neighbourEmail ?? "");
      setMentionTenant(current.mentionTenant === true);
    }
  }

  async function confirm() {
    if (locked || !action) return;
    const chosen = requiresVisit ? selected : null;
    if(requiresVisit && !chosen){setMessage("Choose the exact visit first.");return;}
    const date = action === "cancel" ? chosen?.date ?? "" : slot.date;
    const time = action === "cancel" ? chosen?.time ?? "" : slot.time;
    if (!date) {
      setMessage("Choose a date.");
      return;
    }
    if (visitFor === "neighbour" && !neighbourEmail.includes("@")) {
      setMessage("Enter the neighbour email.");
      return;
    }
    setPending(true);
    try {
      const response = await fetch("/jobs/api/schedule", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          jobId,
          business,
          action,
          date,
          time,
          visitId: action === "add" ? "" : (chosen?.id ?? visitId),
          notify: visitFor === "tenant" && notify,
          visitFor,
          neighbourEmail: visitFor === "neighbour" ? neighbourEmail.trim() : "",
          mentionTenant: visitFor === "neighbour" && mentionTenant,
          phone,
          address,
          tenantName,
          tenantEmail,
          pmEmail,
          threadId,
          token,
          currentStatus: status,
        }),
      });
      const body = (await response.json().catch(() => null)) as { ok?: boolean; message?: string; stamp?: string } | null;
      setMessage(body?.message || "The booking was not saved.");
      if (body?.ok) onConfirmed?.(body.stamp || `${date}${time ? `T${time}` : ""}`);
    } catch {
      setMessage("The booking was not saved.");
    } finally {
      setPending(false);
    }
  }

  return (
    <section id="job-booking" className={flowCard}>
      <h2 className={flowTitle}>Booking</h2>
      <div>
        <p className={flowLabel}>Current schedule</p>
        {visits.length === 0 ? <p className="mt-1 text-base">No time booked yet.</p> : (
          <ul className="mt-2 flex flex-col gap-2">
            {visits.map((visit, index) => (
              <li key={visit.id || index} className="text-base font-semibold">{index === 0 ? "Visit 1" : `Visit ${index + 1}`} · {scheduleLine(visit) || visit.date}</li>
            ))}
          </ul>
        )}
      </div>
      <div className="flex flex-col gap-2">
        {actions.map((item) => (
          <button key={item} type="button" aria-pressed={action === item} aria-disabled={locked} onClick={() => { if (locked) explainLocked(); else open(item); }} className={chip(action === item) + " w-full" + (locked ? " opacity-40" : "")}>
            {actionLabel(item)}
          </button>
        ))}
      </div>
      <div>
        <p className={flowLabel}>Visit for</p>
        <div className="mt-2 flex flex-wrap items-center gap-2" role="group" aria-label="Visit for">
          {visitForChoices.map((choice) => (
            <button key={choice.id} type="button" aria-pressed={visitFor === choice.id} onClick={() => { if (locked) { explainLocked(); return; } setVisitFor(choice.id); }} className={chip(visitFor === choice.id) + (locked ? " opacity-40" : "")}>
              {choice.label}
            </button>
          ))}
          <button type="button" className={chip(visitFor === "none") + (locked ? " opacity-40" : "")} onClick={() => { if (locked) { explainLocked(); return; } setVisitFor("none"); }}>
            Skip
          </button>
        </div>
        <div className="mt-1">
          <ActionHint id={visitFor === "neighbour" ? "visitForNeighbour" : visitFor === "none" ? "visitForNone" : realBooking ? "visitForLive" : "visitFor"} />
        </div>
      </div>
      {visitFor === "tenant" ? (
        <>
          <label className="mt-4 flex min-h-12 items-center gap-3 text-base font-semibold">
            <input type="checkbox" checked={notify} onChange={(event) => { if (locked) { explainLocked(); return; } setNotify(event.target.checked); }} className={"size-5" + (locked ? " opacity-40" : "")} />
            Notify tenant
          </label>
          <ActionHint id={realBooking ? "visitNotifyLive" : "visitNotify"} />
        </>
      ) : null}
      {visitFor === "neighbour" ? (
        <div className="mt-4 flex flex-col gap-2">
          <label className="text-base">
            Neighbour email
            <input type="email" value={neighbourEmail} onChange={(event) => setNeighbourEmail(event.target.value)} className={dateTimeFieldClass} />
          </label>
          <ActionHint id="visitNeighbourEmail" />
          <label className="flex min-h-12 items-center gap-3 text-base font-semibold">
            <input type="checkbox" checked={mentionTenant} onChange={(event) => setMentionTenant(event.target.checked)} className="size-5" />
            Mention the tenant
          </label>
          <ActionHint id="visitMentionTenant" />
        </div>
      ) : null}
      {action && action !== "cancel" ? (
        <div className="mt-4 flex min-w-0 flex-col gap-3">
          {action === "change" && (visits.length > 1 || !selected) ? (
            <div className="flex flex-wrap gap-2">
              {visits.map((visit, index) => (
                <button key={visit.id} type="button" aria-pressed={visitId === visit.id} onClick={() => {
                  setVisitId(visit.id);
                  setNotify(false);
                  setSlot({ date: visit.date, time: /^\d{2}:\d{2}$/.test(visit.time) || visit.time === "morning" || visit.time === "afternoon" ? visit.time : "" });
                  setVisitFor(cleanVisitFor(visit.audience));
                  setNeighbourEmail(visit.neighbourEmail ?? "");
                  setMentionTenant(visit.mentionTenant === true);
                }} className={chip(visitId === visit.id)}>
                  {index === 0 ? "Visit 1" : `Visit ${index + 1}`}
                </button>
              ))}
            </div>
          ) : null}
          <label className="min-w-0 text-base">
            Date
            <input type="date" value={slot.date} onChange={(event) => setSlot({ ...slot, date: event.target.value })} className={dateTimeFieldClass} />
          </label>
          <label className="min-w-0 text-base">
            Time
            <input type="time" value={/^\d{2}:\d{2}$/.test(slot.time) ? slot.time : ""} onChange={(event) => setSlot({ ...slot, time: event.target.value })} className={dateTimeFieldClass} />
          </label>
          <div className="flex flex-wrap gap-2" role="group" aria-label="Day">
            {days.map((day) => (
              <button key={day.id} type="button" aria-pressed={slot.date === day.date} onClick={() => setSlot({ ...slot, date: day.date })} className={chip(slot.date === day.date)}>
                {day.label}
              </button>
            ))}
          </div>
          <div className="flex flex-wrap gap-2" role="group" aria-label="Time">
            {bookTimeChips.map((item) => (
              <button key={item.id} type="button" aria-pressed={slot.time === item.id} onClick={() => setSlot({ ...slot, time: item.id })} className={chip(slot.time === item.id)}>
                {item.label}
              </button>
            ))}
          </div>
          <p className="text-lg font-semibold">{bookingSummary(slot)}</p>
          <JobsButton type="button" disabled={pending || locked || (requiresVisit && !selected)} onClick={() => void confirm()}>Confirm</JobsButton>
          <p className={flowHint}>{bookingSaveHint({ kind: "confirm", testJob, calendar, mail })}</p>
        </div>
      ) : null}
      {action === "cancel" ? (
        <div className="mt-4 flex flex-col gap-3">
          {(visits.length > 1 || !selected) ? (
            <div className="flex flex-wrap gap-2">
              {visits.map((visit, index) => (
                <button key={visit.id} type="button" aria-pressed={visitId === visit.id} onClick={() => {setVisitId(visit.id);setNotify(false);setVisitFor(cleanVisitFor(visit.audience));setNeighbourEmail(visit.neighbourEmail ?? "");setMentionTenant(visit.mentionTenant === true);}} className={chip(visitId === visit.id)}>
                  {index === 0 ? "Visit 1" : `Visit ${index + 1}`}
                </button>
              ))}
            </div>
          ) : null}
          <p className="text-lg font-semibold">Cancel: {selected ? scheduleLine(selected) || selected.date : "Choose the exact visit"}</p>
          <JobsButton type="button" disabled={pending || locked || (requiresVisit && !selected)} onClick={() => void confirm()}>Confirm</JobsButton>
          <p className={flowHint}>{bookingSaveHint({ kind: "cancel", testJob, calendar, mail })}</p>
        </div>
      ) : null}
      {message ? <p className="mt-3 text-base">{message}</p> : null}
    </section>
  );
}
