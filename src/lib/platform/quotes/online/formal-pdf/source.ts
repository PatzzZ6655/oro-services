import {createHash} from "node:crypto";
import {extractA9PdfText} from "@/lib/platform/invoices/a9-document-content";
import {invoiceEditorEntity} from "@/lib/platform/invoices/editor/entities";
import {dollarsToCents,gstOnCents} from "@/lib/platform/service-catalogue/money";
import {exportOriginalFormalQuotePdf,readQuoteDocText} from "@/lib/platform/billing/quote-pdf";
import type {Business} from "@/lib/jobs-app/types";
import type {MintQuoteLinkInput} from "@/lib/platform/quotes/online/service";

export type FormalSource={docId:string;revision:string;sourceSha256:string;pdfSha256:string;bytes:Buffer;input:MintQuoteLinkInput};
export type FormalQuoteRef={business:Business;jobId:string;quoteId:string;docId:string;recipientEmail:string;expectedExCents?:number;sourceSha256?:string;sourceRevision?:string};
export const hashBytes=(bytes:Uint8Array|string)=>createHash("sha256").update(bytes).digest("hex");
/** Google Docs exports Font private-use glyphs for these four verified punctuation
 * marks in both original brand templates. Map exactly those; all other glyphs and
 * textual amounts/terms must remain identical. Bullets are native list style, not
 * source text, and are the only cosmetic marker ignored. */
function canonicalText(text:string){
 return text.normalize("NFC").replace(/\ue092/g,":").replace(/\ue088/g,"-").replace(/\ue081/g,"(").replace(/\ue082/g,")").replace(/[\s\u200b\u00ad•]/gu,"");
}
function fail():never{throw new Error("The formal quotation could not be verified as a single-price document. Keep using the existing PDF/manual quote workflow.")}
function oneMatch(t:string,re:RegExp):string{const m=[...t.matchAll(re)];if(m.length!==1||!m[0]?.[1])return fail();return m[0][1].trim()}
function brandDigits(value:string){return value.replace(/\D/g,"")}
function expiryMelbourne(date:string):string{
  if(!/^\d{4}-\d{2}-\d{2}$/.test(date))return fail();
  const dt=new Date(date+"T12:00:00Z");if(!Number.isFinite(dt.getTime())||dt.toISOString().slice(0,10)!==date)return fail();
  // First instant of next Melbourne day, not browser locale. Iterate from UTC midnight.
  const next=new Date(date+"T00:00:00Z");next.setUTCDate(next.getUTCDate()+1);
  const target=next.toISOString().slice(0,10);
  const fmt=new Intl.DateTimeFormat("en-CA",{timeZone:"Australia/Melbourne",year:"numeric",month:"2-digit",day:"2-digit"});
  const local=(ms:number)=>{const p=fmt.formatToParts(new Date(ms));return [p.find(x=>x.type==="year")!.value,p.find(x=>x.type==="month")!.value,p.find(x=>x.type==="day")!.value].join("-")};
  let lo=next.getTime()-24*3600000,hi=next.getTime()+24*3600000;
  while(hi-lo>1){const mid=Math.floor((lo+hi)/2);if(local(mid)>=target)hi=mid;else lo=mid}
  return new Date(hi).toISOString();
}
/** Derive the online summary exclusively from the finalized formal source.
 * Unknown range/option/time-rate/variation/side template stays in legacy/manual workflow. */
