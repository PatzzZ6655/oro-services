import {formalReferenceExists,formalSourceOpen} from "@/lib/platform/quotes/online/formal-pdf/reference";
import {formalPdfSchemaReady} from "@/lib/platform/quotes/online/formal-pdf/schema";
import type {FormalPdfArtifact} from "@/lib/platform/quotes/online/formal-pdf/types";
import type { Query } from "@/lib/jobs/queries";
import { queryTransactionRunner, runQueryTransaction } from "@/lib/platform/invoices/query-transaction";
import { asQuoteAcceptanceAudit, asQuoteLinkRow, asQuoteOtpChallenge } from "@/lib/platform/quotes/online/row";
import {
  CONSUME_OPEN_QUOTE_OTPS_SQL,
  INSERT_QUOTE_AUDIT_SQL,
  INSERT_QUOTE_LINK_SQL,
  INSERT_QUOTE_OTP_SQL,
  SELECT_LATEST_QUOTE_OTP_SQL,
  SELECT_QUOTE_AUDIT_SQL,
  SELECT_QUOTE_LINK_BY_HASH_SQL,
  SELECT_QUOTE_LINK_BY_ID_SQL,
  UPDATE_QUOTE_LINK_SQL,
  UPDATE_QUOTE_OTP_SQL,
} from "@/lib/platform/quotes/online/sql";
import type { OnlineQuoteStore } from "@/lib/platform/quotes/online/store";
import type { QuoteAcceptanceAudit, QuoteLinkRow, QuoteOtpChallenge } from "@/lib/platform/quotes/online/types";

