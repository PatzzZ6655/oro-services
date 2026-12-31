import type { Query } from "@/lib/jobs/queries";
import type { Business } from "@/lib/jobs-app/types";
import { isFenceQuoteText } from "@/lib/jobs-app/doc-amount";
import { extractA9PdfText } from "@/lib/platform/invoices/a9-document-content";
import { quoteFiguresFromText } from "@/lib/jobs-app/quote-doc";
import { quoteStatusChip } from "@/lib/jobs-app/doc-list";
import { runQueryTransaction } from "@/lib/platform/invoices/query-transaction";
import { frozenFormalMutationBlocked } from "@/lib/platform/quotes/online/formal-pdf/mutation-guard";

type QuoteRef = { business: Business; jobId: string; pageId: string; number: string; docId: string };
type Target = { notion_id: string; job_id: string; document_id: string; amount: string | null; job_amount: string | null; quote_count: number | string; status: string | null };
type Pointer = {id:string;business:string;label:string;external_id:string|null;url:string|null};
type PdfUpdate = {id:string;url:string;issueDate:string};
export type ExplicitQuoteAmount = { ref: QuoteRef; target: Target; amount: string|null; pointers:Pointer[] };

async function exactTarget(query: Query, ref: QuoteRef, lock = false): Promise<Target | null> {
  if (!ref.pageId || !ref.jobId || !ref.number || !ref.docId) return null;
  const rows = await query<Target>(
    `SELECT q.notion_id,q.job_id,d.id AS document_id,q.quoted_amount_ex_gst::text AS amount,
       j.amount_ex_gst::text AS job_amount,q.status,
       (SELECT count(*) FROM platform.quotes other WHERE replace(other.job_id,'-','')=replace(q.job_id,'-','')
         AND other.business=q.business AND NOT coalesce(other.inactive,false)) AS quote_count
     FROM platform.quotes q
     JOIN platform.jobs j ON replace(j.notion_id,'-','')=replace(q.job_id,'-','') AND j.business=q.business
     JOIN platform.documents d ON replace(d.parent_id,'-','')=replace(q.notion_id,'-','') AND d.business=q.business
         AND d.parent_kind='quote' AND d.label='quote_doc'
     WHERE q.business=$1 AND replace(q.job_id,'-','')=replace($2,'-','')
       AND replace(q.notion_id,'-','')=replace($3,'-','') AND q.quote_number=$4
       AND d.external_id=$5 AND NOT coalesce(q.inactive,false)
       AND NOT EXISTS (SELECT 1 FROM platform.documents other
         WHERE other.external_id=$5 AND other.parent_kind='quote' AND other.id<>d.id)
     LIMIT 2${lock ? " FOR UPDATE OF q,j,d" : ""}`,
    [ref.business, ref.jobId, ref.pageId, ref.number, ref.docId],
  );
  return rows.length === 1 ? rows[0]! : null;
}

async function pdfPointers(query:Query, ref:QuoteRef, lock=false):Promise<Pointer[]>{
  const rows=await query<Pointer>(`SELECT id,business,label,external_id,url FROM platform.documents
    WHERE parent_kind='quote' AND replace(parent_id,'-','')=replace($1,'-','') AND label=ANY(ARRAY['quote_pdf','quote_url'])
    ORDER BY label,id${lock?" FOR UPDATE":""}`,[ref.pageId]);
  if(rows.some(row=>row.business!==ref.business)||new Set(rows.map(row=>row.label)).size!==rows.length)throw Error("The quote PDF pointers conflict. Nothing was changed.");
  return rows;
}

/** Save a newly copied draft Doc in Neon itself rather than a retired backup.
 * If an earlier request already attached a Doc, it may not be silently replaced. */
export async function saveNativeQuoteDraftDoc(query:Query,ref:QuoteRef):Promise<boolean>{
  return runQueryTransaction(query,async tx=>{
    const rows=await tx<{notion_id:string}>(`SELECT q.notion_id FROM platform.quotes q JOIN platform.jobs j ON j.notion_id=q.job_id AND j.business=q.business
       WHERE q.business=$1 AND replace(q.job_id,'-','')=replace($2,'-','') AND replace(q.notion_id,'-','')=replace($3,'-','')
         AND q.quote_number=$4 AND NOT coalesce(q.inactive,false) LIMIT 2 FOR UPDATE OF q`,[ref.business,ref.jobId,ref.pageId,ref.number]);
    if(rows.length!==1||!ref.docId||await frozenFormalMutationBlocked(tx,ref))return false;
    const pointers=await tx<Pointer>(`SELECT id,business,label,external_id,url FROM platform.documents WHERE parent_kind='quote'
      AND replace(parent_id,'-','')=replace($1,'-','') AND label='quote_doc' FOR UPDATE`,[ref.pageId]);
    if(pointers.length)return pointers.length===1&&pointers[0]?.business===ref.business&&pointers[0]?.external_id===ref.docId;
    const collision=await tx("SELECT id FROM platform.documents WHERE external_id=$1 AND parent_kind='quote'",[ref.docId]);
    if(collision.length)return false;
    const inserted=await tx<{id:string}>(`INSERT INTO platform.documents(id,business,parent_kind,parent_id,label,external_id,url)
      VALUES($1,$2,'quote',$3,'quote_doc',$4,$5) ON CONFLICT(id) DO NOTHING RETURNING id`,
      [rows[0]!.notion_id+":quote_doc",ref.business,rows[0]!.notion_id,ref.docId,"https://docs.google.com/document/d/"+ref.docId+"/edit"]);
    return inserted.length===1;
  });
}

/** Only explicit, singular total labels are financial evidence. Never
 * treat a deposit, hourly rate, option or generic GST line as the total. */