export function formalSnapshotInput(ref:FormalQuoteRef,text:string,now=new Date()):MintQuoteLinkInput{
  const t=text.replace(/\r/g,"").trim();
  if(t.length<100||t.length>80000||/\{\{|\}\}|\b(?:customer_name|property_address|quote_number|issue_date|valid_until|stimated_total|Amount_estimate|variation_threshold)\b/i.test(t))return fail();
  if(/\b(?:OPTION\s*[12AB]|VARIATION TO QUOTE|BOUNDARY FENCE|AFTERCARE PROGRAM MEMBER|time.and.materials|estimated duration|subsequent hourly rate)\b/i.test(t))return fail();
  if(!/^[A-Za-z0-9_-]{10,150}$/.test(ref.docId)||!ref.jobId||!/^([^\s@]+)@([^\s@]+\.[^\s@]+)$/.test(ref.recipientEmail))return fail();
  const expected=ref.business==="emoro"?/^EMB_Q_\d{4,}$/:/^EMP_Q_\d{4,}$/;
  if(!expected.test(ref.quoteId)||oneMatch(t,/^Quote No:\s*(\S+)\s*$/gmi)!==ref.quoteId)return fail();
  const entity=invoiceEditorEntity(ref.business);
  const abn=oneMatch(t,/\bABN\s*:?\s*([\d ]{11,20})/gi);
  if(brandDigits(abn)!==brandDigits(entity.abn)||!t.toLowerCase().includes(entity.email.toLowerCase()))return fail();
  const address=oneMatch(t,/^Property Address:\s*(.+)$/gmi);
  const customer=oneMatch(t,/^QUOTATION DETAILS\s*\n([^\n]+)\nProperty Address:/gmi);
  const date=oneMatch(t,/^Valid Until:\s*(\d{4}-\d{2}-\d{2})\s*$/gmi);
  const issue=oneMatch(t,/^Date Issued:\s*(\d{4}-\d{2}-\d{2})\s*$/gmi);
  if(!Number.isFinite(Date.parse(issue))||issue>date)return fail();
  const expiresAt=expiryMelbourne(date);if(Date.parse(expiresAt)<=now.getTime())return fail();
  const ex=dollarsToCents(oneMatch(t,/^Estimated Total\s*\(excl\. GST\)\s*:?\s*\$\s*([0-9,]+(?:\.\d{1,2})?)\s*$/gmi));
  const inc=dollarsToCents(oneMatch(t,/^Estimated Total\s*\(incl\. GST\)\s*:?\s*\$\s*([0-9,]+(?:\.\d{1,2})?)\s*$/gmi));
  if(![ex,inc].every(Number.isSafeInteger)||ex<=0||inc!==ex+gstOnCents(ex))return fail();
  const scope=oneMatch(t,/^SERVICE OVERVIEW\s*\n([\s\S]+?)(?=^SCOPE OF WORKS\s*$)/gmi);
  if(!scope||scope.length>4000||address.length>300||customer.length>200)return fail();
  const headings=/(^)(SERVICE OVERVIEW|SCOPE OF WORKS|INCLUSIONS|EXCLUSIONS|PRICING|PAYMENT SCHEDULE|QUALITY ASSURANCE|NOTES)\s*$/gmi;
  const matches=[...t.matchAll(headings)];
  const labels:Record<string,string>={"SCOPE OF WORKS":"Scope of works",INCLUSIONS:"Inclusions",EXCLUSIONS:"Exclusions","PAYMENT SCHEDULE":"Payment schedule","QUALITY ASSURANCE":"Quality assurance",NOTES:"Notes"};
  const seen=new Set<string>();const sections:{heading:string;text:string}[]=[];
  for(let i=0;i<matches.length;i++){
    const m=matches[i]!,heading=labels[m[2]!.toUpperCase()];if(!heading)continue;
    if(seen.has(heading))return fail();seen.add(heading);
    const body=t.slice(m.index!+m[0].length,matches[i+1]?.index??t.length).trim();
    if(body.length>12000)return fail();if(body)sections.push({heading,text:body});
  }
  return {business:ref.business,quoteId:ref.quoteId,quoteNumber:ref.quoteId,jobId:ref.jobId,recipientEmail:ref.recipientEmail,customerName:customer,address,scopeItems:[scope],formalDetails:{issueDate:issue,sections},
    lineItems:[{label:"Formal quotation total (see PDF for full scope and conditions)",amountExGstCents:ex,gstCents:inc-ex,amountIncGstCents:inc}],
    termsSummary:"The attached formal quotation PDF contains the complete scope, pricing basis, payment schedule, exclusions and terms. Review the PDF before accepting; the online summary does not replace it.",expiresAt};
}
function revision(doc:unknown):string{const rev=(doc as {revisionId?:unknown}|null)?.revisionId;return typeof rev==="string"&&rev.length>0&&rev.length<=512?rev:fail()}
/** Original Docs revision must be identical before/after the native Drive export.
 * Exact normalized text equality rejects missing, altered or reordered terms/totals.
 * It is intentionally strict; unsupported output remains available via legacy PDF. */
export async function prepareFormalSource(ref:FormalQuoteRef,token:string,fetchImpl:typeof fetch=fetch,now=new Date()):Promise<FormalSource>{
  const before=await readQuoteDocText(ref.docId,fetchImpl,token);
  const rev=revision(before.doc);
  const input=formalSnapshotInput(ref,before.text,now);
  const bytes=Buffer.from(await exportOriginalFormalQuotePdf(ref.docId,fetchImpl,token));
  const after=await readQuoteDocText(ref.docId,fetchImpl,token);
  if(revision(after.doc)!==rev||before.text!==after.text)return fail();
  const extracted=await extractA9PdfText(bytes);
  if(canonicalText(extracted)!==canonicalText(before.text))return fail();
  // Forwardable document must not embed an authorizing online token or OTP.
  if(/\/q\/[A-Za-z0-9_-]{30,}|\/api\/q\//i.test(extracted))return fail();
  const sourceSha256=hashBytes(before.text),pdfSha256=hashBytes(bytes);
  input.formalPdf={sha256:pdfSha256,sourceSha256};
  return {docId:ref.docId,revision:rev,sourceSha256,pdfSha256,bytes,input};
}
