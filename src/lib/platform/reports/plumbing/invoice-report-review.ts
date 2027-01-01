import type { Business } from "@/lib/jobs-app/types";
import { canonicalJson, sha256Hex } from "@/lib/platform/quotes/online/hash";
import { readVerifiedDualAttachments, type DurableAttachmentStore } from "@/lib/platform/gmail-production/attachment-store";
import type { VerifiedInvoiceReportBundle } from "@/lib/platform/reports/plumbing/verified-invoice-bundle";

export type PreparedReportPair = Extract<VerifiedInvoiceReportBundle,{ok:true}>;
export function invoiceReportEmailReviewHash(input: {
  pair: PreparedReportPair; business: Business; recipient: string; subject: string; text: string; fieldOrigin?:{attendanceDate:string;revision:number};
}): string {
  return sha256Hex(canonicalJson({ pairReviewHash: input.pair.reviewHash, business: input.business, recipient: input.recipient.trim().toLowerCase(), subject: input.subject, text: input.text, ...(input.fieldOrigin?{fieldOrigin:input.fieldOrigin}:{}) }));
}

/** Caller must authenticate, revalidate the reviewed pair, confirm the email and
 * claim the existing send-family barrier before persisting. No transport here. */
export async function storeReviewedReportPair(input: {
  store: DurableAttachmentStore; orgId: string; business: Business; pair: PreparedReportPair;
}): Promise<Awaited<ReturnType<typeof readVerifiedDualAttachments>>> {
  const tax = input.pair.attachments.find(attachment => attachment.kind === "tax_invoice");
  const report = input.pair.attachments.find(attachment => attachment.kind === "companion");
  if (input.pair.attachments.length !== 2 || !tax || !report || tax.storeKey !== report.storeKey || tax.sha256 === report.sha256) return {ok:false,reason:"attachment_missing"};
  try {
    for (const item of [tax,report]) await input.store.put({...item,orgId:input.orgId,business:input.business});
    return readVerifiedDualAttachments({store:input.store,orgId:input.orgId,business:input.business,storeKey:tax.storeKey,taxSha256:tax.sha256,companionSha256:report.sha256});
  } catch { return {ok:false,reason:"attachment_store_failed"}; }
}
