import type { Business } from "@/lib/jobs-app/types";
import { exportOriginalFormalQuotePdf } from "@/lib/platform/billing/quote-pdf";
import { quotePdfFileName, recentQuoteFolder, type QuotePdfReplace } from "@/lib/platform/drive/quote-pdf";

/** The Neon-only Update uploads a separately verified new PDF. It does not
 * enumerate or trash previous files: the authoritative transaction may still
 * fail, and previously issued copies must remain available. */
export async function createVerifiedNativeQuotePdf(input:{
  token:string;docId:string;title:string;business:Business;
  verifyExport:(bytes:Uint8Array)=>Promise<void>;fetchImpl?:typeof fetch;
}):Promise<QuotePdfReplace>{
  const fetchImpl=input.fetchImpl??fetch;
  const fileName=quotePdfFileName(input.title);
  if(!fileName)throw Error("The quote document has no title.");
  const bytes=await exportOriginalFormalQuotePdf(input.docId,fetchImpl,input.token);
  await input.verifyExport(bytes);
  const boundary="oroquote-"+crypto.randomUUID();
  const metadata=JSON.stringify({name:fileName,parents:[recentQuoteFolder[input.business]],mimeType:"application/pdf"});
  const head=new TextEncoder().encode(`--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${metadata}\r\n--${boundary}\r\nContent-Type: application/pdf\r\n\r\n`);
  const tail=new TextEncoder().encode(`\r\n--${boundary}--`);
  const body=new Uint8Array(head.length+bytes.length+tail.length);
  body.set(head);body.set(bytes,head.length);body.set(tail,head.length+bytes.length);
  const response=await fetchImpl("https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&supportsAllDrives=true&fields=id,webViewLink",{
    method:"POST",headers:{authorization:`Bearer ${input.token}`,"content-type":`multipart/related; boundary=${boundary}`},body,signal:AbortSignal.timeout(30000),
  });
  if(!response.ok)throw Error("The new PDF was not saved.");
  const saved=await response.json() as {id?:unknown};
  if(typeof saved.id!=="string"||!/^[A-Za-z0-9_-]{10,150}$/.test(saved.id))throw Error("The new PDF was not saved with a valid file ID.");
  return {fileId:saved.id,webViewLink:`https://drive.google.com/file/d/${saved.id}/view`,fileName,trashed:0,retained:0};
}