function fixedTotal(text: string): string | null {
  if (isFenceQuoteText(text)) return null;
  const total=(which: "excl" | "incl")=>{
    const label = new RegExp("^Estimated Total\\s*\\(" + which + "\\.?\\s*GST\\)\\s*:?\\s*", "i");
    const lines=text.split(/\r?\n/).map(line=>line.trim()).filter(Boolean);
    const indices=lines.flatMap((line,index)=>label.test(line)?[index]:[]);
    if(indices.length!==1)return null;
    const index=indices[0]!;
    const remainder=lines[index]!.replace(label,"") || lines[index+1] || "";
    const found=/^\$\s*([0-9,]+(?:\.\d{1,2})?)$/.exec(remainder);
    if(!found)return null;
    const number=Number(found[1]!.replace(/,/g,""));
    return number>0&&Number.isFinite(number)?Math.round(number*100):null;
  };
  const ex=total("excl"), inc=total("incl");
  if(ex===null||inc===null)return null;
  if(inc!==ex+Math.round(ex/10)) throw new Error("The including and excluding GST figures disagree. Check the quote before updating.");
  return (ex/100).toFixed(2);
}

/** One explicit Update can change one independently identified quote. */
export async function prepareExplicitQuoteAmount(query: Query, ref: QuoteRef, text: string, documentNumber: string): Promise<ExplicitQuoteAmount> {
  const target = await exactTarget(query, ref);
  if (!target || documentNumber !== ref.number) throw new Error("The quote, document and job could not be matched exactly.");
  if(["Accepted","Rejected"].includes(quoteStatusChip(target.status??"")))throw Error("The quotation has already been decided. Use a variation instead.");
  if(await frozenFormalMutationBlocked(query,ref))throw Error("The issued quotation is frozen.");
  const amount=fixedTotal(text);
  return { ref, target, amount, pointers:await pdfPointers(query,ref) };
}

/** Validate the exact bytes we are about to upload, before any file is replaced. */
export async function verifyExplicitQuotePdf(prepared:ExplicitQuoteAmount,bytes:Uint8Array):Promise<void>{
  const text=await extractA9PdfText(bytes);
  if(quoteFiguresFromText(text).quoteId!==prepared.ref.number||(prepared.amount!==null&&fixedTotal(text)!==prepared.amount)){
    throw new Error("The exported PDF does not match the verified quotation total.");
  }
}

/** Recheck source and previous value after PDF generation. Never write through
 * a passive list request. A job total is only a safe propagation when this is
 * the sole active quote and its prior total agrees. */
export async function commitExplicitQuoteAmount(query: Query, prepared: ExplicitQuoteAmount, pdf?:PdfUpdate): Promise<boolean> {
  return runQueryTransaction(query, async tx => {
    const { ref, target, amount } = prepared;
    const current = await exactTarget(tx, ref, true);
    if (!current || current.notion_id !== target.notion_id || current.document_id !== target.document_id ||
        current.amount !== target.amount || current.status!==target.status || await frozenFormalMutationBlocked(tx, ref)) return false;
    const pointers=await pdfPointers(tx,ref,true);
    if(JSON.stringify(pointers)!==JSON.stringify(prepared.pointers))return false;
    if(pdf){
      if(!/^[A-Za-z0-9_-]{10,}$/.test(pdf.id)||pdf.url!=="https://drive.google.com/file/d/"+pdf.id+"/view"||!/^\d{4}-\d{2}-\d{2}$/.test(pdf.issueDate))return false;
      if((await tx("SELECT id FROM platform.documents WHERE external_id=$1 OR url=$2",[pdf.id,pdf.url])).length)return false;
      for(const label of ["quote_pdf","quote_url"]){
        const before=pointers.find(row=>row.label===label);
        const external=label==="quote_pdf"?pdf.id:null;
        const wrote=before
          ? await tx<{id:string}>(`UPDATE platform.documents SET external_id=$2,url=$3,copied_at=now() WHERE id=$1 AND business=$4 RETURNING id`,[before.id,external,pdf.url,ref.business])
          : await tx<{id:string}>(`INSERT INTO platform.documents(id,business,parent_kind,parent_id,label,external_id,url)
              VALUES($1,$2,'quote',$3,$4,$5,$6) ON CONFLICT(id) DO NOTHING RETURNING id`,[target.notion_id+":"+label,ref.business,target.notion_id,label,external,pdf.url]);
        if(wrote.length!==1)throw Error("The quote PDF pointer was not stored.");
      }
      const status=await tx<{notion_id:string}>(`UPDATE platform.quotes SET status='Quote Pending Approve',issue_date=$2 WHERE notion_id=$1 RETURNING notion_id`,[target.notion_id,pdf.issueDate]);
      if(status.length!==1)throw Error("The quote status could not be stored.");
    }
    if (amount===null || current.amount === amount) return true;
    const updated = await tx<{ notion_id: string }>(
      "UPDATE platform.quotes SET quoted_amount_ex_gst=$2 WHERE notion_id=$1 AND quoted_amount_ex_gst IS NOT DISTINCT FROM $3::numeric RETURNING notion_id",
      [target.notion_id, amount, target.amount],
    );
    if (updated.length !== 1) throw Error("The quote amount was not stored.");
    if (Number(current.quote_count) === 1 && (current.job_amount === null || current.job_amount === current.amount)) {
      await tx("UPDATE platform.jobs SET amount_ex_gst=$2 WHERE notion_id=$1 AND amount_ex_gst IS NOT DISTINCT FROM $3::numeric", [current.job_id, amount, current.job_amount]);
    }
    return true;
  });
}
