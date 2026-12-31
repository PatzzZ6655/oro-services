"use client";

import { useEffect, useMemo, useState } from "react";
import { onTheWayChoices, onTheWayMinuteChips } from "@/lib/sms-on-the-way";
import { firstName } from "@/lib/jobs-app/contact-groups";
import { smsSendPhones } from "@/lib/jobs-app/temporary-contact";
import { usableContactPhone } from "@/lib/jobs-app/contact-review";
import { TemporaryBadge } from "@/components/jobs/temporary-badge";
import { withoutScreenshotNote } from "@/lib/jobs-app/tenant-text";
import { chaseSmsKind } from "@/lib/job-status/chase-shared";
import { MessageSentButton } from "@/components/sms/message-sent-button";
import { scheduleHref } from "@/lib/job-status/booking-plan";
import { quoteFirstChosen } from "@/lib/jobs-app/job-details";
import { firstBookingGreetingName, firstBookingSms } from "@/lib/sms-first-booking";
import { smsComposeHref } from "@/lib/sms-link";
import { smsAgencyName, smsGroupOpenHref } from "@/lib/sms-reply-tenants";
import type { SmsChooserFields } from "@/lib/sms-chooser";
import { SmsPurposeChecklist, SmsPurposeConfirm, SmsPurposeFields, SmsPurposeNote, useSmsPurposeFlow } from "@/components/sms/sms-purpose-panel";
import { smsPurposeFromBrand } from "@/lib/sms-purpose";
import {
  dateFromChip,
  fillSmsTemplate,
  smsButtonLabel,
  smsDateChips,
  smsDraftNeeds,
  smsDraftSource,
  smsTemplateById,
  smsTimeChips,
  suggestTemplates,
  type SmsTemplateFields,
} from "@/lib/sms-templates";

export type { SmsChooserFields };

function choiceLabel(option: string): string {
  if (option.startsWith("Just grabbing")) return "Grabbing materials";
  if (option.startsWith("finishing up")) return "Another job first";
  if (option.startsWith("around [Time]") || option.startsWith("should be there")) return "Around a time";
  if (option.startsWith("in about") || option.startsWith("about [xx]")) return "In a few minutes";
  if (option === "traffic") return "Traffic";
  if (option.startsWith("previous")) return "Previous job ran over";
  return option.replace(/\[[^\]]+\]/g, "").replace(/\s+/g, " ").trim() || option;
}

function chipClass(on: boolean, tone: "portal" | "jobs"): string {
  const selected = tone === "jobs" ? "choice-on border-black bg-black text-white" : "choice-on border-brand-navy bg-brand-navy text-white";
  const idle = "border-slate-300 bg-white text-slate-800";
  return `choice-btn min-h-11 rounded-full border px-3 text-sm font-semibold ${on ? selected : idle}`;
}

