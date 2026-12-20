"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { JobsClientError, postJobs, postJobsForm } from "@/components/jobs/api";
import { ErrorBanner } from "@/components/jobs/field-error";
import { KeepPage } from "@/components/jobs/keep-page";
import { renderCollage } from "@/components/jobs/photo-collage";
import { GhostCamera } from "@/components/jobs/photos-camera";
import { compressJobPhoto } from "@/components/jobs/resize-image";
import { deletePending, getPending, listPending, putPending, setWaitingCount, waitingCount, type PendingPhoto } from "@/components/jobs/photo-pending";
import { FlowCatch } from "@/components/jobs/flow-catch";
import { JobsButton, Screen, Spinner, fieldClass } from "@/components/jobs/ui";
import { getJobs } from "@/components/jobs/api";
import { catchDepartDoLabel, catchDepartSkipLabel, catchLeaveTitle } from "@/lib/job-action-hints";
import type { ActiveVisit } from "@/lib/jobs-app/visit";
import {
  areaGroups,
  areaNeedsDetail,
  collageReady,
  completePairs,
  emptyPhotoBook,
  initialAreaSection,
  issuePlace,
  maxPhotoAngles,
  photoLevels,
  photoTakenStamp,
  recentCustomAreas,
  rememberChoice,
  resolveArea,
  unshotAngles,
  type PhotoBook,
  type PhotoIssue,
} from "@/lib/jobs-app/photo-book";
import { afterLocations, photoIsSaved, photoOutboxKey } from "@/lib/jobs-app/photo-outbox";
import { photoModeStep, photoTag, photosHref, type PhotoTag } from "@/lib/jobs-app/photo-tag";
import { businessLabel, type Business } from "@/lib/jobs-app/types";

type ListedJob = { business: Business; jobId: string; title: string; address: string; status: string };
type Mode = "before" | "after";
type Step = "mode" | "job" | "level" | "area" | "before" | "after" | "places" | "camera" | "collage";

const recentKey = "oro.photos.areas";
const levelKey = "oro.photos.level";
const progressKey = "oro.photos.progress";

type AreaSection = "Interior" | "Exterior" | "Other" | "";
type ShownPhoto = PendingPhoto & { url: string };

function newId(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
}

function fileUrl(id: string): string {
  return id ? `/jobs/api/photos/file?id=${encodeURIComponent(id)}` : "";
}

function logoUrl(business: Business): string {
  return business === "emoro" ? "/logos/emoro-building.png" : "/logos/emporo-plumbing.png";
}

async function prepare(file: File): Promise<File> {
  return compressJobPhoto(file);
}

async function takenStamp(file: File): Promise<string> {
  const bytes = new Uint8Array(await file.slice(0, 256_000).arrayBuffer());
  return photoTakenStamp(bytes, file.lastModified);
}

