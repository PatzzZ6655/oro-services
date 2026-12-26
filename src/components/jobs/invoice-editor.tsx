"use client";

import { useEffect, useMemo, useState } from "react";
import { JobsClientError, getJobs, postJobs } from "@/components/jobs/api";
import { DictateButton } from "@/components/jobs/dictate-button";
import { DeskNav } from "@/components/jobs/desk-nav";
import { Alert, JobsButton, fieldClass } from "@/components/jobs/ui";
import { appendDictation } from "@/lib/jobs-app/dictation";
import { invoiceTypes } from "@/lib/jobs-app/invoice";
import { businessLabel, type Business } from "@/lib/jobs-app/types";
import { centsToDollarString } from "@/lib/platform/service-catalogue/money";
import {
  DURATION_INCREMENTS,
  emptyInvoiceEditorDraft,
  invoiceEditorKindLabel,
  lockedDraftInvoiceNumber,
  selectedTrades,
} from "@/lib/platform/invoices/editor/draft";
import { invoiceEditorCatalogueGroups } from "@/lib/platform/invoices/editor/catalogue";
import { invoiceEditorEntity } from "@/lib/platform/invoices/editor/entities";
import { priceInvoiceEditorDraft } from "@/lib/platform/invoices/editor/price";
import type { InvoiceEditorCatalogueGroup, InvoiceEditorDraft, InvoiceEditorPreview } from "@/lib/platform/invoices/editor/types";
import type { InvoiceKind } from "@/lib/platform/invoices/tokens";

type LifecycleView = {
  documentStatus: string;
  deliveryStatus: string;
  paymentStatus: string;
};

type StagingView = {
  ok: boolean;
  message: string;
  lifecycle: LifecycleView;
  outbox: { scheduledSendAt: string } | null;
  undoOpen: boolean;
  undoWindowMs: number;
  legacyStatus: string;
};

function emptyLifecycle(): LifecycleView {
  return { documentStatus: "draft", deliveryStatus: "not_sent", paymentStatus: "unpaid" };
}

const field = `${fieldClass} min-[1100px]:min-h-11 min-[1100px]:rounded-xl min-[1100px]:text-base`;
const labelClass = "flex flex-col gap-2 text-base min-[1100px]:text-sm min-[1100px]:font-medium";

function money(cents: number): string {
  return `$${centsToDollarString(cents)}`;
}

function durationLabel(minutes: number): string {
  if (minutes % 60 === 0) return `${minutes / 60} hr`;
  if (minutes > 60) return `${Math.floor(minutes / 60)} hr ${minutes % 60} min`;
  return `${minutes} min`;
}

