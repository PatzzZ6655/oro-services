"use client";

import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { JobsClientError, postJobs, postJobsForm } from "@/components/jobs/api";
import { KeepPage } from "@/components/jobs/keep-page";
import { PhotoBurst } from "@/components/jobs/photo-burst";
import { SmsPicker } from "@/components/jobs/sms-picker";
import { SkipContinueScreen } from "@/components/jobs/skip-continue-screen";
import { compressFiles } from "@/components/jobs/resize-image";
import { ErrorBanner, FieldReason, Marked, redBorder } from "@/components/jobs/field-error";
import { BackLink, JobsButton, JobsLink, Screen, Spinner, fieldClass } from "@/components/jobs/ui";
import { ActionHint } from "@/components/jobs/action-hint";
import { copyChildLabel, copyOwnLabel } from "@/lib/job-action-hints";
import { clearNewJobLabel } from "@/lib/new-job-clear";
import {
  clearStoredNewJobDraft,
  clearStoredNewJobIntro,
  emptyNewJobDraft,
  newJobDraftDirty,
  parseNewJobDraft,
  parseNewJobIntroHold,
  parseReadSnapshot,
  readNewJobSnapshot,
  rewindIntroToCheck,
  writeStoredNewJobDraft,
  writeStoredNewJobIntro,
  type NewJobDraft,
  type NewJobReadSnapshot,
} from "@/lib/jobs-app/new-job-draft";
import {
  blankTenants,
  tenantsAfterCapture,
  maxJobTenants,
  newJobNeedDetail,
  newJobTextCoversScreenshots,
  newJobTextLimits,
  preferTyped,
  readNewJobText,
  screenshotReadFallback,
  tenantLimits,
  tenantsFromRead,
  tenantsFromTyped,
  type JobTenant,
} from "@/lib/jobs-app/new-job-text";
import { IntroEmailForm } from "@/components/jobs/intro-email-form";
import { introCcPayload, introDraftIssue, introEmailAddress, introEmailWasSent, introLandingNotice, introLandingNoticeKey, introStatusText, introTemplateText, type IntroDraftIssue, type IntroTemplate, type IntroTenant } from "@/lib/jobs-app/intro-email";
import { emptyJobDetails, type JobDetails } from "@/lib/jobs-app/job-details";
import { NewJobSetupFields, type ParentPick } from "@/components/jobs/new-job-setup-fields";
import { SituationPicker } from "@/components/jobs/situation-picker";
import type { AccessChoice, JobTypeChoice, LinkChoice } from "@/lib/jobs-app/new-job-setup";
import { firstContactChooserHref, jobRecordHref, skipHidesTenantSms } from "@/lib/jobs-app/skip-continue";
import { situationPlan, type Situation } from "@/lib/jobs-app/situation";
import { confidentJobTitle, normalisePropertyAddress } from "@/lib/jobs-app/job-place";
import { fillSmsTemplate, smsTemplates } from "@/lib/sms-templates";
import { voucherNote } from "@/lib/jobs-app/voucher";
import { keptCount, NEW_JOB_MAX_EDGE, NEW_JOB_MAX_IMAGES, NEW_JOB_QUALITIES } from "@/lib/jobs-app/photos";
import { addNewCustomerChoice, customerChoiceLabel, type AgencyClient, type ClientLookup } from "@/lib/jobs-app/client-match";
import type { JobCopyPrefill } from "@/lib/jobs-app/job-copy";
import { businessLabel, isBusiness, type Business, type Contact, type NewJobResult } from "@/lib/jobs-app/types";

function firstSmsHref(result: NewJobResult, status: string, details: JobDetails, business: Business): string {
  const people = (result.tenants.length > 0
    ? result.tenants
    : [
        { name: result.tenant1, phone: result.phone1, email: result.email1 },
        { name: result.tenant2, phone: result.phone2, email: "" },
      ]
  ).filter((row) => row.name.trim() || row.phone.trim());
  const first = people.find((row) => row.phone.trim()) ?? people[0];
  return firstContactChooserHref({
    status,
    jobId: result.jobId,
    business,
    name: first?.name || result.tenant1,
    address: result.address,
    brand: result.brand,
    phone: first?.phone || result.phone1,
    pmName: result.pmName,
    pmPhone: result.pmPhone,
    agency: result.pmAgency,
    tenants: people,
    description: result.desc || result.description,
    area: details.area,
    time: details.time,
    visits: details.visits,
  });
}

function created(value: boolean | null): string {
  if (value === true) return "New";
  if (value === false) return "Already there";
  return "—";
}

function VoucherLine({
  status,
  code,
  value,
  redeemedDate,
}: {
  status: NewJobResult["voucherStatus"];
  code: string;
  value: string;
  redeemedDate: string;
}) {
  const note = voucherNote(status, code, value, redeemedDate);
  if (!note) return null;
  if (note.tone === "warn") {
    return (
      <p role="alert" className="rounded-2xl border border-black px-4 py-3 text-base">
        {note.text}
      </p>
    );
  }
  return <p className="text-base">{note.text}</p>;
}

function Line({ label, value }: { label: string; value: string }) {
  if (!value) return null;
  return (
    <p>
      <span className="text-sm text-neutral-600">{label}</span>
      <span className="mt-1 block text-lg">{value}</span>
    </p>
  );
}

function ignoreDraftStore() {
  return () => {};
}

const chooseCompany = "Choose Emoro Building or Emporo Plumbing first";
const screenshotsClearedOnCheck = "The screenshots were cleared when the page reloaded. The recognised details are still here.";
const screenshotsClearedOnCapture = "The screenshots were cleared when the page reloaded. Add them again if you still want them on the job.";

function ActionNotice({ message, busyLabel }: { message: string; busyLabel: string }) {
  const ref = useRef<HTMLParagraphElement>(null);
  useEffect(() => {
    if (!message && !busyLabel) return;
    ref.current?.scrollIntoView({ block: "center" });
  }, [message, busyLabel]);
  if (!message && !busyLabel) return null;
  return (
    <p ref={ref} role={message && !busyLabel ? "alert" : "status"} className="rounded-2xl border border-black px-4 py-3 text-base">
      {busyLabel || message}
    </p>
  );
}

function typedDraft(values: {
  tenantName: string;
  phone: string;
  address: string;
  description: string;
  workOrderNumber: string;
  notes: string;
}) {
  const draft = new FormData();
  draft.set("tenantName", values.tenantName);
  draft.set("phone", values.phone);
  draft.set("address", values.address);
  draft.set("description", values.description);
  draft.set("workOrderNumber", values.workOrderNumber);
  draft.set("notes", values.notes);
  return readNewJobText(draft);
}

function contactingSms(result: NewJobResult, business: Business): string {
  const template = smsTemplates.find((item) => item.id === "first-visit");
  return fillSmsTemplate(template?.english ?? "", {
    name: "",
    pmName: result.pmName,
    brand: businessLabel(business),
    agency: result.pmAgency,
    address: result.address,
    day: "",
    time: "",
    mins: "",
    reason: "",
    issue: "",
  });
}

function jobText(result: NewJobResult, notes: string, typedTitle: string, typedDescription: string): string {
  return [result.jobTitle, typedTitle, result.description, result.desc, typedDescription, notes].join("\n");
}

type SkipFacts = { hide: boolean; status: string; vacant: boolean };