export function PhotosScreen() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const requestedJob = (searchParams.get("job") ?? "").replace(/-/g, "");
  const requestedTag = photoTag(searchParams.get("tag"));
  const [step, setStep] = useState<Step>(requestedTag && !requestedJob ? "job" : "mode");
  const [needsDepart, setNeedsDepart] = useState(false);
  const [mode, setMode] = useState<Mode>(requestedTag || "before");
  const [jobs, setJobs] = useState<ListedJob[] | null>(null);
  const [query, setQuery] = useState("");
  const [job, setJob] = useState<ListedJob | null>(null);
  const [level, setLevel] = useState("");
  const [area, setArea] = useState("");
  const [detail, setDetail] = useState("");
  const [detailFor, setDetailFor] = useState("");
  const [recent, setRecent] = useState<string[]>([]);
  const [lastLevel, setLastLevel] = useState("");
  const [book, setBook] = useState<PhotoBook | null>(null);
  const [issueId, setIssueId] = useState("");
  const [angleId, setAngleId] = useState("");
  const [swap, setSwap] = useState("");
  const [collageUrl, setCollageUrl] = useState("");
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const [quoteOffer, setQuoteOffer] = useState("");
  const [savedNote, setSavedNote] = useState("");
  const [openSection, setOpenSection] = useState<AreaSection>("");
  const [cameraReturn, setCameraReturn] = useState<Step>("after");
  const [pending, setPending] = useState<ShownPhoto[]>([]);
  const linkedJob = useRef("");
  const flushTail = useRef(Promise.resolve());

  useEffect(() => {
    postJobs<{ jobs: ListedJob[] }>("/jobs/api/photos", { action: "jobs" })
      .then((data) => setJobs(data.jobs))
      .catch((reason: unknown) => {
        if (reason instanceof JobsClientError && reason.status === 401) {
          router.push("/jobs/login");
          return;
        }
        setError(reason instanceof JobsClientError ? reason.message : "The job list could not be loaded.");
        setJobs([]);
      });
  }, [router]);

  useEffect(() => {
    if (!requestedJob) return;
    getJobs<{ visit: ActiveVisit | null }>(`/jobs/api/leave/open?job=${encodeURIComponent(requestedJob)}`)
      .then((body) => setNeedsDepart(!body.visit))
      .catch(() => setNeedsDepart(false));
  }, [requestedJob]);

  useEffect(() => {
    if (!job) return;
    const savedStep = step === "camera" ? cameraReturn : step === "collage" && mode === "after" ? "places" : step === "collage" ? "after" : step;
    localStorage.setItem(progressKey, JSON.stringify({ mode, step: savedStep, job, level, area, issueId }));
  }, [job, mode, step, level, area, issueId, cameraReturn]);

  function fail(reason: unknown) {
    setError(reason instanceof JobsClientError ? reason.message : reason instanceof Error ? reason.message : "The server did not reply. Try again.");
  }

  async function refreshPending(): Promise<PendingPhoto[]> {
    const items = await listPending();
    setWaitingCount(items.length);
    setPending((previous) => {
      for (const item of previous) URL.revokeObjectURL(item.url);
      return items.map((item) => ({ ...item, url: URL.createObjectURL(item.blob) }));
    });
    return items;
  }

  async function deliver(item: PendingPhoto): Promise<PhotoBook> {
    await postJobs<{ book: PhotoBook }>("/jobs/api/photos", {
      action: "issue",
      business: item.business,
      jobId: item.jobId,
      title: item.title,
      level: item.level,
      area: item.area,
      note: "",
      id: item.issueId,
    });
    const form = new FormData();
    form.set("business", item.business);
    form.set("jobId", item.jobId);
    form.set("title", item.title);
    form.set("issueId", item.issueId);
    form.set("angleId", item.angleId);
    form.set("side", item.side);
    form.set("taken", item.taken);
    form.set("clientId", item.clientId);
    form.set("file", new File([item.blob], "photo.jpg", { type: "image/jpeg" }));
    const data = await postJobsForm<{ book: PhotoBook }>("/jobs/api/photos/upload", form);
    if (!photoIsSaved(data.book, item.issueId, item.angleId, item.side)) throw new Error("The photo could not be saved.");
    const latest = await getPending(item.key);
    if (!latest || latest.clientId === item.clientId) await deletePending(item.key);
    return data.book;
  }

  async function flush(): Promise<{ error: string; book: PhotoBook | null }> {
    const run = flushTail.current.then(async () => {
      let error = "";
      let book: PhotoBook | null = null;
      const items = [...(await listPending())].sort((left, right) => {
        if (left.side !== right.side) return left.side === "before" ? -1 : 1;
        return left.createdAt - right.createdAt;
      });
      for (const item of items) {
        try {
          const next = await deliver(item);
          book = next;
          setBook((current) => (current && current.jobId === item.jobId && current.business === item.business ? next : current));
        } catch (reason) {
          error = reason instanceof JobsClientError ? reason.message : reason instanceof Error ? reason.message : "The photo could not be saved.";
        }
      }
      await refreshPending();
      return { error, book };
    });
    flushTail.current = run.then(() => undefined, () => undefined);
    return run;
  }

  async function remember(file: File, meta: { issueId: string; angleId: string; side: "before" | "after"; level: string; area: string }): Promise<Pick<PendingPhoto, "key" | "clientId">> {
    if (!job) throw new Error("Choose a job.");
    const prepared = await prepare(file);
    const photo = {
      key: photoOutboxKey(job.business, job.jobId, meta.issueId, meta.angleId, meta.side),
      clientId: newId(),
      business: job.business,
      jobId: job.jobId,
      title: job.title,
      level: meta.level,
      area: meta.area,
      issueId: meta.issueId,
      angleId: meta.angleId,
      side: meta.side,
      taken: await takenStamp(file),
      blob: prepared,
    };
    await putPending(photo);
    await refreshPending();
    return photo;
  }

  async function keepThenSend(file: File, meta: { issueId: string; angleId: string; side: "before" | "after"; level: string; area: string }, replaced = false): Promise<boolean> {
    setBusy("Saving");
    setError("");
    try {
      const photo = await remember(file, meta);
      setIssueId(meta.issueId);
      const result = await flush();
      const still = await getPending(photo.key);
      if (still && still.clientId === photo.clientId) {
        setError(result.error || "Waiting to upload — still on this phone.");
        return true;
      }
      const issue = result.book?.issues.find((item) => item.id === meta.issueId);
      if (replaced && issue && collageReady(issue)) await makeCollage(issue);
      if (meta.side === "before" && job) {
        const params = new URLSearchParams({ business: job.business, title: job.title, address: job.address, from: "before" });
        setQuoteOffer(`/jobs/job/${job.jobId}/quote?${params.toString()}`);
      }
      return true;
    } catch (reason) {
      fail(reason);
      return false;
    } finally {
      setBusy("");
    }
  }

  useEffect(() => {
    const kick = () => void flush();
    kick();
    const warn = (event: BeforeUnloadEvent) => {
      if (waitingCount() === 0) return;
      event.preventDefault();
      event.returnValue = "Photos are still waiting to upload on this phone.";
    };
    const hide = (event: PageTransitionEvent) => {
      if (waitingCount() === 0) return;
      event.preventDefault();
    };
    window.addEventListener("online", kick);
    window.addEventListener("beforeunload", warn);
    window.addEventListener("pagehide", hide);
    const timer = window.setInterval(kick, 20_000);
    return () => {
      window.removeEventListener("online", kick);
      window.removeEventListener("beforeunload", warn);
      window.removeEventListener("pagehide", hide);
      window.clearInterval(timer);
      setPending((previous) => {
        for (const item of previous) URL.revokeObjectURL(item.url);
        return [];
      });
    };
  }, []);

  async function openJob(next: ListedJob, nextMode: Mode = requestedTag || mode) {
    setBusy("Opening");
    setError("");
    const stored = localStorage.getItem(`${recentKey}.${next.business}`);
    setRecent(stored ? (JSON.parse(stored) as string[]) : []);
    setLastLevel(localStorage.getItem(levelKey) ?? "");
    setJob(next);
    setMode(nextMode);
    try {
      const data = await postJobs<{ book: PhotoBook }>("/jobs/api/photos", {
        action: "load",
        business: next.business,
        jobId: next.jobId,
        title: next.title,
      });
      setBook(data.book);
    } catch (reason) {
      fail(reason);
      setJob(next);
      setBook((current) => (current?.jobId === next.jobId && current.business === next.business ? current : emptyPhotoBook(next.business, next.jobId, next.title)));
    } finally {
      setBusy("");
      setStep(photoModeStep(nextMode));
    }
  }

  function switchPhotoMode(next: PhotoTag) {
    setMode(next);
    setIssueId("");
    setAngleId("");
    setSwap("");
    setDetailFor("");
    setQuoteOffer("");
    setStep(photoModeStep(next));
    if (job) router.replace(photosHref(job.jobId, next));
  }

  useEffect(() => {
    if (requestedTag) setMode(requestedTag);
  }, [requestedTag]);

  useEffect(() => {
    if (!jobs || !requestedJob || linkedJob.current === requestedJob) return;
    const match = jobs.find((item) => item.jobId.replace(/-/g, "") === requestedJob);
    if (!match) return;
    linkedJob.current = requestedJob;
    void openJob(match, requestedTag || mode);
  }, [jobs, requestedJob, requestedTag]);

  function chooseLevel(next: string) {
    if (next !== "All levels") {
      setLastLevel(next);
      localStorage.setItem(levelKey, next);
    }
    setLevel(next);
    setDetail("");
    setDetailFor("");
    setIssueId("");
    setSwap("");
    setOpenSection(initialAreaSection(next));
    setStep("area");
  }

  function chooseArea(next: string) {
    if (!job) return;
    if (areaNeedsDetail(next)) {
      setDetailFor(next);
      setDetail(next === "Other Bedrooms" ? "Bedroom 2" : "");
      return;
    }
    const resolved = resolveArea(next, "");
    finishArea(typeof resolved === "string" ? resolved : next);
  }

  function finishArea(resolved: string) {
    if (!job) return;
    if (resolved !== "All areas") {
      const remembered = rememberChoice(recent, resolved);
      setRecent(remembered);
      localStorage.setItem(`${recentKey}.${job.business}`, JSON.stringify(remembered));
    }
    setArea(resolved);
    setDetailFor("");
    setIssueId("");
    setSwap("");
    setError("");
    setStep(mode === "before" ? "before" : "after");
  }

  async function upload(file: File, side: "before" | "after" | "collage", targetIssue: string, targetAngle: string) {
    if (!job) return;
    const prepared = await prepare(file);
    const form = new FormData();
    form.set("business", job.business);
    form.set("jobId", job.jobId);
    form.set("title", job.title);
    form.set("issueId", targetIssue);
    form.set("angleId", targetAngle);
    form.set("side", side);
    form.set("taken", await takenStamp(file));
    form.set("file", prepared);
    const data = await postJobsForm<{ book: PhotoBook }>("/jobs/api/photos/upload", form);
    setBook(data.book);
    return data.book;
  }

  async function saveNote(id: string, text: string) {
    if (!job || !book) return;
    setError("");
    const next: PhotoBook = {
      ...book,
      issues: book.issues.map((item) => (item.id === id ? { ...item, note: text.replace(/\s+/g, " ").trim().slice(0, 140) } : item)),
    };
    try {
      const data = await postJobs<{ book: PhotoBook }>("/jobs/api/photos", {
        action: "save",
        business: job.business,
        jobId: job.jobId,
        title: job.title,
        book: next,
      });
      setBook(data.book);
      setSavedNote(id);
    } catch (reason) {
      fail(reason);
    }
  }

  async function addBefore(file: File, existingAngle = "") {
    const id = issueId || newId();
    const angle = existingAngle || newId();
    const previous = book?.issues.find((item) => item.id === id)?.angles.find((item) => item.id === angle);
    await keepThenSend(file, { issueId: id, angleId: angle, side: "before", level, area }, Boolean(previous?.beforeId));
  }

  async function saveShot(nextIssue: string, nextAngle: string, side: "before" | "after", file: File) {
    const issue = book?.issues.find((item) => item.id === nextIssue);
    const angle = nextAngle || newId();
    const previous = issue?.angles.find((item) => item.id === angle);
    const replaced = side === "before" ? Boolean(previous?.beforeId) : Boolean(previous?.afterId);
    setIssueId(nextIssue);
    await keepThenSend(file, { issueId: nextIssue, angleId: angle, side, level: issue?.level || level, area: issue?.area || area }, replaced);
  }

  async function addAfter(file: File) {
    if (!issueId || !angleId) return;
    const place = book?.issues.find((item) => item.id === issueId);
    const local = (await listPending()).find((item) => item.issueId === issueId && item.side === "before");
    const kept = await keepThenSend(file, { issueId, angleId, side: "after", level: place?.level || local?.level || level, area: place?.area || local?.area || area });
    if (kept) setStep(cameraReturn);
  }

  async function swapAfter(targetIssue: string, leftId: string, rightId: string) {
    if (!job || !book) return;
    const issue = book.issues.find((item) => item.id === targetIssue);
    if (!issue) return;
    const left = issue.angles.find((angle) => angle.id === leftId);
    const right = issue.angles.find((angle) => angle.id === rightId);
    if (!left || !right) return;
    const next: PhotoBook = {
      ...book,
      issues: book.issues.map((item) => {
        if (item.id !== issue.id) return item;
        return {
          ...item,
          angles: item.angles.map((angle) => {
            if (angle.id === leftId) return { ...angle, afterId: right.afterId };
            if (angle.id === rightId) return { ...angle, afterId: left.afterId };
            return angle;
          }),
        };
      }),
    };
    setBusy("Saving");
    setError("");
    try {
      const data = await postJobs<{ book: PhotoBook }>("/jobs/api/photos", {
        action: "save",
        business: job.business,
        jobId: job.jobId,
        title: job.title,
        book: next,
      });
      setBook(data.book);
      setSwap("");
    } catch (reason) {
      fail(reason);
    } finally {
      setBusy("");
    }
  }

  async function makeCollage(issue: PhotoIssue) {
    if (!job) return;
    setBusy("Making the collage");
    setError("");
    try {
      const rows = [];
      for (const angle of completePairs(issue)) {
        const before = await fetch(fileUrl(angle.beforeId));
        const after = await fetch(fileUrl(angle.afterId));
        if (!before.ok || !after.ok) throw new Error("A photo could not be opened.");
        rows.push({ before: await before.blob(), after: await after.blob() });
      }
      const blob = await renderCollage(rows, logoUrl(job.business));
      const file = new File([blob], "before-after.jpg", { type: "image/jpeg" });
      await upload(file, "collage", issue.id, issue.id);
      const url = URL.createObjectURL(blob);
      setCollageUrl(url);
      setIssueId(issue.id);
      setStep("collage");
      const share = navigator.share?.bind(navigator);
      const canShare = navigator.canShare?.({ files: [file] }) ?? false;
      if (share && canShare) {
        try {
          await share({ files: [file], title: "Before and after" });
        } catch {
          // Pat can still use Download if the share sheet is dismissed.
        }
      }
    } catch (reason) {
      fail(reason);
    } finally {
      setBusy("");
    }
  }

  function openPlace(issue: PhotoIssue) {
    const local = pending.find((item) => item.issueId === issue.id && item.side === "before");
    const target = unshotAngles(issue)[0] ?? issue.angles.find((angle) => angle.beforeId);
    const angle = target?.id || local?.angleId || "";
    if (!angle) return;
    setIssueId(issue.id);
    setAngleId(angle);
    setLevel(issue.level);
    setArea(issue.area);
    setCameraReturn("places");
    setStep("camera");
  }

  function openLocal(photo: PendingPhoto) {
    setIssueId(photo.issueId);
    setAngleId(photo.angleId);
    setLevel(photo.level);
    setArea(photo.area);
    setCameraReturn("places");
    setStep("camera");
  }

  const current = book?.issues.find((item) => item.id === issueId) ?? null;
  const jobPending = pending.filter((item) => job && item.jobId === job.jobId && item.business === job.business);
  function ghostFor(nextIssue: string, nextAngle: string): string {
    const angle = book?.issues.find((item) => item.id === nextIssue)?.angles.find((item) => item.id === nextAngle);
    if (angle?.beforeId) return fileUrl(angle.beforeId);
    const local = jobPending.find((item) => item.issueId === nextIssue && item.angleId === nextAngle && item.side === "before")
      ?? jobPending.find((item) => item.issueId === nextIssue && item.side === "before");
    return local?.url ?? "";
  }
  const visible = book?.issues.filter((item) => (level === "All levels" || item.level === level) && (area === "All areas" || item.area === area)) ?? [];
  const filtered = (jobs ?? []).filter((item) => {
    const haystack = `${item.title} ${item.address}`.toLowerCase();
    return haystack.includes(query.trim().toLowerCase());
  });

  if (jobs === null && !error) return <KeepPage><Screen title="Photos"><Spinner label="Opening" /></Screen></KeepPage>;

  return (
    <KeepPage>
    <Screen title="Photos" back={<a href="/jobs" className="min-h-11 text-base font-semibold underline">Jobs</a>}>
      {needsDepart && requestedJob ? (
        <FlowCatch
          title={catchLeaveTitle}
          primary={catchDepartDoLabel}
          primaryHint="catchDepartDo"
          secondary={catchDepartSkipLabel}
          secondaryHint="catchDepartSkip"
          onPrimary={() => router.push(`/jobs/depart?job=${requestedJob}`)}
          onSecondary={() => {
            void postJobs("/jobs/api/leave/open", { action: "skip-depart", jobId: requestedJob, business: job?.business ?? "emoro" }).then(() => setNeedsDepart(false)).catch(fail);
          }}
        />
      ) : null}
      {job ? <p className="text-sm">{businessLabel(job.business)} · {job.address || job.title}</p> : null}
      {job && step !== "camera" && step !== "mode" && step !== "job" ? (
        <div className="flex gap-2">
          <button type="button" aria-pressed={mode === "before"} className={`choice-btn min-h-11 flex-1 rounded-full px-3 text-sm font-semibold ${mode === "before" ? "choice-on bg-black text-white" : "border border-slate-300 bg-white"}`} onClick={() => switchPhotoMode("before")}>Before</button>
          <button type="button" aria-pressed={mode === "after"} className={`choice-btn min-h-11 flex-1 rounded-full px-3 text-sm font-semibold ${mode === "after" ? "choice-on bg-black text-white" : "border border-slate-300 bg-white"}`} onClick={() => switchPhotoMode("after")}>After</button>
        </div>
      ) : null}
      {pending.length > 0 ? <p className="text-sm font-semibold">{pending.length === 1 ? "1 waiting to upload" : `${pending.length} waiting to upload`}</p> : null}
      <ErrorBanner message={error} />
      {savedNote ? <p className="rounded-2xl border border-black p-3 text-base font-semibold">Saved</p> : null}
      {quoteOffer ? <p className="rounded-2xl border border-black p-3 text-base">Make a quote now? <a className="font-semibold underline" href={quoteOffer}>Open the quote</a></p> : null}
      {busy ? <p className="text-base">{busy}</p> : null}
      {step === "mode" ? (
        <div className="flex flex-col gap-3">
          <JobsButton type="button" onClick={() => { setMode("before"); setStep("job"); }}>Before</JobsButton>
          <JobsButton type="button" onClick={() => { setMode("after"); setStep("job"); }}>After</JobsButton>
        </div>
      ) : null}
      {step === "job" ? (
        <div className="flex flex-col gap-3">
          <input value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Search jobs" className={fieldClass} />
          <ul className="flex max-h-[70vh] flex-col gap-2 overflow-y-auto">
            {filtered.map((item) => (
              <li key={`${item.business}:${item.jobId}`}>
                <button type="button" onClick={() => void openJob(item)} className="min-h-16 w-full rounded-2xl border border-black px-4 py-3 text-left">
                  <span className="block text-lg font-semibold">{item.address || item.title}</span>
                  <span className="block text-sm">{item.title} · {item.status}</span>
                </button>
              </li>
            ))}
          </ul>
          {filtered.length === 0 ? <p className="text-base">No matching job.</p> : null}
        </div>
      ) : null}
      {step === "level" ? (
        <div className="flex flex-col gap-3">
          <h2 className="text-lg font-semibold">Level</h2>
          {mode === "after" ? <JobsButton type="button" variant="outline" onClick={() => chooseLevel("All levels")}>All levels</JobsButton> : null}
          {photoLevels.map((item) => (
            <JobsButton key={item} type="button" aria-pressed={lastLevel === item} variant={lastLevel === item ? "solid" : "outline"} onClick={() => chooseLevel(item)}>
              {lastLevel === item ? `${item} · last used` : item}
            </JobsButton>
          ))}
          <JobsButton type="button" variant="text" onClick={() => setStep("job")}>Back</JobsButton>
        </div>
      ) : null}
      {step === "area" && job ? (
        <div className="flex flex-col gap-3">
          <h2 className="text-lg font-semibold">Area{level && level !== "All levels" ? ` · ${level}` : ""}</h2>
          {mode === "after" ? <JobsButton type="button" variant="outline" onClick={() => finishArea("All areas")}>All areas</JobsButton> : null}
          {areaGroups(level).map((group) => (
            <AreaFold key={group.title} title={group.title} open={openSection === group.title} onToggle={() => setOpenSection(openSection === group.title ? "" : group.title)}>
              {group.areas.map((item) => (
                <JobsButton key={item} type="button" aria-pressed={recent.includes(item)} variant={recent.includes(item) ? "solid" : "outline"} onClick={() => chooseArea(item)}>
                  {recent.includes(item) ? `${item} · recent` : item}
                </JobsButton>
              ))}
            </AreaFold>
          ))}
          <AreaFold title="Other" open={openSection === "Other"} onToggle={() => setOpenSection(openSection === "Other" ? "" : "Other")}>
            {recentCustomAreas(recent).map((item) => (
              <JobsButton key={item} type="button" onClick={() => chooseArea(item)}>{item} · recent</JobsButton>
            ))}
            <JobsButton type="button" variant="outline" onClick={() => chooseArea("Other")}>Other…</JobsButton>
          </AreaFold>
          {detailFor ? (
            <>
              <input value={detail} onChange={(event) => setDetail(event.target.value)} placeholder={detailFor === "Other Bedrooms" ? "Bedroom 2" : "Name this area"} className={fieldClass} />
              <JobsButton type="button" onClick={() => {
                const resolved = resolveArea(detailFor, detail);
                if (typeof resolved !== "string") {
                  setError(resolved.error);
                  return;
                }
                finishArea(resolved);
              }}>Use {detailFor === "Other Bedrooms" ? "this bedroom" : "this area"}</JobsButton>
            </>
          ) : null}
          <JobsButton type="button" variant="text" onClick={() => setStep("level")}>Back</JobsButton>
        </div>
      ) : null}
      {step === "before" && book ? (
        <BeforeStep
          issues={book.issues.filter((item) => item.level === level && item.area === area)}
          pending={jobPending.filter((item) => item.level === level && item.area === area)}
          current={current}
          busy={busy}
          onSelect={(id) => { setIssueId(id); setStep("after"); }}
          onPhoto={(file, angleId) => void addBefore(file, angleId)}
          onDone={() => setStep("after")}
          onBack={() => setStep("area")}
        />
      ) : null}
      {step === "after" && book ? (
        <AfterStep
          issues={visible}
          pending={jobPending}
          swap={swap}
          busy={busy}
          onShoot={(nextIssue, nextAngle) => { setIssueId(nextIssue); setAngleId(nextAngle); setCameraReturn("after"); setStep("camera"); }}
          onSwap={(nextIssue, nextAngle) => {
            if (issueId !== nextIssue || !swap || swap === nextAngle) {
              setIssueId(nextIssue);
              setSwap(swap === nextAngle && issueId === nextIssue ? "" : nextAngle);
              return;
            }
            void swapAfter(nextIssue, swap, nextAngle);
          }}
          onCollage={(issue) => void makeCollage(issue)}
          onPhoto={(nextIssue, nextAngle, side, file) => void saveShot(nextIssue, nextAngle, side, file)}
          onNote={(id, text) => void saveNote(id, text)}
          savedNote={savedNote}
          onBack={() => setStep("area")}
        />
      ) : null}
      {step === "places" && book ? (
        <PlacesStep
          issues={book.issues}
          pending={jobPending}
          busy={busy}
          onOpen={openPlace}
          onOpenLocal={openLocal}
          onCollage={(issue) => void makeCollage(issue)}
          onBefore={() => { setMode("before"); setStep("level"); }}
          onBack={() => setStep("job")}
        />
      ) : null}
      {step === "camera" && (current || ghostFor(issueId, angleId)) ? (
        <GhostCamera beforeUrl={ghostFor(issueId, angleId)} onCapture={(file) => void addAfter(file)} onClose={() => setStep(cameraReturn)} />
      ) : null}
      {step === "collage" && collageUrl ? (
        <div className="flex flex-col gap-3">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src={collageUrl} alt="Before and after collage" className="w-full rounded-2xl border border-black" />
          <a href={collageUrl} download="before-after.jpg" className="flex min-h-14 items-center justify-center rounded-2xl border border-black text-lg font-semibold">Download</a>
          <JobsButton type="button" onClick={() => { setIssueId(""); setArea(""); setDetailFor(""); setMode("before"); setOpenSection(initialAreaSection(level)); setStep("area"); }}>Next issue</JobsButton>
          <JobsButton type="button" variant="outline" onClick={() => setStep(mode === "after" ? "places" : "after")}>Back to issues</JobsButton>
          {job ? <a href={`/jobs/job/${job.jobId}/quote?business=${job.business}&title=${encodeURIComponent(job.title)}&address=${encodeURIComponent(job.address)}`} className="flex min-h-14 items-center justify-center rounded-2xl border border-black text-lg font-semibold">Create Quote draft</a> : null}
          <a href="/jobs" className="flex min-h-14 items-center justify-center text-lg font-semibold underline">Back to jobs</a>
        </div>
      ) : null}
    </Screen>
    </KeepPage>
  );
}

