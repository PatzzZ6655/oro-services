import { createHash } from "node:crypto";
import { extractA9DocsText,extractA9PdfText } from "./a9-document-content";
import { assertCatalogueAmountTable } from "./catalogue-amount-table";
import type { PriceSnapshot } from "@/lib/platform/service-catalogue/library";

const sha=(bytes:Uint8Array|string)=>createHash("sha256").update(bytes).digest("hex");
const revision=(doc:unknown)=>{const id=(doc as {revisionId?:unknown})?.revisionId;if(typeof id!=="string"||!id)throw new Error("Source document revision unavailable.");return id;};
/** Same narrow cosmetic equivalence as existing formal quote PDF source proof.
 * No normalization of digits, words, amounts or order. */
const canonical=(text:string)=>text.normalize("NFC").replace(/\ue092/g,":").replace(/\ue088/g,"-").replace(/\ue081/g,"(").replace(/\ue082/g,")").replace(/[\s\u200b\u00ad•]/gu,"");

export function assertCataloguePdfText(source:string,pdfText:string):void {
 if(!source.trim()||!pdfText.trim()||canonical(source)!==canonical(pdfText))throw new Error("Exported PDF does not exactly match the reviewed invoice text.");
}

/** Read-only byte proof. No PDF upload, replacement, send, or state mutation.
 * The caller supplies a verified original Doc and native export; the export
 * may become a durable delivery artifact only after the stored hash is verified. */
export async function prepareCatalogueInvoicePdfProof(input:{
 docId:string;snapshot:PriceSnapshot;reviewHash:string;read:()=>Promise<unknown>;
 exportOriginal:()=>Promise<Uint8Array>;verifyIdentity:(doc:unknown)=>void;
 extractPdfText?:(bytes:Uint8Array)=>Promise<string>;
}):Promise<{docId:string;sourceRevision:string;sourceSha256:string;pdfSha256:string;reviewHash:string;bytes:Uint8Array}>{
 if(!/^[a-f0-9]{64}$/.test(input.reviewHash)||!input.docId.trim())throw new Error("Invalid reviewed invoice source.");
 const before=await input.read();input.verifyIdentity(before);assertCatalogueAmountTable(before,input.snapshot);
 const beforeId=(before as {documentId?:unknown})?.documentId;
 if(beforeId!==input.docId)throw new Error("Invoice source document identity changed.");
 const text=extractA9DocsText(before),rev=revision(before);
 const bytes=Uint8Array.from(await input.exportOriginal());
 if(bytes.length<4||bytes.length>26214400||bytes[0]!==0x25||bytes[1]!==0x50||bytes[2]!==0x44||bytes[3]!==0x46)throw new Error("Invalid original PDF export.");
 const after=await input.read();input.verifyIdentity(after);assertCatalogueAmountTable(after,input.snapshot);
 if((after as {documentId?:unknown})?.documentId!==input.docId||revision(after)!==rev||extractA9DocsText(after)!==text)throw new Error("Invoice changed during PDF export.");
 const pdfText=await (input.extractPdfText??extractA9PdfText)(bytes);
 assertCataloguePdfText(text,pdfText);
 return {docId:input.docId,sourceRevision:rev,sourceSha256:sha(text),pdfSha256:sha(bytes),reviewHash:input.reviewHash,bytes};
}
