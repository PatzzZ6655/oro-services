"use client";

import { useEffect, useMemo, useState } from "react";
import { JobsClientError, getJobs, postJobs } from "@/components/jobs/api";
import { DictateButton } from "@/components/jobs/dictate-button";
import { DeskNav } from "@/components/jobs/desk-nav";
import { Alert, JobsButton, fieldClass } from "@/components/jobs/ui";
import { appendDictation } from "@/lib/jobs-app/dictation";
import { businessLabel, type Business } from "@/lib/jobs-app/types";
import { emptyPlumbingReportDraft, parsePlumbingReportDraft } from "@/lib/platform/reports/plumbing/draft";
import { plumbingReportEntity } from "@/lib/platform/reports/plumbing/entities";
import { formatFindingBlock } from "@/lib/platform/reports/plumbing/format";
import {
  defaultSelectedModules,
  plumbingReportModules,
} from "@/lib/platform/reports/plumbing/modules";
import { buildDualPdfReadyPayload } from "@/lib/platform/reports/plumbing/payload";
import { HANDYMAN_NO_FORMAL_REPORT_NOTICE, resolveReportMode } from "@/lib/platform/reports/plumbing/policy";
import type {
  DualPdfReadyPayload,
  PlumbingReportDraft,
  PlumbingReportModuleDef,
  PlumbingReportModuleId,
  PlumbingReportPhotoSlot,
  PlumbingReportTrade,
} from "@/lib/platform/reports/plumbing/types";
import { SPECIALIST_LEAK_RANGE_LABEL } from "@/lib/platform/reports/plumbing/types";

type DualPdfAttachmentView = {
  role: string;
  filename: string;
  byteSize: number;
  sha256: string;
};

type DualPdfBundleView = {
  ok: boolean;
  attachmentCount: number;
  attachments: DualPdfAttachmentView[];
  plumbingReportOmittedReason: string;
  totalByteSize: number;
  scheduledSendAt: string;
  undoWindowMs: number;
  message: string;
};

function downloadPdf(filename: string, bytes: ArrayBuffer) {
  const blob = new Blob([bytes], { type: "application/pdf" });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  document.body.append(link);
  link.click();
  link.remove();
  URL.revokeObjectURL(url);
}

function formatBytes(size: number): string {
  if (size < 1024) return `${size} B`;
  return `${(size / 1024).toFixed(1)} KB`;
}

const field = `${fieldClass} min-[1100px]:min-h-11 min-[1100px]:rounded-xl min-[1100px]:text-base`;
const labelClass = "flex flex-col gap-2 text-base min-[1100px]:text-sm min-[1100px]:font-medium";

function emptyPhoto(index: number): PlumbingReportPhotoSlot {
  return { id: `photo-${index}`, caption: "", evidenceNote: "", moduleId: "" };
}

