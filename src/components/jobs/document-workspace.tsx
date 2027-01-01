import type { ReactNode } from "react";
import { businessLabel, type Business } from "@/lib/jobs-app/types";
import { invoiceAmountTableRows, type PriceSnapshot } from "@/lib/platform/service-catalogue/library";

/** Layout only: no API calls, no document writes and no financial authority.
 * The existing mobile editor remains the sole visible column below desktop width. */
export function DocumentWorkspace({ children, preview }: { children: ReactNode; preview: ReactNode }) {
  return <div data-document-workspace className="min-w-0 min-[1100px]:grid min-[1100px]:grid-cols-[minmax(0,1.25fr)_minmax(0,1fr)] min-[1100px]:items-start min-[1100px]:gap-6">
    <div className="min-w-0">{children}</div>
    <aside aria-label="Draft document preview" className="hidden min-w-0 min-[1100px]:sticky min-[1100px]:top-0 min-[1100px]:block min-[1100px]:max-h-[calc(100dvh-13rem)] min-[1100px]:overflow-y-auto">
      {preview}
    </aside>
  </div>;
}

export function DocumentDraftPreview({business,kind,address,customer,reference,wording,price,manualTotal,unapplied=false}:{
  business:Business;kind:"Quote"|"Tax Invoice";address:string;customer?:string;reference?:string;
  wording:string;price?:PriceSnapshot|null;manualTotal?:string;unapplied?:boolean;
}) {
  // Never interpret prose or an original quote as a new document amount.
  let rows:ReturnType<typeof invoiceAmountTableRows>=[];
  if(price?.billingEntity===business){
    try{rows=invoiceAmountTableRows(price);}catch{ /* Invalid review is not a displayable amount. */ }
  }
  return <section className="rounded-xl border border-slate-200 bg-slate-50 p-3">
    <header className="mb-3 flex flex-wrap items-center justify-between gap-2">
      <h2 className="text-sm font-semibold text-slate-800">Document preview</h2>
      <span className="rounded-full bg-white px-2 py-1 text-xs text-slate-600">Draft only</span>
    </header>
    <article className="min-w-0 rounded-lg border border-slate-200 bg-white p-4 text-slate-900 shadow-sm">
      <div className={`border-t-4 pt-3 ${business==="emoro"?"border-brand-orange":"border-brand-blue"}`}>
        <p className="text-xs font-semibold text-slate-600">{businessLabel(business)}</p>
        <h3 className="mt-1 text-xl font-semibold">{kind}</h3>
        {reference?<p className="mt-1 break-words text-xs">Reference: {reference}</p>:null}
        <dl className="mt-3 space-y-1 border-b border-slate-200 pb-3 text-sm">
          <div><dt className="text-xs text-slate-500">Property</dt><dd className="break-words">{address||"Not recorded"}</dd></div>
          {customer?<div><dt className="text-xs text-slate-500">Client</dt><dd className="break-words">{customer}</dd></div>:null}
        </dl>
      </div>
      <div className="mt-4 text-sm">
        <p className="mb-2 font-semibold">Draft wording</p>
        {unapplied?<p className="mb-2 rounded bg-amber-50 p-2 text-xs text-amber-900">Unapplied wording. Apply it before creating the draft.</p>:null}
        <p className="whitespace-pre-wrap break-words leading-relaxed">{wording.trim()||"Enter the scope or work details to preview them here."}</p>
      </div>
      <div className="mt-5 border-t border-slate-200 pt-3 text-sm">
        <p className="mb-2 font-semibold">Pricing</p>
        {rows.length?<><p className="mb-2 text-xs text-slate-600">Reviewed calculator result only; not an issued amount.</p><table className="w-full text-xs"><tbody>{rows.map((row,i)=><tr key={i} className={row.kind==="total"?"border-t-2 border-slate-900 font-semibold":"border-b border-slate-100"}><td className="break-words py-2 pr-2">{kind==="Quote"&&row.kind==="total"?"TOTAL (incl. GST)":row.description}</td><td className="whitespace-nowrap py-2 text-right tabular-nums">{row.amount}</td></tr>)}</tbody></table></>:!manualTotal?<p className="text-slate-600">No reviewed document amount shown. Confirm the price in the editor or formal source document.</p>:null}
        {manualTotal?<p className="mt-2 font-semibold">Entered manual total: {manualTotal} incl. GST</p>:null}
      </div>
    </article>
    <p className="mt-3 text-xs leading-relaxed text-slate-600">Internal content preview, not the formal PDF layout. Review the generated PDF before distribution. Existing payment details and approved templates are unchanged.</p>
  </section>;
}

export function DocumentFileReview({pdfHref,sourceHref}:{pdfHref?:string;sourceHref?:string}){
  return <section className="rounded-xl border border-slate-200 bg-slate-50 p-4 text-sm">
    <h2 className="font-semibold">Formal file review</h2>
    <p className="mt-2 text-slate-600">Review the actual generated document. The editable content preview is not a substitute for this file.</p>
    {sourceHref?<a className="mt-3 block min-h-11 rounded-lg border border-slate-300 bg-white px-3 py-3 font-semibold" href={sourceHref} target="_blank" rel="noopener noreferrer">Open source document</a>:null}
    {pdfHref?<a className="mt-2 block min-h-11 rounded-lg bg-slate-900 px-3 py-3 font-semibold text-white" href={pdfHref} target="_blank" rel="noopener noreferrer">Open generated PDF</a>:<p className="mt-3 text-slate-600">No generated PDF is available yet. Finish the existing document preparation steps first.</p>}
  </section>;
}
