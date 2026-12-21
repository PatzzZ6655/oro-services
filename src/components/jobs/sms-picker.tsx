"use client";

import { useMemo, useState, type FormEvent } from "react";
import { useClientReady } from "@/components/jobs/client-ready";
import { downloadText } from "@/components/jobs/download";
import { ActionHint } from "@/components/jobs/action-hint";
import { JobsButton, dateTimeFieldClass } from "@/components/jobs/ui";
import { PhoneValue } from "@/components/jobs/phone-value";
import { normalizePhone } from "@/lib/jobs-app/phones";
import { formatArrivalTime, nextVisitBody } from "@/lib/jobs-app/next-visit";
import { bookedTenantSms, defaultTenantSmsMode, messageBody, sharedSms, smsHref, smsPeople, tenantSms, type SmsContact } from "@/lib/jobs-app/sms";
import { onTheWayChoices, onTheWayGreetingName, onTheWayMinuteChips, onTheWayVariants, resolveOnTheWay, type OnTheWayVariant } from "@/lib/sms-on-the-way";
import { fillSmsTemplate, smsDraftNeeds, smsTimeChips } from "@/lib/sms-templates";
import { browserSmsMemory, rememberSelection, tickedFromMemory } from "@/lib/jobs-app/sms-memory";
import type { Contact } from "@/lib/jobs-app/types";
import { buildVCard, buildVCardFile } from "@/lib/jobs-app/vcf";

function modeChip(on: boolean): string {
  return `choice-btn min-h-11 rounded-full border px-4 text-base font-semibold ${on ? "choice-on border-black bg-black text-white" : "border-black bg-white"}`;
}

