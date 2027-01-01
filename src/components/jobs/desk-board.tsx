"use client";

import { useEffect, useId, useRef, useState, type ReactNode, type RefObject } from "react";
import { Key, X } from "lucide-react";
import Link from "next/link";
import { jobWorkspaceHref } from "@/lib/jobs-app/job-workspace-route";
import { ActionHint } from "@/components/jobs/action-hint";
import { catchUpDoLabel, copyJobLabel, deskBookLabel, deskChangeTimeLabel, deskWorkLabel } from "@/lib/job-action-hints";
import { scheduleHref, schedulePanelOffer } from "@/lib/job-status/booking-plan";
import { mapsHref } from "@/lib/jobs-app/address";
import { formatWorkList } from "@/lib/jobs-app/tenant-text";
import {operationalWorkLabel} from "@/lib/platform/workflow/display";
import { deskStepItems, jobStepLinks, type DeskStepItem } from "@/lib/jobs-app/next-step";
import {
  deskAmountInc,
  deskPanelWork,
  readableJobHeading,
  deskContactPending,
  deskKeyPickup,
  deskMainBar,
  deskMainLabels,
  deskMainTone,
  deskMoney,
  deskOnDay,
  deskOverdue,
  deskPm,
  deskShortDate,
  type DeskRow,
} from "@/lib/jobs-app/desk-list";
import { formatPhone, phoneTelHref } from "@/lib/jobs-app/phones";
import { hiddenName } from "@/lib/platform/jobs/edit";
import { statusDetailShown, statusDisplayLabel } from "@/lib/jobs-app/status-display";
import { DeskPeopleContacts } from "@/components/jobs/desk-people-contacts";
import { DeskStepsPanel } from "@/components/jobs/desk-steps-panel";
import { StatusCatchUp } from "@/components/jobs/status-catch-up";

const addressWidth = 200;
const workWidth = 168;
const stepsWidth = 148;

function deskFacts(row: DeskRow) {
  return {
    status: row.status,
    operationalWorkflow:row.operationalWorkflow,
    scheduled: row.scheduled,
    departedAt: row.departSkippedAt ? "" : row.departedOn,
    departSkippedAt: row.departSkippedAt,
    completedAt: row.completedOn,
    photoSkippedAt: row.photoSkippedAt,
    introStatus: row.introStatus,
    introAt: row.introAt,
    introBouncedAt: row.introBouncedAt,
    introSkippedAt: row.introSkippedAt,
    smsSkippedAt: row.smsSkippedAt,
    bookSkippedAt: row.bookSkippedAt,
    completionEmailed: row.completionEmailed,
    visitDepartedAt: row.departSkippedAt ? "" : row.departedOn,
    vacant: row.vacant,
    statusStepMode: row.statusStepMode,
  };
}

function deskRowSteps(row: DeskRow): DeskStepItem[] {
  return deskStepItems(deskFacts(row), jobStepLinks({ jobId: row.jobId, business: row.business, native: row.native === true, notionPageId: row.notionPageId }));
}