export function PlumbingReportBuilder() {
  const [draft, setDraft] = useState<PlumbingReportDraft>(() => emptyPlumbingReportDraft());
  const [modules, setModules] = useState<readonly PlumbingReportModuleDef[]>(() => plumbingReportModules);
  const [payload, setPayload] = useState<DualPdfReadyPayload>(() => buildDualPdfReadyPayload(emptyPlumbingReportDraft()));
  const [photos, setPhotos] = useState<PlumbingReportPhotoSlot[]>(() => [emptyPhoto(1), emptyPhoto(2), emptyPhoto(3)]);
  const [instruction, setInstruction] = useState("");
  const [tab, setTab] = useState<"edit" | "preview">("edit");
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const [note, setNote] = useState("");
  const [bundle, setBundle] = useState<DualPdfBundleView | null>(null);
  const entity = plumbingReportEntity(draft.billingEntity);
  const accent = draft.billingEntity === "emoro" ? "border-brand-orange" : "border-brand-blue";
  const accentText = draft.billingEntity === "emoro" ? "text-brand-orange" : "text-brand-blue";
  const reportMode = resolveReportMode(draft.trade, draft.explicitFormalOverride);
  const formal = reportMode === "formal";
  const localPayload = useMemo(
    () => buildDualPdfReadyPayload(parsePlumbingReportDraft({ ...draft, photos })),
    [draft, photos],
  );

  function patch(partial: Partial<PlumbingReportDraft>) {
    setDraft((current) => parsePlumbingReportDraft({ ...current, ...partial, photos }));
    setNote("");
    setBundle(null);
  }

  useEffect(() => {
    void getJobs<{ modules: PlumbingReportModuleDef[] }>("/jobs/api/reports/plumbing")
      .then((data) => {
        if (data.modules?.length) setModules(data.modules);
      })
      .catch(() => undefined);
  }, []);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      void postJobs<{ payload: DualPdfReadyPayload }>("/jobs/api/reports/plumbing", {
        draft: { ...draft, photos },
      })
        .then((data) => setPayload(data.payload))
        .catch(() => undefined);
    }, 180);
    return () => window.clearTimeout(timer);
  }, [draft, photos]);

  function toggleModule(moduleId: PlumbingReportModuleId) {
    const selected = draft.selectedModules.includes(moduleId)
      ? draft.selectedModules.filter((id) => id !== moduleId)
      : [...draft.selectedModules, moduleId];
    patch({ selectedModules: selected });
  }

  function patchSection(moduleId: PlumbingReportModuleId, key: string, value: string) {
    patch({
      sections: {
        ...draft.sections,
        [moduleId]: {
          ...(draft.sections[moduleId] ?? {}),
          [key]: value,
        },
      },
    });
  }

  function patchPhoto(index: number, partial: Partial<PlumbingReportPhotoSlot>) {
    setPhotos((current) => current.map((photo, photoIndex) => (photoIndex === index ? { ...photo, ...partial } : photo)));
    setBundle(null);
  }

  async function polish() {
    const text = instruction.trim();
    if (!text) return;
    setBusy("polish");
    setError("");
    try {
      const data = await postJobs<{
        findingsSummary: string;
        workCompleted: string;
        recommendations: string;
        payload: DualPdfReadyPayload;
      }>("/jobs/api/reports/plumbing/polish", {
        instruction: text,
        findingsSummary: draft.findingsSummary,
        workCompleted: draft.workCompleted,
        recommendations: draft.recommendations,
        draft: { ...draft, photos },
      });
      setDraft((current) => parsePlumbingReportDraft({
        ...current,
        photos,
        findingsSummary: data.findingsSummary,
        workCompleted: data.workCompleted,
        recommendations: data.recommendations,
      }));
      setPayload(data.payload);
      setInstruction("");
      setNote("Narrative polished. Locked report fields were left unchanged.");
    } catch (reason) {
      setError(reason instanceof JobsClientError ? reason.message : "The narrative could not be polished.");
    } finally {
      setBusy("");
    }
  }

  async function downloadReportPdf() {
    setBusy("pdf");
    setError("");
    try {
      const response = await fetch("/jobs/api/reports/plumbing/pdf", {
        method: "POST",
        headers: { accept: "application/pdf", "content-type": "application/json" },
        body: JSON.stringify({ draft: { ...draft, photos } }),
        cache: "no-store",
      });
      if (response.status === 401) throw new JobsClientError(401, "unauthorized", "Sign in again.");
      if (!response.ok) {
        const data = await response.json().catch(() => null) as { message?: string } | null;
        throw new JobsClientError(response.status, "pdf", data?.message ?? "The report PDF could not be generated.");
      }
      const filename = /filename="([^"]+)"/.exec(response.headers.get("content-disposition") ?? "")?.[1]
        ?? `${draft.reportNumber}_Plumbing_Report.pdf`;
      downloadPdf(filename, await response.arrayBuffer());
      setNote("Plumbing Report PDF downloaded. Tax Invoice layouts were not changed.");
    } catch (reason) {
      setError(reason instanceof JobsClientError ? reason.message : "The report PDF could not be generated.");
    } finally {
      setBusy("");
    }
  }

  async function previewBundle() {
    setBusy("bundle");
    setError("");
    try {
      const data = await postJobs<DualPdfBundleView>("/jobs/api/reports/plumbing/bundle", {
        draft: { ...draft, photos },
      });
      setBundle(data);
      setNote(data.message);
    } catch (reason) {
      setError(reason instanceof JobsClientError ? reason.message : "The Dual-PDF bundle preview could not be staged.");
    } finally {
      setBusy("");
    }
  }

  const preview = payload.report ? payload : localPayload;

  const editor = (
    <div className="flex flex-col gap-5">
      <section className={`rounded-2xl border-2 ${accent} bg-white p-4`}>
        <p className={`text-sm font-semibold ${accentText}`}>{entity.tradingName}</p>
        <h2 className="mt-1 text-lg font-semibold">Trade and billing entity</h2>
        <p className="mt-1 text-sm text-neutral-600">The billing entity is independent of trade. Agency names stay company-only.</p>
        <div className="mt-3 grid gap-3 min-[1100px]:grid-cols-2">
          <label className={labelClass}>
            Billing entity
            <select
              className={field}
              value={draft.billingEntity}
              onChange={(event) => patch({ billingEntity: event.target.value as Business })}
            >
              <option value="emporo">Emporo Plumbing</option>
              <option value="emoro">Emoro Building</option>
            </select>
          </label>
          <label className={labelClass}>
            Trade
            <select
              className={field}
              value={draft.trade}
              onChange={(event) => {
                const trade = event.target.value as PlumbingReportTrade;
                patch({
                  trade,
                  explicitFormalOverride: false,
                  selectedModules: defaultSelectedModules(trade),
                });
              }}
            >
              <option value="plumbing">Plumbing</option>
              <option value="handyman">Handyman</option>
            </select>
          </label>
        </div>
        {draft.trade === "handyman" ? (
          <div className="mt-3 rounded-2xl border border-neutral-300 bg-neutral-50 p-3">
            <p className="text-sm font-semibold">No formal report by default</p>
            <p className="mt-1 text-sm text-neutral-700">{HANDYMAN_NO_FORMAL_REPORT_NOTICE}</p>
            <label className="mt-3 flex items-start gap-2 text-sm">
              <input
                type="checkbox"
                className="mt-1"
                checked={draft.explicitFormalOverride}
                onChange={(event) => patch({
                  explicitFormalOverride: event.target.checked,
                  selectedModules: event.target.checked ? ["recommendations_compliance"] : [],
                })}
              />
              <span>Explicitly opt in to a formal report for this Handyman job</span>
            </label>
          </div>
        ) : (
          <p className="mt-3 text-sm text-neutral-600">Plumbing jobs default to a formal report.</p>
        )}
        <div className="mt-3 grid gap-3 min-[1100px]:grid-cols-2">
          <label className={labelClass}>
            Job id
            <input className={field} value={draft.jobId} onChange={(event) => patch({ jobId: event.target.value })} />
          </label>
          <label className={labelClass}>
            Inspection date
            <input className={field} type="date" value={draft.inspectionDate} onChange={(event) => patch({ inspectionDate: event.target.value })} />
          </label>
          <label className={labelClass}>
            Property summary
            <input className={field} value={draft.propertySummary} onChange={(event) => patch({ propertySummary: event.target.value })} />
          </label>
          <label className={labelClass}>
            Agency company
            <input
              className={field}
              placeholder="Barry Plant"
              value={draft.agencyCompanyName}
              onChange={(event) => patch({ agencyCompanyName: event.target.value })}
            />
          </label>
        </div>
        <p className="mt-3 text-sm text-neutral-600">Draft number {draft.reportNumber} · ABN {entity.abn} · locked on the server</p>
      </section>

      {formal ? (
        <section className="rounded-2xl border border-black p-4">
          <h2 className="text-lg font-semibold">Report modules</h2>
          <p className="mt-1 text-sm text-neutral-600">Tick a module to show its structured fields. Specialist referral stays optional and keeps {SPECIALIST_LEAK_RANGE_LABEL}.</p>
          <div className="mt-4 flex flex-col gap-3">
            {modules.map((module) => {
              const on = draft.selectedModules.includes(module.id);
              return (
                <div key={module.id} className={`rounded-2xl border p-3 ${on ? "border-black" : "border-neutral-300"}`}>
                  <label className="flex items-start gap-2">
                    <input
                      type="checkbox"
                      className="mt-1"
                      checked={on}
                      onChange={() => toggleModule(module.id)}
                    />
                    <span>
                      <span className="block text-base font-semibold">{module.title}</span>
                      <span className="block text-sm text-neutral-600">{module.summary}</span>
                    </span>
                  </label>
                  {on ? (
                    <div className="mt-3 flex flex-col gap-3">
                      {module.fields.map((item) => (
                        <label key={item.key} className={labelClass}>
                          {item.label}
                          {item.multiline ? (
                            <textarea
                              className={`${field} py-3`}
                              rows={3}
                              value={draft.sections[module.id]?.[item.key] ?? item.defaultValue}
                              readOnly={module.id === "specialist_partner_referral" && item.key === "indicativeRange"}
                              onChange={(event) => patchSection(module.id, item.key, event.target.value)}
                            />
                          ) : (
                            <input
                              className={field}
                              value={draft.sections[module.id]?.[item.key] ?? item.defaultValue}
                              readOnly={module.id === "specialist_partner_referral" && item.key === "indicativeRange"}
                              onChange={(event) => patchSection(module.id, item.key, event.target.value)}
                            />
                          )}
                        </label>
                      ))}
                    </div>
                  ) : null}
                </div>
              );
            })}
          </div>
        </section>
      ) : null}

      {formal ? (
        <section className="rounded-2xl border border-black p-4">
          <h2 className="text-lg font-semibold">Photo evidence slots</h2>
          <p className="mt-1 text-sm text-neutral-600">Captions and evidence notes only. This preview does not upload files.</p>
          <div className="mt-3 flex flex-col gap-3">
            {photos.map((photo, index) => (
              <div key={photo.id} className="rounded-2xl border border-neutral-300 p-3">
                <p className="text-sm font-semibold">Photo {index + 1}</p>
                <label className={`${labelClass} mt-2`}>
                  Caption
                  <input className={field} value={photo.caption} onChange={(event) => patchPhoto(index, { caption: event.target.value })} />
                </label>
                <label className={`${labelClass} mt-2`}>
                  Evidence note
                  <textarea className={`${field} py-3`} rows={2} value={photo.evidenceNote} onChange={(event) => patchPhoto(index, { evidenceNote: event.target.value })} />
                </label>
              </div>
            ))}
          </div>
          <div className="mt-3">
            <JobsButton type="button" variant="outline" onClick={() => setPhotos((current) => [...current, emptyPhoto(current.length + 1)])}>
              Add photo slot
            </JobsButton>
          </div>
        </section>
      ) : null}

      <section className="rounded-2xl border border-black p-4">
        <h2 className="text-lg font-semibold">Findings, works, and recommendations</h2>
        <label className={`${labelClass} mt-3`}>
          Findings summary
          <textarea className={`${field} py-3`} rows={4} value={draft.findingsSummary} onChange={(event) => patch({ findingsSummary: event.target.value })} />
        </label>
        <label className={`${labelClass} mt-3`}>
          Work completed
          <textarea className={`${field} py-3`} rows={4} value={draft.workCompleted} onChange={(event) => patch({ workCompleted: event.target.value })} />
        </label>
        <label className={`${labelClass} mt-3`}>
          Recommendations
          <textarea className={`${field} py-3`} rows={4} value={draft.recommendations} onChange={(event) => patch({ recommendations: event.target.value })} />
        </label>
        <div className="mt-4 rounded-2xl border border-neutral-300 p-3">
          <p className="text-base font-semibold">AI polish (optional)</p>
          <p className="mt-1 text-sm text-neutral-600">Only narrative prose can change. Entity, ABN, licence details, report number, job id, inspection date, agency, trade, modules, and specialist figures stay locked.</p>
          <label className={`${labelClass} mt-3`}>
            Revision instruction
            <textarea
              className={`${field} py-3`}
              rows={3}
              placeholder="Make the findings shorter and clearer for the agency"
              value={instruction}
              onChange={(event) => setInstruction(event.target.value)}
            />
          </label>
          <div className="mt-3 flex flex-col gap-2">
            <DictateButton disabled={busy === "polish"} onText={(said) => setInstruction((current) => appendDictation(current, said))} />
            <JobsButton type="button" disabled={busy === "polish" || !instruction.trim()} onClick={() => void polish()}>
              {busy === "polish" ? "Polishing" : "Polish narrative"}
            </JobsButton>
          </div>
        </div>
      </section>
    </div>
  );

  const previewPane = (
    <div className="flex flex-col gap-4">
      <article className={`rounded-2xl border-2 ${accent} bg-white p-4`}>
        <div className="flex items-start justify-between gap-3">
          <div>
            <p className={`text-sm font-semibold ${accentText}`}>{preview.report.entity.legalName}</p>
            <p className="text-sm">ABN {preview.report.entity.abn}</p>
            <p className="text-sm">{preview.report.entity.email}</p>
          </div>
          <p className="text-right text-lg font-semibold">{preview.report.title}</p>
        </div>
        <div className="mt-4 grid gap-3 text-sm min-[1100px]:grid-cols-2">
          <div>
            <p className="font-semibold">Property</p>
            <p>{preview.report.propertySummary || "Property summary"}</p>
            <p>Agency: {preview.report.agencyCompanyName || "—"}</p>
          </div>
          <div>
            <p>Report No: {preview.report.reportNumber}</p>
            <p>Job: {preview.report.jobId || "—"}</p>
            <p>Inspection date: {preview.report.inspectionDate}</p>
            <p>Trade: {preview.report.trade === "handyman" ? "Handyman" : "Plumbing"}</p>
            <p>Mode: {preview.report.reportMode === "formal" ? "Formal report" : "No formal report"}</p>
          </div>
        </div>
        {preview.handymanNotice ? (
          <p className="mt-4 rounded-xl bg-neutral-100 px-3 py-2 text-sm">{preview.handymanNotice}</p>
        ) : null}
        {preview.report.findingsSummary ? (
          <div className="mt-4">
            <p className="font-semibold">Findings summary</p>
            <p className="mt-1 whitespace-pre-wrap text-sm">{formatFindingBlock(preview.report.findingsSummary)}</p>
          </div>
        ) : null}
        {preview.report.sections.map((section) => (
          <div key={section.moduleId} className="mt-4">
            <p className="font-semibold">{section.title}</p>
            {section.fields.map((item) => (
              <div key={item.key} className="mt-2">
                <p className="text-sm font-medium">{item.label}</p>
                <p className="whitespace-pre-wrap text-sm">{item.formatted || "—"}</p>
              </div>
            ))}
          </div>
        ))}
        {preview.report.workCompleted ? (
          <div className="mt-4">
            <p className="font-semibold">Work completed</p>
            <p className="mt-1 whitespace-pre-wrap text-sm">{formatFindingBlock(preview.report.workCompleted)}</p>
          </div>
        ) : null}
        {preview.report.recommendations ? (
          <div className="mt-3">
            <p className="font-semibold">Recommendations</p>
            <p className="mt-1 whitespace-pre-wrap text-sm">{formatFindingBlock(preview.report.recommendations)}</p>
          </div>
        ) : null}
        {preview.report.photos.length > 0 ? (
          <div className="mt-4">
            <p className="font-semibold">Photo evidence</p>
            {preview.report.photos.map((photo) => (
              <p key={photo.id} className="mt-1 text-sm">{photo.caption || photo.id}{photo.evidenceNote ? ` — ${photo.evidenceNote}` : ""}</p>
            ))}
          </div>
        ) : null}
        {preview.report.reportMode === "formal" && !preview.report.selectedModules.includes("recommendations_compliance") ? (
          <div className="mt-4">
            <p className="font-semibold">Limitations</p>
            <p className="mt-1 text-sm">{preview.report.limitations}</p>
          </div>
        ) : null}
      </article>

      <section className="rounded-2xl border border-black p-4">
        <h2 className="text-lg font-semibold">Plumbing Report PDF</h2>
        <p className="mt-1 text-sm text-neutral-600">Download a branded A4 report PDF. Handyman jobs without a formal-report opt-in stay invoice-only.</p>
        <div className="mt-3">
          <JobsButton type="button" disabled={busy === "pdf" || !formal} onClick={() => void downloadReportPdf()}>
            {busy === "pdf" ? "Preparing PDF" : "Download Report PDF"}
          </JobsButton>
        </div>
        {!formal ? <p className="mt-2 text-sm text-neutral-600">{HANDYMAN_NO_FORMAL_REPORT_NOTICE}</p> : null}
      </section>

      <section className="rounded-2xl border border-black p-4">
        <h2 className="text-lg font-semibold">Preview Dual-PDF Email Bundle (Dry-Run)</h2>
        <p className="mt-1 text-sm text-neutral-600">Stages a 10-minute undo-send preview. Nothing is emailed. Tax Invoice PDF and Plumbing Report PDF stay separate attachments.</p>
        <div className="mt-3">
          <JobsButton type="button" variant="outline" disabled={busy === "bundle"} onClick={() => void previewBundle()}>
            {busy === "bundle" ? "Staging preview" : "Preview Dual-PDF Email Bundle (Dry-Run)"}
          </JobsButton>
        </div>
        {bundle ? (
          <div className="mt-4 grid gap-3 min-[1100px]:grid-cols-2">
            {bundle.attachments.map((attachment) => (
              <article key={attachment.role} className="rounded-2xl border border-neutral-300 p-3">
                <p className="text-sm font-semibold">{attachment.role === "tax_invoice_pdf" ? "Tax Invoice PDF" : "Plumbing Report PDF"}</p>
                <p className="mt-1 break-all text-sm">{attachment.filename}</p>
                <p className="text-sm text-neutral-600">{formatBytes(attachment.byteSize)}</p>
                <p className="mt-1 break-all text-xs text-neutral-600">SHA-256 {attachment.sha256}</p>
              </article>
            ))}
            {bundle.attachmentCount === 1 ? (
              <article className="rounded-2xl border border-neutral-300 bg-neutral-50 p-3">
                <p className="text-sm font-semibold">Plumbing Report PDF omitted</p>
                <p className="mt-1 text-sm text-neutral-700">{bundle.plumbingReportOmittedReason || HANDYMAN_NO_FORMAL_REPORT_NOTICE}</p>
              </article>
            ) : null}
          </div>
        ) : (
          <p className="mt-3 text-sm text-neutral-600">
            {formal ? "Formal reports attach Tax Invoice PDF and Plumbing Report PDF side by side." : "Handyman default attaches the Tax Invoice PDF only."}
          </p>
        )}
        {bundle ? (
          <p className="mt-3 text-sm">
            {bundle.attachmentCount} PDF{bundle.attachmentCount === 1 ? "" : "s"} · undo window until {new Date(bundle.scheduledSendAt).toLocaleString("en-AU", { timeZone: "Australia/Melbourne" })}
          </p>
        ) : null}
        <p className="mt-2 break-all text-xs text-neutral-600">Snapshot {preview.snapshotHash}</p>
      </section>
    </div>
  );

  return (
    <div className="min-h-dvh bg-white text-black">
      <header className="border-b border-black px-4 py-3 min-[1100px]:px-6">
        <div className="mx-auto flex max-w-7xl flex-col gap-2">
          <div className="flex items-center justify-between gap-3">
            <a href="/jobs/list" className="text-sm font-semibold underline">Jobs</a>
            <span className="hidden min-[1100px]:flex"><DeskNav current="reports" /></span>
          </div>
          <h1 className="text-xl font-semibold min-[1100px]:text-2xl">Plumbing Report Builder</h1>
          <p className="text-sm text-neutral-600">Draft workspace for {businessLabel(draft.billingEntity)}. Report PDFs can be downloaded here. Gmail sending stays dry-run only.</p>
        </div>
      </header>
      <div className="mx-auto flex max-w-7xl flex-col gap-4 px-4 py-4 min-[1100px]:px-6">
        {error ? <Alert>{error}</Alert> : null}
        {note ? <p className="rounded-2xl border border-neutral-300 px-4 py-3 text-sm">{note}</p> : null}
        <div className="flex gap-2 min-[1100px]:hidden" role="tablist" aria-label="Report panes">
          <button type="button" role="tab" aria-selected={tab === "edit"} className={`min-h-11 flex-1 rounded-full border border-black px-3 text-sm font-semibold ${tab === "edit" ? "bg-black text-white" : "bg-white"}`} onClick={() => setTab("edit")}>Edit</button>
          <button type="button" role="tab" aria-selected={tab === "preview"} className={`min-h-11 flex-1 rounded-full border border-black px-3 text-sm font-semibold ${tab === "preview" ? "bg-black text-white" : "bg-white"}`} onClick={() => setTab("preview")}>Preview</button>
        </div>
        <div className="grid gap-6 min-[1100px]:grid-cols-2">
          <div className={tab === "edit" ? "block" : "hidden min-[1100px]:block"}>{editor}</div>
          <div className={tab === "preview" ? "block" : "hidden min-[1100px]:block"}>{previewPane}</div>
        </div>
      </div>
    </div>
  );
}
