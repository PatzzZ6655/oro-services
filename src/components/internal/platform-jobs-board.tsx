"use client";

import { useEffect, useId, useRef, useState, type ReactNode, type RefObject } from "react";
import Link from "next/link";
import { Key, X } from "lucide-react";
import { formatPhone, normalizePhone } from "@/lib/jobs-app/phones";
import { withoutScreenshotNote } from "@/lib/jobs-app/tenant-text";
import { JobShadowEdit } from "@/components/platform/job-edit";
import { StatusEditor } from "@/components/platform/status-edit";
import { stageLine } from "@/lib/job-status/stage";
import { followUpStatus } from "@/lib/platform-jobs/follow-up";
import { hiddenName, hiddenPhone, savedPanelFields, type JobFields } from "@/lib/platform/jobs/edit";
import {
  businessLabel,
  chipCount,
  contactLabel,
  filterJobs,
  formatAud,
  formatLongDate,
  formatShortDate,
  gstInc,
  jobChips,
  mapsUrl,
  scanLabels,
  scanOrder,
  type JobChip,
  type SampleJob,
  type ScanStatus,
} from "@/lib/platform-jobs/sample";

const tones: Record<ScanStatus, { bar: string; pill: string }> = {
  contacting_tenant: { bar: "bg-amber-500", pill: "bg-amber-100 text-amber-950" },
  scheduled: { bar: "bg-sky-600", pill: "bg-sky-100 text-sky-950" },
  in_progress: { bar: "bg-violet-600", pill: "bg-violet-100 text-violet-950" },
  to_invoice: { bar: "bg-brand-orange", pill: "bg-brand-orange-soft text-brand-orange-ink" },
  invoiced: { bar: "bg-teal-700", pill: "bg-teal-100 text-teal-950" },
  overdue: { bar: "bg-rose-600", pill: "bg-rose-200 text-rose-950" },
  paid: { bar: "bg-emerald-700", pill: "bg-emerald-100 text-emerald-950" },
  bad_debt: { bar: "bg-stone-700", pill: "bg-stone-200 text-stone-900" },
  other: { bar: "bg-slate-400", pill: "bg-slate-200 text-slate-800" },
};

const chipOn: Record<JobChip, string> = {
  today: "border-brand-navy bg-brand-navy text-white",
  week: "border-brand-navy bg-brand-navy text-white",
  contacting: "border-amber-700 bg-amber-600 text-white",
  to_invoice: "border-brand-orange bg-brand-orange text-white",
  overdue: "border-rose-700 bg-rose-600 text-white",
  contact_pending: "border-amber-800 bg-amber-800 text-white",
  key_pickup: "border-slate-800 bg-slate-800 text-white",
  emoro: "border-brand-orange bg-brand-orange text-white",
  emporo: "border-brand-blue bg-brand-blue text-white",
};

const addressWidth = 248;
const tenantWidth = 176;