export function DeskBoard({
  rows,
  openId,
  today,
  customerTitles = {},
  onOpen,
  onClose,
  onStatus,
  onNote,
  onRefresh,
  onJobPatch,
  panel,
}: {
  rows: readonly DeskRow[];
  openId: string;
  today: string;
  customerTitles?: Readonly<Record<string, string>>;
  onOpen: (jobId: string) => void;
  onClose: () => void;
  onStatus?: (jobId: string, status: string) => void;
  onNote?: (note: string) => void;
  onRefresh?: () => void;
  onJobPatch?: (jobId: string, patch: Partial<DeskRow>) => void;
  panel: (row: DeskRow) => ReactNode;
}) {
  const open = rows.find((row) => row.jobId === openId) ?? null;
  const closeRef = useRef<HTMLButtonElement>(null);
  const titleId = useId();

  useEffect(() => {
    if (!open) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !document.querySelector("dialog[data-invoice-workspace][open]")) onClose();
    };
    window.addEventListener("keydown", onKey);
    closeRef.current?.focus();
    return () => window.removeEventListener("keydown", onKey);
  }, [open, onClose]);

  return (
    <>
      <div className="min-h-0 flex-1 overflow-auto px-3 pb-3">
        <div className="h-full overflow-auto rounded-2xl border border-slate-200 bg-white shadow-sm">
          <table className="w-full border-separate border-spacing-0 text-left">
            <caption className="sr-only">Jobs. Address stays visible. Open a row for quotes, invoices, and the rest of the job.</caption>
            <thead>
              <tr className="text-left text-xs font-semibold uppercase tracking-wide text-slate-500">
                <th style={{ width: addressWidth, minWidth: addressWidth, maxWidth: addressWidth }} className="sticky left-0 top-0 z-30 border-b border-slate-200 bg-slate-50 px-3 py-2 shadow-[4px_0_8px_-6px_rgba(15,23,42,0.45)]">Address</th>
                <th style={{ width: workWidth, minWidth: workWidth, maxWidth: workWidth }} className="sticky top-0 z-20 border-b border-slate-200 bg-slate-50 px-3 py-2 normal-case tracking-normal">{deskWorkLabel}</th>
                <th className="sticky top-0 z-20 min-w-32 border-b border-slate-200 bg-slate-50 px-3 py-2">Status</th>
                <th className="sticky top-0 z-20 min-w-24 border-b border-slate-200 bg-slate-50 px-3 py-2">Scheduled</th>
                <th style={{ width: stepsWidth, minWidth: stepsWidth }} className="sticky top-0 z-20 border-b border-slate-200 bg-slate-50 px-3 py-2">Steps</th>
                <th className="sticky top-0 z-20 min-w-20 border-b border-slate-200 bg-slate-50 px-3 py-2 text-right">Amount<span className="mt-0.5 block font-medium normal-case tracking-normal text-slate-400">inc GST</span></th>
                <th className="sticky top-0 z-20 min-w-28 border-b border-slate-200 bg-slate-50 px-3 py-2">Flags</th>
                <th className="sticky right-0 top-0 z-30 min-w-20 border-b border-slate-200 bg-slate-50 px-3 py-2 shadow-[-4px_0_8px_-6px_rgba(15,23,42,0.45)]">More</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((row) => (
                <DeskTableRow key={row.jobId} row={row} today={today} open={row.jobId === openId} onOpen={() => onOpen(row.jobId)} />
              ))}
            </tbody>
          </table>
        </div>
      </div>
      {open ? (
        <div className="fixed inset-0 z-40">
          <button type="button" aria-label="Close details" className="absolute inset-0 bg-slate-900/40" onClick={onClose} />
          <aside role="dialog" aria-modal="true" aria-labelledby={titleId} className="absolute inset-y-0 right-0 flex w-full max-w-3xl min-[1100px]:max-w-6xl flex-col bg-white shadow-2xl">
            <DeskPanelHead row={open} today={today} titleId={titleId} closeRef={closeRef} onClose={onClose} showMaps={false} />
            <div className="desk-panel min-h-0 flex-1 overflow-y-auto px-4 py-4">
              <Link href={jobWorkspaceHref(open.jobId,open.business,"list")} className="mb-4 inline-flex min-h-11 items-center rounded-xl bg-black px-4 text-sm font-semibold text-white">Open job workspace</Link>
              <DeskSummary key={open.jobId} row={open} today={today} customerTitles={customerTitles} showDocuments={false} showKeys={false} editStatus interactiveSteps onStatusSaved={(status) => onStatus?.(open.jobId, status)} onNote={onNote} onRefresh={onRefresh} onJobPatch={onJobPatch} />
              {panel(open)}
            </div>
          </aside>
        </div>
      ) : null}
    </>
  );
}