export function InvoiceEditor() {
  const [draft, setDraft] = useState<InvoiceEditorDraft>(() => emptyInvoiceEditorDraft());
  const [groups, setGroups] = useState<InvoiceEditorCatalogueGroup[]>(() => invoiceEditorCatalogueGroups());
  const [tokenConfigured, setTokenConfigured] = useState(false);
  const [preview, setPreview] = useState<InvoiceEditorPreview | null>(null);
  const [lifecycle, setLifecycle] = useState<LifecycleView>(() => emptyLifecycle());
  const [outbox, setOutbox] = useState<StagingView["outbox"]>(null);
  const [staging, setStaging] = useState<StagingView | null>(null);
  const [instruction, setInstruction] = useState("");
  const [tab, setTab] = useState<"edit" | "preview">("edit");
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const [note, setNote] = useState("");
  const trades = selectedTrades(draft);
  const mixed = trades.plumbing && trades.handyman;
  const localPrice = useMemo(() => priceInvoiceEditorDraft(draft), [draft]);
  const entity = invoiceEditorEntity(draft.billingEntity);
  const accent = draft.billingEntity === "emoro" ? "border-brand-orange" : "border-brand-blue";
  const accentText = draft.billingEntity === "emoro" ? "text-brand-orange" : "text-brand-blue";

  function patch(partial: Partial<InvoiceEditorDraft>, resetStaging = true) {
    setDraft((current) => {
      const next = { ...current, ...partial };
      next.invoiceNumber = lockedDraftInvoiceNumber(next.billingEntity, next.kind);
      return next;
    });
    if (!resetStaging) return;
    setLifecycle(emptyLifecycle());
    setOutbox(null);
    setStaging(null);
    setNote("");
  }

  useEffect(() => {
    void getJobs<{ groups: InvoiceEditorCatalogueGroup[]; priceListTokenConfigured?: boolean }>("/jobs/api/invoice-editor")
      .then((data) => {
        if (data.groups?.length) setGroups(data.groups);
        setTokenConfigured(data.priceListTokenConfigured === true);
      })
      .catch(() => undefined);
  }, []);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      void postJobs<{ preview: InvoiceEditorPreview }>("/jobs/api/invoice-editor", { action: "preview", draft })
        .then((data) => setPreview(data.preview))
        .catch(() => undefined);
    }, 180);
    return () => window.clearTimeout(timer);
  }, [draft]);

  async function runStaging(action: "stageSend" | "undoSend" | "markPaidPreview") {
    setBusy(action);
    setError("");
    setNote("");
    try {
      const data = await postJobs<{ preview: InvoiceEditorPreview; staging: StagingView; message?: string }>(
        "/jobs/api/invoice-editor",
        { action, draft, lifecycle, outbox },
      );
      setPreview(data.preview);
      setStaging(data.staging);
      setLifecycle(data.staging.lifecycle);
      setOutbox(data.staging.outbox);
      setNote(data.staging.message);
    } catch (reason) {
      setError(reason instanceof JobsClientError ? reason.message : "The draft action could not be previewed.");
    } finally {
      setBusy("");
    }
  }

  async function polish() {
    const text = instruction.trim();
    if (!text) return;
    setBusy("polish");
    setError("");
    try {
      const data = await postJobs<{ workCompleted: string; recommendation: string; preview: InvoiceEditorPreview }>(
        "/jobs/api/invoice-editor/polish",
        {
          instruction: text,
          workCompleted: draft.workCompleted,
          recommendation: draft.recommendation,
          draft,
        },
      );
      setDraft((current) => ({
        ...current,
        workCompleted: data.workCompleted,
        recommendation: data.recommendation,
      }));
      setPreview(data.preview);
      setInstruction("");
      setNote("Narrative polished. Locked invoice fields were left unchanged.");
    } catch (reason) {
      setError(reason instanceof JobsClientError ? reason.message : "The narrative could not be polished.");
    } finally {
      setBusy("");
    }
  }

  function toggleService(serviceId: string) {
    const selected = draft.serviceIds.includes(serviceId)
      ? draft.serviceIds.filter((id) => id !== serviceId)
      : [...draft.serviceIds, serviceId];
    patch({ serviceIds: selected });
  }

  const qrEligible = draft.kind === "general" || draft.kind === "final";
  const qrLabel = preview?.qr.label
    ?? (qrEligible
      ? (tokenConfigured
        ? "Price List QR is included on this General or Final invoice."
        : "Price List QR is eligible on General and Final invoices, and stays off until a Price List token is configured.")
      : "Price List QR is omitted on Deposit and Stage invoices.");

  const editor = (
    <div className="flex flex-col gap-5">
      <section className={`rounded-2xl border-2 ${accent} bg-white p-4`}>
        <p className={`text-sm font-semibold ${accentText}`}>{entity.tradingName}</p>
        <h2 className="mt-1 text-lg font-semibold">Billing entity and invoice kind</h2>
        <p className="mt-1 text-sm text-neutral-600">The billing entity is independent of trade. An Emoro Building invoice can still pick Plumbing or Handyman tasks.</p>
        <div className="mt-3 grid gap-3 min-[1100px]:grid-cols-2">
          <label className={labelClass}>
            Billing entity
            <select
              className={field}
              value={draft.billingEntity}
              onChange={(event) => patch({ billingEntity: event.target.value as Business })}
            >
              <option value="emoro">Emoro Building</option>
              <option value="emporo">Emporo Plumbing</option>
            </select>
          </label>
          <label className={labelClass}>
            Invoice kind
            <select
              className={field}
              value={draft.kind}
              onChange={(event) => patch({ kind: event.target.value as InvoiceKind })}
            >
              {invoiceTypes.map((kind) => (
                <option key={kind} value={kind}>{invoiceEditorKindLabel(kind)}</option>
              ))}
            </select>
          </label>
        </div>
        <div className="mt-3 grid gap-3 min-[1100px]:grid-cols-2">
          <label className={labelClass}>
            Invoice to
            <input className={field} value={draft.customerName} onChange={(event) => patch({ customerName: event.target.value })} />
          </label>
          <label className={labelClass}>
            Property address
            <input className={field} value={draft.address} onChange={(event) => patch({ address: event.target.value })} />
          </label>
          <label className={labelClass}>
            Recipient email
            <input className={field} type="email" value={draft.recipientEmail} onChange={(event) => patch({ recipientEmail: event.target.value })} />
          </label>
          <label className={labelClass}>
            Issue date
            <input className={field} type="date" value={draft.issueDate} onChange={(event) => patch({ issueDate: event.target.value })} />
          </label>
        </div>
        <p className="mt-3 text-sm text-neutral-600">Draft number {draft.invoiceNumber} · ABN {entity.abn} · locked on the server</p>
      </section>

      <section className="rounded-2xl border border-black p-4">
        <h2 className="text-lg font-semibold">Service catalogue</h2>
        <p className="mt-1 text-sm text-neutral-600">Choose tasks, then enter on-site time in 15-minute increments. Pricing uses the central catalogue engine.</p>
        <div className="mt-4 flex flex-col gap-5">
          {groups.map((group) => (
            <div key={group.tradeCategory}>
              <h3 className="text-base font-semibold">{group.heading}</h3>
              <p className="text-sm text-neutral-600">{group.hint}</p>
              <div className="mt-2 flex flex-col gap-2">
                {group.items.map((item) => {
                  const on = draft.serviceIds.includes(item.serviceId);
                  return (
                    <button
                      key={item.serviceId}
                      type="button"
                      aria-pressed={on}
                      onClick={() => toggleService(item.serviceId)}
                      className={`rounded-2xl border px-4 py-3 text-left ${on ? "border-black bg-black text-white" : "border-neutral-300 bg-white text-black"}`}
                    >
                      <span className="block text-base font-semibold">{item.invoiceWording}</span>
                    </button>
                  );
                })}
              </div>
            </div>
          ))}
        </div>
        <div className="mt-4 grid gap-3 min-[1100px]:grid-cols-2">
          {mixed ? (
            <>
              <label className={labelClass}>
                Plumbing on-site time
                <select className={field} value={draft.plumbingOnSiteMinutes} onChange={(event) => patch({ plumbingOnSiteMinutes: Number(event.target.value) })}>
                  {DURATION_INCREMENTS.map((minutes) => <option key={minutes} value={minutes}>{durationLabel(minutes)}</option>)}
                </select>
              </label>
              <label className={labelClass}>
                Handyman on-site time
                <select className={field} value={draft.handymanOnSiteMinutes} onChange={(event) => patch({ handymanOnSiteMinutes: Number(event.target.value) })}>
                  {DURATION_INCREMENTS.map((minutes) => <option key={minutes} value={minutes}>{durationLabel(minutes)}</option>)}
                </select>
              </label>
            </>
          ) : (
            <label className={labelClass}>
              Total on-site duration
              <select className={field} value={draft.totalOnSiteMinutes} onChange={(event) => patch({ totalOnSiteMinutes: Number(event.target.value) })}>
                {DURATION_INCREMENTS.map((minutes) => <option key={`total-${minutes}`} value={minutes}>{durationLabel(minutes)}</option>)}
              </select>
            </label>
          )}
          <label className={labelClass}>
            Materials / consumables cost (internal, ex GST)
            <input
              className={field}
              inputMode="decimal"
              placeholder="Leave blank if none"
              value={draft.materialsCost}
              onChange={(event) => patch({ materialsCost: event.target.value })}
            />
          </label>
        </div>
        {localPrice.error ? <p className="mt-3 text-sm text-neutral-700">{localPrice.error}</p> : null}
        {localPrice.pricing ? (
          <p className="mt-3 text-sm">
            Calculated total {money(localPrice.pricing.totalIncGstCents)} inc GST
            {localPrice.pricing.totalOnSiteMinutes ? ` · ${durationLabel(localPrice.pricing.totalOnSiteMinutes)} on site` : ""}
          </p>
        ) : null}
      </section>

      <section className="rounded-2xl border border-black p-4">
        <h2 className="text-lg font-semibold">Work Completed and Recommendation</h2>
        <label className={`${labelClass} mt-3`}>
          Work Completed
          <textarea className={`${field} py-3`} rows={5} value={draft.workCompleted} onChange={(event) => patch({ workCompleted: event.target.value }, false)} />
        </label>
        <label className={`${labelClass} mt-3`}>
          Recommendation
          <textarea className={`${field} py-3`} rows={4} value={draft.recommendation} onChange={(event) => patch({ recommendation: event.target.value }, false)} />
        </label>
        <div className="mt-4 rounded-2xl border border-neutral-300 p-3">
          <p className="text-base font-semibold">AI polish</p>
          <p className="mt-1 text-sm text-neutral-600">Only these two narrative fields can change. Entity, ABN, bank details, invoice number, lines, GST, totals, and recipient email stay locked.</p>
          <label className={`${labelClass} mt-3`}>
            Revision instruction
            <textarea
              className={`${field} py-3`}
              rows={3}
              placeholder="Make it softer and shorter for the PM"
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

  const lines = preview?.pricing?.lines ?? localPrice.pricing?.lines ?? [];
  const totals = preview?.pricing ?? localPrice.pricing;

  const previewPane = (
    <div className="flex flex-col gap-4">
      <article className={`rounded-2xl border-2 ${accent} bg-white p-4`}>
        <div className="flex items-start justify-between gap-3">
          <div>
            <p className={`text-sm font-semibold ${accentText}`}>{entity.legalName}</p>
            <p className="text-sm">ABN {entity.abn}</p>
            <p className="text-sm">{entity.email}</p>
          </div>
          <p className="text-right text-lg font-semibold">TAX INVOICE</p>
        </div>
        <div className="mt-4 grid gap-3 text-sm min-[1100px]:grid-cols-2">
          <div>
            <p className="font-semibold">Invoice to</p>
            <p>{draft.customerName || "Customer name"}</p>
            <p>{draft.address || "Property address"}</p>
          </div>
          <div>
            <p>Invoice No: {draft.invoiceNumber}</p>
            <p>Kind: {invoiceEditorKindLabel(draft.kind)}</p>
            <p>Issue date: {draft.issueDate}</p>
            <p>Due date: {preview?.dueDate || "30 days from invoice date"}</p>
            <p>Recipient: {draft.recipientEmail || "—"}</p>
          </div>
        </div>
        <div className="mt-4">
          <p className="font-semibold">Work Completed</p>
          <p className="mt-1 whitespace-pre-wrap text-sm">{draft.workCompleted || "—"}</p>
        </div>
        {draft.recommendation ? (
          <div className="mt-3">
            <p className="font-semibold">Recommendation</p>
            <p className="mt-1 whitespace-pre-wrap text-sm">{draft.recommendation}</p>
          </div>
        ) : null}
        <table className="mt-4 w-full text-sm">
          <thead>
            <tr className="border-b border-neutral-300 text-left">
              <th className="py-2 font-semibold">Description</th>
              <th className="py-2 text-right font-semibold">Amount ex GST</th>
            </tr>
          </thead>
          <tbody>
            {lines.map((line, index) => (
              <tr key={`${line.kind}-${index}`} className="border-b border-neutral-200 align-top">
                <td className="py-2 pr-3">{line.label}</td>
                <td className="py-2 text-right tabular-nums">{money(line.amountExGstCents)}</td>
              </tr>
            ))}
          </tbody>
        </table>
        {preview?.materialsCustomerLabel ? <p className="mt-2 text-xs text-neutral-600">Materials shown at the customer-facing price only.</p> : null}
        <div className="mt-3 space-y-1 text-sm">
          <p className="flex justify-between"><span>Subtotal (excl. GST)</span><span className="tabular-nums">{money(totals?.subtotalExGstCents ?? 0)}</span></p>
          <p className="flex justify-between"><span>GST (10%)</span><span className="tabular-nums">{money(totals?.gstCents ?? 0)}</span></p>
          <p className="flex justify-between text-base font-semibold"><span>Total (incl. GST)</span><span className="tabular-nums">{money(totals?.totalIncGstCents ?? 0)}</span></p>
        </div>
        <div className="mt-4 text-sm">
          <p className="font-semibold">Payment</p>
          <p>Account Name: {entity.bank.accountName}</p>
          <p>BSB: {entity.bank.bsb}</p>
          <p>Account Number: {entity.bank.accountNumber}</p>
        </div>
        <div className="mt-4 rounded-xl bg-neutral-100 px-3 py-2 text-sm">
          <p className="font-semibold">QR eligibility</p>
          <p>Terms QR: included</p>
          <p>{qrLabel}</p>
        </div>
      </article>

      <section className="rounded-2xl border border-black p-4">
        <h2 className="text-lg font-semibold">Draft / 10-min undo-send preview</h2>
        <p className="mt-1 text-sm text-neutral-600">This panel stays draft-only. It does not create Google Docs or send Gmail.</p>
        <p className="mt-3 text-sm">Document: {lifecycle.documentStatus}</p>
        <p className="text-sm">Delivery: {lifecycle.deliveryStatus}</p>
        <p className="text-sm">Payment: {lifecycle.paymentStatus}</p>
        <p className="text-sm">Notion status preview: {staging?.legacyStatus ?? "Draft"}</p>
        {outbox ? <p className="text-sm">Undo window until {new Date(outbox.scheduledSendAt).toLocaleString("en-AU", { timeZone: "Australia/Melbourne" })}</p> : null}
        <div className="mt-4 flex flex-col gap-2">
          <JobsButton type="button" disabled={Boolean(busy)} onClick={() => void runStaging("stageSend")}>
            {busy === "stageSend" ? "Staging" : "Preview 10-min undo-send"}
          </JobsButton>
          <JobsButton type="button" variant="outline" disabled={Boolean(busy)} onClick={() => void runStaging("undoSend")}>
            {busy === "undoSend" ? "Undoing" : "Undo send preview"}
          </JobsButton>
          <JobsButton type="button" variant="outline" disabled={Boolean(busy)} onClick={() => void runStaging("markPaidPreview")}>
            {busy === "markPaidPreview" ? "Checking" : "Mark as paid preview"}
          </JobsButton>
        </div>
      </section>
    </div>
  );

  return (
    <div className="min-h-dvh bg-white text-black">
      <header className="border-b border-black px-4 py-3 min-[1100px]:px-6">
        <div className="mx-auto flex max-w-7xl flex-col gap-2">
          <div className="flex items-center justify-between gap-3">
            <a href="/jobs/invoices" className="text-sm font-semibold underline">Tax Invoices</a>
            <span className="hidden min-[1100px]:flex"><DeskNav current="editor" /></span>
          </div>
          <h1 className="text-xl font-semibold min-[1100px]:text-2xl">Tax Invoice Editor</h1>
          <p className="text-sm text-neutral-600">Draft workspace for {businessLabel(draft.billingEntity)}. Live invoice sending is unchanged.</p>
        </div>
      </header>
      <div className="mx-auto flex max-w-7xl flex-col gap-4 px-4 py-4 min-[1100px]:px-6">
        {error ? <Alert>{error}</Alert> : null}
        {note ? <p className="rounded-2xl border border-neutral-300 px-4 py-3 text-sm">{note}</p> : null}
        <div className="flex gap-2 min-[1100px]:hidden" role="tablist" aria-label="Editor panes">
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