export function StatusSmsChooser({
  job,
  tone = "portal",
  clock = "",
  onDraft,
}: {
  job: SmsChooserFields;
  tone?: "portal" | "jobs";
  clock?: string;
  onDraft?: (draft: string) => void;
}) {
  const quoteFirst = quoteFirstChosen(job);
  const purposeBusiness = smsPurposeFromBrand(job.business ?? "", job.brand);
  const purpose = useSmsPurposeFlow(job.jobId ?? "", purposeBusiness);
  const suggestions = useMemo(() => suggestTemplates(job.status, { vacant: job.vacant, quoteFirst }), [job.status, job.vacant, quoteFirst]);
  const jobKey = `${job.status}\n${job.vacant ? "1" : "0"}`;
  const [seenJob, setSeenJob] = useState(jobKey);
  const [index, setIndex] = useState(0);
  const [choices, setChoices] = useState<number[]>([]);
  const [dayKey, setDayKey] = useState("");
  const [dayLabel, setDayLabel] = useState("");
  const [time, setTime] = useState("");
  const [mins, setMins] = useState("15");
  const [reason, setReason] = useState("");
  const [agency, setAgency] = useState(job.agency);
  if (seenJob !== jobKey) {
    setSeenJob(jobKey);
    setIndex(0);
    setChoices([]);
    setAgency(job.agency);
  }
  const picked = suggestions[index] ?? suggestions[0];
  const source = picked ? smsDraftSource(picked, choices) : "";
  const needs = smsDraftNeeds(source);
  const choiceGroups = picked?.id === "on-the-way" ? onTheWayChoices(picked.variant) : [];
  const template = picked ? smsTemplateById(picked.id) : null;
  const audience = template?.audience ?? "tenant";
  const roster = job.tenants ?? [];
  const people = roster.length ? roster : job.tenantPhone ? [{ name: job.name, phone: job.tenantPhone }] : [];
  const tenantPeople = people.filter(usableContactPhone);
  const temporaryPeople = (job.temporaryContacts ?? []).filter(usableContactPhone);
  const defaultPick = audience === "pm" ? "tenants" : temporaryPeople[0]?.phone ? `temp:${temporaryPeople[0].phone}` : "tenants";
  const [recipientPick, setRecipientPick] = useState(defaultPick);
  const recipientContext = `${job.business ?? ""}\n${job.jobId ?? ""}\n`;
  const recipientKey = `${recipientContext}${temporaryPeople.map((person) => person.phone).join(",")}`;
  const [seenRecipients, setSeenRecipients] = useState(recipientKey);
  if (seenRecipients !== recipientKey) {
    setSeenRecipients(recipientKey);
    // Reuse the same deliberate selection for this exact job, never switch
    // to a different recipient just because the saved roster changed.
    if (!seenRecipients.startsWith(recipientContext)) setRecipientPick(defaultPick);
  }
  const send = smsSendPhones({
    audience,
    pick: recipientPick,
    temporary: temporaryPeople,
    tenants: tenantPeople,
    pmPhone: job.pmPhone,
  });
  const booking = picked?.id === "first-visit" && audience !== "pm";
  const phone = send.phones[0] ?? "";
  const phones = send.phones;
  const company = smsAgencyName(agency.trim() || job.agency.trim() || job.pmName.trim());
  const greeting = booking ? (send.temporary ? firstName(send.name) : firstBookingGreetingName(tenantPeople)) : "";
  const fields: SmsTemplateFields = {
    name: send.temporary ? (firstName(send.name) || send.name.trim()) : (greeting || firstName(job.name) || job.name.trim()),
    pmName: company,
    brand: job.brand.trim(),
    agency: company,
    address: job.address.trim(),
    day: dayLabel,
    time: time.trim() || clock.trim(),
    mins: needs.mins ? mins || "15" : "",
    reason: reason.trim(),
    issue: "",
  };
  const plain = source ? fillSmsTemplate(source, fields) : "";
  const quoted = booking
    ? firstBookingSms({
        greetingName: greeting,
        brand: job.brand.trim(),
        address: job.address.trim(),
        agency: company,
        description: withoutScreenshotNote(job.description ?? ""),
        details: { area: job.area, time: job.time, visits: job.visits },
      })
    : "";
  const draft = quoted || plain;
  const missingTime = needs.time && !time.trim() && !clock.trim();
  const missingRecipient = (Boolean(job.jobId) || recipientPick.startsWith("temp:")) && phones.length === 0;
  const href = !missingRecipient && !missingTime && draft ? (phones.length >= 2 ? smsGroupOpenHref(phones, draft) : smsComposeHref(phone, draft)) : "";
  const audienceLabel = send.temporary
    ? `Text temporary contact${send.name ? ` · ${send.name}` : ""}${phone ? ` · ${phone}` : ""}`
    : phones.length >= 2 ? `Text the tenants · ${phones.join(", ")}` : `${audience === "pm" ? "Text the property manager" : "Text the tenant"}${phone ? ` · ${phone}` : " · no number on the job"}`;
  useEffect(() => {
    onDraft?.(missingRecipient ? "" : draft);
  }, [draft, missingRecipient, onDraft]);

  function chooseSuggestion(next: number) {
    setIndex(next);
    setChoices([]);
  }

  if (suggestions.length === 0 || !picked) {
    const fallbackHref = phone ? smsComposeHref(phone, "") : "";
    return (
      <div className="flex flex-col gap-4">
        {purpose.linked ? <SmsPurposeFields purpose={purpose.purpose} onChange={purpose.setPurpose} /> : null}
        {purpose.linked && purpose.confirming && purpose.pending ? (
          <SmsPurposeConfirm purpose={purpose.pending} busy={purpose.busy} error={purpose.error} onConfirm={() => void purpose.confirm()} onCancel={purpose.cancel} />
        ) : null}
        <SmsPurposeNote note={purpose.note} />
        {purpose.logged && purpose.company ? <SmsPurposeChecklist business={purpose.company} jobId={job.jobId ?? ""} logId={purpose.logged.logId} stepKey={purpose.logged.stepKey} status={job.status} /> : null}
        <p className="text-base text-slate-700">No SMS for this status.</p>
        {fallbackHref && !onDraft ? (
          <a href={fallbackHref} onClick={() => purpose.markOpened()} className={`flex min-h-14 items-center justify-center rounded-2xl px-4 text-lg font-semibold text-white ${tone === "jobs" ? "bg-black" : "bg-brand-navy"}`}>
            Open Messages
          </a>
        ) : null}
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-4">
      {purpose.linked ? <SmsPurposeFields purpose={purpose.purpose} onChange={purpose.setPurpose} /> : null}
      {purpose.linked && purpose.confirming && purpose.pending ? (
        <SmsPurposeConfirm purpose={purpose.pending} busy={purpose.busy} error={purpose.error} onConfirm={() => void purpose.confirm()} onCancel={purpose.cancel} />
      ) : null}
      <SmsPurposeNote note={purpose.note} />
      {purpose.logged && purpose.company ? <SmsPurposeChecklist business={purpose.company} jobId={job.jobId ?? ""} logId={purpose.logged.logId} stepKey={purpose.logged.stepKey} status={job.status} /> : null}
      <div>
        <p className="text-sm text-slate-600">{index === 0 ? "Suggested" : "Other wording"}</p>
        <div className="mt-2 flex flex-col gap-2">
          {suggestions.map((item, itemIndex) => (
            <button
              key={`${item.id}:${item.variant}:${itemIndex}`}
              type="button"
              aria-pressed={itemIndex === index}
              onClick={() => chooseSuggestion(itemIndex)}
              className={chipClass(itemIndex === index, tone)}
            >
              {smsButtonLabel(item)}
            </button>
          ))}
        </div>
      </div>
      {choiceGroups.map((options, group) => (
        <div key={`${picked.id}:${group}`} className="flex flex-wrap gap-2" role="group" aria-label="Choose one">
          {options.map((option, optionIndex) => {
            const selected = (choices[group] ?? 0) === optionIndex;
            return (
              <button
                key={option}
                type="button"
                aria-pressed={selected}
                onClick={() =>
                  setChoices((current) => {
                    const next = [...current];
                    next[group] = optionIndex;
                    return next;
                  })
                }
                className={chipClass(selected, tone)}
              >
                {choiceLabel(option)}
              </button>
            );
          })}
        </div>
      ))}
      {needs.day ? (
        <div className="flex flex-wrap gap-2">
          {smsDateChips.map((chip) => (
            <button
              key={chip.key}
              type="button"
              aria-pressed={dayKey === chip.key}
              onClick={() => {
                setDayKey(chip.key);
                setDayLabel(dateFromChip(chip.key));
              }}
              className={chipClass(dayKey === chip.key, tone)}
            >
              {chip.label}
            </button>
          ))}
        </div>
      ) : null}
      {needs.time ? (
        <div className="flex flex-col gap-2">
          <div className="flex flex-wrap gap-2">
            {smsTimeChips.map((chip) => (
              <button key={chip} type="button" aria-pressed={time === chip} onClick={() => setTime(chip)} className={chipClass(time === chip, tone)}>
                {chip}
              </button>
            ))}
          </div>
          <label className="text-sm text-slate-700">
            Time
            <input
              value={time}
              onChange={(event) => setTime(event.target.value.slice(0, 40))}
              className="mt-1 min-h-12 w-full rounded-2xl border border-slate-300 bg-white px-3 text-base"
              placeholder="9:30am"
            />
          </label>
        </div>
      ) : null}
      {needs.mins ? (
        <div className="flex flex-col gap-2">
          <div className="flex flex-wrap gap-2">
            {onTheWayMinuteChips.map((chip) => (
              <button key={chip.value} type="button" aria-pressed={mins === chip.value} onClick={() => setMins(chip.value)} className={chipClass(mins === chip.value, tone)}>
                {chip.label}
              </button>
            ))}
          </div>
          <label className="text-sm text-slate-700">
            Minutes
            <input
              value={mins === "1 hour" ? "" : mins}
              inputMode="numeric"
              onChange={(event) => setMins(event.target.value.replace(/[^\d]/g, "").slice(0, 3) || "15")}
              className="mt-1 min-h-12 w-full rounded-2xl border border-slate-300 bg-white px-3 text-base"
              placeholder="45"
            />
          </label>
        </div>
      ) : null}
      {needs.reason ? (
        <label className="text-sm text-slate-700">
          Reason
          <input value={reason} onChange={(event) => setReason(event.target.value.slice(0, 80))} className="mt-1 min-h-12 w-full rounded-2xl border border-slate-300 bg-white px-3 text-base" />
        </label>
      ) : null}
      {needs.agency ? (
        <label className="text-sm text-slate-700">
          Agency
          <input value={agency} onChange={(event) => setAgency(event.target.value.slice(0, 80))} className="mt-1 min-h-12 w-full rounded-2xl border border-slate-300 bg-white px-3 text-base" />
        </label>
      ) : null}
      {temporaryPeople.length > 0 && audience !== "pm" ? (
        <div className="flex flex-col gap-2">
          <p className="text-sm text-slate-600">Temporary contact</p>
          {temporaryPeople.map((person) => {
            const selected = recipientPick === `temp:${person.phone}`;
            return (
              <button key={person.phone} type="button" aria-pressed={selected} onClick={() => setRecipientPick(`temp:${person.phone}`)} className={`${chipClass(selected, tone)} inline-flex items-center gap-2`}>
                <TemporaryBadge business={job.business} note={person.note} />
                <span className="ml-2">{person.name || "Temporary contact"} · {person.phone}</span>
              </button>
            );
          })}
          {tenantPeople.length > 0 ? (
            <button type="button" aria-pressed={recipientPick === "tenants"} onClick={() => setRecipientPick("tenants")} className={chipClass(recipientPick === "tenants", tone)}>
              Tenants · {tenantPeople.map((person) => person.name || person.phone).join(", ")}
            </button>
          ) : null}
        </div>
      ) : null}
      <p className="text-sm text-slate-600">{audienceLabel}</p>
      {draft && !onDraft && !missingRecipient ? <p className="whitespace-pre-wrap rounded-2xl bg-slate-100 px-4 py-3 text-base text-slate-900">{draft}</p> : null}
      {missingRecipient ? <p role="alert" className="rounded-xl bg-amber-50 px-3 py-2 text-sm text-amber-950">No usable recipient. Review the selected contact on the work order before opening Messages.</p> : null}
      {missingTime ? <p className="text-sm text-slate-700">Choose a time before opening Messages.</p> : null}
      {href && !onDraft && picked?.id === "first-visit" ? (
        <a href={href} onClick={() => purpose.markOpened()} className={`flex min-h-14 items-center justify-center rounded-2xl px-4 text-lg font-semibold text-white ${tone === "jobs" ? "bg-black" : "bg-brand-navy"}`}>
          Open Messages
        </a>
      ) : null}
      {href && !onDraft && picked?.id !== "first-visit" ? (
        <a
          href={href}
          onClick={() => {
            purpose.markOpened();
            const step = picked ? chaseSmsKind(picked.id) : null;
            if (step !== 2 || !job.jobId) return;
            void fetch("/api/platform/chase", {
              method: "POST",
              headers: { "content-type": "application/json" },
              body: JSON.stringify({ jobId: job.jobId, step, phone, status: job.status, name: job.name, address: job.address, brand: job.brand }),
            });
          }}
          className={`flex min-h-14 items-center justify-center rounded-2xl px-4 text-lg font-semibold text-white ${tone === "jobs" ? "bg-black" : "bg-brand-navy"}`}
        >
          Open Messages
        </a>
      ) : null}
      {picked?.id === "first-visit" && job.jobId && job.business && !missingRecipient ? (
        <MessageSentButton language={tone === "jobs" ? "en" : "zh"} business={job.business} jobId={job.jobId} phone={phone} name={send.temporary ? send.name : job.name} />
      ) : null}
      {job.jobId ? (
        <a href={scheduleHref(job.jobId)} target="_blank" rel="noopener noreferrer" className={`flex min-h-14 items-center justify-center rounded-2xl px-4 text-lg font-semibold text-white ${tone === "jobs" ? "bg-black" : "bg-brand-navy"}`}>
          Schedule
        </a>
      ) : null}
      <p className="text-center text-sm text-slate-600">This opens Messages so you can review it. Nothing is sent from this page.</p>
    </div>
  );
}