function DeskTableRow({ row, today, open, onOpen }: { row: DeskRow; today: string; open: boolean; onOpen: () => void }) {
  const overdue = deskOverdue(row, today);
  const surface = open ? "bg-slate-100" : overdue ? "bg-rose-50" : "bg-white";
  const cell = `border-b border-slate-200 px-3 py-3 align-top ${surface}`;
  return (
    <tr className="cursor-pointer" onClick={onOpen}>
      <td style={{ width: addressWidth, minWidth: addressWidth, maxWidth: addressWidth }} className={`sticky left-0 z-10 ${cell}`}>
        <span aria-hidden="true" className={`absolute inset-y-0 left-0 w-1.5 ${row.main ? deskMainBar[row.main] : "bg-slate-300"}`} />
        <div className="pl-2">
          {row.test ? <span className="mb-1 inline-flex rounded border border-black px-1 text-xs font-semibold">TEST</span> : null}
          <Link href={jobWorkspaceHref(row.jobId,row.business,"list")} onClick={(event) => event.stopPropagation()} className="block break-words text-left text-sm font-semibold text-brand-navy underline decoration-slate-300 underline-offset-2">
            {row.address || row.title}
          </Link>
          <div className="mt-1.5"><CompanyBadge business={row.business} /></div>
        </div>
      </td>
      <td style={{ width: workWidth, minWidth: workWidth, maxWidth: workWidth }} className={cell}>
        <WorkBlock description={row.description ?? ""} />
      </td>
      <td className={cell}>
        <StatusBlock status={row.status} main={row.main} operationalWorkflow={row.operationalWorkflow} />
      </td>
      <td className={`${cell} text-sm`}>
        <Schedule scheduled={row.scheduled ?? ""} today={today} />
      </td>
      <td style={{ width: stepsWidth, minWidth: stepsWidth }} className={cell}>
        <StepsBlock steps={deskRowSteps(row)} />
      </td>
      <td className={`${cell} text-right text-sm font-semibold tabular-nums text-slate-900`}>{deskMoney(deskAmountInc(row)) || row.quote?.amountNote || "—"}</td>
      <td className={cell}><Flags row={row} today={today} /></td>
      <td className={`sticky right-0 z-10 ${cell}`}>
        <button type="button" className="font-semibold underline" onClick={(event) => { event.stopPropagation(); onOpen(); }}>Details</button>
      </td>
    </tr>
  );
}

function DeskPanelHead({
  row,
  today,
  titleId,
  closeRef,
  onClose,
  showMaps,
}: {
  row: DeskRow;
  today: string;
  titleId: string;
  closeRef: RefObject<HTMLButtonElement | null>;
  onClose: () => void;
  showMaps?: boolean;
}) {
  const overdue = deskOverdue(row, today);
  return (
    <div className={`shrink-0 border-b border-slate-200 ${overdue ? "bg-rose-50" : "bg-white"}`}>
      <span aria-hidden="true" className={`block h-1.5 w-full ${row.main ? deskMainBar[row.main] : "bg-slate-300"}`} />
      <div className="flex items-start justify-between gap-3 px-4 py-3">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <CompanyBadge business={row.business} />
            {row.test ? <span className="rounded border border-black px-1 text-xs font-semibold">TEST</span> : null}
            <StatusBlock status={row.status} main={row.main} operationalWorkflow={row.operationalWorkflow} />
          </div>
          <h2 id={titleId} className="mt-2 text-lg font-semibold text-brand-navy">{readableJobHeading(row.address, row.description ?? "", row.title)}</h2>
          {showMaps === false ? null : (
            <>
              <p className="mt-1 text-sm font-medium text-brand-navy">{row.address || row.title.replace(/_/g, " ")}</p>
              <a href={mapsHref(row.address || row.title)} target="_blank" rel="noopener noreferrer" className="mt-1 inline-flex text-sm font-semibold underline">Open in Maps</a>
            </>
          )}
        </div>
        <button ref={closeRef} type="button" onClick={onClose} className="desk-icon inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-full border border-slate-200 text-slate-700">
          <X aria-hidden="true" className="h-5 w-5" />
          <span className="sr-only">Close</span>
        </button>
      </div>
        {showMaps === false ? null : <div className="px-4 pb-3"><ActionHint id="deskPanel" /></div>}
    </div>
  );
}

function deskQuoteState(row: DeskRow): string {
  const status = (row.quote?.docStatus ?? "").trim().toLowerCase();
  if (!row.quote) return "";
  if (status.includes("accepted")) return "accepted";
  if (status.includes("sent")) return "sent";
  return "draft";
}