function AreaFold({ title, open, onToggle, children }: { title: string; open: boolean; onToggle: () => void; children: ReactNode }) {
  return (
    <section className="rounded-2xl border border-black">
      <button type="button" aria-expanded={open} onClick={onToggle} className="flex min-h-14 w-full items-center justify-between px-4 text-left text-lg font-semibold">
        {title}
        <span>{open ? "Hide" : "Show"}</span>
      </button>
      {open ? <div className="flex flex-col gap-3 px-3 pb-3">{children}</div> : null}
    </section>
  );
}

function PlacesStep({
  issues,
  pending,
  busy,
  onOpen,
  onOpenLocal,
  onCollage,
  onBefore,
  onBack,
}: {
  issues: PhotoIssue[];
  pending: ShownPhoto[];
  busy: string;
  onOpen: (issue: PhotoIssue) => void;
  onOpenLocal: (photo: PendingPhoto) => void;
  onCollage: (issue: PhotoIssue) => void;
  onBefore: () => void;
  onBack: () => void;
}) {
  const rows = afterLocations(issues, pending.filter((item) => item.side === "before"));
  if (rows.length === 0) {
    return (
      <div className="flex flex-col gap-3">
        <p className="text-base">No before photos for this job yet.</p>
        <JobsButton type="button" onClick={onBefore}>Go to Before</JobsButton>
        <JobsButton type="button" variant="outline" onClick={onBack}>Back</JobsButton>
      </div>
    );
  }
  return (
    <div className="flex flex-col gap-3">
      <h2 className="text-lg font-semibold">Choose a location</h2>
      <ul className="flex flex-col gap-3">
        {rows.map((row) => {
          const issue = row.issue;
          const id = issue?.id ?? row.local?.issueId ?? "";
          const local = pending.find((item) => item.issueId === id && item.side === "before");
          const drive = issue ? (unshotAngles(issue)[0] ?? issue.angles.find((angle) => angle.beforeId)) : undefined;
          const thumb = local ? local.url : drive?.beforeId ? fileUrl(drive.beforeId) : "";
          const waiting = pending.some((item) => item.issueId === id);
          const done = Boolean(issue && unshotAngles(issue).length === 0 && completePairs(issue).length > 0);
          return (
            <li key={id} className="flex flex-col gap-1">
              <button type="button" onClick={() => (issue ? onOpen(issue) : local ? onOpenLocal(local) : undefined)} className="flex min-h-16 w-full items-center gap-3 rounded-2xl border border-black px-3 py-2 text-left">
                {thumb ? (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img src={thumb} alt="" className="h-16 w-16 shrink-0 rounded-xl object-cover" />
                ) : null}
                <span className="min-w-0">
                  <span className="block text-base font-semibold">{issue ? issuePlace(issue) : row.local ? `${row.local.level} · ${row.local.area}` : ""}</span>
                  {issue?.note ? <span className="block truncate text-sm">{issue.note}</span> : null}
                  <span className="block text-sm">{done ? "Done" : "After needed"}</span>
                  <UploadLine waiting={waiting} uploaded={Boolean(issue?.angles.some((angle) => angle.beforeId || angle.afterId)) && !waiting} />
                </span>
              </button>
              {issue && collageReady(issue) ? (
                <JobsButton type="button" variant="text" disabled={Boolean(busy)} onClick={() => onCollage(issue)}>
                  {issue.collageId ? "Update collage" : "Make collage"}
                </JobsButton>
              ) : null}
            </li>
          );
        })}
      </ul>
      <JobsButton type="button" variant="outline" onClick={onBack}>Back</JobsButton>
    </div>
  );
}