function rememberSchedule(nextBusiness: Business, jobId: string, setWhen: (value: string) => void, goLogin: () => void) {
  if (!jobId) return;
  void postJobs<{ job: { scheduled?: string } }>("/jobs/api/job", { action: "load", business: nextBusiness, jobId })
    .then((loaded) => setWhen(typeof loaded.job.scheduled === "string" ? loaded.job.scheduled : ""))
    .catch((reason: unknown) => {
      if (reason instanceof JobsClientError && reason.status === 401) goLogin();
    });
}

/** Read the checkbox and status only. Skip does not write them. */
async function tenantTextFacts(result: NewJobResult, business: Business, notes: string, typedTitle: string, typedDescription: string): Promise<SkipFacts> {
  const text = jobText(result, notes, typedTitle, typedDescription);
  if (!result.jobId) return { hide: skipHidesTenantSms({ text }), status: "", vacant: false };
  try {
    const loaded = await postJobs<{ job: { vacant: boolean; status: string } }>("/jobs/api/job", {
      action: "load",
      business,
      jobId: result.jobId,
    });
    return {
      hide: skipHidesTenantSms({ vacant: loaded.job.vacant, status: loaded.job.status, text }),
      status: loaded.job.status,
      vacant: loaded.job.vacant,
    };
  } catch (reason) {
    if (reason instanceof JobsClientError && reason.status === 401) throw reason;
    return { hide: skipHidesTenantSms({ text }), status: "", vacant: false };
  }
}

function contactingContacts(result: NewJobResult): Contact[] {
  const listed = result.tenants
    .filter((row) => row.phone.trim())
    .map((row) => ({ name: row.name, phone: row.phone, sms: "" }));
  if (listed.length > 0) return listed;
  return [
    { name: result.tenant1, phone: result.phone1, sms: "" },
    { name: result.tenant2, phone: result.phone2, sms: "" },
  ].filter((row) => row.phone.trim());
}