function DeskSummary({ row, today, showInvoiceStatus = false, showDocuments = true, showKeys = true, customerTitles = {}, editStatus = false, interactiveSteps = false, onStatusSaved, onNote, onRefresh, onJobPatch }: { row: DeskRow; today: string; showInvoiceStatus?: boolean; showDocuments?: boolean; showKeys?: boolean; customerTitles?: Readonly<Record<string, string>>; editStatus?: boolean; interactiveSteps?: boolean; onStatusSaved?: (status: string) => void; onNote?: (note: string) => void; onRefresh?: () => void; onJobPatch?: (jobId: string, patch: Partial<DeskRow>) => void }) {
  const mapped = row.main ? deskMainLabels[row.main] : "";
  const detail = statusDetailShown(mapped, row.status);
  const status = [mapped, detail].filter(Boolean).join(" · ") || statusDisplayLabel(row.status);
  const work = deskPanelWork(row.address, row.description ?? "", row.title);
  const steps = deskRowSteps(row);
  return (
    <>
      {deskOverdue(row, today) ? <p className="rounded-xl bg-rose-100 px-3 py-2 text-sm font-semibold text-rose-950">Invoice overdue</p> : null}
      {deskContactPending(row) ? <p className="rounded-xl bg-amber-100 px-3 py-2 text-sm font-semibold text-amber-950">Contact pending</p> : null}
      {deskKeyPickup(row) ? (
        <p className="flex items-center gap-2 rounded-xl bg-slate-100 px-3 py-2 text-sm font-semibold text-slate-900">
          <Key aria-hidden="true" className="h-4 w-4" />
          Key pickup
        </p>
      ) : null}
      {work ? <p className="whitespace-pre-line text-sm leading-6 text-slate-700">{work}</p> : null}
      {interactiveSteps ? (
        <DeskStepsPanel
          key={row.jobId}
          row={row}
          onNote={onNote}
          onRefresh={onRefresh}
          onStatus={(jobId, status) => onStatusSaved?.(status)}
          onJobPatch={onJobPatch}
        />
      ) : steps.length > 0 ? (
        <section className="desk-section">
          <h3 className="desk-heading">Steps</h3>
          <ul className="mt-2 flex flex-col gap-1">
            {steps.map((step) => (
              <li key={step.id} className="flex flex-wrap items-baseline gap-x-2 text-sm text-slate-900">
                <span>{step.text}</span>
                {(step.skipped || step.redo) && step.href ? <a href={step.href} target="_blank" rel="noopener noreferrer" className="text-sm font-semibold text-slate-900 underline">{catchUpDoLabel}</a> : null}
              </li>
            ))}
          </ul>
        </section>
      ) : null}
      <Section title="Job">
        <Field label="Status" value={status || "—"} />
        {editStatus ? (
          <div className="col-span-2 border-t border-slate-100 pt-3">
            <StatusCatchUp
              tone="desk"
              business={row.business}
              jobId={row.jobId}
              from={row.status}
              quoteState={deskQuoteState(row)}
              onSaved={(next) => onStatusSaved?.(next)}
            />
          </div>
        ) : null}
      </Section>
      <Section title="People" collapsible={editStatus}>
        <DeskPeopleContacts
          business={row.business}
          jobId={row.jobId}
          address={row.address || row.title}
          pmEmail={row.pmEmail}
          bounced={Boolean(row.introBouncedAt)}
          fallback={{
            name: row.tenantName ?? "",
            phone: row.tenantPhone ?? "",
            email: row.tenantEmail ?? "",
            phoneMuted: row.tenantPhoneMuted,
            emailMuted: row.tenantEmailMuted,
          }}
          pm={deskPm(row, customerTitles)}
        />
      </Section>
      <section className="desk-section">
        <h3 className="desk-heading">Schedule</h3>
        <div className="mt-2 grid grid-cols-2 gap-x-3 gap-y-3">
          <Field label="Scheduled" value={deskOnDay(row.scheduled, today) ? `Today, ${deskShortDate(row.scheduled ?? "")}` : (deskShortDate(row.scheduled ?? "") || "—")} />
          <Field label="Departed" value={deskShortDate(row.departedOn ?? "") || "—"} />
          <Field label="Completed" value={deskShortDate(row.completedOn ?? "") || "—"} />
          <ScheduleLink status={row.status} scheduled={row.scheduled ?? ""} jobId={row.jobId} business={row.business} />
        </div>
      </section>
      {showKeys ? (
        <Section title="Keys">
          <Field label="Key pickup" value={deskKeyPickup(row) ? (deskShortDate(row.keyPickupOn ?? "") || "Yes") : "—"} />
          <Field label="Keys returned" value={row.keysReturned ? "Yes" : "—"} />
          <Field label="Key email" value={row.keyEmailStatus || "—"} />
        </Section>
      ) : null}
      {showDocuments ? (
        <>
          <Section title="Quote">
            {row.quote ? (
              <>
                <Field label="Quote" value={row.quote.number || "Quote"} />
                <Field label="Amount inc GST" value={deskMoney(row.quote.amountInc ?? "") || row.quote.amountNote || "Amount missing"} />
              </>
            ) : <p className="col-span-2 text-sm text-slate-500">No quote on this job.</p>}
          </Section>
          <Section title="Invoices">
            {row.invoices.length > 0 ? row.invoices.map((invoice) => (
              <Field key={invoice.pageId} label={invoice.number || "Invoice"} value={[deskMoney(invoice.amountInc ?? ""), showInvoiceStatus ? (invoice.docStatus ?? "").trim() : "", invoice.dueOn ? `due ${deskShortDate(invoice.dueOn)}` : "", invoice.paidOn ? `paid ${deskShortDate(invoice.paidOn)}` : ""].filter(Boolean).join(" · ") || "—"} />
            )) : <p className="col-span-2 text-sm text-slate-500">No invoice on this job.</p>}
          </Section>
        </>
      ) : null}
    </>
  );
}