export function SmsPicker({
  jobId,
  contacts,
  topSms,
  address,
  jobTitle,
  allowManual,
  verbatim = false,
  booking = null,
  nextVisit = null,
  arrival = null,
}: {
  jobId: string;
  contacts: Contact[];
  topSms: string;
  address: string;
  jobTitle: string;
  allowManual: boolean;
  verbatim?: boolean;
  /** Contact / Already booked. Absent on depart and leave, which keep their own texts. */
  booking?: { brand: string; scheduled: string } | null;
  nextVisit?: {
    brand: string;
    address: string;
    date: string;
    time: string;
    onDate: (value: string) => void;
    onTime: (value: string) => void;
  } | null;
  arrival?: {
    brand: string;
    address: string;
    visit: string;
    time: string;
    onTime: (value: string) => void;
  } | null;
}) {
  const [manual, setManual] = useState<string[]>([]);
  const [draft, setDraft] = useState("");
  const [manualError, setManualError] = useState("");
  const [departChoice, setDepartChoice] = useState<"company" | OnTheWayVariant["id"]>("company");
  const [wayChoices, setWayChoices] = useState<number[]>([]);
  const [timeChip, setTimeChip] = useState("");
  const [minsChip, setMinsChip] = useState("15");
  const [bookingChoice, setBookingChoice] = useState<{ key: string; mode: "contact" | "booked" } | null>(null);
  const ready = useClientReady();
  const [override, setOverride] = useState<{ key: string; ticked: string[] } | null>(null);
  const recipients = useMemo<SmsContact[]>(() => {
    const listed = contacts.flatMap((contact) => {
      const phone = normalizePhone(contact.phone);
      if (!phone || smsPeople([{ name: contact.name, phone }]).length === 0) return [];
      return [{ ...contact, phone }];
    });
    const extras = manual
      .filter((phone) => !listed.some((contact) => contact.phone === phone))
      .map((phone) => ({ name: "", phone, sms: "" }));
    return [...listed, ...extras];
  }, [contacts, manual]);
  const phonesKey = recipients.map((recipient) => recipient.phone).join("\n");
  const selectionKey = `${jobId}\n${phonesKey}`;
  const phones = recipients.map((recipient) => recipient.phone);
  const remembered = ready ? tickedFromMemory(browserSmsMemory() ?? { read: () => ({}), write: () => {} }, jobId, phones) : null;
  const ticked = override?.key === selectionKey ? override.ticked : remembered;

  function persist(next: string[], phones: string[]) {
    const store = browserSmsMemory();
    if (store) rememberSelection(store, jobId, phones, next);
  }

  function toggle(phone: string) {
    const base = ticked ?? phones;
    const next = base.includes(phone) ? base.filter((item) => item !== phone) : [...base, phone];
    persist(next, phones);
    setOverride({ key: selectionKey, ticked: next });
  }

  function addNumber(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const phone = normalizePhone(draft);
    if (!phone) {
      setManualError("Enter an Australian number, for example 0412 345 678");
      return;
    }
    if (recipients.some((recipient) => recipient.phone === phone)) {
      setManualError("That number is already listed");
      return;
    }
    const nextPhones = [...phones, phone];
    const next = [...(ticked ?? []), phone];
    persist(next, nextPhones);
    setManual((current) => [...current, phone]);
    setOverride({ key: `${jobId}\n${nextPhones.join("\n")}`, ticked: next });
    setDraft("");
    setManualError("");
  }

  function saveOne(recipient: SmsContact) {
    downloadText(
      "tenant.vcf",
      "text/vcard;charset=utf-8",
      buildVCard({ name: recipient.name, phone: recipient.phone, address, jobTitle, jobId }),
    );
  }

  function saveAll() {
    downloadText(
      "tenants.vcf",
      "text/vcard;charset=utf-8",
      buildVCardFile(recipients.map((recipient) => ({ name: recipient.name, phone: recipient.phone, address, jobTitle, jobId }))),
    );
  }

  const selected = recipients.filter((recipient) => ticked?.includes(recipient.phone));
  const scheduled = !verbatim && nextVisit ? nextVisitBody(nextVisit) : null;
  const waySource = arrival && departChoice !== "company" ? resolveOnTheWay(departChoice, wayChoices) : "";
  const wayNeeds = smsDraftNeeds(waySource);
  const wayText = waySource
    ? fillSmsTemplate(waySource, {
        name: onTheWayGreetingName(selected[0]?.name ?? ""),
        pmName: "",
        brand: arrival?.brand ?? "",
        agency: "",
        address: arrival?.address ?? "",
        day: "",
        time: timeChip || formatArrivalTime(arrival?.time ?? "") || "",
        mins: wayNeeds.mins ? minsChip : "",
        reason: "",
        issue: "",
      })
    : "";
  const arriving = !verbatim && !scheduled && arrival && departChoice !== "company" ? wayText : null;
  const bookingKey = booking ? `${jobId}\n${booking.scheduled}` : "";
  const bookingMode = booking ? (bookingChoice?.key === bookingKey ? bookingChoice.mode : defaultTenantSmsMode(booking.scheduled)) : "contact";
  const contactBody = !ticked
    ? ""
    : verbatim
      ? messageBody(tenantSms(topSms, recipients, ticked), selected.map((recipient) => recipient.name), selected.length)
      : sharedSms(topSms, recipients, ticked);
  const body = !ticked
    ? ""
    : scheduled
      ? messageBody(scheduled, selected.map((recipient) => recipient.name), selected.length)
      : arriving
        ? messageBody(arriving, selected.map((recipient) => recipient.name), selected.length)
        : booking && bookingMode === "booked"
          ? bookedTenantSms({
              names: selected.map((recipient) => recipient.name),
              recipientCount: selected.length,
              brand: booking.brand,
              address,
              scheduled: booking.scheduled,
            })
          : contactBody;
  const link = body ? smsHref(selected.map((recipient) => recipient.phone), body) : null;

  function remember() {
    if (!ticked) return;
    persist(ticked, recipients.map((recipient) => recipient.phone));
  }

  return (
    <section className="flex flex-col gap-4">
      <h2 className="text-lg font-semibold">Send to</h2>
      {ticked ? (
        <ul>
          {recipients.map((recipient) => {
            const on = ticked.includes(recipient.phone);
            return (
              <li key={recipient.phone} className="border-b border-neutral-200 py-3">
                <label className="flex min-h-12 items-center gap-3">
                  <input
                    type="checkbox"
                    className="h-6 w-6 accent-black"
                    checked={on}
                    onChange={() => toggle(recipient.phone)}
                  />
                  <span className="text-lg font-semibold">{recipient.name || <PhoneValue value={recipient.phone} className="underline" />}</span>
                </label>
                {recipient.name ? <p className="pl-9 text-base"><PhoneValue value={recipient.phone} /></p> : null}
                <button type="button" className="mt-1 min-h-11 pl-9 text-base font-semibold underline" onClick={() => saveOne(recipient)}>
                  Save to contacts
                </button>
              </li>
            );
          })}
        </ul>
      ) : (
        <p>Loading numbers</p>
      )}
      {recipients.length > 1 ? (
        <button type="button" className="min-h-11 self-start text-base font-semibold underline" onClick={saveAll}>
          Save all to contacts
        </button>
      ) : null}
      {allowManual && contacts.length === 0 ? (
        <form onSubmit={addNumber} className="flex gap-2">
          <input
            value={draft}
            onChange={(event) => setDraft(event.target.value)}
            inputMode="tel"
            autoComplete="tel"
            aria-label="Phone number"
            placeholder="0412 345 678"
            className="min-h-14 w-full rounded-2xl border border-black px-4 text-lg"
          />
          <button type="submit" className="min-h-14 shrink-0 rounded-2xl border border-black px-4 text-lg font-semibold">
            Add
          </button>
        </form>
      ) : null}
      {manualError ? (
        <p role="alert" className="text-base">
          {manualError}
        </p>
      ) : null}
      {arrival ? (
        <label className="flex flex-col gap-2 text-base">
          Arrival time
          <input type="time" value={arrival.time} onChange={(event) => arrival.onTime(event.target.value)} className={dateTimeFieldClass} />
        </label>
      ) : null}
      {arrival && !scheduled ? (
        <div className="flex flex-col gap-3">
          <p className="text-base font-semibold">Message</p>
          <div className="flex flex-wrap gap-2" role="group" aria-label="Departure message">
            <button type="button" aria-pressed={departChoice === "company"} className={modeChip(departChoice === "company")} onClick={() => setDepartChoice("company")}>
              Depart text
            </button>
            {onTheWayVariants.map((variant) => (
              <button
                key={variant.id}
                type="button"
                aria-pressed={departChoice === variant.id}
                className={modeChip(departChoice === variant.id)}
                onClick={() => {
                  setDepartChoice(variant.id);
                  setWayChoices([]);
                }}
              >
                {variant.label}
              </button>
            ))}
          </div>
          {departChoice !== "company"
            ? onTheWayChoices(departChoice).map((options, group) => (
                <div key={`${departChoice}:${group}`} className="flex flex-wrap gap-2">
                  {options.map((option, optionIndex) => {
                    const on = (wayChoices[group] ?? 0) === optionIndex;
                    const label = option.replace(/\[[^\]]+\]/g, "").replace(/\s+/g, " ").trim();
                    return (
                      <button
                        key={option}
                        type="button"
                        aria-pressed={on}
                        className={modeChip(on)}
                        onClick={() =>
                          setWayChoices((current) => {
                            const next = [...current];
                            next[group] = optionIndex;
                            return next;
                          })
                        }
                      >
                        {label}
                      </button>
                    );
                  })}
                </div>
              ))
            : null}
          {departChoice !== "company" && wayNeeds.time ? (
            <div className="flex flex-wrap gap-2">
              {smsTimeChips.map((chip) => (
                <button key={chip} type="button" aria-pressed={timeChip === chip} className={modeChip(timeChip === chip)} onClick={() => setTimeChip(chip)}>
                  {chip}
                </button>
              ))}
            </div>
          ) : null}
          {departChoice !== "company" && wayNeeds.mins ? (
            <div className="flex flex-wrap gap-2">
              {onTheWayMinuteChips.map((chip) => (
                <button key={chip.value} type="button" aria-pressed={minsChip === chip.value} className={modeChip(minsChip === chip.value)} onClick={() => setMinsChip(chip.value)}>
                  {chip.label}
                </button>
              ))}
            </div>
          ) : null}
        </div>
      ) : null}
      {nextVisit ? (
        <div className="flex flex-col gap-3">
          <label className="flex flex-col gap-2 text-base">
            Next visit date
            <input type="date" value={nextVisit.date} onChange={(event) => nextVisit.onDate(event.target.value)} className={dateTimeFieldClass} />
          </label>
          <label className="flex flex-col gap-2 text-base">
            Next visit time
            <input type="time" value={nextVisit.time} onChange={(event) => nextVisit.onTime(event.target.value)} className={dateTimeFieldClass} />
          </label>
        </div>
      ) : null}
      {booking && !scheduled && !arriving ? (
        <div className="flex flex-wrap gap-2" role="group" aria-label="Message">
          <button type="button" aria-pressed={bookingMode === "contact"} className={modeChip(bookingMode === "contact")} onClick={() => setBookingChoice({ key: bookingKey, mode: "contact" })}>
            Contact
          </button>
          <button type="button" aria-pressed={bookingMode === "booked"} className={modeChip(bookingMode === "booked")} onClick={() => setBookingChoice({ key: bookingKey, mode: "booked" })}>
            Already booked
          </button>
        </div>
      ) : null}
      {body ? <p className="whitespace-pre-wrap rounded-2xl bg-neutral-100 px-4 py-3 text-base">{body}</p> : null}
      {selected.length > 1 ? <p className="text-base">One message to {selected.length} people, so replies stay in one thread.</p> : null}
      {link ? (
        <>
        <a href={link.href} onClick={remember} className="flex min-h-14 w-full items-center justify-center rounded-2xl bg-black px-4 text-lg font-semibold text-white">
          Send SMS
        </a>
        <ActionHint id="openSms" />
        </>
      ) : (
        <JobsButton type="button" disabled>
          Send SMS
        </JobsButton>
      )}
      <p className="text-center text-sm">This opens Messages so you can review it before sending.</p>
      {link?.fallback ? (
        <a href={link.fallback} onClick={remember} className="text-center text-base font-semibold underline">
          If the group message does not open, use this
        </a>
      ) : null}
    </section>
  );
}