export function NewJobScreen() {
  const [step, setStep] = useState<"capture" | "check">("capture");
  const [business, setBusiness] = useState<Business | null>(null);
  const [files, setFiles] = useState<File[]>([]);
  const [readyFiles, setReadyFiles] = useState<File[]>([]);
  const [tenantName, setTenantName] = useState("");
  const [phone, setPhone] = useState("");
  const [tenants, setTenants] = useState<JobTenant[]>(blankTenants());
  const [address, setAddress] = useState("");
  const [jobTitle, setJobTitle] = useState("");
  const [pmName, setPmName] = useState("");
  const [pmAgency, setPmAgency] = useState("");
  const [pmEmail, setPmEmail] = useState("");
  const [pmPhone, setPmPhone] = useState("");
  const [clientChoices, setClientChoices] = useState<AgencyClient[]>([]);
  const [clientPick, setClientPick] = useState("");
  const [clientStatus, setClientStatus] = useState<"idle" | "none" | "one" | "several">("idle");
  const [description, setDescription] = useState("");
  const [workOrderNumber, setWorkOrderNumber] = useState("");
  const [notes, setNotes] = useState("");
  const [voucher, setVoucher] = useState("");
  const [readSnapshot, setReadSnapshot] = useState<NewJobReadSnapshot | null>(null);
  const [screenshotCount, setScreenshotCount] = useState(0);
  const [screenshotsCleared, setScreenshotsCleared] = useState(false);
  const [hydrated, setHydrated] = useState(false);
  const [busy, setBusy] = useState<"read" | "create" | null>(null);
  const pending = useRef(false);
  const clientChosen = useRef(false);
  const [error, setError] = useState("");
  const [marks, setMarks] = useState<Record<string, string>>({});
  const [summary, setSummary] = useState("");
  const [result, setResult] = useState<NewJobResult | null>(null);
  const [introPhase, setIntroPhase] = useState<"preview" | "status" | "sms" | "done">("preview");
  const [introStatus, setIntroStatus] = useState<{ status: string; message: string; error: string } | null>(null);
  const [introBusy, setIntroBusy] = useState<"send" | "skip" | null>(null);
  const [introEdit, setIntroEdit] = useState<{ key: string; subject: string; body: string; picked: boolean[]; extra: string } | null>(null);
  const [introTemplate, setIntroTemplate] = useState<IntroTemplate>("default");
  const [jobType, setJobType] = useState<JobTypeChoice | "">("");
  const [linkChoice, setLinkChoice] = useState<LinkChoice>("new");
  const [parentJobId, setParentJobId] = useState("");
  const [access, setAccess] = useState<AccessChoice>("tenant");
  const [neighbourInvolved, setNeighbourInvolved] = useState(false);
  const [sendIntro, setSendIntro] = useState(true);
  const [sendFirstSms, setSendFirstSms] = useState(true);
  const [situation, setSituation] = useState<Situation>("tenant");
  const [emergency, setEmergency] = useState(false);
  const [introScheduled, setIntroScheduled] = useState("");
  const [introSwitch, setIntroSwitch] = useState<IntroTemplate | null>(null);
  const [rewindAsk, setRewindAsk] = useState(false);
  const [introIssue, setIntroIssue] = useState<IntroDraftIssue | null>(null);
  const [skipFacts, setSkipFacts] = useState<SkipFacts>({ hide: false, status: "", vacant: false });
  const [ccPm, setCcPm] = useState(false);
  const [jobDetails, setJobDetails] = useState<JobDetails>(emptyJobDetails);
  const router = useRouter();
  const fromJob = useSearchParams().get("from") ?? "";
  const fromBusiness = useSearchParams().get("business") ?? "";
  const [copyAsChild, setCopyAsChild] = useState(false);
  const draftCache = useRef<string | null>(null);
  const stored = useSyncExternalStore(
    ignoreDraftStore,
    () => {
      if (draftCache.current === null) draftCache.current = readNewJobSnapshot();
      return draftCache.current;
    },
    () => "",
  );
  if (!hydrated && stored !== "") {
    setHydrated(true);
    if (stored.startsWith("intro\n")) {
      const held = parseNewJobIntroHold(stored.slice(6));
      if (held) {
        setBusiness(held.business);
        setTenants(held.tenants);
        setResult(held.result);
        setIntroPhase("preview");
        if (held.result.jobId) rememberSchedule(held.business, held.result.jobId, setIntroScheduled, () => router.push("/jobs/login"));
      }
    } else if (stored.startsWith("draft\n")) {
      const draft = parseNewJobDraft(stored.slice(6));
      if (draft) {
        setStep(draft.step);
        setBusiness(draft.business || null);
        setTenantName(draft.tenantName);
        setPhone(draft.phone);
        setTenants(draft.tenants);
        setAddress(draft.address);
        setPmAgency(draft.pmAgency);
        setDescription(draft.description);
        setNotes(draft.notes);
        setWorkOrderNumber(draft.workOrderNumber);
        setVoucher(draft.voucher);
        setReadSnapshot(draft.read);
        setScreenshotCount(draft.screenshotCount);
        setScreenshotsCleared(draft.screenshotCount > 0);
      }
    }
  }

  const currentDraft = useCallback((): NewJobDraft => {
    return {
      ...emptyNewJobDraft(),
      step,
      business: business ?? "",
      tenantName,
      phone,
      tenants,
      address,
      pmAgency,
      description,
      notes,
      workOrderNumber,
      voucher,
      read: readSnapshot,
      screenshotCount,
    };
  }, [step, business, tenantName, phone, tenants, address, pmAgency, description, notes, workOrderNumber, voucher, readSnapshot, screenshotCount]);

  function resetForm() {
    clearStoredNewJobDraft();
    clearStoredNewJobIntro();
    draftCache.current = "\0";
    setStep("capture");
    setBusiness("emoro");
    setFiles([]);
    setReadyFiles([]);
    setTenantName("");
    setPhone("");
    setTenants(blankTenants());
    setAddress("");
    setJobTitle("");
    setPmName("");
    setPmAgency("");
    setPmEmail("");
    setPmPhone("");
    clientChosen.current = false;
    setClientChoices([]);
    setClientPick("");
    setClientStatus("idle");
    setDescription("");
    setWorkOrderNumber("");
    setNotes("");
    setVoucher("");
    setReadSnapshot(null);
    setScreenshotCount(0);
    setScreenshotsCleared(false);
    setError("");
    setMarks({});
    setSummary("");
    setResult(null);
    setJobType("");
    setLinkChoice("new");
    setParentJobId("");
    setAccess("tenant");
    setNeighbourInvolved(false);
    setSendIntro(true);
    setSendFirstSms(true);
    setSituation("tenant");
    setEmergency(false);
    setJobDetails(emptyJobDetails);
    setIntroTemplate("default");
    setCcPm(false);
    setSkipFacts({ hide: false, status: "", vacant: false });
    setIntroPhase("preview");
    setIntroStatus(null);
    setIntroEdit(null);
    setIntroIssue(null);
    setRewindAsk(false);
  }

  useEffect(() => {
    if (!fromJob || !isBusiness(fromBusiness)) return;
    let cancel = false;
    void postJobs<{ prefill: JobCopyPrefill }>("/jobs/api/job", { action: "copyPrefill", business: fromBusiness, jobId: fromJob })
      .then((copied) => {
        if (cancel) return;
        const prefill = copied.prefill;
        const people = prefill.tenants.length > 0 ? prefill.tenants : blankTenants();
        setBusiness(prefill.business);
        setAddress(prefill.address);
        setTenants(people);
        setTenantName(people[0]?.name ?? "");
        setPhone(people[0]?.phone ?? "");
        setPmAgency(prefill.pmAgency);
        setPmEmail(prefill.pmEmail);
        setDescription("");
        setNotes("");
        setJobTitle("");
        setJobType("");
        setLinkChoice("new");
        setParentJobId("");
        setJobDetails(emptyJobDetails);
        if (prefill.vacant) {
          setAccess("vacant");
          setSituation("vacant");
        }
      })
      .catch(() => { if (!cancel) setError("The job could not be copied onto this form."); });
    return () => { cancel = true; };
  }, [fromBusiness, fromJob]);

  useEffect(() => {
    if (!hydrated || result) return;
    writeStoredNewJobDraft(currentDraft());
  }, [hydrated, result, currentDraft]);

  useEffect(() => {
    if (!hydrated || result) return;
    const dirty = newJobDraftDirty(currentDraft()) || files.length > 0;
    if (!dirty) return;
    const onBeforeUnload = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = "";
    };
    window.addEventListener("beforeunload", onBeforeUnload);
    return () => window.removeEventListener("beforeunload", onBeforeUnload);
  }, [hydrated, result, currentDraft, files.length]);

  async function matchClients(scan: { agency: string; hint: string; name: string; email: string; phone: string }) {
    if (clientChosen.current) return;
    const hasDetail = Boolean(scan.agency.trim() || scan.name.trim() || scan.phone.trim() || scan.email.includes("@"));
    if (!isBusiness(business) || !hasDetail) {
      setClientChoices([]);
      setClientPick("");
      setClientStatus("idle");
      return;
    }
    try {
      const found = await postJobs<ClientLookup>("/jobs/api/new/clients", {
        business,
        agency: scan.agency,
        hint: scan.hint,
        name: scan.name,
        email: scan.email,
        phone: scan.phone,
      });
      setClientChoices(found.suggestions);
      setClientPick(found.pick?.id ?? "");
      setClientStatus(found.status);
    } catch {
      setClientChoices([]);
      setClientPick("");
      setClientStatus("none");
    }
  }

  function showMarks(next: Record<string, string>, banner = "") {
    setError("");
    setMarks(next);
    const count = Object.keys(next).length;
    setSummary(count > 1 ? banner || Object.values(next).join(" ") : "");
  }

  function clearMark(id: string) {
    setMarks((current) => {
      if (!current[id]) return current;
      const next = { ...current };
      delete next[id];
      if (Object.keys(next).length < 2) setSummary("");
      return next;
    });
  }

  function chooseClient(client: AgencyClient) {
    clientChosen.current = true;
    setClientChoices((current) => current.some((row) => row.id === client.id) ? current : [...current, client]);
    setClientPick(client.id);
    setClientStatus("one");
  }

  function chooseAddNewCustomer() {
    clientChosen.current = true;
    setClientPick(addNewCustomerChoice);
  }

  function customerScan(agency = pmAgency) {
    return { agency, hint: "", name: pmName, email: pmEmail, phone: pmPhone };
  }

  async function continueToCheck() {
    if (pending.current) return;
    if (!isBusiness(business)) {
      showMarks({ company: chooseCompany });
      return;
    }
    if (files.length === 0) {
      setReadyFiles([]);
      setTenants(tenantsAfterCapture(tenants, tenantName, phone));
      setError("");
      setMarks({});
      setSummary("");
      void matchClients(customerScan());
      setStep("check");
      return;
    }
    pending.current = true;
    setError("");
    setBusy("read");
    let compressed: File[] = [];
    try {
      compressed = await compressFiles(files.slice(0, NEW_JOB_MAX_IMAGES), NEW_JOB_MAX_EDGE, NEW_JOB_QUALITIES);
      const count = keptCount(compressed.map((file) => file.size));
      if (count === 0 || count < compressed.length) {
        showMarks({ photos: "The photos are too large. Choose fewer." });
        return;
      }
      const form = new FormData();
      form.set("business", business);
      const code = voucher.trim().toUpperCase().replace(/\s+/g, "");
      if (code) form.set("voucher", code);
      for (const file of compressed) form.append("images", file);
      const read = await postJobsForm<{
        tenantName: string;
        phone: string;
        email: string;
        address: string;
        description: string;
        workOrderNumber: string;
        voucher: string;
        tenant2Name: string;
        phone2: string;
        email2: string;
        pmName: string;
        pmAgency: string;
        pmEmail: string;
        pmPhone: string;
        officeHint?: string;
        tenants?: JobTenant[];
      }>("/jobs/api/new/read", form);
      const recognised = parseReadSnapshot(read);
      setReadSnapshot(recognised);
      setTenants(tenantsFromRead(read, { name: tenantName, phone }));
      const nextAgency = preferTyped(pmAgency, read.pmAgency);
      const place = normalisePropertyAddress(preferTyped(address, read.address));
      const problem = preferTyped(description, read.description);
      setAddress(place);
      setPmName(read.pmName);
      setPmEmail(read.pmEmail);
      setPmPhone(read.pmPhone);
      setJobTitle((current) => current.trim() || confidentJobTitle({
        pmName: read.pmName,
        tenantName: read.tenantName,
        address: place,
        description: problem,
      }));
      clientChosen.current = false;
      setPmAgency(nextAgency);
      void matchClients({
        agency: nextAgency,
        hint: read.officeHint ?? "",
        name: read.pmName,
        email: read.pmEmail,
        phone: read.pmPhone,
      });
      setDescription(problem);
      setWorkOrderNumber(preferTyped(workOrderNumber, read.workOrderNumber));
      setVoucher(preferTyped(voucher, read.voucher.toUpperCase()));
      setReadyFiles(compressed);
      setScreenshotCount(compressed.length);
      setScreenshotsCleared(false);
      setMarks({});
      setSummary("");
      setStep("check");
    } catch (reason) {
      if (reason instanceof JobsClientError && reason.status === 401) {
        router.push("/jobs/login");
        return;
      }
      if (reason instanceof JobsClientError && reason.code === "unreadable") {
        setReadyFiles(compressed);
        setTenants(tenantsFromTyped(tenantName, phone));
        setError(screenshotReadFallback);
        setStep("check");
        return;
      }
      showMarks({ photos: reason instanceof JobsClientError ? reason.message : "This screenshot could not be compressed. Use a JPEG." });
    } finally {
      pending.current = false;
      setBusy(null);
    }
  }

  async function submit() {
    if (pending.current) return;
    if (!isBusiness(business)) {
      showMarks({ company: chooseCompany });
      return;
    }
    const typed = typedDraft({
      tenantName: tenants.find((row) => row.name.trim())?.name ?? "",
      phone: "",
      address,
      description,
      workOrderNumber,
      notes,
    });
    if (readyFiles.length === 0 && !newJobTextCoversScreenshots(typed)) {
      const next: Record<string, string> = {};
      if (!typed.tenantName && !typed.address) next.contact = "Enter a name or address.";
      if (!typed.description) next.description = "Enter a description.";
      showMarks(next, newJobNeedDetail);
      return;
    }
    pending.current = true;
    setError("");
    setMarks({});
    setSummary("");
    setBusy("create");
    try {
      const form = new FormData();
      form.set("business", business);
      form.set("tenants", JSON.stringify(tenants));
      for (const [key, value] of Object.entries(typed)) {
        if (key === "tenantName" || key === "phone" || !value) continue;
        form.set(key, value);
      }
      if (jobTitle.trim()) form.set("jobTitle", jobTitle.trim());
      if (pmName.trim()) form.set("pmName", pmName.trim());
      if (pmAgency.trim()) form.set("pmAgency", pmAgency.trim());
      if (pmEmail.trim()) form.set("pmEmail", pmEmail.trim());
      if (pmPhone.trim()) form.set("pmPhone", pmPhone.trim());
      const addingNew = clientPick === addNewCustomerChoice;
      if ((pmName.trim() || pmAgency.trim() || pmEmail.trim() || pmPhone.trim()) && !clientPick.trim()) {
        setError(clientStatus === "several"
          ? "More than one existing customer matches. Choose the customer."
          : "Choose the customer before creating the job.");
        pending.current = false;
        setBusy(null);
        return;
      }
      if (addingNew && !pmName.trim() && !pmAgency.trim() && !pmPhone.trim() && !pmEmail.includes("@")) {
        setError("Enter the customer details before creating the job.");
        pending.current = false;
        setBusy(null);
        return;
      }
      if (addingNew) form.set("addNewCustomer", "1");
      else if (clientPick.trim()) form.set("customerId", clientPick.trim());
      if (!jobType) {
        setError("Choose Quote first or Direct.");
        pending.current = false;
        setBusy(null);
        return;
      }
      if (access === "vacant" && !pmEmail.includes("@")) {
        setError("Enter the property manager email. The key letter goes there.");
        pending.current = false;
        setBusy(null);
        return;
      }
      if (linkChoice === "combine" && !parentJobId) {
        setError("Choose the job to combine with.");
        pending.current = false;
        setBusy(null);
        return;
      }
      form.set("jobType", jobType);
      if (fromJob && copyAsChild) {
        form.set("link", "combine");
        form.set("parentJobId", fromJob);
        form.set("linkOnly", "1");
      } else {
        form.set("link", linkChoice);
        if (parentJobId) form.set("parentJobId", parentJobId);
      }
      form.set("access", access);
      if (neighbourInvolved) form.set("neighbour", "1");
      if (sendIntro) form.set("sendIntro", "1");
      if (sendFirstSms) form.set("sendFirstSms", "1");
      form.set("situation", access === "vacant" ? "vacant" : access === "landlord" ? "landlord" : situation);
      if (emergency) form.set("emergency", "1");
      const code = voucher.trim().toUpperCase().replace(/\s+/g, "");
      if (code) form.set("voucher", code);
      for (const file of readyFiles) form.append("images", file);
      const created = await postJobsForm<NewJobResult>("/jobs/api/new", form);
      clearStoredNewJobDraft();
      const plan = situationPlan(access === "vacant" ? "vacant" : access === "landlord" ? "landlord" : situation, emergency, tenants.some((row) => row.email.includes("@")));
      if (plan.next === "intro" && isBusiness(business)) writeStoredNewJobIntro({ business, tenants, result: created });
      else clearStoredNewJobIntro();
      setError("");
      setResult(created);
      if (linkChoice === "combine" && !sendIntro) setIntroPhase(sendFirstSms ? "sms" : "done");
      if (plan.next === "schedule" && created.jobId) {
        router.push(`/jobs/schedule?job=${encodeURIComponent(created.jobId)}`);
      } else if (plan.next === "sms" && created.jobId && isBusiness(business)) {
        router.push(firstSmsHref({ ...created, brand: created.brand || businessLabel(business) }, plan.status || "New Work Order", jobDetails, business));
      }
      if (isBusiness(business) && created.jobId) rememberSchedule(business, created.jobId, setIntroScheduled, () => router.push("/jobs/login"));
    } catch (reason) {
      if (reason instanceof JobsClientError && reason.status === 401) {
        router.push("/jobs/login");
        return;
      }
      setError(reason instanceof JobsClientError ? reason.message : "The job could not be created.");
    } finally {
      pending.current = false;
      setBusy(null);
    }
  }

  async function finishIntro(action: "send" | "skip") {
    if (!result || !isBusiness(business) || pending.current) return;
    pending.current = true;
    setIntroBusy(action);
    setError("");
    const people: IntroTenant[] = (result.tenants.length > 0 ? result.tenants : tenants).map((row) => ({
      name: row.name,
      email: row.email,
    }));
    const named = people.find((row) => row.name.trim())?.name ?? "";
    const generated = introTemplateText(
      introTemplate,
      { business, brand: businessLabel(business), address: result.address, pmAgency: result.pmAgency, desc: result.desc, tenants: people },
      named,
      introScheduled,
      jobDetails,
    );
    const defaults = {
      key: `${result.jobId}|${result.address}|${people.length}`,
      subject: generated.subject,
      body: generated.body,
      picked: people.map(() => true),
      extra: "",
    };
    const draft = introEdit?.key === defaults.key ? introEdit : defaults;
    const chosen = people.filter((_, index) => draft.picked[index] !== false);
    const extra = introEmailAddress(draft.extra);
    if (action === "send") {
      const issue = introDraftIssue({ subject: draft.subject, body: draft.body, checked: chosen, extra: draft.extra });
      if (issue) {
        setIntroIssue(issue);
        pending.current = false;
        setIntroBusy(null);
        return;
      }
    }
    const recipients = extra ? [...chosen, { name: "", email: extra }] : chosen;
    try {
      const outcome = await postJobs<{ status: string; message: string; error: string }>("/jobs/api/new/intro", {
        action,
        jobId: result.jobId,
        business,
        desc: result.desc,
        address: result.address,
        pmAgency: result.pmAgency,
        tenants: action === "send" ? recipients : people,
        ...introCcPayload(ccPm, result.pmEmail),
        ...(action === "send" ? { subject: draft.subject, body: draft.body } : {}),
        details: jobDetails,
      });
      clearStoredNewJobDraft();
      clearStoredNewJobIntro();
      setIntroStatus({ status: outcome.status, message: outcome.message, error: "" });
      const notice = introLandingNotice(outcome.status, outcome.message);
      if (notice) sessionStorage.setItem(introLandingNoticeKey, JSON.stringify({ jobId: result.jobId, notice }));
      router.push(`/jobs/schedule?job=${encodeURIComponent(result.jobId)}`);
    } catch (reason) {
      if (reason instanceof JobsClientError && reason.status === 401) {
        router.push("/jobs/login");
        return;
      }
      const message = reason instanceof JobsClientError ? reason.message : "The intro email was not sent.";
      setError(message);
    } finally {
      pending.current = false;
      setIntroBusy(null);
    }
  }

  function commitRewind() {
    if (!result || !isBusiness(business)) return;
    const rows = (result.tenants.length > 0 ? result.tenants : tenants).map((row) => ({
      name: row.name,
      phone: "phone" in row ? row.phone : "",
      email: row.email,
    }));
    const draft = rewindIntroToCheck({
      business,
      address: result.address || address,
      pmAgency: result.pmAgency || pmAgency,
      description: result.description || result.desc || description,
      notes,
      workOrderNumber: result.workOrderNumber || workOrderNumber,
      voucher,
      tenants: rows,
    });
    clearStoredNewJobIntro();
    writeStoredNewJobDraft(draft);
    draftCache.current = `draft\n${JSON.stringify(draft)}`;
    setAddress(draft.address);
    setPmAgency(draft.pmAgency);
    setDescription(draft.description);
    setNotes(draft.notes);
    setWorkOrderNumber(draft.workOrderNumber);
    setVoucher(draft.voucher);
    setTenants(draft.tenants);
    setTenantName(draft.tenantName);
    setPhone(draft.phone);
    setResult(null);
    setIntroPhase("preview");
    setIntroEdit(null);
    setIntroTemplate("default");
    setIntroSwitch(null);
    setIntroIssue(null);
    setRewindAsk(false);
    setStep("check");
  }

  function requestRewind() {
    if (introEmailWasSent(introStatus?.status ?? "")) {
      setRewindAsk(true);
      return;
    }
    commitRewind();
  }

  if (!hydrated) {
    return (
      <KeepPage>
        <Screen title="New job">
          <Spinner label="Opening" />
        </Screen>
      </KeepPage>
    );
  }

  if (result && isBusiness(business) && introPhase === "sms") {
    return (
      <KeepPage>
        <Screen
          title="Contacting tenant"
          back={
            <button type="button" onClick={requestRewind} className="min-h-11 text-base font-semibold underline">
              Back
            </button>
          }
        >
          {rewindAsk ? (
            <div className="rounded-2xl border border-black p-4">
              <p className="text-base">This email was already sent or queued. Going back will not unsend it.</p>
              <div className="mt-3 flex flex-col gap-2">
                <JobsButton type="button" onClick={commitRewind}>
                  Back to previous step
                </JobsButton>
                <JobsButton type="button" variant="outline" onClick={() => setRewindAsk(false)}>
                  Stay here
                </JobsButton>
              </div>
            </div>
          ) : null}
          {introStatus ? <p className="text-lg font-semibold">{introStatusText(introStatus.status, introStatus.message)}</p> : null}
          <SmsPicker
            jobId={result.jobId}
            contacts={contactingContacts(result)}
            topSms={contactingSms(result, business)}
            address={result.address}
            jobTitle={result.jobTitle}
            allowManual
            booking={{ brand: businessLabel(business), scheduled: introScheduled }}
          />
          {result.jobUrl ? (
            <a href={result.jobUrl} target="_blank" rel="noopener noreferrer" className="inline-flex min-h-11 items-center text-sm underline">
              {result.jobUrl.includes("notion.so") ? "Open in Notion" : "Open job"}
            </a>
          ) : null}
        </Screen>
      </KeepPage>
    );
  }

  function chooseParent(job: ParentPick) {
    setParentJobId(job.jobId);
    if (job.address) setAddress(job.address);
  }

  function chooseAccess(value: AccessChoice) {
    setAccess(value);
    setSituation(value === "vacant" ? "vacant" : value === "landlord" ? "landlord" : "tenant");
  }

  function chooseLink(value: LinkChoice) {
    setLinkChoice(value);
    if (value === "combine") {
      setSendIntro(false);
      setSendFirstSms(false);
    } else {
      setSendIntro(true);
      setSendFirstSms(true);
      setParentJobId("");
    }
  }

  const setupFields = (
    <NewJobSetupFields
      business={isBusiness(business) ? business : null}
      address={address}
      jobType={jobType}
      link={linkChoice}
      parentJobId={parentJobId}
      access={access}
      neighbour={neighbourInvolved}
      sendIntro={sendIntro}
      sendFirstSms={sendFirstSms}
      onJobType={(value) => {
        setJobType(value);
        setJobDetails((current) => ({ ...current, time: value === "quote" ? "quote" : current.time === "quote" ? "" : current.time, visits: value === "quote" ? "" : current.visits }));
      }}
      onLink={chooseLink}
      onParent={chooseParent}
      onAccess={chooseAccess}
      onNeighbour={setNeighbourInvolved}
      onSendIntro={setSendIntro}
      onSendFirstSms={setSendFirstSms}
    />
  );

  if (result && isBusiness(business) && introPhase !== "done") {
    const people: IntroTenant[] = (result.tenants.length > 0 ? result.tenants : tenants).map((row) => ({
      name: row.name,
      email: row.email,
    }));
    const preview = {
      business,
      brand: businessLabel(business),
      address: result.address,
      pmAgency: result.pmAgency,
      desc: result.desc,
      tenants: people,
    };
    const named = people.find((row) => row.name.trim())?.name ?? "";
    const pmInbox = result.pmEmail.trim();
    const canCcPm = pmInbox.includes("@") && !/\s/.test(pmInbox);
    const introKey = `${result.jobId}|${result.address}|${people.length}`;
    const generated = introTemplateText(introTemplate, preview, named, introScheduled, jobDetails);
    const defaults = {
      key: introKey,
      subject: generated.subject,
      body: generated.body,
      picked: people.map(() => true),
      extra: "",
    };
    const editing = introEdit?.key === introKey ? introEdit : defaults;
    if (introPhase === "status" && introStatus) {
      return (
        <KeepPage>
          <SkipContinueScreen
            message={introStatusText(introStatus.status, introStatus.message)}
            hideTenantSms={skipFacts.hide}
            smsHref={firstSmsHref({ ...result, brand: result.brand || businessLabel(business) }, skipFacts.status, jobDetails, business)}
            jobHref={jobRecordHref(business, result.jobId)}
            onDone={() => setIntroPhase("done")}
          />
        </KeepPage>
      );
    }
    return (
      <KeepPage>
      <Screen
        title="Intro email"
        back={
          <button type="button" onClick={requestRewind} className="min-h-11 text-base font-semibold underline">
            Back
          </button>
        }
      >
        {rewindAsk ? (
          <div className="rounded-2xl border border-black p-4">
            <p className="text-base">This email was already sent or queued. Going back will not unsend it.</p>
            <div className="mt-3 flex flex-col gap-2">
              <JobsButton type="button" onClick={commitRewind}>
                Back to previous step
              </JobsButton>
              <JobsButton type="button" variant="outline" onClick={() => setRewindAsk(false)}>
                Stay here
              </JobsButton>
            </div>
          </div>
        ) : (
          <JobsButton type="button" variant="text" onClick={requestRewind}>
            Back to previous step
          </JobsButton>
        )}
        <ErrorBanner message={error} />
        <IntroEmailForm
          subject={editing.subject}
          body={editing.body}
          business={business ?? "emoro"}
          people={people}
          picked={editing.picked}
          extra={editing.extra}
          issue={introIssue}
          busy={introBusy}
          canCcPm={canCcPm}
          ccPm={ccPm}
          pmInbox={pmInbox}
          onSubject={(value) => { setIntroEdit({ ...editing, subject: value }); setIntroIssue(null); }}
          onBody={(value) => { setIntroEdit({ ...editing, body: value }); setIntroIssue(null); }}
          onPicked={(index, on) => {
            const next = people.map((_, item) => editing.picked[item] !== false);
            next[index] = on;
            setIntroEdit({ ...editing, picked: next });
            setIntroIssue(null);
          }}
          onExtra={(value) => { setIntroEdit({ ...editing, extra: value }); setIntroIssue(null); }}
          onCc={setCcPm}
          onReset={() => { setIntroEdit(null); setIntroIssue(null); }}
          onSend={() => finishIntro("send")}
          onSkip={() => finishIntro("skip")}
          template={introTemplate}
          details={jobDetails}
          onDetails={(next) => {
            const previous = introTemplateText(introTemplate, preview, named, introScheduled, jobDetails).body;
            const upcoming = introTemplateText(introTemplate, preview, named, introScheduled, next).body;
            setJobDetails(next);
            setIntroEdit((current) => current && current.body === previous ? { ...current, body: upcoming } : current);
          }}
          replaceAsk={introSwitch !== null}
          onTemplate={(next) => {
            if (next === introTemplate) return;
            const dirty = editing.subject !== defaults.subject || editing.body !== defaults.body;
            if (dirty) setIntroSwitch(next);
            else {
              setIntroEdit(null);
              setIntroTemplate(next);
            }
          }}
          onReplace={() => {
            if (!introSwitch) return;
            setIntroEdit(null);
            setIntroTemplate(introSwitch);
            setIntroSwitch(null);
            setIntroIssue(null);
          }}
          onKeep={() => setIntroSwitch(null)}
          jobId={result.jobId}
          phone={result.phone1}
          tenantName={result.tenant1}
          jobAddress={result.address}
          onScheduled={setIntroScheduled}
        />
      </Screen>
      </KeepPage>
    );
  }

  if (result) {
    const tenant = [result.tenant1, result.phone1, result.email1].filter(Boolean).join(" ");
    const tenant2 = [result.tenant2, result.phone2].filter(Boolean).join(" ");
    const pm = [result.pmName, result.pmAgency, result.pmEmail, result.pmPhone].filter(Boolean).join(" / ");
    return (
      <KeepPage>
      <Screen title="New job" back={<BackLink href="/jobs" />}>
        <p className="text-lg font-semibold">Work order created</p>
        <Line label="Title" value={result.jobTitle} />
        <Line label="Company" value={result.brand} />
        <Line label="Address" value={result.address} />
        <Line label="Tenant" value={tenant} />
        <Line label="Second tenant" value={tenant2} />
        <Line label="PM" value={pm} />
        <Line label="PM work order number" value={result.workOrderNumber} />
        <Line label="Problem" value={result.description} />
        <p className="text-base">
          Created: property {created(result.propertyCreated)} · customer {created(result.customerCreated)} · contact {created(result.contact1Created)}
        </p>
        {result.keptTypedName ? <ActionHint id="keptTypedName" /> : null}
        {result.customerLinkNote ? <p className="text-base">{result.customerLinkNote}</p> : null}
        <VoucherLine
          status={result.voucherStatus}
          code={result.voucherCode}
          value={result.voucherValue}
          redeemedDate={result.voucherRedeemedDate}
        />
        {result.jobUrl ? (
          <JobsLink href={result.jobUrl} variant="outline">
            {result.jobUrl.includes("notion.so") ? "Open in Notion" : "Open job"}
          </JobsLink>
        ) : null}
      </Screen>
      </KeepPage>
    );
  }

  if (step === "check" && isBusiness(business)) {
    return (
      <KeepPage>
      <Screen
        title="Check job"
        back={
          <button type="button" onClick={() => { setError(""); setStep("capture"); }} className="min-h-11 text-base font-semibold underline">
            Back
          </button>
        }
      >
        <div className="contents">
          {summary ? <ErrorBanner message={summary} /> : null}
          {fromJob ? <CopyLinkChoice child={copyAsChild} onChange={setCopyAsChild} /> : null}
          {setupFields}
          <p className="text-base text-neutral-700">{businessLabel(business)}</p>
          <p className="text-base text-neutral-700">
            {readyFiles.length > 0
              ? `${readyFiles.length} screenshot${readyFiles.length === 1 ? "" : "s"} will be sent with the job.`
              : screenshotsCleared
                ? screenshotsClearedOnCheck
                : "No screenshot. Check the details, then create the job."}
          </p>
          {access === "vacant" ? (
            <label className="flex flex-col gap-2 text-base">
              Property manager email
              <input value={pmEmail} onChange={(event) => setPmEmail(event.target.value)} inputMode="email" autoComplete="email" className={fieldClass} />
            </label>
          ) : null}
          <TenantList
            tenants={tenants}
            setTenants={(next) => {
              setTenants(next);
              if (next.some((row) => row.name.trim()) || address.trim()) clearMark("contact");
            }}
            issue={marks.contact ?? ""}
            active={Object.keys(marks)[0] === "contact"}
          />
          <DetailFields
            showContact={false}
            tenantName={tenantName}
            setTenantName={setTenantName}
            phone={phone}
            setPhone={setPhone}
            address={address}
            setAddress={(value) => {
              setAddress(value);
              if (value.trim() || tenants.some((row) => row.name.trim())) clearMark("contact");
            }}
            jobTitle={jobTitle}
            setJobTitle={setJobTitle}
            onAddressBlur={() => {
              const place = normalisePropertyAddress(address);
              setAddress(place);
              if (place.trim() || tenants.some((row) => row.name.trim())) clearMark("contact");
              setJobTitle((current) => current.trim() || confidentJobTitle({
                pmName,
                tenantName,
                address: place,
                description,
              }));
            }}
            pmAgency={pmAgency}
            setPmAgency={(value) => {
              setPmAgency(value);
              if (clientPick === addNewCustomerChoice) return;
              clientChosen.current = false;
              setClientPick("");
              setClientStatus("idle");
            }}
            clientChoices={clientChoices}
            clientPick={clientPick}
            clientStatus={clientStatus}
            onChooseClient={chooseClient}
            onAddNewCustomer={chooseAddNewCustomer}
            pmName={pmName}
            setPmName={setPmName}
            pmEmail={pmEmail}
            setPmEmail={setPmEmail}
            pmPhone={pmPhone}
            setPmPhone={setPmPhone}
            onAgencyBlur={() => void matchClients(customerScan())}
            description={description}
            setDescription={(value) => {
              setDescription(value);
              if (value.trim()) clearMark("description");
            }}
            workOrderNumber={workOrderNumber}
            setWorkOrderNumber={setWorkOrderNumber}
            notes={notes}
            setNotes={setNotes}
            voucher={voucher}
            setVoucher={setVoucher}
            issues={marks}
            firstId={Object.keys(marks)[0] ?? ""}
          />
        </div>
        <SituationPicker situation={situation} emergency={emergency} onSituation={setSituation} onEmergency={setEmergency} />
        <ErrorBanner message={summary ? "" : error} />
        <ActionNotice message="" busyLabel={busy === "create" ? "Creating the job" : ""} />
        <JobsButton type="button" variant="outline" onClick={resetForm} disabled={busy !== null}>
          {clearNewJobLabel()}
        </JobsButton>
        <ActionHint id="clearForm" />
        <JobsButton type="button" onClick={submit} disabled={busy !== null}>
          {busy === "create" ? "Creating" : "Create job"}
        </JobsButton>
        <ActionHint id="createJob" />
      </Screen>
      </KeepPage>
    );
  }

  return (
    <KeepPage>
    <Screen title="New job" back={<BackLink href="/jobs" />}>
      <div className="contents">
          {summary ? <ErrorBanner message={summary} /> : null}
          {fromJob ? <CopyLinkChoice child={copyAsChild} onChange={setCopyAsChild} /> : null}
          {setupFields}
          <Marked active={Object.keys(marks)[0] === "company"} className="flex flex-col gap-2">
            <div className="grid grid-cols-1 gap-3">
              {(["emoro", "emporo"] as const).map((id) => (
                <button
                  key={id}
                  type="button"
                  onClick={() => {
                    setBusiness(id);
                    clearMark("company");
                  }}
                  aria-pressed={business === id}
                  className={redBorder(
                    `choice-btn min-h-14 rounded-2xl border border-black text-lg font-semibold ${business === id ? "choice-on bg-black text-white" : "bg-white text-black"}`,
                    Boolean(marks.company),
                  )}
                >
                  {businessLabel(id)}
                </button>
              ))}
            </div>
            <FieldReason message={marks.company ?? ""} />
          </Marked>
          <Marked active={Object.keys(marks)[0] === "photos"} className="flex flex-col gap-2">
            <div className={marks.photos ? "rounded-2xl border border-red-600 p-2" : ""}>
              <PhotoBurst
                files={files}
                max={NEW_JOB_MAX_IMAGES}
                doneLabel="Done"
                disabled={busy !== null}
                onChange={(next) => {
                  setFiles(next);
                  setReadyFiles([]);
                  setScreenshotCount(next.length);
                  if (next.length > 0) setScreenshotsCleared(false);
                  clearMark("photos");
                }}
                onDone={files.length > 0 ? continueToCheck : undefined}
              />
            </div>
            <FieldReason message={marks.photos ?? ""} />
          </Marked>
          {files.length === 0 && screenshotsCleared ? <p className="text-base">{screenshotsClearedOnCapture}</p> : null}
          <DetailFields
            tenantName={tenantName}
            setTenantName={setTenantName}
            phone={phone}
            setPhone={setPhone}
            address={address}
            setAddress={setAddress}
            jobTitle={jobTitle}
            setJobTitle={setJobTitle}
            onAddressBlur={() => {
              const place = normalisePropertyAddress(address);
              setAddress(place);
              setJobTitle((current) => current.trim() || confidentJobTitle({
                pmName,
                tenantName,
                address: place,
                description,
              }));
            }}
            pmAgency={pmAgency}
            setPmAgency={(value) => {
              setPmAgency(value);
              if (clientPick === addNewCustomerChoice) return;
              clientChosen.current = false;
              setClientPick("");
              setClientStatus("idle");
            }}
            clientChoices={clientChoices}
            clientPick={clientPick}
            clientStatus={clientStatus}
            onChooseClient={chooseClient}
            onAddNewCustomer={chooseAddNewCustomer}
            pmName={pmName}
            setPmName={setPmName}
            pmEmail={pmEmail}
            setPmEmail={setPmEmail}
            pmPhone={pmPhone}
            setPmPhone={setPmPhone}
            onAgencyBlur={() => void matchClients(customerScan())}
            description={description}
            setDescription={setDescription}
            workOrderNumber={workOrderNumber}
            setWorkOrderNumber={setWorkOrderNumber}
            notes={notes}
            setNotes={setNotes}
            voucher={voucher}
            setVoucher={setVoucher}
          />
      </div>
      <ErrorBanner message={error} />
      <ActionNotice message="" busyLabel={busy === "read" ? "Reading the screenshot, about 10 seconds" : ""} />
      <JobsButton type="button" variant="outline" onClick={resetForm} disabled={busy !== null}>
        {clearNewJobLabel()}
      </JobsButton>
      <ActionHint id="clearForm" />
      {files.length === 0 ? (
        <>
          <JobsButton type="button" onClick={continueToCheck} disabled={busy !== null}>
            Continue
          </JobsButton>
          <ActionHint id="continueNewJob" />
        </>
      ) : null}
    </Screen>
    </KeepPage>
  );
}

