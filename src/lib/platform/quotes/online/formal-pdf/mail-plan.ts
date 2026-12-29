import nodemailer from "nodemailer";
import {quoteReply} from "@/lib/platform/billing/quote-mail";
import {emailBodyHtml} from "@/lib/email-signature";
import {quoteTokenLookupHash} from "@/lib/platform/quotes/online/token";
import type {QuoteLinkRow} from "@/lib/platform/quotes/online/types";
import type {FormalPdfArtifact} from "./types";
import {matchesFormalPdf} from "./proof";
import {QUOTE_PUBLIC_DECISION_ENABLED} from "../decision-mode";

export function planFormalPairMail(link:QuoteLinkRow,artifact:FormalPdfArtifact,token:string){
 if(!matchesFormalPdf(link,artifact)||quoteTokenLookupHash(token)!==link.tokenHash||link.status!=="published")throw new Error("Formal PDF/link mismatch");
 const onlineUrl="https://www.orosvc.com/q/"+encodeURIComponent(token);
 const mail=quoteReply({company:link.business,kind:"formal",address:link.snapshot.address,subject:"Quote "+link.quoteId});
 const prompt=(QUOTE_PUBLIC_DECISION_ENABLED?"Review and confirm the quotation online: ":"View the quotation online: ")+onlineUrl;
 const text=mail.text.replace("Happy to book it in once you're happy with it.",prompt+(QUOTE_PUBLIC_DECISION_ENABLED?"":"\nPlease reply with your approval or purchase order.")+"\n\nHappy to book it in once you're happy with it.");
 const plainHtml=emailBodyHtml(text,link.business);
 const button=`<a href="${onlineUrl}" rel="noopener noreferrer" style="display:inline-block;background:#17222d;color:#ffffff;text-decoration:none;padding:11px 17px;border-radius:6px;font-weight:600">${QUOTE_PUBLIC_DECISION_ENABLED?"View &amp; Accept Quotation":"View quotation"}</a><br><span style="font-size:12px;color:#64748b">Or open: ${onlineUrl}</span>`;
 const html=plainHtml.replace(prompt,button);
 if(html===plainHtml)throw new Error("Quotation button unavailable");
 const filename=link.snapshot.quoteNumber.replace(/[^A-Za-z0-9_-]/g,"").slice(0,80)+".pdf";
 return {to:link.recipientEmail,from:{name:link.snapshot.tradingName,address:link.snapshot.email},subject:mail.subject,text,html,onlineUrl,
   attachment:{filename,content:Buffer.from(artifact.bytes),contentType:"application/pdf",contentDisposition:"attachment" as const}};
}
/** Local stream transport only. Never SMTP/Gmail, never transmits a message.
 * X-Unsent is a draft hint; some mail clients do not support opening EML as a draft. */
export async function renderFormalPairEml(link:QuoteLinkRow,artifact:FormalPdfArtifact,token:string):Promise<Buffer>{
 const mail=planFormalPairMail(link,artifact,token);
 const transport=nodemailer.createTransport({streamTransport:true,buffer:true,newline:"windows"});
 try{
   const result=await transport.sendMail({from:mail.from,to:mail.to,subject:mail.subject,text:mail.text,html:mail.html,attachments:[mail.attachment],headers:{"X-Unsent":"1"}});
   if(!Buffer.isBuffer(result.message))throw new Error("Could not prepare email draft");
   return result.message;
 }finally{transport.close()}
}