export function PlatformJobsBoard({
  email,
  name,
  today,
  jobs,
  note = "",
  problem = "",
  storageNote = "",
  statusEdit = false,
}: {
  email: string;
  name: string;
  today: string;
  jobs: SampleJob[];
  note?: string;
  problem?: string;
  storageNote?: string;
  statusEdit?: boolean;
}) {
  const [chips, setChips] = useState<JobChip[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [savedPanels, setSavedPanels] = useState<Record<string, ReturnType<typeof savedPanelFields>>>({});
  const [statuses, setStatuses] = useState<Record<string, string>>({});
  const closeRef = useRef<HTMLButtonElement>(null);
  const titleId = useId();
  const listed = jobs.map((job) => (statuses[job.id] ? { ...job, notionStatus: statuses[job.id] } : job));
  const visible = filterJobs(listed, chips, today);
  const selectedBase = listed.find((job) => job.id === selectedId) ?? null;
  const selected = selectedBase && savedPanels[selectedBase.id] ? { ...selectedBase, ...savedPanels[selectedBase.id] } : selectedBase;

  useEffect(() => {
    if (!selected) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") setSelectedId(null);
    };
    window.addEventListener("keydown", onKey);
    closeRef.current?.focus();
    return () => window.removeEventListener("keydown", onKey);
  }, [selected]);

  function toggle(id: JobChip) {
    setChips((current) => (current.includes(id) ? current.filter((chip) => chip !== id) : [...current, id]));
  }

  function openJob(id: string) {
    setSelectedId(id);
  }

  function closeJob() {
    const id = selectedId;
    setSelectedId(null);
    if (!id) return;
    window.requestAnimationFrame(() => {
      const row = document.getElementById(`details-row-${id}`);
      const card = document.getElementById(`details-card-${id}`);
      const rowVisible = row ? row.getClientRects().length > 0 : false;
      (rowVisible ? row : card)?.focus();
    });
  }

  return (
    <div className="flex h-dvh min-h-0 flex-col bg-slate-100 text-slate-800">
      <header className="shrink-0 border-b border-slate-200 bg-white">
        <div className="flex items-center justify-between gap-3 px-4 py-2">
          <Link href="/internal" className="inline-flex min-h-11 items-center text-sm font-semibold text-brand-navy">
            Staff portal
          </Link>
          <div className="flex min-w-0 items-center gap-4">
            <p className="truncate text-sm text-slate-600">{name || email}</p>
            <form action="/internal/auth/sign-out" method="post">
              <button type="submit" className="min-h-11 text-sm font-semibold text-slate-600 underline">
                Sign out
              </button>
            </form>
          </div>
        </div>
      </header>

      <div className="shrink-0 border-b border-amber-300 bg-amber-100 px-4 py-2 text-sm text-amber-950">
        <strong>平台底账。</strong> {statusEdit ? "Status changes are written to Notion, then saved on the test database." : "Edits are saved on the test database. Notion is only imported, and it is not written."} {storageNote}
      </div>

      <div className="shrink-0 border-b border-slate-200 bg-slate-50 px-4 py-4">
        <div className="flex flex-wrap items-end justify-between gap-3">
          <div>
            <h1 className="text-2xl font-semibold text-brand-navy">Jobs</h1>
            <p className="mt-1 max-w-2xl text-sm text-slate-600">
              Colour shows what needs you. Address and tenant stay put. Open a row for the rest.
            </p>
            {note ? <p className="mt-1 max-w-3xl text-xs text-slate-500">{note}</p> : null}
          </div>
          <p className="text-sm font-medium text-slate-600" aria-live="polite">
            {visible.length} {visible.length === 1 ? "job" : "jobs"}
          </p>
        </div>
        <div className="mt-3 flex flex-nowrap items-center gap-2 overflow-x-auto pb-1 sm:flex-wrap sm:overflow-visible" role="toolbar" aria-label="Job filters">
          {jobChips.map((chip) => {
            const on = chips.includes(chip.id);
            const companyBreak = chip.id === "emoro";
            return (
              <span key={chip.id} className={`inline-flex shrink-0 ${companyBreak ? "sm:ml-2 sm:border-l sm:border-slate-300 sm:pl-2" : ""}`}>
                <button
                  type="button"
                  aria-pressed={on}
                  onClick={() => toggle(chip.id)}
                  className={`inline-flex min-h-11 items-center gap-1.5 rounded-full border px-3 text-sm font-semibold ${
                    on ? chipOn[chip.id] : "border-slate-300 bg-white text-slate-700"
                  }`}
                >
                  {chip.id === "emoro" ? <span aria-hidden="true">🟠</span> : null}
                  {chip.id === "emporo" ? <span aria-hidden="true">🔵</span> : null}
                  {chip.label}
                  <span className={`tabular-nums ${on ? "opacity-90" : "text-slate-500"}`}>{chipCount(jobs, chip.id, today)}</span>
                </button>
              </span>
            );
          })}
          {chips.length > 0 ? (
            <button type="button" onClick={() => setChips([])} className="min-h-11 px-2 text-sm font-semibold text-brand-navy underline">
              Clear
            </button>
          ) : null}
        </div>
        <ul className="mt-3 hidden flex-wrap gap-x-3 gap-y-1 sm:flex" aria-label="Status colours">
          {scanOrder.map((scan) => (
            <li key={scan} className="inline-flex items-center gap-1.5 text-xs text-slate-600">
              <span aria-hidden="true" className={`h-3.5 w-1.5 rounded-full ${tones[scan].bar}`} />
              {scanLabels[scan]}
            </li>
          ))}
        </ul>
      </div>

      <div className="min-h-0 flex-1 px-3 pb-3 sm:px-4 sm:pb-4">
        {problem ? (
          <div className="flex h-full items-center justify-center">
            <p className="max-w-md rounded-2xl border border-slate-300 bg-white px-6 py-10 text-center text-sm text-slate-700">{problem}</p>
          </div>
        ) : visible.length === 0 ? (
          <div className="flex h-full items-center justify-center">
            <div className="max-w-sm rounded-2xl border border-dashed border-slate-300 bg-white px-6 py-10 text-center">
              <p className="text-sm font-semibold text-slate-800">No jobs match these filters.</p>
              <button type="button" onClick={() => setChips([])} className="mt-3 min-h-11 text-sm font-semibold text-brand-navy underline">
                Clear filters
              </button>
            </div>
          </div>
        ) : (
          <div className="h-full overflow-auto sm:rounded-2xl sm:border sm:border-slate-200 sm:bg-white sm:shadow-sm">
            <table className="hidden min-w-max border-separate border-spacing-0 sm:table">
              <caption className="sr-only">
                Jobs from Notion. Address and tenant stay visible while the other columns scroll. Open a row for quote, invoice, keys, and warranty.
              </caption>
              <thead>
                <tr className="text-left text-xs font-semibold uppercase tracking-wide text-slate-500">
                  <th style={{ width: addressWidth, minWidth: addressWidth, maxWidth: addressWidth }} className="sticky left-0 top-0 z-30 border-b border-slate-200 bg-slate-50 px-3 py-2">
                    Address
                  </th>
                  <th
                    style={{ left: addressWidth, width: tenantWidth, minWidth: tenantWidth, maxWidth: tenantWidth }}
                    className="sticky top-0 z-30 border-b border-slate-200 bg-slate-50 px-3 py-2 shadow-[4px_0_8px_-6px_rgba(15,23,42,0.45)]"
                  >
                    Tenant
                  </th>
                  <th className="sticky top-0 z-20 min-w-36 border-b border-slate-200 bg-slate-50 px-3 py-2">Status</th>
                  <th className="sticky top-0 z-20 min-w-28 border-b border-slate-200 bg-slate-50 px-3 py-2">Scheduled</th>
                  <th className="sticky top-0 z-20 min-w-40 border-b border-slate-200 bg-slate-50 px-3 py-2">PM / agency</th>
                  <th className="sticky top-0 z-20 min-w-24 border-b border-slate-200 bg-slate-50 px-3 py-2 text-right">
                    Amount
                    <span className="mt-0.5 block font-medium normal-case tracking-normal text-slate-400">inc GST</span>
                  </th>
                  <th className="sticky top-0 z-20 min-w-40 border-b border-slate-200 bg-slate-50 px-3 py-2">Flags</th>
                </tr>
              </thead>
              <tbody>
                {visible.map((job) => (
                  <JobRow key={job.id} job={job} today={today} open={job.id === selectedId} statusEdit={statusEdit} onOpen={() => openJob(job.id)} />
                ))}
              </tbody>
            </table>
            <ul className="grid gap-3 sm:hidden">
              {visible.map((job) => (
                <li key={job.id}>
                  <JobCard job={job} today={today} open={job.id === selectedId} statusEdit={statusEdit} onOpen={() => openJob(job.id)} />
                </li>
              ))}
            </ul>
          </div>
        )}
      </div>

      {selected ? (
        <div className="fixed inset-0 z-40">
          <button type="button" aria-label="Close details" className="absolute inset-0 bg-slate-900/40" onClick={closeJob} />
          <aside
            role="dialog"
            aria-modal="true"
            aria-labelledby={titleId}
            className="absolute inset-y-0 right-0 flex w-full max-w-lg flex-col bg-white shadow-2xl"
          >
            <JobPanel
              job={selected}
              today={today}
              titleId={titleId}
              closeRef={closeRef}
              statusEdit={statusEdit}
              onStatus={(label) => setStatuses((current) => ({ ...current, [selected.id]: label }))}
              onClose={closeJob}
              onSaved={(fields) => {
                if (!selected.id) return;
                setSavedPanels((current) => ({ ...current, [selected.id]: savedPanelFields(fields) }));
              }}
            />
          </aside>
        </div>
      ) : null}
    </div>
  );
}

