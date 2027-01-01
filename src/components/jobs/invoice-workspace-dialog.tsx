"use client";

import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { businessLabel, type Business } from "@/lib/jobs-app/types";
import { invoiceWorkspaceClose, invoiceWorkspaceStages, type InvoiceWorkspaceState } from "@/lib/jobs-app/invoice-workspace";

/** One real wizard in a separate top-layer editor. The job drawer stays intact behind it. */
export function InvoiceWorkspaceDialog({
  business, address, testJob, onClose, children,
}: {
  business: Business;
  address: string;
  testJob: boolean;
  onClose: () => void;
  children: (stateChanged: (state: InvoiceWorkspaceState) => void, requestClose: () => void) => ReactNode;
}) {
  const [mounted, setMounted] = useState(false);
  const [state, setState] = useState<InvoiceWorkspaceState>({ step: "type", busy: false, dirty: false });
  const [confirmClose, setConfirmClose] = useState(false);
  const dialog = useRef<HTMLDialogElement>(null);
  const scrollPane = useRef<HTMLDivElement>(null);
  const titleId = useId();
  const currentStage = invoiceWorkspaceStages.findIndex((item) => item.id === state.step);
  useEffect(() => setMounted(true), []);
  useEffect(() => {
    if (!mounted) return;
    const node = dialog.current;
    const prior = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    if (!node) return;
    node.showModal();
    return () => {
      if (node.open) node.close();
      prior?.focus();
    };
  }, [mounted]);
  useEffect(() => {
    scrollPane.current?.scrollTo({ top: 0 });
  }, [state.step]);

  function requestClose() {
    const decision = invoiceWorkspaceClose(state);
    if (decision === "busy") return;
    if (decision === "confirm") setConfirmClose(true);
    else onClose();
  }

  if (!mounted) return null;
  return createPortal(
    <dialog
      ref={dialog}
      data-invoice-workspace
      aria-labelledby={titleId}
      aria-modal="true"
      onCancel={(event) => { event.preventDefault(); requestClose(); }}
      className={`fixed inset-y-0 left-auto right-0 m-0 h-dvh max-h-none w-full max-w-none overflow-hidden border-0 bg-white p-0 text-slate-900 shadow-2xl backdrop:bg-slate-950/40 ${state.step==="edit"||state.step==="ready"?"min-[1100px]:w-[90vw] min-[1100px]:max-w-[1400px]":"min-[1100px]:w-[60vw] min-[1100px]:max-w-[960px]"}`}
    >
      <div className="flex h-full min-h-0 flex-col">
        <header className="shrink-0 border-b border-slate-200 bg-white px-5 py-4 sm:px-8">
          <div className="flex items-start justify-between gap-4">
            <div className="min-w-0">
              <p className="text-xs font-semibold uppercase tracking-wide text-slate-500">{businessLabel(business)}{testJob ? " · TEST" : ""}</p>
              <h2 id={titleId} className="mt-1 text-2xl font-semibold tracking-tight">Tax Invoice</h2>
              <p className="mt-1 break-words text-sm text-slate-700">{address}</p>
            </div>
            <button type="button" aria-label="Close invoice editor" className="min-h-11 shrink-0 rounded-xl border border-slate-300 px-4 text-sm font-semibold disabled:opacity-40" disabled={state.busy} onClick={requestClose}>Close</button>
          </div>
          <div className="mt-4" aria-label="Invoice progress">
            <p className="mb-1 text-sm font-medium">Step {currentStage + 1} of {invoiceWorkspaceStages.length} · {invoiceWorkspaceStages[currentStage]?.label}</p>
            <div className="flex gap-1" aria-hidden="true">
              {invoiceWorkspaceStages.map((stage, index) => <span key={stage.id} className={`h-1.5 flex-1 rounded-full ${index <= currentStage ? "bg-black" : "bg-slate-200"}`} />)}
            </div>
          </div>
          {state.busy ? <p role="status" className="mt-2 text-sm text-slate-600">Working… please keep the editor open.</p> : null}
          {confirmClose ? <div role="alert" className="mt-3 rounded-xl border border-amber-300 bg-amber-50 p-3">
            <p className="text-sm">Close this editor? Unfinished entries will be discarded when you start again. Documents already created are not deleted.</p>
            <div className="mt-3 flex flex-wrap gap-2">
              <button type="button" className="min-h-11 rounded-xl bg-black px-4 text-sm font-semibold text-white" onClick={() => setConfirmClose(false)}>Keep editing</button>
              <button type="button" className="min-h-11 rounded-xl border border-slate-300 px-4 text-sm font-semibold" disabled={state.busy} onClick={onClose}>Close editor</button>
            </div>
          </div> : null}
        </header>
        <div ref={scrollPane} className="min-h-0 flex-1 overflow-y-auto overscroll-y-contain px-5 py-5 sm:px-8">
          <div className={state.step==="edit"||state.step==="ready"?"mx-auto w-full max-w-7xl":"mx-auto w-full max-w-3xl"}>
            {children(setState, requestClose)}
          </div>
        </div>
      </div>
    </dialog>,
    document.body,
  );
}