function DetailFields({
  showContact = true,
  tenantName,
  setTenantName,
  phone,
  setPhone,
  address,
  setAddress,
  jobTitle,
  setJobTitle,
  onAddressBlur,
  pmAgency,
  setPmAgency,
  clientChoices = [],
  clientPick = "",
  clientStatus = "idle",
  onChooseClient,
  onAddNewCustomer,
  pmName = "",
  setPmName,
  pmEmail = "",
  setPmEmail,
  pmPhone = "",
  setPmPhone,
  onAgencyBlur,
  description,
  setDescription,
  workOrderNumber,
  setWorkOrderNumber,
  notes,
  setNotes,
  voucher,
  setVoucher,
  issues = {},
  firstId = "",
}: {
  showContact?: boolean;
  tenantName: string;
  setTenantName: (value: string) => void;
  phone: string;
  setPhone: (value: string) => void;
  address: string;
  setAddress: (value: string) => void;
  jobTitle: string;
  setJobTitle: (value: string) => void;
  onAddressBlur?: () => void;
  pmAgency: string;
  setPmAgency: (value: string) => void;
  clientChoices?: AgencyClient[];
  clientPick?: string;
  clientStatus?: "idle" | "none" | "one" | "several";
  onChooseClient?: (client: AgencyClient) => void;
  onAddNewCustomer?: () => void;
  pmName?: string;
  setPmName?: (value: string) => void;
  pmEmail?: string;
  setPmEmail?: (value: string) => void;
  pmPhone?: string;
  setPmPhone?: (value: string) => void;
  onAgencyBlur?: () => void;
  description: string;
  setDescription: (value: string) => void;
  workOrderNumber: string;
  setWorkOrderNumber: (value: string) => void;
  notes: string;
  setNotes: (value: string) => void;
  voucher: string;
  setVoucher: (value: string) => void;
  issues?: Record<string, string>;
  firstId?: string;
}) {
  return (
    <>
      {showContact ? (
        <>
          <label className="flex flex-col gap-2 text-base">
            Tenant / contact name
            <input value={tenantName} onChange={(event) => setTenantName(event.target.value)} maxLength={newJobTextLimits.tenantName} autoComplete="name" className={fieldClass} />
          </label>
          <label className="flex flex-col gap-2 text-base">
            Phone
            <input value={phone} onChange={(event) => setPhone(event.target.value)} maxLength={newJobTextLimits.phone} inputMode="tel" autoComplete="tel" className={fieldClass} />
          </label>
        </>
      ) : null}
      <label className="flex flex-col gap-2 text-base">
        Property address
        <input value={address} onChange={(event) => setAddress(event.target.value)} onBlur={onAddressBlur} maxLength={newJobTextLimits.address} autoComplete="street-address" className={redBorder(fieldClass, Boolean(issues.contact))} />
      </label>
      <label className="flex flex-col gap-2 text-base">
        Job title
        <input value={jobTitle} onChange={(event) => setJobTitle(event.target.value)} maxLength={300} className={fieldClass} />
      </label>
      <label className="flex flex-col gap-2 text-base">
        PM agency
        <input value={pmAgency} onChange={(event) => setPmAgency(event.target.value)} onBlur={onAgencyBlur} maxLength={80} className={fieldClass} />
      </label>
      {clientStatus === "one" && clientPick && clientPick !== addNewCustomerChoice ? (
        <p className="text-sm text-neutral-700">Existing client: {customerChoiceLabel(clientChoices.find((client) => client.id === clientPick) ?? { id: clientPick, name: pmAgency, company: "", address: "" })}</p>
      ) : null}
      {clientStatus === "one" || clientStatus === "several" || clientStatus === "none" || clientPick === addNewCustomerChoice ? (
        <label className="flex flex-col gap-2 text-base">
          {clientPick === addNewCustomerChoice
            ? "Add new customer. Check the customer details."
            : clientStatus === "several"
              ? "More than one existing customer matches. Choose the customer."
              : clientStatus === "none"
                ? "No existing customer matches. Choose the customer, or enter the customer details."
                : "Customer"}
          <select
            value={clientPick}
            onChange={(event) => {
              if (event.target.value === addNewCustomerChoice) {
                onAddNewCustomer?.();
                return;
              }
              const chosen = clientChoices.find((client) => client.id === event.target.value);
              if (chosen) onChooseClient?.(chosen);
            }}
            className={fieldClass}
          >
            <option value="">Choose a customer</option>
            {clientChoices.map((client) => (
              <option key={client.id} value={client.id}>{customerChoiceLabel(client)}</option>
            ))}
            <option value={addNewCustomerChoice}>Add new</option>
          </select>
        </label>
      ) : null}
      {clientPick === addNewCustomerChoice ? (
        <>
          <label className="flex flex-col gap-2 text-base">
            PM name
            <input value={pmName} onChange={(event) => setPmName?.(event.target.value)} maxLength={80} className={fieldClass} />
          </label>
          <label className="flex flex-col gap-2 text-base">
            PM email
            <input value={pmEmail} onChange={(event) => setPmEmail?.(event.target.value)} inputMode="email" autoComplete="email" maxLength={120} className={fieldClass} />
          </label>
          <label className="flex flex-col gap-2 text-base">
            PM phone
            <input value={pmPhone} onChange={(event) => setPmPhone?.(event.target.value)} inputMode="tel" autoComplete="tel" maxLength={40} className={fieldClass} />
          </label>
        </>
      ) : null}
      <label className="flex flex-col gap-2 text-base">
        Job description
        <Marked active={firstId === "description"}>
          <input value={description} onChange={(event) => setDescription(event.target.value)} maxLength={newJobTextLimits.description} className={redBorder(fieldClass, Boolean(issues.description))} />
        </Marked>
        <FieldReason message={issues.description ?? ""} />
      </label>
      <label className="flex flex-col gap-2 text-base">
        PM work order number
        <input value={workOrderNumber} onChange={(event) => setWorkOrderNumber(event.target.value)} maxLength={newJobTextLimits.workOrderNumber} className={fieldClass} />
      </label>
      <label className="flex flex-col gap-2 text-base">
        Voucher code (optional)
        <input
          value={voucher}
          onChange={(event) => setVoucher(event.target.value.toUpperCase())}
          placeholder="EMB-XXXXXX / EMP-XXXXXX"
          autoCapitalize="characters"
          autoCorrect="off"
          spellCheck={false}
          className={fieldClass}
        />
      </label>
      <label className="flex flex-col gap-2 text-base">
        Notes
        <textarea value={notes} onChange={(event) => setNotes(event.target.value)} maxLength={newJobTextLimits.notes} rows={4} className={`${fieldClass} min-h-32 py-3`} />
      </label>
    </>
  );
}