export function createSqlOnlineQuoteStore(query: Query, options: { locked?:boolean; orgId?:string; requireTransaction?:boolean; formalPdf?:boolean } = {}): OnlineQuoteStore {
  const locked = options.locked === true;
  const scope = options.orgId;
  function assertWrite(row:{orgId:string}) {
    if (scope && row.orgId !== scope) throw new Error("Link organization mismatch.");
    if (options.requireTransaction && !locked) throw new Error("Link write requires a transaction.");
  }
  function scoped(sql:string, params:unknown[], lock=false): [string,unknown[]] {
    let statement=sql;
    const match=statement.match(/\b(?:ORDER BY|LIMIT)\b/i);
    if (scope && match?.index!==undefined) {
      statement=statement.slice(0,match.index)+"AND org_id = $"+(params.length+1)+"\n"+statement.slice(match.index);
      params=[...params,scope];
    }
    return [statement+(locked && lock?" FOR UPDATE":""),params];
  }
  async function update(sql:string,params:unknown[]) {
    if(!scope) { await query(sql,params); return; }
    const rows=await query(sql+" AND org_id = $"+(params.length+1)+" RETURNING id", [...params,scope]);
    if(rows.length!==1) throw new Error("Link update was not applied.");
  }
  const transaction=queryTransactionRunner(query);
  return {
    ...(!locked && transaction ? {transaction: <T>(callback:(store:OnlineQuoteStore)=>Promise<T>)=>runQueryTransaction(query, async tx=>callback(createSqlOnlineQuoteStore(tx,{...options,locked:true})))} : {}),
    ...(options.formalPdf ? {
      async formalSourceOpen(row:QuoteLinkRow) {
        return locked&&row.orgId===(scope??"oro")&&!!row.jobId&&await formalSourceOpen(query,row.business,row.jobId,row.quoteId,row.snapshot.subtotalExGstCents);
      },
      async verifyFormalQuoteRef(ref) {
        return locked && await formalPdfSchemaReady(query) && await formalReferenceExists(query,ref,true);
      },
      async insertFormalPdf(row:FormalPdfArtifact) {
        assertWrite(row);
        await query(`INSERT INTO platform.quote_formal_pdfs(quote_link_id,org_id,legal_entity_id,business,snapshot_hash,pdf_sha256,source_sha256,source_doc_id,source_revision,pdf_bytes)
         VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,[row.quoteLinkId,row.orgId,row.legalEntityId,row.business,row.snapshotHash,row.pdfSha256,row.sourceSha256,row.sourceDocId,row.sourceRevision,row.bytes]);
      },
      async readFormalPdf(id:string):Promise<FormalPdfArtifact|null>{
        if(!locked||!await formalPdfSchemaReady(query))return null;
        const [row]=await query<Record<string,unknown>>(`SELECT * FROM platform.quote_formal_pdfs WHERE quote_link_id=$1 AND org_id=$2`,[id,scope??"oro"]);
        if(!row||!Buffer.isBuffer(row.pdf_bytes))return null;
        return {quoteLinkId:String(row.quote_link_id),orgId:String(row.org_id),legalEntityId:String(row.legal_entity_id),business:String(row.business),snapshotHash:String(row.snapshot_hash),pdfSha256:String(row.pdf_sha256),sourceSha256:String(row.source_sha256),sourceDocId:String(row.source_doc_id),sourceRevision:String(row.source_revision),bytes:row.pdf_bytes};
      },
    } : {}),
    async insertLink(row: QuoteLinkRow) {
      assertWrite(row);
      await query(INSERT_QUOTE_LINK_SQL, [
        row.id,
        row.orgId,
        row.legalEntityId,
        row.business,
        row.quoteId,
        row.jobId,
        row.tokenHash,
        row.status,
        row.recipientEmail,
        row.recipientName,
        row.expiresAt,
        row.withdrawnAt,
        row.withdrawnReason,
        JSON.stringify(row.snapshot),
        row.snapshotHash,
        row.publishedAt,
        row.acceptedAt,
        row.declinedAt,
        row.createdAt,
        row.updatedAt,
      ]);
    },
    async updateLink(row: QuoteLinkRow) {
      assertWrite(row);
      await update(UPDATE_QUOTE_LINK_SQL, [
        row.id,
        row.status,
        row.expiresAt,
        row.withdrawnAt,
        row.withdrawnReason,
        JSON.stringify(row.snapshot),
        row.snapshotHash,
        row.publishedAt,
        row.acceptedAt,
        row.declinedAt,
        row.updatedAt,
      ]);
    },
    async findLinkById(id: string) {
      const rows = await query<Record<string, unknown>>(...scoped(SELECT_QUOTE_LINK_BY_ID_SQL, [id], true));
      return rows[0] ? asQuoteLinkRow(rows[0]) : null;
    },
    async findLinkByTokenHash(tokenHash: string) {
      const rows = await query<Record<string, unknown>>(...scoped(SELECT_QUOTE_LINK_BY_HASH_SQL, [tokenHash], true));
      return rows[0] ? asQuoteLinkRow(rows[0]) : null;
    },
    async insertOtp(row: QuoteOtpChallenge) {
      assertWrite(row);
      await query(INSERT_QUOTE_OTP_SQL, [
        row.id,
        row.orgId,
        row.legalEntityId,
        row.business,
        row.quoteLinkId,
        row.email,
        row.codeHash,
        row.expiresAt,
        row.attempts,
        row.maxAttempts,
        row.consumedAt,
        row.lastSentAt,
        row.createdAt,
      ]);
    },
    async updateOtp(row: QuoteOtpChallenge) {
      assertWrite(row);
      await update(UPDATE_QUOTE_OTP_SQL, [
        row.id,
        row.attempts,
        row.consumedAt,
        row.lastSentAt,
        row.codeHash,
        row.expiresAt,
      ]);
    },
    async latestOtp(quoteLinkId: string, email: string) {
      const rows = await query<Record<string, unknown>>(...scoped(SELECT_LATEST_QUOTE_OTP_SQL, [quoteLinkId, email], true));
      return rows[0] ? asQuoteOtpChallenge(rows[0]) : null;
    },
    async consumeOpenOtps(quoteLinkId: string, nowIso: string) {
      if (options.requireTransaction && !locked) throw new Error("Link write requires a transaction.");
      await query(CONSUME_OPEN_QUOTE_OTPS_SQL+(scope?" AND org_id = $3":""), scope?[quoteLinkId,nowIso,scope]:[quoteLinkId,nowIso]);
    },
    async insertAudit(row: QuoteAcceptanceAudit) {
      assertWrite(row);
      await query(INSERT_QUOTE_AUDIT_SQL, [
        row.id,
        row.orgId,
        row.legalEntityId,
        row.business,
        row.quoteLinkId,
        row.action,
        row.signerName,
        row.signerEmail,
        row.poNumber,
        row.note,
        row.otpVerifiedAt,
        row.snapshotHash,
        row.ipHash,
        row.userAgent,
        row.createdAt,
      ]);
    },
    async listAudit(quoteLinkId: string) {
      const rows = await query<Record<string, unknown>>(...scoped(SELECT_QUOTE_AUDIT_SQL, [quoteLinkId], false));
      return rows.map(asQuoteAcceptanceAudit);
    },
  };
}