function rowSurface(job: SampleJob, open: boolean): string {
  if (job.emergency) return open ? "bg-rose-100" : "bg-rose-50 group-hover:bg-rose-100";
  if (open) return "bg-slate-100";
  if (job.scan === "overdue") return "bg-rose-50 group-hover:bg-rose-100";
  return "bg-white group-hover:bg-slate-50";
}

function JobRow({ job, today, open, statusEdit, onOpen }: { job: SampleJob; today: string; open: boolean; statusEdit: boolean; onOpen: () => void }) {
  const surface = rowSurface(job, open);
  const cell = `border-b border-slate-200 px-3 py-3 align-top ${surface}`;
  return (
    <tr className="group cursor-pointer" onClick={onOpen}>
      <td
        style={{ width: addressWidth, minWidth: addressWidth, maxWidth: addressWidth }}
        className={`sticky left-0 z-10 ${cell}`}
      >
        <span aria-hidden="true" className={`absolute inset-y-0 left-0 w-1.5 ${tones[job.scan].bar}`} />
        <div className="pl-2">
          <a
            href={mapsUrl(job.address)}
            target="_blank"
            rel="noopener noreferrer"
            onClick={(event) => event.stopPropagation()}
            className={`text-sm font-semibold underline decoration-slate-300 underline-offset-2 hover:decoration-current ${job.emergency ? "text-rose-800" : "text-brand-navy"}`}
          >
            {job.emergency ? "Emergency · " : ""}{job.address}
          </a>
          <div className="mt-1.5">
            <CompanyBadge business={job.business} />
          </div>
        </div>
      </td>
      <td
        style={{ left: addressWidth, width: tenantWidth, minWidth: tenantWidth, maxWidth: tenantWidth }}
        className={`sticky z-10 shadow-[4px_0_8px_-6px_rgba(15,23,42,0.45)] ${cell}`}
      >
        <TenantBlock job={job} />
      </td>
      <td className={cell}>
        <button
          type="button"
          id={`details-row-${job.id}`}
          onClick={(event) => {
            event.stopPropagation();
            onOpen();
          }}
          className="max-w-52 rounded-lg text-left outline-none focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand-navy"
        >
          <span className="flex flex-wrap items-center gap-1.5">
            <StatusPill scan={job.scan} />
            {job.needsFollowUp ? <FollowBadge /> : null}
          </span>
          <span className="mt-1 block text-[11px] leading-4 text-slate-500">{stageLine(job.notionStatus)}</span>
          {statusEdit ? <span className="mt-1 block text-[11px] font-semibold text-brand-navy underline">Change status</span> : null}
        </button>
      </td>
      <td className={`${cell} text-sm`}>
        <Schedule job={job} today={today} />
      </td>
      <td className={cell}>
        <p className="text-sm font-medium text-slate-800">{job.pmName}</p>
      </td>
      <td className={`${cell} text-right text-sm font-semibold tabular-nums text-slate-900`}>
        {formatAud(job.amountIncGst)}
      </td>
      <td className={cell}>
        <Flags job={job} />
      </td>
    </tr>
  );
}