function CopyLinkChoice({ child, onChange }: { child: boolean; onChange: (child: boolean) => void }) {
  const chip = (on: boolean) => `choice-btn min-h-11 rounded-full border px-4 text-base font-semibold ${on ? "choice-on border-black bg-black text-white" : "border-black bg-white text-black"}`;
  return (
    <div className="flex flex-col gap-3">
      <span className="flex flex-col gap-1">
        <button type="button" className={chip(!child)} onClick={() => onChange(false)}>{copyOwnLabel}</button>
        <ActionHint id="copyOwn" />
      </span>
      <span className="flex flex-col gap-1">
        <button type="button" className={chip(child)} onClick={() => onChange(true)}>{copyChildLabel}</button>
        <ActionHint id="copyChild" />
      </span>
    </div>
  );
}

function TenantList({
  tenants,
  setTenants,
  issue = "",
  active = false,
}: {
  tenants: JobTenant[];
  setTenants: (next: JobTenant[]) => void;
  issue?: string;
  active?: boolean;
}) {
  function update(index: number, patch: Partial<JobTenant>) {
    setTenants(tenants.map((row, item) => (item === index ? { ...row, ...patch } : row)));
  }

  function remove(index: number) {
    if (tenants.length === 1) {
      setTenants(blankTenants());
      return;
    }
    setTenants(tenants.filter((_, item) => item !== index));
  }

  return (
    <Marked active={active} className="flex flex-col gap-4">
      <h2 className="text-lg font-semibold">Tenants</h2>
      {tenants.map((row, index) => (
        <div key={index} className={`flex flex-col gap-3 rounded-2xl border p-4 ${issue ? "border-red-600" : "border-black"}`}>
          <div className="flex items-center justify-between gap-3">
            <p className="text-base font-semibold">Tenant {index + 1}</p>
            <button type="button" onClick={() => remove(index)} className="min-h-11 px-1 text-base font-semibold underline">
              Remove
            </button>
          </div>
          <label className="flex flex-col gap-2 text-base">
            Name
            <input value={row.name} onChange={(event) => update(index, { name: event.target.value })} maxLength={tenantLimits.name} autoComplete="name" className={fieldClass} />
          </label>
          <label className="flex flex-col gap-2 text-base">
            Phone
            <input value={row.phone} onChange={(event) => update(index, { phone: event.target.value })} maxLength={tenantLimits.phone} inputMode="tel" autoComplete="tel" className={fieldClass} />
          </label>
          <label className="flex flex-col gap-2 text-base">
            Email
            <input value={row.email} onChange={(event) => update(index, { email: event.target.value })} maxLength={tenantLimits.email} inputMode="email" autoComplete="email" className={fieldClass} />
          </label>
        </div>
      ))}
      {tenants.length < maxJobTenants ? (
        <button type="button" onClick={() => setTenants([...tenants, { name: "", phone: "", email: "" }])} className="min-h-14 rounded-2xl border border-black text-lg font-semibold">
          Add tenant
        </button>
      ) : null}
      <FieldReason message={issue} />
    </Marked>
  );
}
