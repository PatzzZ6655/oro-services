import type {ReactNode} from "react";

type HistoricalQuote={pageId:string;quoteId:string;status:string;pdfUrl?:string;pdf1Url?:string;pdf2Url?:string;aftercarePdfUrl?:string;fencePdfUrl?:string};
type HistoricalInvoice={id:string;invoiceNumber:string;pdfUrl?:string;paidAt?:string;sent?:boolean;status?:string};
function pdf(url:string|undefined,label:string):ReactNode{
 if(!url)return null;
 return <a className="inline-flex min-h-10 items-center font-medium underline" href={url} target="_blank" rel="noopener noreferrer">{label}</a>;
}
/** Temporary historical-job review view: never expose editable documents or
 * financial actions while the old mutation paths are intentionally held. */
export function HistoricalFinancialPanel({quotes,invoices,error}:{quotes:HistoricalQuote[];invoices:HistoricalInvoice[];error?:string}){
 return <section className="flex flex-col gap-3 rounded-xl border border-slate-200 p-3" aria-label="Historical financial review">
  <p className="font-semibold" role="status">{error?"Financial records require review":"Historical financial records · read-only"}</p>
  {error?<p className="text-sm">{error}</p>:<>
   <p className="text-sm text-slate-600">Original PDFs are available below. Editing, sending and payment changes are held until the job is verified.</p>
   <h3 className="font-medium">Quotes</h3>
   {quotes.length?quotes.map(q=><div className="flex flex-col gap-1" key={q.pageId}><span>{q.quoteId} · {q.status||"Status not recorded"}</span><div className="flex flex-wrap gap-3">{pdf(q.pdfUrl,"Original PDF")}{pdf(q.pdf1Url,"Variation 1 PDF")}{pdf(q.pdf2Url,"Variation 2 PDF")}{pdf(q.aftercarePdfUrl,"Aftercare PDF")}{pdf(q.fencePdfUrl,"Fence PDF")}</div></div>):<p className="text-sm">No linked quote.</p>}
   <h3 className="font-medium">Invoices</h3>
   {invoices.length?invoices.map(i=><div className="flex flex-col gap-1" key={i.id}><span>{i.invoiceNumber}{i.status?` · ${i.status}`:""}</span>{pdf(i.pdfUrl,"Original PDF")}</div>):<p className="text-sm">No linked invoice.</p>}
  </>}
 </section>;
}
