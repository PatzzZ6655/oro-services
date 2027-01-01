import { splitInclusiveGst,centsToDollarString,dollarsToCents } from "@/lib/platform/service-catalogue/money";
export type DocumentAmount = {
  amountInc: string;
  amountEx: string;
  note: string;
  source: string;
  fenceQuote?: boolean;
};

export type DocumentAmountKind = "quote" | "invoice";

/** Bump when quote or invoice amount parsing changes so a stale cache row is read again. */
export const documentAmountParser = "fence-client-due-2";

export function documentAmountCacheSource(kind: "doc" | "pdf" | "none"): string {
  return `${kind}|${documentAmountParser}`;
}

export function documentAmountCacheCurrent(source: string): boolean {
  return source.trim().endsWith(`|${documentAmountParser}`);
}

const money = /\$\s*([\d,]+(?:\.\d+)?)/g;

function figures(text: string): string[] {
  const found: string[] = [];
  for (const match of text.matchAll(money)) {
    const amount = Number((match[1] ?? "").replace(/,/g, ""));
    if (Number.isFinite(amount) && amount > 0) found.push(amount.toFixed(2));
  }
  return found;
}

function figure(text: string): string {
  return figures(text)[0] ?? "";
}

function lineAmount(lines: readonly string[], label: RegExp): { amount: string; source: string } {
  const index = lines.findIndex((line) => label.test(line));
  if (index < 0) return { amount: "", source: "" };
  const onLine = figure(lines[index] ?? "");
  if (onLine) return { amount: onLine, source: lines[index] ?? "" };
  const next = figure(lines[index + 1] ?? "");
  return next ? { amount: next, source: `${lines[index]} ${lines[index + 1]}` } : { amount: "", source: "" };
}