function UploadLine({ waiting, uploaded }: { waiting: boolean; uploaded: boolean }) {
  if (!waiting && !uploaded) return null;
  return <span className="block text-sm">{waiting ? "Waiting to upload — still on this phone" : "Uploaded ✓"}</span>;
}

function BeforeStep({
  issues,
  pending,
  current,
  busy,
  onSelect,
  onPhoto,
  onDone,
  onBack,
}: {
  issues: PhotoIssue[];
  pending: ShownPhoto[];
  current: PhotoIssue | null;
  busy: string;
  onSelect: (id: string) => void;
  onPhoto: (file: File, angleId?: string) => void;
  onDone: () => void;
  onBack: () => void;
}) {
  const saved = current?.angles.length ?? 0;
  const localOnly = pending.filter((item) => item.side === "before" && item.issueId === current?.id && !current?.angles.some((angle) => angle.id === item.angleId));
  const count = saved + localOnly.length;
  const full = count >= maxPhotoAngles;
  const seenExtra = new Set<string>();
  const extras = pending.filter((item) => {
    if (item.side !== "before" || issues.some((issue) => issue.id === item.issueId) || seenExtra.has(item.issueId)) return false;
    seenExtra.add(item.issueId);
    return true;
  });
  return (
    <div className="flex flex-col gap-3">
      {issues.length > 0 || extras.length > 0 ? <p className="text-base">Open an issue to add a missing photo, or take a new one.</p> : null}
      <ul className="flex flex-col gap-2">
        {issues.map((issue) => (
          <li key={issue.id}>
            <button type="button" onClick={() => onSelect(issue.id)} className="min-h-14 w-full rounded-2xl border border-black px-4 py-2 text-left">
              <span className="block text-sm font-semibold">{issuePlace(issue)}</span>
              <span className="block text-base">{issue.angles.length} photo{issue.angles.length === 1 ? "" : "s"}</span>
              <UploadLine waiting={pending.some((item) => item.issueId === issue.id)} uploaded={issue.angles.some((angle) => angle.beforeId) && !pending.some((item) => item.issueId === issue.id)} />
            </button>
          </li>
        ))}
        {extras.map((item) => (
          <li key={item.key}>
            <button type="button" onClick={() => onSelect(item.issueId)} className="min-h-14 w-full rounded-2xl border border-black px-4 py-2 text-left">
              <span className="block text-sm font-semibold">{item.level} · {item.area}</span>
              <UploadLine waiting uploaded={false} />
            </button>
          </li>
        ))}
      </ul>
      {current ? <p className="text-sm font-semibold">{issuePlace(current)}</p> : null}
      {current ? <UploadLine waiting={pending.some((item) => item.issueId === current.id)} uploaded={current.angles.some((angle) => angle.beforeId) && !pending.some((item) => item.issueId === current.id)} /> : null}
      {current && count > 0 ? (
        <div className="grid grid-cols-2 gap-2">
          {current.angles.map((angle, index) => {
            const local = pending.find((item) => item.angleId === angle.id && item.side === "before");
            const src = local ? local.url : angle.beforeId ? fileUrl(angle.beforeId) : "";
            return src ? (
              // eslint-disable-next-line @next/next/no-img-element
              <img key={angle.id} src={src} alt={`Angle ${index + 1}`} className="aspect-square w-full rounded-xl object-cover" />
            ) : (
              <p key={angle.id} className="flex aspect-square items-center justify-center rounded-xl border-2 border-red-600 text-sm text-red-800">Before missing</p>
            );
          })}
          {localOnly.map((item) => (
            // eslint-disable-next-line @next/next/no-img-element
            <img key={item.key} src={item.url} alt="" className="aspect-square w-full rounded-xl object-cover" />
          ))}
        </div>
      ) : null}
      <FilePick label={count > 0 ? "Add another angle" : "Take photo"} library="Choose from library" disabled={full || Boolean(busy)} onFile={(file) => onPhoto(file)} />
      <JobsButton type="button" onClick={onDone} disabled={count < 1 || Boolean(busy)}>Done</JobsButton>
      <p className="text-base">{count === 0 ? "One photo is enough. More angles are optional." : `${count} of ${maxPhotoAngles} angles`}</p>
      <JobsButton type="button" variant="outline" onClick={onBack}>Back</JobsButton>
    </div>
  );
}

