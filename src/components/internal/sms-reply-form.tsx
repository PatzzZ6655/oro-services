"use client";

import { useEffect, useRef, useState } from "react";
import { RefreshCw } from "lucide-react";
import { isSmsTestJob, smsJobSearchAfter } from "@/lib/sms-job-statuses";
import { scheduleHref } from "@/lib/job-status/booking-plan";
import { resizeToJpeg } from "@/components/jobs/resize-image";
import { normalizePhone } from "@/lib/jobs-app/phones";
import { withoutScreenshotNote } from "@/lib/jobs-app/tenant-text";
import { ActionHint } from "@/components/jobs/action-hint";
import { openWebPage } from "@/lib/jobs-app/web-page-link";
import { smsBackDepartLabel, smsSkipLeaveLabel } from "@/lib/job-action-hints";
import { departStepLine, leaveStageMessages, pickLinkedSmsJob, smsJobDepartPrompt, smsJobInProgress, statusSmsDefault, type DayStep } from "@/lib/jobs-app/sms-reply-link";
import { smsHref } from "@/lib/jobs-app/sms";
import { saveVisit } from "@/lib/jobs-app/visit";
import { onTheWayChoices, onTheWayMinuteChips, onTheWayVariants, resolveOnTheWay, type OnTheWayVariant } from "@/lib/sms-on-the-way";
import { nextSmsTone, smsToneAt } from "@/lib/sms-reply";
import { clearSmsReplyStorage, smsBodyHref, smsReplyBrands, smsTestComposeHref, type SmsReplyBrand } from "@/lib/sms-reply-client";
import { smsJobPickerLabel, type SmsJobContact, type SmsOpenJob } from "@/lib/sms-reply-job-view";
import { firstBookingSms } from "@/lib/sms-first-booking";
import {
  defaultSmsTenants,
  firstBookingTenantPhones,
  orderedSmsTenants,
  replaceSmsGreeting,
  smsGroupOpenHref,
  smsAgencyName,
  smsReplyGreetingName,
  toggleSmsTenant,
  visibleSmsTenants,
} from "@/lib/sms-reply-tenants";
import {
  dateFromChip,
  defaultVariant,
  fillSmsTemplate,
  highlightSchedule,
  matchSmsTemplate,
  scheduleConflict,
  scheduleFromJob,
  smsDateChips,
  smsMinuteChips,
  smsTemplateById,
  smsTemplateGroups,
  smsTemplates,
  smsDraftNeeds,
  smsTimeChips,
  suggestTemplates,
  templateEnglish,
} from "@/lib/sms-templates";

const fieldClass =
  "mt-1 w-full min-h-12 rounded-xl border border-slate-300 bg-white px-3 py-3 text-base text-slate-900 outline-none focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand-navy";

const brandClass = (on: boolean) =>
  `choice-btn flex min-h-12 items-center justify-center rounded-xl border px-2 text-center text-sm font-semibold ${
    on ? "choice-on border-black bg-black text-white" : "border-slate-300 bg-white text-slate-700"
  }`;

type Shot = {
  mimeType: "image/jpeg" | "image/png" | "image/webp" | "image/heic" | "image/heif";
  data: string;
  preview: string;
};

function fileBase64(file: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const value = String(reader.result ?? "");
      const comma = value.indexOf(",");
      resolve(comma >= 0 ? value.slice(comma + 1) : value);
    };
    reader.onerror = () => reject(new Error("read"));
    reader.readAsDataURL(file);
  });
}

async function readShot(file: File): Promise<Shot> {
  try {
    const jpeg = await resizeToJpeg(file, 1600, 0.75, 0);
    return { mimeType: "image/jpeg", data: await fileBase64(jpeg), preview: URL.createObjectURL(jpeg) };
  } catch {
    const mime = file.type.toLowerCase();
    const allowed = mime === "image/jpeg" || mime === "image/png" || mime === "image/webp" || mime === "image/heic" || mime === "image/heif";
    if (!allowed || file.size > 1_200_000) throw new Error("read");
    return { mimeType: mime as Shot["mimeType"], data: await fileBase64(file), preview: URL.createObjectURL(file) };
  }
}

const emptyFields = {
  name: "",
  pmName: "",
  address: "",
  day: "",
  time: "",
  mins: "",
  reason: "",
  issue: "",
  agency: "",
  brand: "" as SmsReplyBrand | "",
  templateId: "",
  variant: "",
};

function NewMessageButton({ onClick, wide = false }: { onClick: () => void; wide?: boolean }) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={`inline-flex min-h-12 items-center justify-center gap-2 rounded-xl border border-brand-navy bg-white px-3 text-sm font-semibold text-brand-navy ${wide ? "w-full" : ""}`}
    >
      <RefreshCw className="size-4 shrink-0" aria-hidden />
      New message
    </button>
  );
}

type Departed = {
  brand: string;
  visit: string;
  address: string;
  tenant: string;
  phone: string;
  sms: string;
  jobId: string;
  business: SmsReplyBrand;
  title: string;
  departedAt: string;
  testJob: boolean;
};

