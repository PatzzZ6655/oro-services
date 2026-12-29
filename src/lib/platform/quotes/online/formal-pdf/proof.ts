import type {OnlineQuoteStore} from "@/lib/platform/quotes/online/store";
import type {QuoteLinkRow} from "@/lib/platform/quotes/online/types";
import type {FormalPdfArtifact} from "./types";
import {createHash} from "node:crypto";
const hashBytes=(bytes:Uint8Array)=>createHash("sha256").update(bytes).digest("hex");
export function matchesFormalPdf(link:QuoteLinkRow,row:FormalPdfArtifact|null):row is FormalPdfArtifact{
  const proof=link.snapshot.formalPdf;
  return !!proof&&!!row&&row.quoteLinkId===link.id&&row.orgId===link.orgId&&row.business===link.business&&row.legalEntityId===link.legalEntityId&&
    row.snapshotHash===link.snapshotHash&&row.pdfSha256===proof.sha256&&row.sourceSha256===proof.sourceSha256&&
    row.bytes.length>=100&&row.bytes.length<=5*1024*1024&&hashBytes(row.bytes)===proof.sha256;
}
export async function readVerifiedFormalPdf(link:QuoteLinkRow,store:OnlineQuoteStore):Promise<FormalPdfArtifact|null>{
  if(!store.readFormalPdf||!link.snapshot.formalPdf)return null;
  const row=await store.readFormalPdf(link.id);return matchesFormalPdf(link,row)?row:null;
}