function Section({ title, children, collapsible = false }: { title: string; children: ReactNode; collapsible?: boolean }) {
  const [open, setOpen] = useState(true);
  const bodyId = useId();
  return (
    <section className="desk-section">
      {collapsible ? (
        <h3>
          <button
            type="button"
            aria-expanded={open}
            aria-controls={bodyId}
            aria-label={open ? `Collapse ${title}` : `Expand ${title}`}
            onClick={() => setOpen((current) => !current)}
            className="desk-heading inline-flex items-center gap-1"
          >
            {title}
            <span aria-hidden="true">{open ? "▾" : "▸"}</span>
          </button>
        </h3>
      ) : (
        <h3 className="desk-heading">{title}</h3>
      )}
      <div id={collapsible ? bodyId : undefined} hidden={collapsible && !open} className="mt-2 grid grid-cols-2 gap-x-3 gap-y-3">{children}</div>
    </section>
  );
}

function Field({ label, value }: { label: string; value: string }) {
  return (
    <div className={value.length > 42 ? "col-span-2" : ""}>
      <p className="desk-label">{label}</p>
      <p className={`desk-value ${/amount/i.test(label) || value.startsWith("$") ? "tabular-nums" : ""}`}>{value}</p>
    </div>
  );
}

function CompanyBadge({ business }: { business: DeskRow["business"] }) {
  const emoro = business === "emoro";
  return (
    <span className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[11px] font-semibold ${emoro ? "border-orange-200 bg-orange-50 text-brand-orange-ink" : "border-blue-200 bg-blue-50 text-brand-blue"}`}>
      <span aria-hidden="true">{emoro ? "🟠" : "🔵"}</span>
      {emoro ? "Emoro" : "Emporo"}
    </span>
  );
}

function StatusBlock({ status, main, operationalWorkflow }: { status: string; main: DeskRow["main"]; operationalWorkflow?:DeskRow["operationalWorkflow"] }) {
  if(operationalWorkflow)return <span className="block text-sm font-medium">{operationalWorkLabel(operationalWorkflow)}</span>;
  const pill = main ? deskMainLabels[main] : "";
  const detail = statusDetailShown(pill, status);
  if (!main) return <span className="text-sm">{statusDisplayLabel(status)}</span>;
  return (
    <span className="block max-w-52 text-left">
      <span className={`inline-flex rounded-full px-2.5 py-1 text-xs font-semibold ${deskMainTone[main]}`}>{pill}</span>
      {detail ? <span className="mt-1 block text-[11px] leading-4 text-slate-500">{detail}</span> : null}
    </span>
  );
}

function WorkBlock({ description }: { description: string }) {
  const work = formatWorkList(description);
  if (!work) return <span className="text-sm text-slate-400">—</span>;
  return <p className="line-clamp-3 whitespace-pre-line break-words text-sm leading-5 text-slate-800">{work}</p>;
}

function StepsBlock({ steps }: { steps: readonly DeskStepItem[] }) {
  if (steps.length === 0) return <span className="text-sm text-slate-400">—</span>;
  return (
    <ul className="flex flex-col gap-0.5">
      {steps.map((step) => (
        <li key={step.id} className="flex flex-wrap items-baseline gap-x-1 text-xs leading-4 text-slate-800">
          <span>{step.text}</span>
          {(step.skipped || step.redo) && step.href ? (
            <a href={step.href} target="_blank" rel="noopener noreferrer" onClick={(event) => event.stopPropagation()} className="font-semibold underline">{catchUpDoLabel}</a>
          ) : null}
        </li>
      ))}
    </ul>
  );
}

function ScheduleLink({ status, scheduled, jobId, business }: { status: string; scheduled: string; jobId: string; business: DeskRow["business"] }) {
  const offer = schedulePanelOffer(status, scheduled);
  if (!offer) return null;
  const label = offer === "change" ? deskChangeTimeLabel : deskBookLabel;
  return (
    <div>
      <p className="text-xs font-medium text-slate-500">Booking</p>
      <a href={scheduleHref(jobId, business)} target="_blank" rel="noopener noreferrer" className="mt-0.5 inline-flex text-sm font-semibold text-slate-900">{label}</a>
    </div>
  );
}

function Schedule({ scheduled, today }: { scheduled: string; today: string }) {
  const label = deskShortDate(scheduled);
  if (!label) return <span className="text-slate-400">Not set</span>;
  const todayJob = deskOnDay(scheduled, today);
  return (
    <span className="tabular-nums">
      {todayJob ? <span className="mb-0.5 block text-xs font-semibold text-brand-navy">Today</span> : null}
      <span className="text-slate-800">{label}</span>
    </span>
  );
}

export function PhoneBoard({ rows, today, customerTitles = {} }: { rows: readonly DeskRow[]; today: string; customerTitles?: Readonly<Record<string, string>> }) {
  const [openId, setOpenId] = useState("");
  const open = rows.find((row) => row.jobId === openId) ?? null;
  const closeRef = useRef<HTMLButtonElement>(null);
  const titleId = useId();

  useEffect(() => {
    if (!open) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") setOpenId("");
    };
    window.addEventListener("keydown", onKey);
    closeRef.current?.focus();
    return () => window.removeEventListener("keydown", onKey);
  }, [open]);

  if (rows.length === 0) return null;
  return (
    <>
      <ul className="flex flex-col gap-3 px-4 pb-8">
        {rows.map((row) => (
          <li key={row.jobId}>
            <PhoneCard row={row} today={today} onOpen={() => setOpenId(row.jobId)} />
          </li>
        ))}
      </ul>
      {open ? (
        <div className="fixed inset-0 z-40 flex flex-col bg-white">
          <div role="dialog" aria-modal="true" aria-labelledby={titleId} className="flex min-h-0 flex-1 flex-col">
            <DeskPanelHead row={open} today={today} titleId={titleId} closeRef={closeRef} onClose={() => setOpenId("")} />
            <div className="min-h-0 flex-1 space-y-6 overflow-y-auto px-4 py-4">
              <DeskSummary row={open} today={today} showInvoiceStatus customerTitles={customerTitles} />
              <section className="flex flex-col gap-3">
                <h3 className="text-xs font-semibold uppercase tracking-wide text-slate-500">Actions</h3>
                <div className="flex flex-col">
                  <Link href={`/jobs/job/${encodeURIComponent(open.jobId)}?business=${open.business}&from=list`} className="inline-flex min-h-11 w-fit items-center rounded-xl bg-black px-4 text-sm font-semibold text-white">Open job</Link>
                  <ActionHint id="phoneOpenJob" />
                </div>
                <div className="flex flex-col">
                  <a href={`/jobs/new?from=${encodeURIComponent(open.jobId)}&business=${open.business}`} target="_blank" rel="noopener noreferrer" className="inline-flex min-h-11 w-fit items-center text-sm font-semibold text-slate-900 underline">{copyJobLabel}</a>
                  <ActionHint id="deskCopyJob" />
                </div>
                <ActionHint id="phoneDeskWork" />
              </section>
            </div>
          </div>
        </div>
      ) : null}
    </>
  );
}

function PhoneCard({ row, today, onOpen }: { row: DeskRow; today: string; onOpen: () => void }) {
  const overdue = deskOverdue(row, today);
  const dial = row.tenantPhone ? phoneTelHref(row.tenantPhone, row.tenantPhoneMuted) : null;
  const tenant = hiddenName(row.tenantName ?? "") ? "" : (row.tenantName ?? "");
  const place = row.address || row.title;
  return (
    <article className={`relative overflow-hidden rounded-2xl border border-slate-200 shadow-sm ${overdue ? "bg-rose-50" : "bg-white"}`}>
      <span aria-hidden="true" className={`absolute inset-y-0 left-0 w-1.5 ${row.main ? deskMainBar[row.main] : "bg-slate-300"}`} />
      <button type="button" aria-label={`Quick details for ${place}`} onClick={onOpen} className="absolute inset-0" />
      <div className="pointer-events-none relative z-10 py-3 pl-4 pr-3">
        <div className="flex flex-wrap items-center gap-2">
          <StatusBlock status={row.status} main={row.main} operationalWorkflow={row.operationalWorkflow} />
          <CompanyBadge business={row.business} />
          {row.test ? <span className="rounded border border-black px-1 text-xs font-semibold">TEST</span> : null}
        </div>
        <Link href={jobWorkspaceHref(row.jobId,row.business,"list")} className="pointer-events-auto mt-2 block break-words text-sm font-semibold text-brand-navy underline decoration-slate-300 underline-offset-2">{place}</Link>
        <a href={mapsHref(place)} target="_blank" rel="noopener noreferrer" className="pointer-events-auto inline-flex min-h-11 items-center text-xs font-semibold underline">Map</a>
        <p className="mt-1 text-sm text-slate-800">
          <span className="font-semibold">{tenant || "—"}</span>
          {dial ? <> · <a href={dial} className="pointer-events-auto inline-flex min-h-11 items-center font-medium underline">{formatPhone(row.tenantPhone ?? "")}</a></> : row.tenantPhone ? <span> · {formatPhone(row.tenantPhone)}</span> : null}
        </p>
        <div className="mt-1"><Schedule scheduled={row.scheduled ?? ""} today={today} /></div>
        <div className="mt-2"><Flags row={row} today={today} /></div>
      </div>
    </article>
  );
}

function Flags({ row, today }: { row: DeskRow; today: string }) {
  const flags: { id: string; className: string; text: string }[] = [];
  if (deskOverdue(row, today)) flags.push({ id: "overdue", className: "bg-rose-200 text-rose-950", text: "Invoice overdue" });
  if (deskContactPending(row)) flags.push({ id: "pending", className: "bg-amber-200 text-amber-950", text: "Contact pending" });
  if (deskKeyPickup(row)) flags.push({ id: "keys", className: "bg-slate-800 text-white", text: "Key pickup" });
  if (flags.length === 0) return null;
  return (
    <div className="flex flex-wrap gap-1">
      {flags.map((flag) => (
        <span key={flag.id} className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-semibold ${flag.className}`}>
          {flag.id === "keys" ? <Key aria-hidden="true" className="h-3.5 w-3.5" /> : null}
          {flag.text}
        </span>
      ))}
    </div>
  );
}
