/** Read-only guidance. Never mutate a job, quote, invoice, or its payment evidence. */
export type QuoteProgress = "" | "none" | "draft" | "sent" | "accepted" | "variation" | "review";
export type InvoiceProgress = "" | "none" | "draft" | "sent" | "paid" | "partial" | "review";
export type QuoteRow={quoteId?:string;status?:string;decisionStatus?:string};
export type InvoiceRow={invoiceNumber?:string;invoiceType?:string;paidAt?:string;sent?:boolean;status?:string;documentStatus?:string;paymentStatus?:string};

function key(value?:string):string{return (value??"").trim().toLowerCase().replace(/[_\s]+/g," ");}
const excluded=/^(?:void(?:ed)?|superseded|withdrawn|cancelled|rejected|quote rejected(?: webhook)?|declined|expired|refund|combined)$/;
function quoteRowState(row:QuoteRow):QuoteProgress|"inactive"{
  const states=[key(row.status),key(row.decisionStatus)].filter(Boolean);
  if(states.some(s=>excluded.test(s)))return states.some(s=>!excluded.test(s))?"review":"inactive";
  const map=(s:string):QuoteProgress=>/^(?:accepted|approved|quote approved(?: webhook)?)$/.test(s)?"accepted":
    /^(?:sent|published|quote pending approve|quote pending approval|pending approval|quote sent)$/.test(s)?"sent":
    /^(?:draft|quote created|quote draft)$/.test(s)?"draft":
    /^(?:variation(?: [12])?|aftercare)$/.test(s)?"variation":"review";
  const mapped=[...new Set(states.map(map))];
  return mapped.length===1?mapped[0]!:"review";
}
/** A variation switch is authorization to use a tool, not a document state. Base acceptance
 * cannot certify a subsequent variation. Different active quotes are not silently ranked. */
export function quoteProgress(jobStatus:string,rows:readonly QuoteRow[]):QuoteProgress{
  if(/^variation\s+[12]$/i.test(jobStatus.trim()))return "review";
  const active=rows.map(quoteRowState).filter(s=>s!=="inactive");
  if(!active.length)return rows.length?"review":/quot|variation|awaiting approval/i.test(jobStatus)?"none":"";
  if(active.length!==1)return "review";
  return active[0]!;
}
const stagedType=/^(?:deposit|stage ?[12])$/;
function invoiceType(row:InvoiceRow):"stage"|"terminal"|"review"{
  const type=key(row.invoiceType);
  const suffix=/_(D|S1|S2|F)(?:_F)?$/i.exec((row.invoiceNumber??"").trim())?.[1]?.toUpperCase();
  const inferred=suffix?suffix==="F"?"terminal":"stage":null;
  if(/_(?:D|S1|S2)_F$/i.test(row.invoiceNumber??""))return "review";
  const declared=stagedType.test(type)?"stage":/^(?:general|final|fence)$/.test(type)?"terminal":!type?null:"review";
  if(declared==="review"||declared&&inferred&&declared!==inferred)return "review";
  // Blank is the original schema's general invoice convention only when no stage suffix exists.
  return declared??inferred??"terminal";
}
function validPaidDate(value:string):boolean{
  if(!/^\d{4}-\d{2}-\d{2}(?:$|T)/.test(value)||!Number.isFinite(Date.parse(value)))return false;
  const date=value.slice(0,10);
  return new Date(date+"T00:00:00.000Z").toISOString().slice(0,10)===date;
}
function inactiveInvoice(row:InvoiceRow):boolean{
  return [key(row.documentStatus),key(row.status)].some(s=>/^(?:void(?:ed)?|superseded|refund|combined|cancelled)$/.test(s));
}
/** A paid deposit alone is not a paid project. Any still-open active invoice wins over
 * earlier receipts, and contradictory/ambiguous documents remain review-only. */
export function invoiceProgress(rows:readonly InvoiceRow[]):InvoiceProgress{
  if(!rows.length)return "none";
  const active=rows.filter(row=>!inactiveInvoice(row));
  if(!active.length)return "review";
  const numbers=rows.map(row=>key(row.invoiceNumber)).filter(Boolean);
  if(new Set(numbers).size!==numbers.length)return "review";
  if(rows.some(row=>inactiveInvoice(row)&&/^(?:paid)(?: |$)/.test(key(row.status))))return "review";
  if(active.some(row=>{
    const paidDate=(row.paidAt??"").trim();
    const paidLabel=/^paid(?: |$)/.test(key(row.status))||key(row.paymentStatus)==="paid";
    const canonicalUnpaid=/^(?:sent|send|draft|ready|overdue|unpaid)(?: |$)/.test(key(row.status));
    return !row.invoiceNumber?.trim()||invoiceType(row)==="review"||key(row.status)==="bad debt"||
      (paidLabel&&!paidDate)||Boolean(paidDate)&&(!validPaidDate(paidDate)||
       canonicalUnpaid||/^(?:unpaid|partial|partially paid|written off)$/.test(key(row.paymentStatus)));
  }))return "review";
  const unpaid=active.filter(row=>!row.paidAt?.trim());
  if(unpaid.length>1)return "review";
  if(unpaid.length===1)return unpaid[0]?.sent?"sent":"draft";
  const terminals=active.filter(row=>invoiceType(row)==="terminal");
  return terminals.length>1?"review":terminals.length===1?"paid":"partial";
}