function JobCard({ job, today, open, statusEdit, onOpen }: { job: SampleJob; today: string; open: boolean; statusEdit: boolean; onOpen: () => void }) {
  const overdue = job.scan === "overdue";
  return (
    <article className={`relative overflow-hidden rounded-2xl border shadow-sm ${overdue ? "border-rose-200 bg-rose-50" : "border-slate-200 bg-white"} ${open ? "ring-2 ring-brand-navy" : ""}`}>
      <span aria-hidden="true" className={`absolute inset-y-0 left-0 w-1.5 ${tones[job.scan].bar}`} />
      <div className="space-y-3 p-3 pl-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="flex flex-wrap items-center gap-1.5">
            <CompanyBadge business={job.business} />
            {job.needsFollowUp ? <FollowBadge /> : null}
          </span>
          <StatusPill scan={job.scan} />
        </div>
        <a
          href={mapsUrl(job.address)}
          target="_blank"
          rel="noopener noreferrer"
          className="block text-base font-semibold text-brand-navy underline decoration-slate-300 underline-offset-2"
        >
          {job.address}
        </a>
        <TenantBlock job={job} />
        <dl className="grid grid-cols-2 gap-3 text-sm">
          <div>
            <dt className="text-xs font-medium text-slate-500">Scheduled</dt>
            <dd className="mt-0.5">
              <Schedule job={job} today={today} />
            </dd>
          </div>
          <div>
            <dt className="text-xs font-medium text-slate-500">Amount</dt>
            <dd className="mt-0.5 font-semibold tabular-nums">{formatAud(job.amountIncGst)}</dd>
          </div>
          <div className="col-span-2">
            <dt className="text-xs font-medium text-slate-500">PM / agency</dt>
            <dd className="mt-0.5 font-medium">{job.pmName}</dd>
          </div>
          <div className="col-span-2">
            <dt className="text-xs font-medium text-slate-500">Flags</dt>
            <dd className="mt-1">
              <Flags job={job} />
            </dd>
          </div>
        </dl>
        <p className="text-xs text-slate-500">{stageLine(job.notionStatus)}{statusEdit ? " · Change status" : ""}</p>
        <button
          type="button"
          id={`details-card-${job.id}`}
          onClick={onOpen}
          className="flex min-h-12 w-full items-center justify-center rounded-xl bg-brand-navy px-4 text-sm font-semibold text-white"
        >
          Details
        </button>
      </div>
    </article>
  );
}