export function SmsReplyForm({
  initialJobId = "",
  initialBusiness = "",
  initialLeaveStage = false,
  departReady = false,
}: {
  initialJobId?: string;
  initialBusiness?: "" | SmsReplyBrand;
  initialLeaveStage?: boolean;
  departReady?: boolean;
}) {
  const [customerMessage, setCustomerMessage] = useState("");
  const [shot, setShot] = useState<Shot | null>(null);
  const [intent, setIntent] = useState("");
  const [brand, setBrand] = useState<SmsReplyBrand | "">("");
  const [customerName, setCustomerName] = useState("");
  const [mobile, setMobile] = useState("");
  const [draft, setDraft] = useState("");
  const [revision, setRevision] = useState("");
  const [toneStep, setToneStep] = useState<number | null>(null);
  const [ready, setReady] = useState(false);
  const [error, setError] = useState("");
  const errorRef = useRef<HTMLParagraphElement>(null);
  useEffect(() => {
    if (!error) return;
    errorRef.current?.scrollIntoView({ block: "center" });
  }, [error]);
  useEffect(() => {
    if (!initialJobId) return;
    void loadJobs();
  }, [initialJobId]);
  const [pasteNote, setPasteNote] = useState("");
  const [phoneNote, setPhoneNote] = useState("");
  const [pending, setPending] = useState<"write" | "rewrite" | "">("");
  const [copied, setCopied] = useState(false);
  const [jobs, setJobs] = useState<SmsOpenJob[] | null>(null);
  const [jobsNote, setJobsNote] = useState("");
  const [jobKey, setJobKey] = useState("");
  const [contacts, setContacts] = useState<SmsJobContact[]>([]);
  const [selectedPhones, setSelectedPhones] = useState<string[]>([]);
  const [templateId, setTemplateId] = useState("");
  const [variant, setVariant] = useState("");
  const [dateKey, setDateKey] = useState("");
  const [dateLabel, setDateLabel] = useState("");
  const [visitTime, setVisitTime] = useState("");
  const [mins, setMins] = useState("");
  const [agency, setAgency] = useState("");
  const [pmName, setPmName] = useState("");
  const [reason, setReason] = useState("");
  const [issue, setIssue] = useState("");
  const [pickedNote, setPickedNote] = useState("");
  const [jobStatus, setJobStatus] = useState("");
  const [jobOpen, setJobOpen] = useState(false);
  const [jobQuery, setJobQuery] = useState("");
  const [matchNote, setMatchNote] = useState("");
  const [phoneWarning, setPhoneWarning] = useState(false);
  const [saveConfirm, setSaveConfirm] = useState(false);
  const [saveNote, setSaveNote] = useState("");
  const [shotPhone, setShotPhone] = useState("");
  const [draftEdited, setDraftEdited] = useState(false);
  const [departing, setDeparting] = useState(false);
  const [departAsk, setDepartAsk] = useState(false);
  const [departed, setDeparted] = useState<Departed | null>(null);
  const [departChoice, setDepartChoice] = useState<"company" | OnTheWayVariant["id"]>("company");
  const [wayChoices, setWayChoices] = useState<number[]>([]);
  const [departTime, setDepartTime] = useState("");
  const [departMins, setDepartMins] = useState("15");
  const [leaveStage, setLeaveStage] = useState(initialLeaveStage);
  const [dayStep, setDayStep] = useState<DayStep | null>(null);
  const [leaveOutcome, setLeaveOutcome] = useState<"complete" | "return">("complete");
  const leaveOutcomeRef = useRef<"complete" | "return">("complete");
  const [linkedJob, setLinkedJob] = useState<{ business: SmsReplyBrand | ""; jobId: string } | null>(
    initialJobId ? { business: initialBusiness === "emoro" || initialBusiness === "emporo" ? initialBusiness : "", jobId: initialJobId } : null,
  );
  const jobKeyRef = useRef("");
  const shotPhoneRef = useRef("");
  const introRef = useRef({ description: "", area: "", time: "", visits: "" });
  const selectedRef = useRef<SmsJobContact[]>([]);
  const fields = useRef({
    name: "",
    pmName: "",
    address: "",
    day: "",
    time: "",
    mins: "",
    reason: "",
    issue: "",
    agency: "",
    brand: "" as SmsReplyBrand | "",
    templateId: "",
    variant: "",
  });

  const phone = normalizePhone(mobile);
  const selectedTenants = orderedSmsTenants(contacts, selectedPhones);
  const text = draft.trim();
  const chosenJob = jobs?.find((job) => `${job.business}:${job.jobId}` === jobKey) ?? null;
  const testCompose = Boolean(chosenJob && (isSmsTestJob(chosenJob.title) || isSmsTestJob(chosenJob.address)));
  const sendPhones = selectedTenants.length > 0 ? selectedTenants.map((contact) => contact.phone) : phone ? [phone] : [];
  const sendHref = smsTestComposeHref(
    testCompose,
    text
      ? selectedTenants.length >= 2
        ? smsGroupOpenHref(selectedTenants.map((contact) => contact.phone), text)
        : selectedTenants.length === 1
          ? smsHref([phone || selectedTenants[0]!.phone], text)?.href ?? ""
          : phone
            ? smsHref([phone], text)?.href ?? ""
            : ""
      : "",
    sendPhones,
  );
  const messagesHref = smsTestComposeHref(
    testCompose,
    text ? (selectedTenants.length >= 2 ? smsGroupOpenHref(selectedTenants.map((contact) => contact.phone), text) : smsBodyHref(text)) : "",
    selectedTenants.length >= 2 ? sendPhones : [],
  );

  function paintTemplate(next: Partial<typeof fields.current>) {
    Object.assign(fields.current, next);
    const template = smsTemplateById(fields.current.templateId);
    if (!template) return;
    const current = fields.current;
    const greetingName = smsReplyGreetingName(selectedRef.current.length > 0 ? selectedRef.current : [{ name: current.name, phone: "" }]);
    if (greetingName) current.name = greetingName;
    const agency = smsAgencyName(current.agency) || smsAgencyName(current.pmName);
    if (current.templateId === "first-visit") {
      const quoted = firstBookingSms({
        greetingName,
        brand: current.brand ? smsReplyBrands[current.brand] : "",
        address: current.address,
        agency,
        description: introRef.current.description,
        details: introRef.current,
      });
      if (quoted) {
        setDraft(quoted);
        setReady(true);
        return;
      }
    }
    setDraft(
      fillSmsTemplate(templateEnglish(template, current.variant), {
        name: greetingName,
        pmName: agency,
        brand: current.brand ? smsReplyBrands[current.brand] : "",
        agency,
        address: current.address,
        day: current.day,
        time: current.time,
        mins: current.mins,
        reason: current.reason,
        issue: current.issue,
      }),
    );
    setReady(true);
  }

  function applyTenants(list: SmsJobContact[], phones: string[], business: SmsReplyBrand) {
    const chosen = orderedSmsTenants(list, phones);
    selectedRef.current = chosen;
    const greeting = smsReplyGreetingName(chosen);
    const primary = chosen[0];
    setSelectedPhones(chosen.map((contact) => contact.phone));
    if (chosen.length > 0) setJobsNote((current) => (current === "Choose the tenant." ? "" : current));
    setBrand(business);
    fields.current.brand = business;
    if (chosen.length === 1 && primary) {
      setMobile(primary.phone);
      setCustomerName(primary.name);
      fields.current.name = primary.name;
    } else if (chosen.length > 1) {
      setMobile(primary?.phone ?? "");
      setCustomerName(greeting);
      fields.current.name = greeting;
    }
    if (fields.current.templateId && !draftEdited) paintTemplate({ name: fields.current.name, brand: business });
    else if (draftEdited && greeting) setDraft((current) => replaceSmsGreeting(current, greeting));
  }

  async function loadJobs() {
    setJobsNote("");
    setError("");
    try {
      const response = await fetch("/internal/api/sms-reply/jobs", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          ...(departReady ? { depart: true } : {}),
          ...(initialJobId ? { linkJobId: initialJobId, linkBusiness: initialBusiness } : {}),
        }),
      });
      const payload = (await response.json().catch(() => null)) as { ok?: boolean; jobs?: SmsOpenJob[]; message?: string } | null;
      if (!response.ok || !payload?.ok || !Array.isArray(payload.jobs)) {
        setJobsNote(payload?.message || "Active jobs could not be loaded.");
        setJobs([]);
        return;
      }
      setJobs(payload.jobs);
      if (payload.jobs.length === 0) setJobsNote("No active jobs.");
    } catch {
      setJobs([]);
      setJobsNote("Active jobs could not be loaded.");
    }
  }

  useEffect(() => {
    if (!initialJobId || !jobs || jobKeyRef.current) return;
    const found = pickLinkedSmsJob(jobs, initialJobId, initialBusiness);
    if (found) void chooseJob(found, "", true, initialLeaveStage);
  }, [jobs, initialJobId, initialBusiness]);

  async function recordDeparture(job: { business: SmsReplyBrand | ""; jobId: string; title: string; address: string }, kind?: "repair" | "quote") {
    setDeparting(true);
    setJobsNote("");
    setError("");
    try {
      const response = await fetch("/internal/api/sms-reply/depart", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ business: job.business, jobId: job.jobId, ...(kind ? { kind } : {}) }),
      });
      const body = (await response.json().catch(() => null)) as {
        ok?: boolean;
        error?: string;
        message?: string;
        business?: string;
        brand?: string;
        visit?: string;
        address?: string;
        tenant?: string;
        sms?: string;
        departedAt?: string;
        contacts?: Array<{ name?: string; phone?: string }>;
      } | null;
      if (body?.error === "need_depart_kind") {
        setDepartAsk(true);
        return;
      }
      if (!response.ok || !body?.ok) {
        setJobsNote(body?.message || "The departure was not recorded.");
        return;
      }
      setDepartAsk(false);
      const company: SmsReplyBrand = body.business === "emporo" || job.business === "emporo" ? "emporo" : "emoro";
      const testDepart = isSmsTestJob(job.title) || isSmsTestJob(job.address);
      const contact = body.contacts?.find((item) => item.phone) ?? body.contacts?.[0];
      const name = testDepart ? "" : contact?.name || body.tenant || "";
      const number = testDepart ? "" : contact?.phone || "";
      if (name) setCustomerName(name);
      if (number) setMobile(number);
      saveVisit({
        business: company,
        jobId: job.jobId,
        title: job.title || body.address || "Job",
        address: body.address || job.address,
        departedAt: body.departedAt || new Date().toISOString(),
      });
      setDepartChoice("company");
      setWayChoices([]);
      setDeparted({
        brand: body.brand || smsReplyBrands[company],
        visit: body.visit || "",
        address: body.address || job.address,
        tenant: name,
        phone: number,
        sms: body.sms || "",
        jobId: job.jobId,
        business: company,
        title: job.title,
        departedAt: body.departedAt || "",
        testJob: testDepart,
      });
    } catch {
      setJobsNote("The departure was not recorded.");
    } finally {
      setDeparting(false);
    }
  }

  function clearJob() {
    jobKeyRef.current = "";
    setJobKey("");
    setJobStatus("");
    setContacts([]);
    setSelectedPhones([]);
    selectedRef.current = [];
    introRef.current = { description: "", area: "", time: "", visits: "" };
    setPhoneWarning(false);
    setSaveConfirm(false);
    setMatchNote("");
    setJobOpen(false);
    setDayStep(null);
    setLeaveStage(false);
  }

  async function chaseAction(job: SmsOpenJob, action: "next" | "reply" | "agreed") {
    setJobsNote("");
    try {
      const response = await fetch("/jobs/api/schedule", {
        method: "POST",
        headers: { accept: "application/json", "content-type": "application/json" },
        body: JSON.stringify({ jobId: job.jobId, business: job.business, action, phone: mobile, currentStatus: job.status }),
      });
      const body = (await response.json().catch(() => null)) as { ok?: boolean; message?: string; status?: string; href?: string } | null;
      if (!response.ok || !body?.ok) {
        setJobsNote(body?.message || "The chase was not changed.");
        return;
      }
      if (action === "reply" && body.status) {
        setJobStatus(body.status);
        setJobs((current) => current?.map((row) => row.jobId === job.jobId && row.business === job.business ? { ...row, status: body.status ?? row.status } : row) ?? current);
      }
      setJobsNote(body.message || "Saved.");
      if (action === "agreed") openWebPage(body.href || scheduleHref(job.jobId, job.business));
    } catch {
      setJobsNote("The chase was not changed.");
    }
  }

  function showLeaveText(job: { business: SmsReplyBrand; address: string }, name: string, outcome: "complete" | "return" = leaveOutcomeRef.current) {
    const messages = leaveStageMessages({ name, business: job.business, address: job.address });
    const chosen = messages.find((item) => item.id === outcome) ?? messages[0];
    if (!chosen) return;
    leaveOutcomeRef.current = chosen.id;
    setLeaveOutcome(chosen.id);
    setDraft(chosen.text);
    setDraftEdited(false);
    setReady(true);
    setLeaveStage(true);
  }

  async function skipDepartToLeave(job: SmsOpenJob) {
    setDeparting(true);
    setError("");
    setJobsNote("");
    try {
      const response = await fetch("/internal/api/sms-reply/jobs", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ action: "skip-depart", business: job.business, jobId: job.jobId, title: job.title, address: job.address, status: job.status }),
      });
      const body = (await response.json().catch(() => null)) as { ok?: boolean; message?: string } | null;
      if (!response.ok || !body?.ok) {
        setJobsNote(body?.message || "The departure was not skipped. Nothing was sent.");
        return;
      }
      setDayStep((current) => ({ depart: "skipped", departTime: "", leave: current?.leave ?? "none" }));
      showLeaveText(job, customerName);
    } catch {
      setJobsNote("The departure was not skipped. Nothing was sent.");
    } finally {
      setDeparting(false);
    }
  }

  async function chooseJob(job: SmsOpenJob, fromShot = "", applyDefault = false, fromLeaveLink = false) {
    const key = `${job.business}:${job.jobId}`;
    jobKeyRef.current = key;
    setJobKey(key);
    setContacts([]);
    setSelectedPhones([]);
    selectedRef.current = [];
    introRef.current = { description: withoutScreenshotNote(job.description ?? ""), area: "", time: "", visits: "" };
    setBrand(job.business);
    setJobStatus(job.status);
    setMobile("");
    setCustomerName("");
    setError("");
    setPhoneWarning(false);
    setSaveConfirm(false);
    setSaveNote("");
    setJobOpen(false);
    const slot = scheduleFromJob(job.scheduled);
    if (slot) {
      setDateKey(slot.dateKey);
      setDateLabel(slot.dateLabel);
      setVisitTime(slot.time);
    }
    if (fields.current.templateId && !draftEdited) {
      paintTemplate({
        address: job.address,
        brand: job.business,
        name: "",
        day: slot?.dateLabel ?? fields.current.day,
        time: slot?.time ?? fields.current.time,
      });
    } else if (slot) {
      fields.current.address = job.address;
      fields.current.brand = job.business;
      fields.current.day = slot.dateLabel;
      fields.current.time = slot.time;
    } else {
      fields.current.address = job.address;
      fields.current.brand = job.business;
    }
    const localStep = smsJobDepartPrompt({ status: job.status, notionDepartedAt: job.departedAt, fromLeaveLink });
    setDayStep(localStep.step);
    if (localStep.view === "leave" && !draftEdited) showLeaveText(job, "");
    else setLeaveStage(false);
    if (applyDefault && localStep.view !== "leave" && !draftEdited && !fields.current.templateId) {
      const suggestion = statusSmsDefault(job.status);
      if (suggestion) chooseTemplate(suggestion.id, suggestion.variant);
    }
    const testJob = isSmsTestJob(job.title) || isSmsTestJob(job.address);
    const testNote = "TEST job. Departure can be recorded here. No text will be sent.";
    const note = (specific: string) => setJobsNote(testJob ? testNote : specific);
    try {
      const response = await fetch("/internal/api/sms-reply/jobs", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ business: job.business, jobId: job.jobId, departedAt: job.departedAt ?? "" }),
      });
      const payload = (await response.json().catch(() => null)) as {
        ok?: boolean;
        contacts?: SmsJobContact[];
        message?: string;
        description?: string;
        area?: string;
        time?: string;
        visits?: string;
        dayStep?: DayStep;
      } | null;
      if (jobKeyRef.current !== key) return;
      if (!response.ok || !payload?.ok || !Array.isArray(payload.contacts)) {
        setJobsNote(payload?.message || "The tenant number could not be read. Type it below.");
        const next = smsJobDepartPrompt({ status: job.status, step: payload?.dayStep ?? localStep.step, fromLeaveLink });
        setDayStep(next.step);
        if (next.view === "leave" && !draftEdited) showLeaveText(job, "");
        else if (next.view === "depart") setLeaveStage(false);
        return;
      }
      introRef.current = {
        description: typeof payload.description === "string" && payload.description.trim() ? payload.description : introRef.current.description,
        area: typeof payload.area === "string" ? payload.area : "",
        time: typeof payload.time === "string" ? payload.time : "",
        visits: typeof payload.visits === "string" ? payload.visits : "",
      };
      const visible = visibleSmsTenants(payload.contacts);
      setContacts(visible);
      const next = smsJobDepartPrompt({ status: job.status, step: payload.dayStep ?? localStep.step, fromLeaveLink });
      setDayStep(next.step);
      if (next.view === "leave" && !draftEdited) showLeaveText(job, smsReplyGreetingName(visible) || visible[0]?.name || "");
      else if (next.view === "depart") setLeaveStage(false);
      if (fields.current.templateId === "first-visit" && !draftEdited) paintTemplate({});
      const wanted = normalizePhone(fromShot || shotPhoneRef.current);
      const defaults = wanted ? defaultSmsTenants(visible, wanted) : firstBookingTenantPhones(visible);
      if (defaults.length > 0 && (!wanted || defaults[0] === wanted)) {
        applyTenants(visible, defaults, job.business);
        setPhoneWarning(false);
        note("");
        return;
      }
      if (wanted) {
        setMobile(wanted);
        setPhoneWarning(true);
        const named = visible.find((contact) => contact.name);
        if (visible.length === 1 && named) {
          setCustomerName(named.name);
          fields.current.name = named.name;
          setSelectedPhones([named.phone]);
          if (fields.current.templateId && !draftEdited) paintTemplate({ name: named.name, brand: job.business });
        }
        note(visible.length > 1 ? "Choose the tenant." : "");
        return;
      }
      if (visible.length === 0) {
        setCustomerName("");
        note("No tenant mobile on this job. Type the number below.");
        return;
      }
      note("Choose the tenant.");
    } catch {
      if (jobKeyRef.current === key) {
        setDayStep(localStep.step);
        setJobsNote("The tenant number could not be read. Type it below.");
      }
    }
  }

  async function pasteInto(target: "message" | "phone") {
    if (target === "message") setPasteNote("");
    else setPhoneNote("");
    try {
      const text = (await navigator.clipboard.readText()).slice(0, target === "phone" ? 40 : 2000);
      if (target === "message") setCustomerMessage(text);
      else setMobile(text.trim());
    } catch {
      const note = "Couldn't read the clipboard. Paste into the box instead.";
      if (target === "message") setPasteNote(note);
      else setPhoneNote(note);
    }
  }

  async function matchShot(next: Shot) {
    if (jobKeyRef.current) return;
    setMatchNote("");
    setPhoneWarning(false);
    try {
      const response = await fetch("/internal/api/sms-reply/jobs", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ image: { mimeType: next.mimeType, data: next.data } }),
      });
      const payload = (await response.json().catch(() => null)) as {
        ok?: boolean;
        message?: string;
        address?: string;
        phone?: string;
        matchedBy?: string;
        matches?: SmsOpenJob[];
        jobs?: SmsOpenJob[];
      } | null;
      if (jobKeyRef.current) return;
      if (!response.ok || !payload?.ok) {
        setMatchNote(payload?.message || "The screenshot could not be read.");
        return;
      }
      if (Array.isArray(payload.jobs)) setJobs(payload.jobs);
      const seen = normalizePhone(payload.phone || "");
      if (seen) {
        shotPhoneRef.current = seen;
        setShotPhone(seen);
      }
      const matches = Array.isArray(payload.matches) ? payload.matches : [];
      if (matches.length === 1 && matches[0]) {
        const job = matches[0];
        setMatchNote(`Matched from screenshot: ${job.address || job.title} – ${job.status}`);
        await chooseJob(job, seen || "");
        return;
      }
      if (matches.length > 1) {
        setMatchNote(payload.matchedBy === "phone" ? "Several active jobs use this number. Pick one." : "Several active jobs match this address. Pick one.");
        setJobOpen(true);
        return;
      }
      if (seen && !payload.address) {
        setMobile(seen);
        return;
      }
      if (seen) setMobile(seen);
      setMatchNote("No active job found");
    } catch {
      setMatchNote("The screenshot could not be read.");
    }
  }

  async function confirmSave() {
    const job = jobs?.find((item) => `${item.business}:${item.jobId}` === jobKey);
    const number = normalizePhone(shotPhone || mobile);
    if (!job || !number) return;
    setSaveNote("");
    setError("");
    try {
      const response = await fetch("/internal/api/sms-reply/jobs", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ save: true, business: job.business, jobId: job.jobId, phone: number, name: customerName }),
      });
      const payload = (await response.json().catch(() => null)) as { ok?: boolean; message?: string; action?: string; phone?: string } | null;
      if (!response.ok || !payload?.ok) {
        setSaveNote(payload?.message || "The tenant contact could not be saved.");
        return;
      }
      setPhoneWarning(false);
      setSaveConfirm(false);
      setSaveNote(payload.action === "created" ? "Saved a new tenant contact on this job." : "Saved the number on this job's tenant.");
      if (payload.phone && !contacts.some((contact) => contact.phone === payload.phone)) {
        const added = visibleSmsTenants([{ name: customerName, phone: payload.phone || number }]);
        if (added[0]) {
          const next = [...contacts, added[0]];
          setContacts(next);
          applyTenants(next, [...selectedPhones, added[0].phone], job.business);
        }
      }
    } catch {
      setSaveNote("The tenant contact could not be saved.");
    }
  }

  async function choosePhoto(file: File | undefined) {
    setError("");
    if (!file) return;
    try {
      const next = await readShot(file);
      setShot((current) => {
        if (current) URL.revokeObjectURL(current.preview);
        return next;
      });
      if (!jobKeyRef.current) void matchShot(next);
    } catch {
      setError("Couldn't read that photo. Paste the text instead.");
    }
  }

  function clearPhoto() {
    setShot((current) => {
      if (current) URL.revokeObjectURL(current.preview);
      return null;
    });
  }

  function chooseBrand(next: SmsReplyBrand) {
    const chosen = brand === next ? "" : next;
    setBrand(chosen);
    fields.current.brand = chosen;
    if (fields.current.templateId && !draftEdited) paintTemplate({ brand: chosen });
  }

  function chooseTemplate(id: string, nextVariant = "") {
    setPickedNote("");
    setTemplateId(id);
    setDraftEdited(false);
    const template = smsTemplateById(id);
    if (!template) {
      paintTemplate({ templateId: "" });
      return;
    }
    const chosen = nextVariant || defaultVariant(template);
    setVariant(chosen);
    setIntent(template.intent);
    if (id === "first-visit" && contacts.length >= 2) {
      const phones = firstBookingTenantPhones(contacts);
      const group = orderedSmsTenants(contacts, phones);
      selectedRef.current = group;
      setSelectedPhones(group.map((contact) => contact.phone));
      const greeting = smsReplyGreetingName(group);
      if (greeting) {
        setCustomerName(greeting);
        fields.current.name = greeting;
      }
    }
    paintTemplate({ templateId: id, variant: chosen });
  }

  async function ask(nextRevision: string, tone: number | null = null) {
    setError("");
    setCopied(false);
    if (!intent.trim()) {
      setError("Say what you want to reply, in Chinese.");
      return;
    }
    if (nextRevision && !draft.trim()) {
      setError("There is no draft to revise.");
      return;
    }
    let base = "";
    if (!nextRevision && !fields.current.templateId) {
      const picked = matchSmsTemplate(intent);
      if (picked) {
        const template = smsTemplateById(picked.id);
        const chosen = picked.variant || (template ? defaultVariant(template) : "");
        setTemplateId(picked.id);
        setVariant(chosen);
        setPickedNote(template ? `Picked from what you said: ${template.label}` : "");
        setDraftEdited(false);
        paintTemplate({ templateId: picked.id, variant: chosen });
        base = template ? fillSmsTemplate(templateEnglish(template, chosen), {
          name: fields.current.name,
          pmName: fields.current.pmName,
          brand: fields.current.brand ? smsReplyBrands[fields.current.brand] : "",
          agency: fields.current.agency,
          address: fields.current.address,
          day: fields.current.day,
          time: fields.current.time,
          mins: fields.current.mins,
          reason: fields.current.reason,
          issue: fields.current.issue,
        }) : "";
      }
    } else if (fields.current.templateId && !draftEdited) {
      const template = smsTemplateById(fields.current.templateId);
      base = template ? fillSmsTemplate(templateEnglish(template, fields.current.variant), {
        name: fields.current.name,
        pmName: fields.current.pmName,
        brand: fields.current.brand ? smsReplyBrands[fields.current.brand] : "",
        agency: fields.current.agency,
        address: fields.current.address,
        day: fields.current.day,
        time: fields.current.time,
        mins: fields.current.mins,
        reason: fields.current.reason,
        issue: fields.current.issue,
      }) : "";
    } else if (draftEdited) {
      base = draft;
    }
    setPending(nextRevision ? "rewrite" : "write");
    try {
      const response = await fetch("/internal/api/sms-reply", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          customerMessage,
          intent,
          brand,
          customerName: smsReplyGreetingName(selectedTenants.length > 0 ? selectedTenants : [{ name: customerName, phone: "" }]) || customerName,
          tenants: selectedTenants.map((contact) => contact.name).filter(Boolean),
          agency: fields.current.agency || agency,
          image: shot ? { mimeType: shot.mimeType, data: shot.data } : null,
          draft: nextRevision ? draft : "",
          revision: nextRevision,
          base: nextRevision ? "" : base,
          address: fields.current.address,
        }),
      });
      const payload = (await response.json().catch(() => null)) as { ok?: boolean; sms?: string; message?: string } | null;
      if (!response.ok || !payload?.ok || typeof payload.sms !== "string") {
        setError(payload?.message || "The English text couldn't be written. Try again.");
        return;
      }
      setDraft(payload.sms);
      setDraftEdited(true);
      setReady(true);
      if (tone !== null) setToneStep(tone);
      if (nextRevision) setRevision("");
    } catch {
      setError("The English text couldn't be written. Try again.");
    } finally {
      setPending("");
    }
  }

  function startOver() {
    setShot((current) => {
      if (current) URL.revokeObjectURL(current.preview);
      return null;
    });
    setCustomerMessage("");
    setIntent("");
    setBrand("");
    setCustomerName("");
    setMobile("");
    setDraft("");
    setRevision("");
    setReady(false);
    setError("");
    setPasteNote("");
    setPhoneNote("");
    setPending("");
    setCopied(false);
    setJobsNote("");
    jobKeyRef.current = "";
    setJobKey("");
    setContacts([]);
    setSelectedPhones([]);
    selectedRef.current = [];
    introRef.current = { description: "", area: "", time: "", visits: "" };
    setTemplateId("");
    setVariant("");
    setDateKey("");
    setDateLabel("");
    setVisitTime("");
    setMins("");
    setAgency("");
    setPmName("");
    setReason("");
    setIssue("");
    setPickedNote("");
    setJobStatus("");
    setJobOpen(false);
    setJobQuery("");
    setMatchNote("");
    setPhoneWarning(false);
    setSaveConfirm(false);
    setSaveNote("");
    shotPhoneRef.current = "";
    setShotPhone("");
    setDraftEdited(false);
    setDayStep(null);
    setLeaveStage(false);
    fields.current = { ...emptyFields };
    clearSmsReplyStorage([
      typeof localStorage === "undefined" ? null : localStorage,
      typeof sessionStorage === "undefined" ? null : sessionStorage,
    ]);
    window.scrollTo({ top: 0, behavior: "smooth" });
  }

  async function copy() {
    setError("");
    try {
      await navigator.clipboard.writeText(draft);
      setCopied(true);
    } catch {
      setError("Couldn't copy. Select the text and copy it.");
    }
  }

  const selectedJob = jobs?.find((job) => `${job.business}:${job.jobId}` === jobKey) ?? null;
  const departTarget = selectedJob;
  const waySource = departed && departChoice !== "company" ? resolveOnTheWay(departChoice, wayChoices) : "";
  const wayNeeds = smsDraftNeeds(waySource);
  const departText = !departed
    ? ""
    : departChoice === "company"
      ? departed.sms
      : fillSmsTemplate(waySource, {
          name: departed.tenant,
          pmName: "",
          brand: departed.brand,
          agency: "",
          address: departed.address,
          day: "",
          time: departTime,
          mins: wayNeeds.mins ? departMins : "",
          reason: "",
          issue: "",
        });
  const departHref = departed?.phone && departText ? smsHref([departed.phone], departText)?.href ?? "" : "";
  const jobText = jobQuery.trim().toLowerCase();
  const visibleJobs = (jobs ?? []).filter((job) => {
    if (!jobText) return true;
    return `${smsReplyBrands[job.business]} ${job.address} ${job.title} ${job.status}`.toLowerCase().includes(jobText);
  });

  return (
    <div className="space-y-4">
      <div>
        <div className="flex items-center justify-between gap-3">
          <label id="sms-job-label" className="text-sm font-medium text-slate-800">
            Job (optional)
          </label>
          <div className="flex shrink-0 items-center gap-2">
            <button
              type="button"
              onClick={() => void loadJobs()}
              className="min-h-12 rounded-xl border border-slate-300 bg-white px-3 text-sm font-semibold text-brand-navy"
            >
              {jobs === null ? "Show jobs" : "Refresh"}
            </button>
            <NewMessageButton onClick={startOver} />
          </div>
        </div>
        <button
          type="button"
          aria-labelledby="sms-job-label"
          aria-expanded={jobOpen}
          aria-haspopup="listbox"
          onClick={() => {
            setJobOpen((open) => !open);
            if (jobs === null) void loadJobs();
          }}
          className="mt-1 flex min-h-12 w-full items-center gap-2 rounded-xl border border-slate-300 bg-white px-3 text-left"
        >
        {selectedJob ? (
            <>
              <span className={`size-2.5 shrink-0 rounded-full ${selectedJob.business === "emoro" ? "bg-brand-orange" : "bg-brand-blue"}`} aria-hidden />
              <span className="sr-only">{smsReplyBrands[selectedJob.business]}</span>
              <span className="min-w-0 flex-1 truncate text-sm font-semibold text-slate-900">{smsJobPickerLabel(selectedJob)}</span>
              <span className="shrink-0 text-xs text-slate-500">{selectedJob.status}</span>
            </>
          ) : (
            <span className="text-base text-slate-500">Choose a job</span>
          )}
        </button>
        {jobOpen ? (
          <div className="mt-2 rounded-xl border border-slate-300 bg-white p-2">
            {jobs && jobs.length > smsJobSearchAfter ? (
              <input
                type="search"
                value={jobQuery}
                onChange={(event) => setJobQuery(event.target.value)}
                placeholder="Search address or status"
                aria-label="Filter jobs"
                className="mb-2 w-full min-h-11 rounded-lg border border-slate-300 px-3 text-base"
              />
            ) : null}
            <div role="listbox" aria-labelledby="sms-job-label" className="max-h-64 space-y-1 overflow-y-auto">
              <button type="button" onClick={clearJob} className="w-full rounded-lg px-2 py-2 text-left text-sm text-slate-600">
                No job
              </button>
              {visibleJobs.map((job) => {
                const key = `${job.business}:${job.jobId}`;
                const on = jobKey === key;
                return (
                  <button
                    key={key}
                    type="button"
                    role="option"
                    aria-selected={on}
                    onClick={() => void chooseJob(job)}
                    className={`flex w-full items-center gap-2 rounded-lg px-2 py-2 text-left ${on ? "bg-slate-100" : ""}`}
                  >
                    <span className={`size-2.5 shrink-0 rounded-full ${job.business === "emoro" ? "bg-brand-orange" : "bg-brand-blue"}`} aria-hidden />
                    <span className="sr-only">{smsReplyBrands[job.business]}</span>
                    <span className="min-w-0 flex-1 text-sm font-semibold text-slate-900">{smsJobPickerLabel(job)}</span>
                    <span className="shrink-0 text-xs text-slate-500">{job.status}</span>
                  </button>
                );
              })}
              {jobs && visibleJobs.length === 0 ? <p className="px-2 py-2 text-sm text-slate-600">No matching job.</p> : null}
            </div>
          </div>
        ) : null}
        {selectedJob && dayStep ? (
          <p className="mt-2 text-sm text-neutral-500">{departStepLine(dayStep)}</p>
        ) : null}
        {leaveStage && selectedJob ? (
          <div className="mt-3 flex flex-col gap-2">
            <button type="button" onClick={() => setLeaveStage(false)} className="w-fit text-sm font-semibold underline">{smsBackDepartLabel}</button>
            <div className="flex flex-wrap gap-2">
              {leaveStageMessages({
                name: customerName,
                business: selectedJob.business,
                address: selectedJob.address,
              }).map((item) => (
                <button
                  key={item.id}
                  type="button"
                  aria-pressed={leaveOutcome === item.id}
                  onClick={() => {
                    leaveOutcomeRef.current = item.id;
                    setLeaveOutcome(item.id);
                    setDraft(item.text);
                    setDraftEdited(false);
                    setReady(true);
                  }}
                  className={`min-h-11 rounded-full border px-3 text-sm font-semibold ${leaveOutcome === item.id ? "border-black bg-black text-white" : "border-slate-300 bg-white"}`}
                >
                  {item.label}
                </button>
              ))}
            </div>
          </div>
        ) : null}
        {departTarget && !leaveStage && departAsk ? (
          <div className="mt-3 flex flex-col gap-2" role="group" aria-label="Choose one">
            <p className="text-sm text-slate-700">Choose one. Nothing is recorded until you do.</p>
            <button type="button" disabled={departing} onClick={() => void recordDeparture(departTarget, "repair")} className="min-h-11 rounded-xl border border-black px-4 text-left text-base font-semibold disabled:opacity-60">
              维修 Repair
            </button>
            <button type="button" disabled={departing} onClick={() => void recordDeparture(departTarget, "quote")} className="min-h-11 rounded-xl border border-black px-4 text-left text-base font-semibold disabled:opacity-60">
              看现场报价 Inspect & quote
            </button>
          </div>
        ) : null}
        {departTarget && !leaveStage && !departAsk ? (
          <div className="mt-3 flex flex-col gap-2">
            <div className="flex items-start gap-2">
              <button
                type="button"
                disabled={departing}
                onClick={() => void recordDeparture(departTarget)}
                className="flex min-h-16 flex-1 items-center justify-center rounded-xl bg-black px-4 text-xl font-semibold text-white disabled:opacity-60"
              >
                {departing ? "Recording departure" : "出发 Depart"}
              </button>
              {smsJobInProgress(departTarget.status) && dayStep?.depart === "none" ? (
                <div className="flex flex-1 flex-col gap-1">
                  <button
                    type="button"
                    disabled={departing}
                    onClick={() => void skipDepartToLeave(departTarget)}
                    className="flex min-h-16 items-center justify-center rounded-xl border border-black px-3 text-base font-semibold disabled:opacity-60"
                  >
                    {smsSkipLeaveLabel}
                  </button>
                  <ActionHint id="smsSkipLeave" />
                </div>
              ) : null}
            </div>
          </div>
        ) : null}
        {departed ? (
          <section className="mt-3 flex flex-col gap-3 rounded-xl border border-black bg-white p-3">
            {departed.tenant || /collect key|key appointing/i.test(departTarget?.status ?? "") ? (
              <p className="text-lg font-semibold text-slate-900">{departed.tenant || "Property manager"}</p>
            ) : null}
            <p className="text-base text-slate-800">{departed.address || "No address"}</p>
            <div className="flex flex-wrap gap-2" role="group" aria-label="Departure message">
              <button type="button" aria-pressed={departChoice === "company"} onClick={() => setDepartChoice("company")} className={`min-h-11 rounded-full border px-3 text-sm font-semibold ${departChoice === "company" ? "border-black bg-black text-white" : "border-slate-300 bg-white"}`}>
                Depart text
              </button>
              {onTheWayVariants.map((variant) => (
                <button
                  key={variant.id}
                  type="button"
                  aria-pressed={departChoice === variant.id}
                  onClick={() => {
                    setDepartChoice(variant.id);
                    setWayChoices([]);
                  }}
                  className={`min-h-11 rounded-full border px-3 text-sm font-semibold ${departChoice === variant.id ? "border-black bg-black text-white" : "border-slate-300 bg-white"}`}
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
                      return (
                        <button
                          key={option}
                          type="button"
                          aria-pressed={on}
                          onClick={() =>
                            setWayChoices((current) => {
                              const next = [...current];
                              next[group] = optionIndex;
                              return next;
                            })
                          }
                          className={`min-h-11 rounded-full border px-3 text-sm font-semibold ${on ? "border-black bg-black text-white" : "border-slate-300 bg-white"}`}
                        >
                          {option.replace(/\[[^\]]+\]/g, "").replace(/\s+/g, " ").trim()}
                        </button>
                      );
                    })}
                  </div>
                ))
              : null}
            {departChoice !== "company" && wayNeeds.time ? (
              <div className="flex flex-wrap gap-2">
                {smsTimeChips.map((chip) => (
                  <button key={chip} type="button" aria-pressed={departTime === chip} onClick={() => setDepartTime(chip)} className={`min-h-11 rounded-full border px-3 text-sm font-semibold ${departTime === chip ? "border-black bg-black text-white" : "border-slate-300 bg-white"}`}>
                    {chip}
                  </button>
                ))}
              </div>
            ) : null}
            {departChoice !== "company" && wayNeeds.mins ? (
              <div className="flex flex-wrap gap-2">
                {onTheWayMinuteChips.map((chip) => (
                  <button key={chip.value} type="button" aria-pressed={departMins === chip.value} onClick={() => setDepartMins(chip.value)} className={`min-h-11 rounded-full border px-3 text-sm font-semibold ${departMins === chip.value ? "border-black bg-black text-white" : "border-slate-300 bg-white"}`}>
                    {chip.label}
                  </button>
                ))}
              </div>
            ) : null}
            {departed.testJob ? (
              <p className="text-base font-semibold text-slate-900">Departure recorded. No text was sent.</p>
            ) : (
              <>
                {departText ? <p className="whitespace-pre-wrap rounded-xl bg-slate-100 px-3 py-3 text-base text-slate-900">{departText}</p> : null}
                {departHref ? (
                  <a href={departHref} className="flex min-h-14 items-center justify-center rounded-xl bg-brand-navy px-4 text-lg font-semibold text-white">
                    Open in Messages
                  </a>
                ) : (
                  <p className="text-sm text-slate-600">Add the tenant mobile, then open Messages.</p>
                )}
                <p className="text-sm text-slate-600">Nothing is sent from here. Check the name and address, then confirm it in Messages.</p>
              </>
            )}
          </section>
        ) : null}
        {selectedJob && !leaveStage && !(isSmsTestJob(selectedJob.title) || isSmsTestJob(selectedJob.address)) ? (
          <div className="mt-3 flex flex-col gap-2">
            <button type="button" className="flex min-h-14 items-center justify-center rounded-xl border border-black px-4 text-lg font-semibold" onClick={() => void chaseAction(selectedJob, "next")}>
              还没回
            </button>
            <button type="button" className="flex min-h-14 items-center justify-center rounded-xl border border-black px-4 text-lg font-semibold" onClick={() => void chaseAction(selectedJob, "reply")}>
              已回复，时间待确定
            </button>
            <button type="button" className="flex min-h-14 items-center justify-center rounded-xl bg-brand-navy px-4 text-lg font-semibold text-white" onClick={() => void chaseAction(selectedJob, "agreed")}>
              约好了
            </button>
          </div>
        ) : null}
        {matchNote ? <p className="mt-1 text-sm text-slate-700">{matchNote}</p> : null}
        {jobsNote ? <p className="mt-1 text-sm text-slate-600">{jobsNote}</p> : null}
        {phoneWarning && selectedJob ? (
          <div className="mt-2 rounded-xl border border-amber-300 bg-amber-50 p-3">
            <p className="text-sm font-medium text-slate-900">{"This number isn't in Notion for this job"}</p>
            {saveConfirm ? (
              <div className="mt-2">
                <p className="text-sm text-slate-700">
                  {`Add ${shotPhone || phone} to this job's tenant contact? This does not change the property, and it will not replace a number that is already there.`}
                </p>
                <div className="mt-2 flex gap-2">
                  <button type="button" onClick={() => void confirmSave()} className="min-h-11 rounded-xl bg-brand-navy px-3 text-sm font-semibold text-white">
                    Confirm save
                  </button>
                  <button type="button" onClick={() => setSaveConfirm(false)} className="min-h-11 rounded-xl border border-slate-300 bg-white px-3 text-sm font-semibold text-slate-700">
                    Cancel
                  </button>
                </div>
              </div>
            ) : (
              <button type="button" onClick={() => setSaveConfirm(true)} className="mt-2 min-h-11 rounded-xl border border-brand-navy bg-white px-3 text-sm font-semibold text-brand-navy">
                {"Save to this job's tenant"}
              </button>
            )}
            {saveNote ? <p className="mt-2 text-sm text-slate-700">{saveNote}</p> : null}
          </div>
        ) : null}
        {saveNote && !phoneWarning ? <p className="mt-1 text-sm text-slate-700">{saveNote}</p> : null}
        {contacts.length > 1 ? (
          <fieldset className="mt-3">
            <legend className="text-sm font-medium text-slate-800">Tenant contact</legend>
            <p className="mt-1 text-sm text-slate-600">All valid tenants start ticked. Untick anyone who should not get this text.</p>
            <div className="mt-1 space-y-2">
              {contacts.map((contact) => {
                const on = selectedPhones.includes(contact.phone);
                return (
                  <label
                    key={contact.phone}
                    className={`flex min-h-12 w-full items-center justify-between rounded-xl border px-3 text-left text-sm ${on ? "border-brand-navy bg-slate-50" : "border-slate-300 bg-white"}`}
                  >
                    <span className="flex items-center gap-3">
                      <input
                        type="checkbox"
                        checked={on}
                        onChange={() => applyTenants(contacts, toggleSmsTenant(contacts, selectedPhones, contact.phone), jobKey.startsWith("emporo:") ? "emporo" : "emoro")}
                      />
                      <span className="font-semibold text-slate-900">{contact.name || "Tenant"}</span>
                    </span>
                    <span className="text-slate-600">{contact.phone}</span>
                  </label>
                );
              })}
            </div>
          </fieldset>
        ) : null}
      </div>
      <div>
        <div className="flex items-center justify-between gap-3">
          <label htmlFor="customer-message" className="text-sm font-medium text-slate-800">
            Customer message
          </label>
          <button
            type="button"
            onClick={() => void pasteInto("message")}
            className="min-h-11 rounded-xl border border-slate-300 bg-white px-3 text-sm font-semibold text-brand-navy"
          >
            Paste
          </button>
        </div>
        <textarea
          id="customer-message"
          value={customerMessage}
          onChange={(event) => setCustomerMessage(event.target.value)}
          rows={4}
          maxLength={2000}
          placeholder="Paste the text, or add a screenshot below"
          className={fieldClass}
        />
        {pasteNote ? (
          <p role="status" className="mt-1 text-sm text-slate-600">
            {pasteNote}
          </p>
        ) : null}
        <div className="mt-3">
          <label className="flex min-h-12 cursor-pointer items-center justify-center rounded-xl border border-slate-300 bg-white px-3 text-sm font-semibold text-brand-navy">
            <input
              type="file"
              accept="image/*"
              className="sr-only"
              onChange={(event) => {
                void choosePhoto(event.target.files?.[0]);
                event.target.value = "";
              }}
            />
            {shot ? "Change screenshot" : "Add screenshot"}
          </label>
          {shot ? (
            <div className="mt-2">
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src={shot.preview} alt="The text conversation" className="max-h-56 w-full rounded-xl border border-slate-200 object-contain" />
              <button type="button" onClick={clearPhoto} className="mt-1 min-h-11 text-sm font-semibold text-slate-600 underline">
                Remove screenshot
              </button>
            </div>
          ) : (
            <p className="mt-1 text-sm text-slate-600">From the camera roll. The photo is read for context and is not saved.</p>
          )}
        </div>
      </div>

      <div>
        <label htmlFor="sms-template" className="block text-sm font-medium text-slate-800">
          Template (optional)
        </label>
        {jobStatus || jobKey ? (
          <div className="mt-2">
            <p className="text-sm text-slate-600">Suggested for this job</p>
            <div className="mt-1 flex flex-wrap gap-2">
              {suggestTemplates(jobStatus).map((item) => {
                const template = smsTemplateById(item.id);
                const variantLabel = template?.variants?.find((option) => option.id === item.variant)?.label;
                return (
                  <button
                    key={`${item.id}:${item.variant}`}
                    type="button"
                    onClick={() => chooseTemplate(item.id, item.variant)}
                    className="min-h-11 rounded-full border border-brand-navy bg-white px-3 text-sm font-semibold text-brand-navy"
                  >
                    {template?.label}
                    {variantLabel ? ` · ${variantLabel}` : ""}
                  </button>
                );
              })}
            </div>
          </div>
        ) : null}
        <select id="sms-template" value={templateId} onChange={(event) => chooseTemplate(event.target.value)} className={fieldClass}>
          <option value="">None</option>
          {smsTemplateGroups.map((group) => (
            <optgroup key={group} label={group}>
              {smsTemplates
                .filter((template) => template.group === group)
                .map((template) => (
                  <option key={template.id} value={template.id}>
                    {template.label}
                  </option>
                ))}
            </optgroup>
          ))}
        </select>
        {pickedNote ? <p className="mt-1 text-sm text-slate-600">{pickedNote}</p> : null}
        {smsTemplateById(templateId)?.variants ? (
          <div className="mt-2 grid grid-cols-2 gap-2" role="group" aria-label="Template option">
            {smsTemplateById(templateId)?.variants?.map((option) => (
              <button
                key={option.id}
                type="button"
                aria-pressed={variant === option.id}
                onClick={() => {
                  setVariant(option.id);
                  setDraftEdited(false);
                  paintTemplate({ variant: option.id });
                }}
                className={brandClass(variant === option.id)}
              >
                {option.label}
              </button>
            ))}
          </div>
        ) : null}
        <div className="mt-3 space-y-2">
          <p className="text-sm font-medium text-slate-800">Date</p>
          {dateLabel ? <p className="text-base font-semibold text-brand-navy">{dateLabel}</p> : null}
          <div className="flex flex-wrap gap-2">
            {smsDateChips.map((chip) => (
              <button
                key={chip.key}
                type="button"
                aria-pressed={dateKey === chip.key}
                onClick={() => {
                  const label = dateFromChip(chip.key);
                  setDateKey(chip.key);
                  setDateLabel(label);
                  if (fields.current.templateId && !draftEdited) paintTemplate({ day: label });
                  else fields.current.day = label;
                }}
                className={`min-h-11 rounded-full border px-3 text-sm font-semibold ${dateKey === chip.key ? "border-brand-navy bg-brand-navy text-white" : "border-slate-300 bg-white text-slate-800"}`}
              >
                {chip.label}
              </button>
            ))}
          </div>
          <p className="text-sm font-medium text-slate-800">Time</p>
          <div className="flex flex-wrap gap-2">
            {smsTimeChips.map((chip) => (
              <button
                key={chip}
                type="button"
                aria-pressed={visitTime === chip}
                onClick={() => {
                  setVisitTime(chip);
                  if (fields.current.templateId && !draftEdited) paintTemplate({ time: chip });
                  else fields.current.time = chip;
                }}
                className={`min-h-11 rounded-full border px-3 text-sm font-semibold ${visitTime === chip ? "border-brand-navy bg-brand-navy text-white" : "border-slate-300 bg-white text-slate-800"}`}
              >
                {chip}
              </button>
            ))}
          </div>
          <p className="text-sm font-medium text-slate-800">About</p>
          <div className="flex flex-wrap gap-2">
            {smsMinuteChips.map((chip) => (
              <button
                key={chip}
                type="button"
                aria-pressed={mins === chip}
                onClick={() => {
                  setMins(chip);
                  if (fields.current.templateId && !draftEdited) paintTemplate({ mins: chip });
                  else fields.current.mins = chip;
                }}
                className={`min-h-11 rounded-full border px-3 text-sm font-semibold ${mins === chip ? "border-brand-navy bg-brand-navy text-white" : "border-slate-300 bg-white text-slate-800"}`}
              >
                {chip} mins
              </button>
            ))}
          </div>
          {scheduleConflict(intent, { dateKey, time: visitTime }) ? (
            <p role="alert" className="rounded-xl border border-amber-300 bg-amber-50 px-3 py-2 text-sm text-slate-800">
              {scheduleConflict(intent, { dateKey, time: visitTime })}
            </p>
          ) : null}
        </div>
        {templateId === "first-visit" ? (
          <label className="mt-3 block text-sm font-medium text-slate-800">
            Agency
            <input value={agency} onChange={(event) => { setAgency(event.target.value); if (!draftEdited) paintTemplate({ agency: event.target.value }); }} className={fieldClass} />
          </label>
        ) : null}
        {smsTemplateById(templateId)?.audience === "pm" ? (
          <label className="mt-3 block text-sm font-medium text-slate-800">
            PM name
            <input value={pmName} onChange={(event) => { setPmName(event.target.value); if (!draftEdited) paintTemplate({ pmName: event.target.value }); }} className={fieldClass} />
          </label>
        ) : null}
        {templateId === "reschedule" ? (
          <label className="mt-3 block text-sm font-medium text-slate-800">
            Reason
            <input value={reason} onChange={(event) => { setReason(event.target.value); if (!draftEdited) paintTemplate({ reason: event.target.value }); }} className={fieldClass} />
          </label>
        ) : null}
        {templateId === "emergency" ? (
          <div className="mt-3 flex gap-2">
            {["water", "gas"].map((kind) => (
              <button key={kind} type="button" aria-pressed={issue === kind} onClick={() => { setIssue(kind); if (!draftEdited) paintTemplate({ issue: kind }); }} className={brandClass(issue === kind)}>
                {kind}
              </button>
            ))}
          </div>
        ) : null}
      </div>

      <div>
        <label htmlFor="reply-intent" className="block text-sm font-medium text-slate-800">
          What you want to say
        </label>
        <textarea
          id="reply-intent"
          lang="zh-Hans"
          value={intent}
          onChange={(event) => setIntent(event.target.value)}
          rows={4}
          maxLength={2000}
          placeholder="Dictate in Chinese"
          className={fieldClass}
        />
        <p className="mt-1 text-sm text-slate-600">Use the keyboard microphone and dictate in Chinese.</p>
      </div>

      <fieldset>
        <legend className="text-sm font-medium text-slate-800">Brand (optional)</legend>
        <div className="mt-1 grid grid-cols-2 gap-2">
          {(Object.keys(smsReplyBrands) as SmsReplyBrand[]).map((id) => (
            <button key={id} type="button" aria-pressed={brand === id} onClick={() => chooseBrand(id)} className={brandClass(brand === id)}>
              {smsReplyBrands[id]}
            </button>
          ))}
        </div>
      </fieldset>

      <div>
        <label htmlFor="customer-name" className="block text-sm font-medium text-slate-800">
          Customer name (optional)
        </label>
        <input
          id="customer-name"
          value={customerName}
          onChange={(event) => {
            const value = event.target.value;
            setCustomerName(value);
            fields.current.name = value;
            if (fields.current.templateId && !draftEdited) paintTemplate({ name: value });
          }}
          maxLength={80}
          autoComplete="off"
          placeholder="Leave blank to say Hi tenant"
          className={fieldClass}
        />
      </div>

      <div>
        <div className="flex items-center justify-between gap-3">
          <label htmlFor="customer-mobile" className="text-sm font-medium text-slate-800">
            Customer mobile (optional)
          </label>
          <button
            type="button"
            onClick={() => void pasteInto("phone")}
            className="min-h-11 rounded-xl border border-slate-300 bg-white px-3 text-sm font-semibold text-brand-navy"
          >
            Paste
          </button>
        </div>
        <input
          id="customer-mobile"
          value={mobile}
          onChange={(event) => setMobile(event.target.value)}
          inputMode="tel"
          autoComplete="tel"
          placeholder="0412 345 678"
          className={fieldClass}
        />
        {phone ? <p className="mt-1 text-sm text-slate-600">{phone}</p> : null}
        {phoneNote ? (
          <p role="status" className="mt-1 text-sm text-slate-600">
            {phoneNote}
          </p>
        ) : null}
        {mobile.trim() && !phone ? <p className="mt-1 text-sm text-slate-600">Use an Australian mobile, for example 0412 345 678.</p> : null}
      </div>

      {error ? (
        <p ref={errorRef} role="alert" className="rounded-xl border border-red-300 bg-red-50 px-3 py-2 text-sm text-red-800">
          {error}
        </p>
      ) : null}

      <button
        type="button"
        onClick={() => void ask("")}
        disabled={pending !== ""}
        className="flex min-h-12 w-full items-center justify-center rounded-xl bg-brand-navy px-4 text-base font-semibold text-white disabled:opacity-60"
      >
        {pending === "write" ? "Writing…" : "Write English"}
      </button>

      {ready ? (
        <section className="space-y-3 rounded-2xl border border-slate-200 bg-white p-4" aria-label="English draft">
          <label htmlFor="english-draft" className="block text-sm font-medium text-slate-800">
            English SMS
          </label>
          <p className="whitespace-pre-wrap rounded-xl bg-slate-50 px-3 py-3 text-base leading-relaxed text-slate-900">
            {highlightSchedule(draft).map((part, index) =>
              part.mark ? (
                <mark key={index} className="rounded bg-amber-200 px-0.5 text-slate-900">
                  {part.text}
                </mark>
              ) : (
                <span key={index}>{part.text}</span>
              ),
            )}
          </p>
          <textarea
            id="english-draft"
            lang="en-AU"
            value={draft}
            onChange={(event) => {
              setDraft(event.target.value);
              setDraftEdited(true);
              setCopied(false);
            }}
            rows={5}
            className={fieldClass}
          />
          <label htmlFor="reply-revision" className="block text-sm font-medium text-slate-800">
            Revise
          </label>
          <textarea
            id="reply-revision"
            lang="zh-Hans"
            value={revision}
            onChange={(event) => setRevision(event.target.value)}
            rows={3}
            maxLength={2000}
            placeholder="Dictate a change, for example shorter, or mention Tuesday"
            className={fieldClass}
          />
          {toneStep !== null ? <p className="text-xs font-medium text-slate-500">{smsToneAt(toneStep).label}</p> : null}
          <button
            type="button"
            onClick={() => {
              if (revision.trim()) {
                void ask(revision.trim());
                return;
              }
              if (!draft.trim()) {
                setError("There is no draft to revise.");
                return;
              }
              const tone = nextSmsTone("", toneStep);
              void ask(tone.revision, tone.tone);
            }}
            disabled={pending !== ""}
            className="flex min-h-12 w-full items-center justify-center rounded-xl border border-slate-300 bg-white px-4 text-sm font-semibold text-slate-800 disabled:opacity-60"
          >
            {pending === "rewrite" ? "Rewriting…" : "Rewrite"}
          </button>
          {sendHref ? (
            <a href={sendHref} className="flex min-h-12 w-full items-center justify-center rounded-xl bg-brand-navy px-4 text-base font-semibold text-white">
              Send
            </a>
          ) : (
            <button type="button" disabled className="flex min-h-12 w-full items-center justify-center rounded-xl bg-slate-200 px-4 text-base font-semibold text-slate-500">
              Send
            </button>
          )}
          <div className="grid grid-cols-2 gap-2">
            <button
              type="button"
              onClick={() => void copy()}
              className="flex min-h-12 items-center justify-center rounded-xl border border-brand-navy bg-white px-3 text-sm font-semibold text-brand-navy"
            >
              {copied ? "Copied" : "Copy"}
            </button>
            {messagesHref ? (
              <a href={messagesHref} className="flex min-h-12 items-center justify-center rounded-xl border border-brand-navy bg-white px-3 text-center text-sm font-semibold text-brand-navy">
                Open in Messages
              </a>
            ) : (
              <span className="flex min-h-12 items-center justify-center rounded-xl bg-slate-200 px-3 text-center text-sm font-semibold text-slate-500">
                Open in Messages
              </span>
            )}
          </div>
          <p className="text-sm text-slate-600">Nothing is sent from here. Send opens Messages with the number and the text, and you confirm it there.</p>
        </section>
      ) : null}
      <NewMessageButton wide onClick={startOver} />
    </div>
  );
}