function FilePick({ label, library, disabled, camera = true, onFile }: { label: string; library: string; disabled: boolean; camera?: boolean; onFile: (file: File) => void }) {
  return (
    <>
      {camera ? (
        <label className={`flex min-h-14 items-center justify-center rounded-2xl bg-black px-4 text-center text-lg font-semibold text-white ${disabled ? "opacity-40" : ""}`}>
          {label}
          <input type="file" accept="image/*" capture="environment" className="sr-only" disabled={disabled} onChange={(event) => {
            const file = event.target.files?.[0];
            event.currentTarget.value = "";
            if (file) onFile(file);
          }} />
        </label>
      ) : null}
      <label className={`flex min-h-14 items-center justify-center rounded-2xl border border-black px-4 text-lg font-semibold ${disabled ? "opacity-40" : ""}`}>
        {library}
        <input type="file" accept="image/*" className="sr-only" disabled={disabled} onChange={(event) => {
          const file = event.target.files?.[0];
          event.currentTarget.value = "";
          if (file) onFile(file);
        }} />
      </label>
    </>
  );
}

function AfterStep({
  issues,
  pending,
  swap,
  busy,
  onShoot,
  onSwap,
  onCollage,
  onPhoto,
  onNote,
  savedNote,
  onBack,
}: {
  issues: PhotoIssue[];
  pending: ShownPhoto[];
  swap: string;
  busy: string;
  onShoot: (issueId: string, angleId: string) => void;
  onSwap: (issueId: string, angleId: string) => void;
  onCollage: (issue: PhotoIssue) => void;
  onPhoto: (issueId: string, angleId: string, side: "before" | "after", file: File) => void;
  onNote: (issueId: string, note: string) => void;
  savedNote: string;
  onBack: () => void;
}) {
  return (
    <div className="flex flex-col gap-4">
      {swap ? <p className="text-base">Tap another after photo to swap.</p> : null}
      {issues.length === 0 ? <p className="text-base">No photos for this area yet.</p> : null}
      {issues.map((issue) => (
        <section key={issue.id} className="flex flex-col gap-2 rounded-2xl border border-black p-3">
          <h2 className="text-lg font-semibold">{issuePlace(issue)}</h2>
          <UploadLine waiting={pending.some((item) => item.issueId === issue.id)} uploaded={issue.angles.some((angle) => angle.beforeId || angle.afterId) && !pending.some((item) => item.issueId === issue.id)} />
          <label htmlFor={`note-${issue.id}`} className="text-base">Note</label>
          <input id={`note-${issue.id}`} defaultValue={issue.note} onBlur={(event) => onNote(issue.id, event.target.value)} className={fieldClass} placeholder="Optional note" />
          <button type="button" className="min-h-11 text-left text-base font-semibold underline" onClick={() => onNote(issue.id, (document.getElementById(`note-${issue.id}`) as HTMLInputElement | null)?.value ?? issue.note)}>Save note</button>
          {savedNote === issue.id ? <p className="rounded-2xl border border-black px-3 py-2 text-base font-semibold">Saved</p> : null}
          <div className="grid grid-cols-2 gap-2">
            {issue.angles.map((angle, index) => {
              const localBefore = pending.find((item) => item.angleId === angle.id && item.side === "before");
              const beforeSrc = localBefore ? localBefore.url : angle.beforeId ? fileUrl(angle.beforeId) : "";
              return (
              <div key={angle.id} className={!angle.beforeId || !angle.afterId ? "rounded-xl border-2 border-red-600 p-1" : ""}>
                {beforeSrc ? (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img src={beforeSrc} alt={`Before angle ${index + 1}`} className="aspect-square w-full rounded-lg object-cover" />
                ) : <p className="text-sm text-red-800">Before missing</p>}
                <FilePick label={angle.beforeId ? "Replace before" : "Add Before"} library="Choose from library" disabled={Boolean(busy)} onFile={(file) => onPhoto(issue.id, angle.id, "before", file)} />
                {angle.afterId ? (
                  <button type="button" onClick={() => onSwap(issue.id, angle.id)} className={`mt-1 block w-full ${swap === angle.id ? "rounded-lg ring-2 ring-black" : ""}`}>
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img src={fileUrl(angle.afterId)} alt={`After angle ${index + 1}`} className="aspect-square w-full rounded-lg object-cover" />
                  </button>
                ) : <p className="mt-1 text-sm text-red-800">After missing</p>}
                {!angle.afterId && (angle.beforeId || localBefore) ? <JobsButton type="button" variant="outline" onClick={() => onShoot(issue.id, angle.id)}>Add After</JobsButton> : null}
                <FilePick label={angle.afterId ? "Replace after" : "Add After"} library="Choose from library" camera={!angle.beforeId || Boolean(angle.afterId)} disabled={Boolean(busy)} onFile={(file) => onPhoto(issue.id, angle.id, "after", file)} />
              </div>
              );
            })}
          </div>
          {issue.angles.length < maxPhotoAngles ? (
            <FilePick label="Add another angle" library="Choose from library" disabled={Boolean(busy)} onFile={(file) => onPhoto(issue.id, "", "before", file)} />
          ) : null}
          <JobsButton type="button" onClick={() => onCollage(issue)} disabled={!collageReady(issue) || Boolean(busy)}>{issue.collageId ? "Update collage" : "Make collage"}</JobsButton>
        </section>
      ))}
      <JobsButton type="button" variant="outline" onClick={onBack}>Back</JobsButton>
    </div>
  );
}