function CompanyBadge({ business }: { business: SampleJob["business"] }) {
  const emoro = business === "emoro";
  return (
    <span
      className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[11px] font-semibold ${
        emoro ? "border-orange-200 bg-orange-50 text-brand-orange-ink" : "border-blue-200 bg-blue-50 text-brand-blue"
      }`}
    >
      <span aria-hidden="true">{emoro ? "🟠" : "🔵"}</span>
      {businessLabel(business)}
    </span>
  );
}

function StatusPill({ scan }: { scan: ScanStatus }) {
  return <span className={`inline-flex rounded-full px-2.5 py-1 text-xs font-semibold ${tones[scan].pill}`}>{scanLabels[scan]}</span>;
}

function FollowBadge() {
  return <span className="inline-flex rounded-full bg-fuchsia-600 px-2.5 py-1 text-xs font-semibold text-white">{followUpStatus}</span>;
}

function TenantBlock({ job }: { job: SampleJob }) {
  const name = hiddenName(job.tenantName) ? "" : job.tenantName;
  const phone = job.tenantPhone && !hiddenPhone(job.tenantPhone) ? normalizePhone(job.tenantPhone) : null;
  return (
    <div>
      <p className="text-sm font-semibold text-slate-900">{name || "No name"}</p>
      {phone ? (
        <a
          href={`tel:${phone}`}
          onClick={(event) => event.stopPropagation()}
          className="mt-0.5 inline-flex min-h-11 items-center text-sm font-medium text-slate-700 underline decoration-slate-300 underline-offset-2 sm:min-h-0"
        >
          {formatPhone(job.tenantPhone)}
        </a>
      ) : (
        <p className="mt-0.5 text-xs text-slate-400">No phone</p>
      )}
    </div>
  );
}

function Schedule({ job, today }: { job: SampleJob; today: string }) {
  if (!job.scheduledOn) return <span className="text-slate-400">Not set</span>;
  const todayJob = job.scheduledOn === today;
  return (
    <span className="tabular-nums">
      {todayJob ? <span className="mb-0.5 block text-xs font-semibold text-brand-navy">Today</span> : null}
      <span className={todayJob ? "text-slate-700" : "text-slate-800"}>{formatShortDate(job.scheduledOn)}</span>
    </span>
  );
}

function Flags({ job }: { job: SampleJob }) {
  const flags: { id: string; node: React.ReactNode }[] = [];
  if (job.scan === "overdue") {
    flags.push({
      id: "overdue",
      node: <span className="rounded-full bg-rose-200 px-2 py-0.5 text-[11px] font-semibold text-rose-950">Invoice overdue</span>,
    });
  }
  if (job.contactState === "contact_pending") {
    flags.push({
      id: "pending",
      node: <span className="rounded-full bg-amber-200 px-2 py-0.5 text-[11px] font-semibold text-amber-950">Contact pending</span>,
    });
  }
  if (job.contactState === "vacant_key_pickup") {
    flags.push({
      id: "keys",
      node: (
        <span className="inline-flex items-center gap-1 rounded-full bg-slate-800 px-2 py-0.5 text-[11px] font-semibold text-white">
          <Key aria-hidden="true" className="h-3.5 w-3.5" />
          Key pickup
        </span>
      ),
    });
  }
  if (job.rework) {
    flags.push({
      id: "rework",
      node: <span className="rounded-full bg-violet-100 px-2 py-0.5 text-[11px] font-semibold text-violet-950">Rework</span>,
    });
  }
  if (job.priority === "High") {
    flags.push({
      id: "high",
      node: <span className="rounded-full bg-slate-800 px-2 py-0.5 text-[11px] font-semibold text-white">High</span>,
    });
  }
  if (flags.length === 0) return <span className="text-sm text-slate-300">—</span>;
  return <div className="flex flex-wrap gap-1">{flags.map((flag) => <span key={flag.id}>{flag.node}</span>)}</div>;
}

function JobPanel({
  job,
  today,
  titleId,
  closeRef,
  statusEdit,
  onStatus,
  onClose,
  onSaved,
}: {
  job: SampleJob;
  today: string;
  titleId: string;
  closeRef: RefObject<HTMLButtonElement | null>;
  statusEdit: boolean;
  onStatus: (label: string) => void;
  onSaved: (fields: JobFields) => void;
  onClose: () => void;
}) {
  return (
    <>
      <div className={`shrink-0 border-b border-slate-200 ${job.scan === "overdue" ? "bg-rose-50" : "bg-white"}`}>
        <span aria-hidden="true" className={`block h-1.5 w-full ${tones[job.scan].bar}`} />
        <div className="flex items-start justify-between gap-3 px-4 py-3">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <CompanyBadge business={job.business} />
              <StatusPill scan={job.scan} />
            </div>
            <h2 id={titleId} className="mt-2 text-lg font-semibold text-brand-navy">
              {job.title}
            </h2>
            <a href={mapsUrl(job.address)} target="_blank" rel="noopener noreferrer" className="mt-1 block text-sm font-medium text-brand-navy underline">
              {job.address}
            </a>
          </div>
          <button
            ref={closeRef}
            type="button"
            onClick={onClose}
            className="inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-full border border-slate-200 text-slate-700"
          >
            <X aria-hidden="true" className="h-5 w-5" />
            <span className="sr-only">Close</span>
          </button>
        </div>
      </div>
      <div className="min-h-0 flex-1 space-y-6 overflow-y-auto px-4 py-4">
        {job.scan === "overdue" ? (
          <p className="rounded-xl bg-rose-100 px-3 py-2 text-sm font-semibold text-rose-950">This invoice is overdue.</p>
        ) : null}
        {job.contactState === "contact_pending" ? (
          <p className="rounded-xl bg-amber-100 px-3 py-2 text-sm font-semibold text-amber-950">Contact pending. There is no real tenant on this job yet.</p>
        ) : null}
        {job.contactState === "vacant_key_pickup" ? (
          <p className="flex items-center gap-2 rounded-xl bg-slate-100 px-3 py-2 text-sm font-semibold text-slate-900">
            <Key aria-hidden="true" className="h-4 w-4" />
            Vacant. Pick up the keys.
          </p>
        ) : null}
        <p className="text-sm leading-6 text-slate-700">{withoutScreenshotNote(job.description)}</p>
        <Section title="Job">
          {job.needsFollowUp ? <FollowBadge /> : null}
          <Field label="Status in the workflow" value={job.notionStatus} />
          {statusEdit ? (
            <StatusEditor
              key={job.id}
              jobId={job.id}
              business={job.business}
              status={job.notionStatus}
              phone={job.tenantPhone}
              onSaved={onStatus}
            />
          ) : null}
          <Field label="Shown as" value={scanLabels[job.scan]} />
          <Field label="Priority" value={job.priority || "—"} />
          <Field label="Rework" value={job.rework ? "Yes" : "No"} />
          <Field label="Contact" value={contactLabel(job.contactState)} />
        </Section>
        <Section title="People">
          <Field label="Tenant" value={hiddenName(job.tenantName) ? "—" : job.tenantName || "—"} />
          <Field label="Tenant phone" value={job.tenantPhone && !hiddenPhone(job.tenantPhone) ? formatPhone(job.tenantPhone) : "—"} />
          <Field label="Tenant email" value={job.tenantEmail.trim().toLowerCase() === "unknown@gmail.com" ? "—" : job.tenantEmail || "—"} />
          <Field label="PM / agency" value={job.pmName} />
          <Field label="PM email" value={job.pmEmail || "—"} />
          <Field label="Neighbour" value={job.neighbourName || "—"} />
          <Field label="Neighbour contacted" value={job.neighbourContacted || "—"} />
          <Field label="Neighbour contacted on" value={formatLongDate(job.neighbourContactedOn)} />
        </Section>
        <Section title="Schedule">
          <Field label="Scheduled" value={job.scheduledOn ? `${job.scheduledOn === today ? "Today, " : ""}${formatLongDate(job.scheduledOn)}` : "—"} />
          <Field label="Departed" value={formatLongDate(job.departedOn)} />
          <Field label="Completed" value={formatLongDate(job.completedOn)} />
        </Section>
        <Section title="Keys">
          <Field label="Key pickup" value={formatLongDate(job.keyPickupOn)} />
          <Field label="Keys returned" value={job.keyPickupOn || job.keysReturned ? (job.keysReturned ? "Yes" : "Not yet") : "—"} />
          <Field label="Keys returned on" value={formatLongDate(job.keysReturnedOn)} />
          <Field label="Key email" value={job.keyEmailStatus || "—"} />
        </Section>
        <Section title="Quote">
          {job.quote ? (
            <>
              <Field label="Quote" value={job.quote.number} />
              <Field label="Status" value={job.quote.status} />
              <Field label="Issued" value={formatLongDate(job.quote.issueDate)} />
              <Field label="Amount ex GST" value={formatAud(job.quote.amountExGst)} />
              <Field label="Amount inc GST" value={formatAud(gstInc(job.quote.amountExGst))} />
              <Field label="Note" value={job.quote.note} />
            </>
          ) : (
            <p className="col-span-2 text-sm text-slate-500">No quote on this job.</p>
          )}
        </Section>
        <Section title="Invoice">
          {job.invoice ? (
            <>
              <Field label="Invoice" value={job.invoice.number} />
              <Field label="Type" value={job.invoice.invoiceType} />
              <Field label="Status" value={job.invoice.status} />
              <Field label="Issued" value={formatLongDate(job.invoice.issueDate)} />
              <Field label="Overdue from" value={formatLongDate(job.invoice.dueDate)} />
              <Field label="Paid" value={formatLongDate(job.invoice.paidDate)} />
              <Field label="Amount ex GST" value={formatAud(job.invoice.amountExGst)} />
              <Field label="Amount inc GST" value={formatAud(gstInc(job.invoice.amountExGst))} />
            </>
          ) : (
            <p className="col-span-2 text-sm text-slate-500">No invoice on this job.</p>
          )}
        </Section>
        <Section title="Warranty">
          {job.warranty ? (
            <>
              <Field label="Warranty" value={job.warranty.number} />
              <Field label="Status" value={job.warranty.status} />
              <Field label="Aftercare" value={job.warranty.aftercareStage} />
              <Field label="Start" value={formatLongDate(job.warranty.startDate)} />
              <Field label="Reminder" value={formatLongDate(job.warranty.reminderDate)} />
              <Field label="Next aftercare" value={formatLongDate(job.warranty.dueDate)} />
              <Field label="End" value={formatLongDate(job.warranty.endDate)} />
              <p className="col-span-2 text-xs leading-5 text-slate-500">Reminder, next aftercare, and end are worked out from the start date.</p>
            </>
          ) : (
            <p className="col-span-2 text-sm text-slate-500">No warranty on this job.</p>
          )}
        </Section>
        <JobShadowEdit job={job} onSaved={onSaved} />
        <p className="rounded-xl bg-amber-50 px-3 py-2 text-xs leading-5 text-amber-950">
          Closing this panel does not change the job in Notion.
        </p>
      </div>
    </>
  );
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section>
      <h3 className="text-xs font-semibold uppercase tracking-wide text-slate-500">{title}</h3>
      <div className="mt-2 grid grid-cols-2 gap-x-3 gap-y-3">{children}</div>
    </section>
  );
}

function Field({ label, value }: { label: string; value: string }) {
  const wide = value.length > 42;
  return (
    <div className={wide ? "col-span-2" : ""}>
      <p className="text-xs font-medium text-slate-500">{label}</p>
      <p className="mt-0.5 text-sm text-slate-900">{value}</p>
    </div>
  );
}