function placeholder(text: string): boolean {
  return /\{\{|total_inc_gst|subtotal_ex_gst|gst_amount|balance_incl|deposit_total_incl|project_total_inc_gst/.test(text);
}

function moneyLabel(value: string): string {
  return new Intl.NumberFormat("en-AU", { style: "currency", currency: "AUD" }).format(Number(value));
}

/** A fence quotation, not a tax invoice. File names match an ordinary Emoro quote. */
export function isFenceQuoteText(text: string): boolean {
  return /quotation/i.test(text) && /boundary fence/i.test(text)&&/(?:cost sharing|total fence cost|property [ab] share|50\/50 staged payment)/i.test(text);
}

/** Fence quotes display the full project, but a Fence invoice may only read
 * its explicit Property A payable amount. Never fall back to the project total.
 * A conflicting due/share is a staged or unusual situation requiring review. */
export function isSharedFenceInvoiceText(text:string):boolean {
 return /tax invoice/i.test(text)&&/boundary fence/i.test(text)&&/(?:cost sharing|total fence cost|property a share|property a\s*[—–-].*?\(\d+%\)|amount due from our client)/i.test(text);
}
export function fenceClientInvoiceAmounts(text:string):{inc:string;ex:string;gst:string;source:string}|null {
 if(!isSharedFenceInvoiceText(text))return null;
 const lines=text.split(/\r?\n/).map(line=>line.trim()).filter(Boolean);
 const labeled=(label:RegExp)=>{
  const indexes=lines.flatMap((line,i)=>label.test(line)?[i]:[]);
  if(indexes.length>1)return {present:true,amount:"",source:""};
  if(!indexes.length)return {present:false,amount:"",source:""};
  const i=indexes[0]!;const match=lines[i]!.match(/\$\s*([0-9,]+(?:\.\d{1,2})?)(?:\s|$)/)||lines[i+1]?.match(/^\$\s*([0-9,]+(?:\.\d{1,2})?)\s*$/);
  try{const value=match?dollarsToCents(match[1]!):null;return {present:true,amount:value!==null&&value>=0?centsToDollarString(value):"",source:lines[i]!};}catch{return {present:true,amount:"",source:""};}
 };
 const due=labeled(/^amount due from our client\s*\(prop\. a\)/i),share=labeled(/^property a(?: share|\s*[—–-].*?\(\d+%\))/i);
 if(due.present&&!due.amount||share.present&&!share.amount||due.present&&share.present&&due.amount!==share.amount)return null;
 const chosen=due.present?due:share;if(!chosen.amount)return null;
 const value=splitInclusiveGst(dollarsToCents(chosen.amount));return {inc:chosen.amount,ex:centsToDollarString(value.amountExGstCents),gst:centsToDollarString(value.gstCents),source:chosen.source};
}

/** Source-based shared fence quote reader. Exact gross project total and both
 * agreed shares must reconcile. If stated ex-GST includes a discount, only
 * accept it when source arithmetic reconstructs the same inclusive total.
 * Never treat an inconclusive project/discount as a confirmed price. */
export function sharedFenceQuoteAmounts(text:string):{inc:string;ex:string;source:string}|null {
 if(!isFenceQuoteText(text))return null;
 const lines=text.split(/\r?\n/).map(line=>line.trim()).filter(Boolean);
 function row(label:RegExp){const hits=lines.flatMap((line,i)=>label.test(line)?[i]:[]);if(hits.length!==1)return null;const i=hits[0]!;const nums=figures(lines[i]!);return {line:lines[i]!,values:nums.length?nums:figures(lines[i+1]??"")};}
 const inc=row(/^(?:total fence cost|estimated total)\s*\(incl\.?\s*gst\)/i),ex=row(/^(?:total fence cost|estimated total)\s*\(excl\.?\s*gst\)/i),a=row(/^property a share/i),b=row(/^property b share/i);
 if(!inc||inc.values.length!==1||!a||a.values.length!==1||!b||b.values.length!==1||!ex)return null;
 const gross=dollarsToCents(inc.values[0]!);if(gross!==dollarsToCents(a.values[0]!)+dollarsToCents(b.values[0]!))return null;
 let statedEx:number;
 if(ex.values.length===1)statedEx=dollarsToCents(ex.values[0]!);
 else if(ex.values.length===2&&/-\s*\$.*discount/i.test(ex.line))statedEx=dollarsToCents(ex.values[0]!)-dollarsToCents(ex.values[1]!);
 else return null;
 const split=splitInclusiveGst(gross);if(statedEx!==split.amountExGstCents)return null;
 return {inc:centsToDollarString(gross),ex:centsToDollarString(statedEx),source:inc.line};
}

/** Reads the amount this document itself asks to be paid. Project totals and other stages stay unused. */
export function amountFromDocumentText(text: string, kind: DocumentAmountKind = "quote"): DocumentAmount {
  const lines = text.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
  const fenceQuote = kind === "quote" && isFenceQuoteText(text);
  const empty = { amountInc: "", amountEx: "", note: "", source: "", fenceQuote };
  if (lines.length === 0 || (placeholder(text) && !/\$\s*\d/.test(text))) return empty;
  if(kind==="invoice"&&isSharedFenceInvoiceText(text)){const verified=fenceClientInvoiceAmounts(text);return verified?{...empty,amountInc:verified.inc,amountEx:verified.ex,source:verified.source}:{...empty,note:"Fence client payable amount requires review"};}

  if(kind==="quote"&&fenceQuote){const verified=sharedFenceQuoteAmounts(text);return verified?{...empty,amountInc:verified.inc,amountEx:verified.ex,source:verified.source}:{...empty,note:"Fence quotation totals or cost shares require review"};}

  const optionAmounts = lines.flatMap((line) => {
    if (!/estimated total/i.test(line) || !/incl?\.?\s*gst/i.test(line)) return [];
    return figures(line);
  });
  if (optionAmounts.length >= 2) {
    const low = optionAmounts.reduce((best, item) => (Number(item) < Number(best) ? item : best));
    const high = optionAmounts.reduce((best, item) => (Number(item) > Number(best) ? item : best));
    if (low !== high) return { amountInc: "", amountEx: "", note: `${moneyLabel(low)}–${moneyLabel(high)} inc GST`, source: "Estimated Total option lines", fenceQuote };
  }

  const payable = [
    lineAmount(lines, /deposit total \(incl/i),
    lineAmount(lines, /amount due this stage/i),
    lineAmount(lines, /balance due \(incl/i),
    lineAmount(lines, /total \(incl\.?\s*gst\).*amount due|amount due.*total \(incl/i),
    lineAmount(lines, /estimated total \(incl?/i),
    lineAmount(lines, /total fence cost \(incl/i),
  ].find((item) => item.amount);
  const share = lineAmount(lines, /property a share/i);
  const chosen = !fenceQuote && share.amount && /fence/i.test(text) && /property a share/i.test(text) ? share : payable;
  const amountEx = lineAmount(lines, /deposit amount requested \(excl/i).amount
    || lineAmount(lines, /balance due \(excl/i).amount
    || lineAmount(lines, /total fence cost \(excl/i).amount
    || lineAmount(lines, /subtotal \(excl|estimated total \(excl/i).amount;
  if (chosen?.amount) return { amountInc: chosen.amount, amountEx, note: "", source: chosen.source, fenceQuote };
  if (optionAmounts[0]) return { amountInc: optionAmounts[0], amountEx, note: "", source: "Estimated Total", fenceQuote };
  const incGstLines = lines.filter((line) => /inc\.?\s*gst/i.test(line));
  const incGstAmounts = [...new Set(incGstLines.flatMap((line) => figures(line)))];
  if (incGstAmounts.length === 1) return { amountInc: incGstAmounts[0]!, amountEx, note: "", source: incGstLines.find((line) => figures(line).includes(incGstAmounts[0]!)) ?? "Inc GST line", fenceQuote };
  if (amountEx) return { amountInc: "", amountEx, note: "", source: "ex GST line", fenceQuote };
  return empty;
}

export function driveFileId(url: string): string {
  const match = url.match(/\/d\/([a-zA-Z0-9_-]+)/) || url.match(/[?&]id=([a-zA-Z0-9_-]+)/);
  return match?.[1] ?? "";
}

/** Stored quote amounts are excluding GST. Prefer a document ex-GST total, otherwise convert the inc-GST total. */
export function quotedAmountExFromDocument(amountInc: string, amountEx = ""): string {
  const stated = Number(amountEx.trim());
  if (amountEx.trim() && Number.isFinite(stated) && stated > 0) return stated.toFixed(2);
  const inc = Number(amountInc.trim());
  if (!Number.isFinite(inc) || inc <= 0) return "";
  return (inc / 1.1).toFixed(2);
}
