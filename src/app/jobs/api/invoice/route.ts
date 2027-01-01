import {catalogueDeliveryEnabled,readCatalogueReceiptProof,persistCatalogueReceipt,type CatalogueReceiptProof} from "@/lib/platform/invoices/catalogue-delivery-proof";
import { refreshCatalogueInvoicePdf } from "@/lib/platform/invoices/catalogue-pdf-refresh";
import { readStoredCatalogueDraft,catalogueInvoiceFigures } from "@/lib/platform/service-catalogue/stored-document";
import { invoiceDocJson } from "@/lib/platform/drive/invoice-template";
import { createReviewedCatalogueInvoice } from "@/lib/platform/service-catalogue/catalogue-invoice-create";
import { catalogueDocumentsLiveOn,assertLegacyCatalogueClear,reserveLegacyWithCatalogueGuard } from "@/lib/platform/service-catalogue/live-admission";
import { testBranchId } from "@/lib/platform/automations/types";
import { reportAgencyCompanyName } from "@/lib/platform/reports/plumbing/format";
import { fieldDraftSchemaStatus } from "@/lib/platform/reports/plumbing/field-draft-schema";
import { fieldDraftEnabled,listFieldDrafts,readFieldDraft,validAttendanceDate,type FieldDraftSummary } from "@/lib/platform/reports/plumbing/field-draft-store";
import { resolveFieldDraftIdentity } from "@/lib/platform/reports/plumbing/field-draft-identity";
import { neonOnlyOn } from "@/lib/platform/cutover/flags";
import {openN2FinancialScope,readN2InvoiceList} from "@/lib/platform/cutover/n2-financial-view";
import { invoiceNumberForJob, invoiceTypeLabel, invoiceTypes, isAmountLayout, isInvoiceType, isNotesMode, isQaChoice, type InvoiceTask } from "@/lib/jobs-app/invoice";
import { jobsJson, requireJobsUser } from "@/lib/jobs-app/guard";
import { attachPhotoFacts, libraryPrompt, suggestAdditions, type DraftSections } from "@/lib/jobs-app/draft-copy";
import { draftFormalInvoice, reviseInvoiceSections, suggestInvoiceEmailLine } from "@/lib/jobs-app/draft-ai";
import { englishInvoiceDictation, invoicePhotoDictation, invoicePhotoOptions, loadJobPhotoFacts } from "@/lib/jobs-app/photo-facts";
import { photoJobId,listBoundReportPhotoChoices,readBoundReportPhotos } from "@/lib/jobs-app/photo-drive";
import { platformWordingLibrary } from "@/lib/jobs-app/wording-library";
import { invoiceContext, invoiceCreate, invoiceDraft } from "@/lib/jobs-app/webhooks";
import { isBusiness } from "@/lib/jobs-app/types";
import { scheduleBillingTee } from "@/lib/platform/billing/schedule";
import { isBillingTestJob } from "@/lib/platform/billing/gate";
import { invoiceDraftTasks, parseEmailQuoteJson } from "@/lib/platform/billing/quote-flow";
import { loadJob, patchJob } from "@/lib/jobs-app/job-record";
import { invoiceCarryBrief, invoiceModulesOff, invoiceTemplateId, invoiceTypeChoice, melbourneIssueDate, priorStageHint, templateNameMatches, type InvoiceModules } from "@/lib/platform/billing/invoice-copy";
import { a10Enabled, selectA10Template, verifyA10Template } from "@/lib/platform/invoices/a10-production-template";
import { createTestGeneralInvoice, loadStageSchedule } from "@/lib/platform/drive/invoice-template";
import { runBillingTee } from "@/lib/platform/billing/tee";
import { isDepartStyleTestJob } from "@/lib/jobs-app/leave-test";
import { invoiceLive, invoiceModuleOpen } from "@/lib/platform/test-job";
import { loadJobPhotoGallery } from "@/lib/jobs-app/visit-photos";
import { claimInvoiceReminder, claimRealInvoiceNumber, clearInvoicePaid, invoiceFiguresFromText, invoiceSendState, invoiceUpdateAllowed, keepRealInvoiceNumber, lastPaidDetail, listJobInvoices, listStoredInvoiceTypes, loadInvoicePayment, markInvoiceSent, markInvoiceSentOutside, recordInvoiceReminder, refreshInvoiceRecord, releaseInvoiceReminder, saveInvoicePaid, setPlatformJobStatus } from "@/lib/platform/billing/invoice-doc";
import { invoiceOutsideSendPlan } from "@/lib/jobs-app/doc-list";
import { buildInvoiceEmail, invoiceBodyHtml, invoiceMailDate, invoiceMailDefaults, invoiceShowsCompleteToggle, type InvoiceMailTicks, type InvoiceMailVariant } from "@/lib/platform/billing/invoice-mail";
import { deliverInvoiceEmail, invoicePdfFileId, invoicePdfName, isInvoiceMailVariant } from "@/lib/platform/billing/invoice-send";
import { emailBodyHtml } from "@/lib/email-signature";
import { sendGmailMessage, sendGmailResult } from "@/lib/gmail";
import { quoteFileLink } from "@/lib/platform/billing/quote-link";
import { allocateShadowNumber, openBillingQuery, quoteAcceptance, reusableShadowInvoiceNumber } from "@/lib/platform/billing/quote-store";
import { driveFullAccessToken, driveIsConnected } from "@/lib/platform/drive/token";
import { quotePdfAction, recentInvoiceFolder, replaceQuotePdf } from "@/lib/platform/drive/quote-pdf";
import { findJobQuotes } from "@/lib/jobs-app/quote-doc";
import { movePdfParent, readDriveFile } from "@/lib/platform/drive/invoice-move";
import { currentInvoicePdfUrl, invoicePaidJobStatus, notionPaidStatus, confirmedInvoicePaidDate, paidFolderPair, paidPdfResult } from "@/lib/platform/billing/invoice-paid";
import { highestInvoiceSequence, highestTestInvoiceSequence, nextRealInvoiceNumber, realNumberHint } from "@/lib/platform/billing/invoice-number";
import { readSequenceNext } from "@/lib/platform/invoices/sequence";
import { ensureNotionInvoiceDraft, findNotionInvoiceDraft, listNotionInvoicesForJob, writeNotionInvoiceSent } from "@/lib/platform/invoices/doc-source";
import { notionInvoicingJobStatus } from "@/lib/platform/invoices/notion-draft";
import { invoiceStatusWriteAllowed, notionInvoiceDeskState, notionSentInvoiceStatus } from "@/lib/platform/invoices/sent-status";
import { invoiceDraftReuse, invoicePdfReplaceAllowed, previewInvoiceNumber } from "@/lib/platform/invoices/draft-reuse";
import { invoiceCountsAsPaid } from "@/lib/platform/aftercare/monitor";
import { reminderEmail, reminderIsDue, reminderSendTarget } from "@/lib/platform/billing/invoice-reminder";
import { nativePdfMoveEnabled, nativeReadyToSendEnabled, tickNotionReminder, tickPdfMoved, writeNotionPaid, writeNotionUnpaid } from "@/lib/platform/invoices/make-file";
import { existingInvoiceNames, invoiceNumberTexts, invoiceScanFailure } from "@/lib/platform/invoices/live-numbers";
import { readQuoteDocText, quoteDriveToken } from "@/lib/platform/billing/quote-pdf";
import { testOnlyJobs } from "@/lib/platform/test-job";
import { claimLegacySmtpFamilySend, completeLegacySmtpFamilySend, failLegacySmtpFamilySend } from "@/lib/platform/gmail-production/legacy-barrier";
import { resolveRootInvoiceId } from "@/lib/platform/gmail-production/family-key";
import { loadAuthoritativeInvoiceRecord } from "@/lib/platform/gmail-production/source-record";
import { readGeneralInvoiceForReport } from "@/lib/platform/reports/plumbing/real-invoice-report-source";
import { prepareVerifiedInvoiceReportBundle, type VerifiedInvoiceReportBundle } from "@/lib/platform/reports/plumbing/verified-invoice-bundle";
import { blankPlumbingReportEditorDraft } from "@/lib/platform/reports/plumbing/draft";
import { invoiceReportEmailReviewHash, storeReviewedReportPair } from "@/lib/platform/reports/plumbing/invoice-report-review";
import { createPostgresDurableAttachmentStore, type DurableAttachmentRecord } from "@/lib/platform/gmail-production/attachment-store";
import { runQueryTransaction } from "@/lib/platform/invoices/query-transaction";

export const maxDuration = 60;

function tasks(value: unknown): InvoiceTask[] {
  if (!Array.isArray(value)) return [];
  return value
    .map((item) => {
      if (!item || typeof item !== "object") return null;
      const row = item as Record<string, unknown>;
      return {
        label: typeof row.label === "string" ? row.label : "",
        text: typeof row.text === "string" ? row.text : "",
      };
    })
    .filter((row): row is InvoiceTask => row !== null);
}

function strings(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.filter((item): item is string => typeof item === "string");
}

function flag(value: unknown): boolean {
  return value === true;
}

function invoiceModules(input: Record<string, unknown>): InvoiceModules {
  const row = input.modules && typeof input.modules === "object" ? input.modules as Record<string, unknown> : {};
  return {
    recommendation: flag(row.recommendation),
    materials: flag(row.materials),
    callout: flag(row.callout),
    variation: flag(row.variation),
    deduction: flag(row.deduction),
    qa: flag(row.qa),
    notesTerms: flag(row.notesTerms),
    investigative: flag(row.investigative),
    customNote: flag(row.customNote),
  };
}

function selectedPhotoNotes(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.filter((item): item is string => typeof item === "string" && item.trim() !== "").map((item) => item.trim()).slice(0, 24);
}

async function testInvoiceCarry(business: "emoro" | "emporo", jobId: string, address: string, dictation: string, input: Record<string, unknown>): Promise<{ brief: string; amountEx: string; amountSuggestion: string; customer: string; address: string; quote: ReturnType<typeof parseEmailQuoteJson> }> {
  const loaded = await loadJob(business, jobId).catch(() => null);
  const job = loaded && loaded.ok ? loaded.job : null;
  const opened = await openBillingQuery();
  const acceptance = opened ? await quoteAcceptance(opened.query, jobId).catch(() => null) : null;
  const sent = parseEmailQuoteJson(JSON.stringify(input.acceptedQuote ?? {}));
  const quote = acceptance?.accepted ? acceptance.quote : sent;
  let quoted = quote?.amount || "";
  if (!quoted) {
    const pages = await findJobQuotes(business, jobId, fetch).catch(() => []);
    quoted = pages.map((page) => page.quotedEx ?? "").find((value) => value.trim()) ?? "";
  }
  const carried = invoiceCarryBrief({
    address: job?.address || address,
    customer: job?.customer || "",
    tenants: (job?.contacts ?? []).filter((contact) => contact.role === "tenant").map((contact) => contact.name),
    description: job?.description || "",
    dictation,
    leaveNotes: typeof input.leaveNotes === "string" ? input.leaveNotes : "",
    leaveIssues: typeof input.leaveIssues === "string" ? input.leaveIssues : "",
    outcome: typeof input.leaveOutcome === "string" ? input.leaveOutcome : "",
    photoNotes: "",
    quoteScope: quote?.scope || "",
    quoteLines: (quote?.lines ?? []).map((line) => ({ label: line.label })),
    amountEx: quoted,
  });
  return {
    brief: carried.brief,
    amountEx: carried.amountEx,
    amountSuggestion: carried.amountEx ? `${carried.amountEx} ex GST` : "",
    customer: job?.customer || "",
    address: job?.address || address,
    quote,
  };
}

function mailTicks(variant: InvoiceMailVariant, value: unknown): InvoiceMailTicks {
  const ticks = invoiceMailDefaults(variant);
  const row = value && typeof value === "object" ? value as Record<string, unknown> : {};
  (Object.keys(ticks) as (keyof InvoiceMailTicks)[]).forEach((key) => {
    const item = row[key];
    if (!item || typeof item !== "object") return;
    const text = (item as { text?: unknown }).text;
    ticks[key] = {
      on: (item as { on?: unknown }).on === true,
      text: typeof text === "string" ? text : ticks[key].text,
    };
  });
  return ticks;
}

function realInvoiceNumber(business: string, number: string): boolean {
  return business === "emporo" ? /^EMP_INV_\d+$/.test(number) : /^EMB_INV_\d+$/.test(number);
}

function phonesOf(input: Record<string, unknown>): string[] {
  if (Array.isArray(input.phones)) return input.phones.filter((item): item is string => typeof item === "string" && item.trim() !== "");
  if (typeof input.phones === "string") return input.phones.split(",").map((item) => item.trim()).filter(Boolean);
  if (typeof input.phone === "string" && input.phone.trim()) return [input.phone.trim()];
  return [];
}

export async function POST(request: Request) {
  const denied = await requireJobsUser(request);
  if (denied) return denied;
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return jobsJson({ ok: false, error: "bad_request", message: "That request was not valid." }, 400);
  }
  const input = body && typeof body === "object" ? (body as Record<string, unknown>) : {};
  const mode = input.mode;
  const financialJob=typeof input.jobId==="string"?input.jobId.trim():"";
  if(financialJob&&isBusiness(input.business)){try{const scope=await openN2FinancialScope({jobId:financialJob,business:input.business});if(scope){if(mode==="invoiceList")return jobsJson({ok:true,mode:"invoiceList",invoices:await readN2InvoiceList(scope),live:false,driveConnected:false,reviewRequired:true,message:"Historical invoice documents are read-only pending action review."});return jobsJson({ok:false,error:"upstream",message:"This historical job requires a verified financial action. Nothing was changed."},409)}}catch{return jobsJson({ok:false,error:"upstream",message:"Historical financial authority or documents could not be verified. Nothing was changed."},503)}}
  if (mode === "invoiceFinish") {
    return jobsJson({ ok: false, error: "finish_disabled", message: "finish disabled" }, 403);
  }
  if (mode === "invoiceList" || mode === "invoiceRefresh" || mode === "invoiceSend" || mode === "invoiceReportPreview" || mode === "invoiceReportContext" || mode === "invoiceEmailSuggest" || mode === "invoiceGallery" || mode === "invoiceTemplates" || mode === "invoicePaid" || mode === "invoiceUndoPaid" || mode === "invoiceReminderSend" || mode === "invoiceMarkOutside" || mode === "invoiceStatus") {
    const business = input.business;
    const jobId = typeof input.jobId === "string" ? input.jobId.trim() : "";
    const title = typeof input.title === "string" ? input.title : "";
    const address = typeof input.address === "string" ? input.address : "";
    const phones = phonesOf(input);
    if (!isBusiness(business) || !jobId) return jobsJson({ ok: false, error: "bad_request", message: "Choose a job." }, 400);
    const job = { title, address, phones };
    // Two historical copies of one invoice number must not authorize a
    // mutation or a send by arbitrary first-row selection in Neon-only mode.
    const guardedNumber = typeof input.number === "string" ? input.number.trim() : "";
    if (neonOnlyOn() && guardedNumber && ["invoiceSend","invoiceReportPreview","invoiceReportContext","invoiceRefresh","invoicePaid","invoiceUndoPaid","invoiceReminderSend","invoiceMarkOutside","invoiceStatus"].includes(String(mode))) {
      try {
        const rows=await listNotionInvoicesForJob({business,jobId,type:"",token:"",fetchImpl:fetch});
        if (rows.filter(row=>row.number===guardedNumber).length>1)
          return jobsJson({ok:false,mode,message:"This invoice number has more than one historical record. Review is required; nothing was changed or sent."},409);
      } catch { return jobsJson({ok:false,mode,message:"Invoice identity could not be verified. Nothing was changed or sent."},503); }
    }
    // Catalogue drafts are not admitted for manual status, payment or external
    // send actions before the reviewed native delivery path is verified.
    if(guardedNumber&&["invoicePaid","invoiceUndoPaid","invoiceReminderSend","invoiceMarkOutside","invoiceStatus"].includes(String(mode))){
      const opened=await openBillingQuery();
      if(!opened&&catalogueDocumentsLiveOn())return jobsJson({ok:false,mode,message:"Document authority unavailable. Nothing changed."},503);
      if(opened){try{
        if(await readStoredCatalogueDraft(opened.query,{business,jobId,number:guardedNumber,kind:"invoice"}))return jobsJson({ok:false,mode,message:"Catalogue invoice status changes require verified official delivery. Nothing changed."},409);
      }catch{return jobsJson({ok:false,mode,message:"Catalogue invoice identity could not be verified. Nothing changed."},409);}}
    }
    const allowed = invoiceUpdateAllowed({ ...job, invoiceNumber: typeof input.number === "string" ? input.number : "" });
    if (mode === "invoiceTemplates") {
      const testJob = isDepartStyleTestJob(job);
      const token = invoiceModuleOpen(testJob) ? await driveFullAccessToken(fetch).catch(() => null) : null;
      const types = await Promise.all(invoiceTypes.map(async (type) => {
        if (!testJob && a10Enabled()) {
          const selection = selectA10Template({ business, kind: type, realInvoice: true });
          if (!invoiceModuleOpen(false) || selection.mode !== "v4" || !token) return invoiceTypeChoice(type, null);
          try {
            await verifyA10Template(selection.template, token, fetch);
            return invoiceTypeChoice(type, { id: selection.docId, name: `${invoiceTypeLabel(type)} Tax Invoice` });
          } catch { return invoiceTypeChoice(type, null); }
        }
        if (!invoiceModuleOpen(isDepartStyleTestJob(job)) || type === "general") {
          return invoiceTypeChoice(type, { id: invoiceTemplateId(business, type), name: `${invoiceTypeLabel(type)} Tax Invoice` });
        }
        const id = invoiceTemplateId(business, type);
        if (!token || !id) return invoiceTypeChoice(type, null);
        const response = await fetch(`https://www.googleapis.com/drive/v3/files/${encodeURIComponent(id)}?fields=id,name,mimeType&supportsAllDrives=true`, {
          headers: { authorization: `Bearer ${token}` },
          signal: AbortSignal.timeout(15_000),
        }).catch(() => null);
        if (!response?.ok) return invoiceTypeChoice(type, null);
        const file = (await response.json().catch(() => null)) as { id?: unknown; name?: unknown; mimeType?: unknown } | null;
        const name = typeof file?.name === "string" ? file.name : "";
        const found = typeof file?.id === "string" && file.mimeType === "application/vnd.google-apps.document" && templateNameMatches(type, name);
        return invoiceTypeChoice(type, found ? { id: file.id as string, name } : null);
      }));
      return jobsJson({ ok: true, mode: "invoiceTemplates", types });
    }
    if (mode === "invoiceStatus") {
      if (input.confirm !== true) return jobsJson({ ok: false, mode, sent: false, emailed: false, message: "Confirm the change. The invoice status was not changed." }, 400);
      const number = typeof input.number === "string" ? input.number.trim() : "";
      const status = typeof input.status === "string" ? input.status.trim() : "";
      if (!number || !status) return jobsJson({ ok: false, mode, sent: false, emailed: false, message: "Choose an invoice and a status. Nothing was changed." }, 400);
      const { writeInvoiceStatus } = await import("@/lib/platform/invoices/status-write");
      const written = await writeInvoiceStatus({
        business,
        jobId,
        title,
        pageId: typeof input.pageId === "string" ? input.pageId.trim() : "",
        number,
        invoiceType: typeof input.type === "string" ? input.type : "",
        status,
        currentStatus: typeof input.currentStatus === "string" ? input.currentStatus : "",
        completeJob: input.completeJob === true,
        paidOn: typeof input.paidOn === "string" ? input.paidOn : "",
        token: process.env.NOTION_TOKEN?.trim() ?? "",
        fetchImpl: fetch,
      });
      return jobsJson({ ok: written.ok, mode, sent: false, emailed: false, status: written.status, jobStatus: written.jobStatus, owned: written.owned, message: written.message }, written.ok ? 200 : 400);
    }
    if (mode === "invoiceMarkOutside") {
      if (input.confirm !== true) return jobsJson({ ok: false, mode, sent: false, emailed: false, message: "Confirm the change. Nothing was marked sent." }, 400);
      const number = typeof input.number === "string" ? input.number.trim() : "";
      if (!number) return jobsJson({ ok: false, mode, sent: false, emailed: false, message: "Choose an invoice. Nothing was marked sent." }, 400);
      const opened = await openBillingQuery();
      const payment = opened ? await loadInvoicePayment({ query: opened.query, jobId, number }).catch(() => null) : null;
      const pages = await listNotionInvoicesForJob({ business, jobId, type: "", token: process.env.NOTION_TOKEN?.trim() ?? "", fetchImpl: fetch }).catch(() => null);
      if (!pages) return jobsJson({ ok: false, mode, sent: false, emailed: false, message: "Invoice identity could not be verified. Nothing was marked sent." }, 503);
      const matches = pages.filter((item) => item.number === number);
      if (matches.length > 1) return jobsJson({ ok: false, mode, sent: false, emailed: false, message: "Invoice identity is ambiguous. Nothing was marked sent." }, 409);
      const page = matches[0];
      if (!page?.pdfId && !payment?.pdfId) return jobsJson({ ok: false, mode, sent: false, emailed: false, message: "The invoice PDF is not ready. Nothing was marked sent." }, 400);
      const desk = page ? notionInvoiceDeskState(page.status, page.paidDate ?? "") : null;
      const invoiceType = payment?.invoiceType || page?.invoiceType || (typeof input.type === "string" ? input.type : "") || "general";
      const plan = invoiceOutsideSendPlan({
        status: page?.status ?? (payment?.pdfId ? "Draft" : ""),
        paidAt: payment?.paidAt || desk?.paidAt || "",
        sent: payment?.sent === true || desk?.sent === true,
        invoiceType,
      });
      if (!plan.ok) return jobsJson({ ok: false, mode, sent: false, emailed: false, message: plan.message }, 400);
      if (payment && opened) await markInvoiceSentOutside({ query: opened.query, id: payment.id, number }).catch(() => undefined);
      const outsideNoted = await writeNotionInvoiceSent({
        business,
        jobId,
        type: invoiceType,
        number,
        issueDate: payment?.issueDate || melbourneIssueDate(new Date()),
        token: process.env.NOTION_TOKEN?.trim() ?? "",
        fetchImpl: fetch,
        files: { pdfUrl: typeof input.pdfUrl === "string" ? input.pdfUrl : "", pdfId: payment?.pdfId || page?.pdfId || "", docId: page?.docId || "" },
      }).catch(() => ({ ok: false, pageId: "", created: false, message: "The invoice page was not updated." }));
      const previous = opened ? await setPlatformJobStatus({ query: opened.query, jobId, business, title, status: plan.jobStatus, protectComplete: true }).catch(() => null) : null;
      const jobWritten = !(previous && invoiceStatusWriteAllowed(previous, plan.jobStatus) && previous !== plan.jobStatus) || await patchJob(jobId, { Status: { select: { name: plan.jobStatus } } }).catch(() => false);
      const notes = [
        "Marked as sent outside the system. No email was sent.",
        outsideNoted.ok ? `Notion status is ${plan.notionStatus}.` : outsideNoted.message,
        jobWritten ? `The job is ${plan.jobStatus}.` : previous === plan.jobStatus ? `The job is already ${plan.jobStatus}.` : "The job status was not updated.",
      ];
      return jobsJson({ ok: true, mode, sent: true, emailed: false, outside: true, notion: outsideNoted.ok, status: plan.notionStatus, message: notes.join(" ") });
    }
    if (mode === "invoicePaid" || mode === "invoiceUndoPaid") {
      const testJob = isDepartStyleTestJob(job);
      if (!invoiceModuleOpen(testJob)) return jobsJson({ ok: false, mode, message: "A real job is left unchanged. Nothing was moved." }, 403);
      if (input.confirm !== true) return jobsJson({ ok: false, mode, message: "Confirm the change. Nothing was moved." }, 400);
      const number = typeof input.number === "string" ? input.number.trim() : "";
      if (testJob ? !/^TEST_INV_S\d+$/.test(number) : !realInvoiceNumber(business, number)) return jobsJson({ ok: false, mode, message: "This invoice number cannot be marked paid. Nothing was moved." }, 403);
      const opened = await openBillingQuery();
      if (!opened) return jobsJson({ ok: false, mode, message: "The invoice record could not be read. Nothing was moved." }, 503);
      let row = await loadInvoicePayment({ query: opened.query, jobId, number }).catch(() => null);
      if (row && !row.pdfId) {
        const pages = await listNotionInvoicesForJob({ business, jobId, type: row.invoiceType, token: process.env.NOTION_TOKEN?.trim() ?? "", fetchImpl: fetch }).catch(() => []);
        const page = pages.find((item) => item.number === number);
        if (page?.pdfId) row = { ...row, pdfId: page.pdfId, sent: row.sent || notionInvoiceDeskState(page.status, page.paidDate ?? "").sent };
      }
      if (!row?.pdfId) return jobsJson({ ok: false, mode, message: "The invoice PDF is not ready. Nothing was moved." }, 404);
      const paying = mode === "invoicePaid";
      const actualPaidDate = paying ? confirmedInvoicePaidDate(typeof input.paidOn === "string" ? input.paidOn : "") : null;
      if (paying && row.paidAt) return jobsJson({ ok: true, mode, already: true, paidAt: row.paidAt, message: "This invoice is already paid. Nothing else was changed." });
      if (!paying && !row.paidAt) return jobsJson({ ok: true, mode, already: true, message: "This invoice is not paid. Nothing was changed." });
      if (paying && !actualPaidDate) return jobsJson({ ok: false, mode, message: "Choose the actual payment date. Nothing was moved." }, 400);
      if (paying && !row.sent) return jobsJson({ ok: false, mode, message: "Send the invoice before marking it paid. Nothing was moved." }, 400);
      const token = await driveFullAccessToken(fetch).catch(() => null);
      if (!token) return jobsJson({ ok: false, mode, message: "Drive is not connected. Nothing was moved." }, 503);
      const file = await readDriveFile(token, row.pdfId, fetch);
      if (!file || file.id !== row.pdfId) return jobsJson({ ok: false, mode, message: "The invoice PDF could not be read. Nothing was moved." }, 404);
      const pair = paidFolderPair(business, paying ? "receive" : "undo");
      const moved = await movePdfParent({ token, file, from: pair.from, to: pair.to, fetchImpl: fetch });
      if (!moved.moved && !moved.already) return jobsJson({ ok: false, mode, message: moved.message }, 409);
      const notionToken = process.env.NOTION_TOKEN?.trim() ?? "";
      if (!paying) {
        const detail = await lastPaidDetail({ query: opened.query, id: row.id }).catch(() => ({ changedJob: false, previousStatus: "" }));
        await clearInvoicePaid({ query: opened.query, id: row.id });
        if (detail.changedJob) await setPlatformJobStatus({ query: opened.query, jobId, business, title, status: detail.previousStatus }).catch(() => "");
        if (detail.changedJob && detail.previousStatus) await patchJob(jobId, { Status: { select: { name: detail.previousStatus } } }).catch(() => false);
        const restored = await writeNotionUnpaid({ business, jobId, number, type: row.invoiceType, token: notionToken, fetchImpl: fetch }).catch(() => false);
        const pdfLine = moved.already ? "PDF already in Recently." : "PDF moved back to Recently.";
        const statusLine = restored ? "Status restored. Paid Date cleared." : "The invoice status was not updated.";
        return jobsJson({ ok: true, mode, message: `Paid was removed. ${pdfLine} ${statusLine}` });
      }
      const paidAt = actualPaidDate!;
      const nextStatus = invoicePaidJobStatus(row.invoiceType, input.completeJob === true);
      const previous = nextStatus ? await setPlatformJobStatus({ query: opened.query, jobId, business, title, status: nextStatus, protectComplete: true }).catch(() => "") : "";
      const changedJob = Boolean(nextStatus && invoiceStatusWriteAllowed(previous, nextStatus) && previous !== nextStatus);
      const jobWritten = changedJob ? await patchJob(jobId, { Status: { select: { name: nextStatus ?? "" } } }).catch(() => false) : false;
      await saveInvoicePaid({ query: opened.query, id: row.id, paidAt, changedJob, previousStatus: previous ?? "" });
      const recorded = await writeNotionPaid({ business, jobId, number, type: row.invoiceType, paidDate: paidAt, token: notionToken, fetchImpl: fetch }).catch(() => false);
      if (nativePdfMoveEnabled()) {
        await tickPdfMoved({
          business,
          jobId,
          number,
          type: row.invoiceType,
          token: notionToken,
          fetchImpl: fetch,
        }).catch(() => false);
      }
      const statusLine = recorded ? `Status is ${notionPaidStatus(row.invoiceType)}. Paid Date is ${paidAt}.` : "The invoice status was not updated.";
      const jobLine = !nextStatus ? "" : jobWritten ? `The job is ${nextStatus}.` : previous === nextStatus ? `The job is already ${nextStatus}.` : "The job status was not updated.";
      const note = `Marked paid. ${paidPdfResult(moved.already)} ${statusLine}${jobLine ? ` ${jobLine}` : ""}`;
      return jobsJson({ ok: true, mode, paidAt, message: note });
    }
    if (mode === "invoiceReminderSend") {
      const testJob = isDepartStyleTestJob(job);
      if (!invoiceModuleOpen(testJob)) return jobsJson({ ok: false, mode, sent: false, message: "A real job is not reminded from here. Nothing was sent." }, 403);
      if (input.confirm !== true) return jobsJson({ ok: false, mode, sent: false, message: "Confirm the reminder. Nothing was sent." }, 400);
      const number = typeof input.number === "string" ? input.number.trim() : "";
      if (testJob ? !/^TEST_INV_S\d+$/.test(number) : !realInvoiceNumber(business, number)) return jobsJson({ ok: false, mode, sent: false, message: "This invoice cannot be reminded. Nothing was sent." }, 403);
      const opened = await openBillingQuery();
      if (!opened) return jobsJson({ ok: false, mode, sent: false, message: "The invoice record could not be read. Nothing was sent." }, 503);
      const row = await loadInvoicePayment({ query: opened.query, jobId, number }).catch(() => null);
      if (!row) return jobsJson({ ok: false, mode, sent: false, message: "The invoice record could not be read. Nothing was sent." }, 404);
      const today = melbourneIssueDate(new Date());
      if (!reminderIsDue({ type: row.invoiceType, issueDate: row.issueDate, sentAt: row.sentAt, today, sent: row.sent, paid: Boolean(row.paidAt), reminded: Boolean(row.reminderSentAt) })) {
        return jobsJson({ ok: false, mode, sent: false, message: "A reminder is not due. Nothing was sent." }, 400);
      }
      const pages = await listNotionInvoicesForJob({ business, jobId, type: row.invoiceType, token: process.env.NOTION_TOKEN?.trim() ?? "", fetchImpl: fetch }).catch(() => []);
      const page = pages.find((item) => item.number === number);
      if (page && invoiceCountsAsPaid(page.status, page.paidDate ?? "")) {
        return jobsJson({ ok: false, mode, sent: false, message: "This invoice is paid. Nothing was sent." }, 400);
      }
      const loaded = await loadJob(business, jobId).catch(() => null);
      const pmEmail = loaded && loaded.ok ? loaded.job.pmEmail : "";
      const who = reminderSendTarget({ testJob, live: invoiceLive(), business, pmEmail });
      if ("blocked" in who) return jobsJson({ ok: false, mode, sent: false, message: who.blocked }, 403);
      if (testJob && (who.to !== "zhuyubskl@gmail.com" || who.cc !== "" || who.bcc !== "")) return jobsJson({ ok: false, mode, sent: false, message: "Nothing was sent." }, 403);
      const claimed = await claimInvoiceReminder({ query: opened.query, id: row.id, sentAt: today }).catch(() => false);
      if (!claimed) return jobsJson({ ok: false, mode, sent: false, message: "This invoice was already reminded. Nothing was sent." }, 409);
      const mail = reminderEmail({ business, number, address });
      const sent = await sendGmailMessage({ to: who.to, cc: who.cc, bcc: who.bcc, subject: mail.subject, text: mail.text, html: emailBodyHtml(mail.text, business) });
      if (!sent) {
        await releaseInvoiceReminder({ query: opened.query, id: row.id, sentAt: today }).catch(() => undefined);
        return jobsJson({ ok: false, mode, sent: false, message: "The reminder was not sent." }, 502);
      }
      await recordInvoiceReminder({ query: opened.query, id: row.id, sentAt: today }).catch(() => undefined);
      await tickNotionReminder({
        business,
        jobId,
        number,
        type: row.invoiceType,
        overdue: true,
        token: process.env.NOTION_TOKEN?.trim() ?? "",
        fetchImpl: fetch,
      }).catch(() => false);
      const beforeOverdue = await setPlatformJobStatus({ query: opened.query, jobId, business, title, status: "Overdued", protectComplete: true }).catch(() => null);
      if (beforeOverdue && invoiceStatusWriteAllowed(beforeOverdue, "Overdued") && beforeOverdue !== "Overdued") {
        await patchJob(jobId, { Status: { select: { name: "Overdued" } } }).catch(() => false);
      }
      const message = testJob ? "Sent to the test inbox only. The property manager was not emailed." : `Sent to ${who.to}.`;
      return jobsJson({ ok: true, mode, sent: true, message, sentAt: today });
    }
    if (mode === "invoiceGallery") {
      if (!invoiceModuleOpen(isDepartStyleTestJob(job))) return jobsJson({ ok: true, mode: "invoiceGallery", url: "" });
      const url = await loadJobPhotoGallery(business, jobId).catch(() => "");
      return jobsJson({ ok: true, mode: "invoiceGallery", url });
    }
    if (mode === "invoiceEmailSuggest") {
      if (!invoiceModuleOpen(isDepartStyleTestJob(job))) return jobsJson({ ok: false, mode: "invoiceEmailSuggest", message: "A suggestion is only for a tax invoice that is switched on." }, 403);
      try {
        const text = await suggestInvoiceEmailLine({
          label: typeof input.label === "string" ? input.label : "note",
          facts: typeof input.facts === "string" ? input.facts : "",
        });
        return jobsJson({ ok: true, mode: "invoiceEmailSuggest", text });
      } catch (error) {
        const message = error instanceof Error ? error.message : "The line could not be written.";
        return jobsJson({ ok: false, mode: "invoiceEmailSuggest", message }, 502);
      }
    }
    if (mode === "invoiceSend" || mode === "invoiceReportPreview" || mode === "invoiceReportContext") {
      let catalogueReceipt:CatalogueReceiptProof|null=null;
      const catalogueNumber=typeof input.number==="string"?input.number.trim():"";
      if(catalogueNumber){
        const opened=await openBillingQuery();
        if(!opened&&catalogueDocumentsLiveOn())return jobsJson({ok:false,mode,message:"Document authority unavailable. Nothing was sent."},503);
        if(opened){try{
          if(await readStoredCatalogueDraft(opened.query,{business,jobId,number:catalogueNumber,kind:"invoice"})){
            catalogueReceipt=await readCatalogueReceiptProof(opened.query,{business,jobId,number:catalogueNumber});
            if(!catalogueReceipt||mode==="invoiceSend"&&(!catalogueDeliveryEnabled()||!Object.hasOwn(input,"reportDelivery")))return jobsJson({ok:false,mode,message:"Catalogue sending requires the verified official invoice and report pair, plus enabled delivery. Nothing was sent."},409);
          }
        }catch{return jobsJson({ok:false,mode,message:"The catalogue document identity could not be verified. Nothing was sent."},409);}}
      }
      const reportRequested = mode === "invoiceReportPreview" || mode === "invoiceReportContext" || Object.hasOwn(input, "reportDelivery");
      const testJob = isDepartStyleTestJob(job);
      if (!invoiceModuleOpen(testJob)) return jobsJson({ ok: false, mode: "invoiceSend", sent: false, message: "Real-job invoice email is off. Nothing was sent." }, 403);
      const loaded = await loadJob(business, jobId).catch(() => null);
      const pmEmail = loaded && loaded.ok ? loaded.job.pmEmail : "";
      const pmName = loaded && loaded.ok ? loaded.job.customer : "";
      const opened = await openBillingQuery();
      if (!opened) return jobsJson({ ok: false, mode: "invoiceSend", sent: false, message: "The invoice record could not be read. Nothing was sent." }, 503);
      const number = typeof input.number === "string" ? input.number.trim() : "";
      const existing = await invoiceSendState({ query: opened.query, jobId, number }).catch(() => null);
      if (!existing) return jobsJson({ ok: false, mode: "invoiceSend", sent: false, message: "The invoice record could not be read. Nothing was sent." }, 404);
      if (existing.sent) return jobsJson({ ok: false, mode: "invoiceSend", sent: false, message: "This invoice was already sent. Nothing was sent again." }, 409);
      const paymentPreview = await loadInvoicePayment({ query: opened.query, jobId, number }).catch(() => null);
      const invoiceType = paymentPreview?.invoiceType || (typeof input.type === "string" ? input.type : "") || "general";
      const requestedVariant: InvoiceMailVariant = isInvoiceMailVariant(input.variant) ? input.variant : "complete";
      const variant: InvoiceMailVariant = invoiceShowsCompleteToggle(invoiceType) ? requestedVariant : "non-complete";
      let mail = buildInvoiceEmail({
        company: business,
        variant,
        type: invoiceType,
        greetingName: testJob ? (typeof input.greetingName === "string" ? input.greetingName : title) : pmName,
        address,
        date: invoiceMailDate(typeof input.date === "string" ? input.date : ""),
        ticks: mailTicks(variant, input.ticks),
        includePlumbingReport: reportRequested,
      });
      let reportPair: Extract<VerifiedInvoiceReportBundle, {ok:true}> | null = null;
      let reportOrgId = "";
      let reportReviewHash = "";
      let reportBinding:{version:string;invoiceId:string;pdfId:string}|null=null;
      if (reportRequested) {
        const reportLiveEnabled=process.env.PLATFORM_REPORT_COMPANION_ENABLED==="1"&&(!catalogueReceipt||catalogueDeliveryEnabled());
        if(mode==="invoiceSend"&&!reportLiveEnabled)return jobsJson({ok:false,mode,sent:false,message:"Report companion sending is not enabled. The tax invoice and report were not sent."},403);
        // First production-candidate scope: General invoices only, real source
        // identity + verified amount, existing exact PDF, explicit report review.
        const delivery = input.reportDelivery && typeof input.reportDelivery === "object" ? input.reportDelivery as Record<string, unknown> : null;
        if ((mode!=="invoiceReportContext"&&!delivery?.draft) || !number || testJob || invoiceType !== "general" || !invoiceLive() ||
          (mode === "invoiceSend" && (input.confirm !== true || input.dryRun === true || typeof delivery?.reviewHash !== "string"))) {
          return jobsJson({ok:false,mode,sent:false,message:"Report delivery requires a verified General invoice and explicit review. Nothing was sent."},409);
        }
        const source = await readGeneralInvoiceForReport({query:opened.query,business,jobId,invoiceNumber:number});
        if (!source.ok || source.source.invoiceId !== existing.id || source.source.recipient.trim().toLowerCase() !== pmEmail.trim().toLowerCase() || catalogueReceipt&&(catalogueReceipt.invoiceId!==source.source.invoiceId||catalogueReceipt.pdfSha256!==source.source.taxSha256||catalogueReceipt.pdfId!==paymentPreview?.pdfId)) {
          return jobsJson({ok:false,mode,sent:false,message:"The invoice PDF or recipient could not be verified. Nothing was sent."},409);
        }
        if(mode==="invoiceReportContext"){
          let initial={...blankPlumbingReportEditorDraft(),orgId:source.source.orgId,billingEntity:source.source.business,jobId:source.source.jobId,propertySummary:source.source.address,agencyCompanyName:source.source.agencyCompanyName};
          let fieldDrafts:FieldDraftSummary[]=[];
          let fieldOrigin:{attendanceDate:string;revision:number}|undefined;
          let requiresFieldDraftChoice=false;
          if(fieldDraftEnabled()){
            if(opened.branch!==testBranchId||await fieldDraftSchemaStatus(opened.query)!=="ready")return jobsJson({ok:false,mode,sent:false,message:"Field report storage has not passed migration verification."},503);
            const identity=await resolveFieldDraftIdentity(opened.query,business,source.source.jobId,"read");
            if(!identity||source.source.orgId!=="oro"||(identity.address!==source.source.address.trim().slice(0,500)||identity.agencyCompanyName!==reportAgencyCompanyName(source.source.agencyCompanyName)))return jobsJson({ok:false,mode,sent:false,message:"Saved field report identity could not be verified."},409);
            try{
              fieldDrafts=await listFieldDrafts(opened.query,identity);
              const wanted=input.fieldDraftDate;
              if(wanted!=="new"){
                const selected=validAttendanceDate(wanted)?wanted:fieldDrafts.length===1?fieldDrafts[0].attendanceDate:undefined;
                if(wanted!==undefined&&!validAttendanceDate(wanted))return jobsJson({ok:false,mode,sent:false,message:"Choose a valid attendance date."},400);
                if(selected){
                  const saved=await readFieldDraft(opened.query,identity,selected);
                  if(!saved)return jobsJson({ok:false,mode,sent:false,message:"The selected attendance draft is no longer available."},409);
                  initial={...saved.draft,jobId:source.source.jobId,propertySummary:source.source.address,agencyCompanyName:source.source.agencyCompanyName};
                  fieldOrigin={attendanceDate:saved.attendanceDate,revision:saved.revision};
                }else if(fieldDrafts.length>1)requiresFieldDraftChoice=true;
              }
            }catch{return jobsJson({ok:false,mode,sent:false,message:"Saved field report storage is unavailable. Start again when it is available."},503);}
          }
          const choices=await listBoundReportPhotoChoices({business,jobId:source.source.jobId});
          return jobsJson({ok:true,mode,sent:false,draft:initial,photos:choices??[],photoGalleryAvailable:choices!==null,liveEnabled:reportLiveEnabled,fieldDrafts,fieldOrigin,requiresFieldDraftChoice});
        }
        const draft=delivery?.draft as Record<string,unknown>;
        let fieldOrigin:{attendanceDate:string;revision:number}|undefined;
        if(delivery?.fieldOrigin!==undefined){
          const origin=delivery.fieldOrigin as {attendanceDate?:unknown;revision?:unknown}|null;
          if(!fieldDraftEnabled()||!origin||!validAttendanceDate(origin.attendanceDate)||!Number.isSafeInteger(origin.revision)||Number(origin.revision)<1||draft.inspectionDate!==origin.attendanceDate)return jobsJson({ok:false,mode,sent:false,message:"Saved attendance reference is invalid. Review the report again. Nothing was sent."},409);
          if(opened.branch!==testBranchId||await fieldDraftSchemaStatus(opened.query)!=="ready")return jobsJson({ok:false,mode,sent:false,message:"Field report storage has not passed migration verification. Nothing was sent."},503);
          const identity=await resolveFieldDraftIdentity(opened.query,business,source.source.jobId,"read");
          if(!identity||source.source.orgId!=="oro"||(identity.address!==source.source.address.trim().slice(0,500)||identity.agencyCompanyName!==reportAgencyCompanyName(source.source.agencyCompanyName)))return jobsJson({ok:false,mode,sent:false,message:"Saved attendance identity changed. Nothing was sent."},409);
          const current=await readFieldDraft(opened.query,identity,origin.attendanceDate).catch(()=>null);
          if(!current||current.revision!==origin.revision)return jobsJson({ok:false,mode,sent:false,message:"The field report was updated. Reopen the current saved draft and review both PDFs. Nothing was sent."},409);
          fieldOrigin={attendanceDate:origin.attendanceDate,revision:Number(origin.revision)};
        }
        if(variant==="complete"&&(draft.outcome==="further_action"||draft.outcome==="inconclusive"))return jobsJson({ok:false,mode,sent:false,message:"The report records an outstanding issue. Choose Non-complete email or review the outcome. Nothing was sent."},409);
        // The report email uses the exact authoritative property, not a caller-provided address.
        mail=buildInvoiceEmail({company:business,variant,type:invoiceType,greetingName:pmName,address:source.source.address,date:invoiceMailDate(typeof input.date==="string"?input.date:""),ticks:mailTicks(variant,input.ticks),includePlumbingReport:true});
        const pair = await prepareVerifiedInvoiceReportBundle(source.source,{mode:"invoice_and_report",draft},new Date(),ids=>readBoundReportPhotos({business:source.source.business,jobId:source.source.jobId,fileIds:ids}));
        if (!pair.ok) return jobsJson({ok:false,mode,sent:false,error:pair.reason,message:pair.reason.startsWith("report_photo")?"Selected job photos are missing, ambiguous or too large. Select fewer current job photos and review again. Nothing was sent.":pair.reason==="report_location_incomplete"?"Review location details, measurements and linked photos. Record the reason if a photo could not be taken. Nothing was sent.":pair.reason==="report_checklist_incomplete"?"Confirm the report scope, record all selected checks and closeout results, and add notes for observed issues. Mark limitations explicitly. Nothing was sent.":pair.reason==="report_outcome_conflict"?"The outcome says rectified but a check still records an issue. Review the outcome. Nothing was sent.":"Review the report's scope, evidence and invoice identity. Nothing was sent."},422);
        const reviewHash = invoiceReportEmailReviewHash({pair,business,recipient:pmEmail,subject:mail.subject,text:mail.text,fieldOrigin});
        if (mode === "invoiceReportPreview") {
          const report = pair.attachments.find(item=>item.kind==="companion");
          if (!report || report.byteSize > 2 * 1024 * 1024) return jobsJson({ok:false,mode,sent:false,message:"The report preview is unavailable. Nothing was sent."},422);
          return jobsJson({ok:true,mode,sent:false,reviewHash,recipient:pmEmail,subject:mail.subject,text:mail.text,
            attachments:pair.attachments.map(({kind,filename,byteSize,sha256})=>({kind,filename,byteSize,sha256})),
            reportPdfBase64:report.content.toString("base64"),reportNumber:pair.reportNumber,invoicePdfUrl:`https://drive.google.com/file/d/${paymentPreview?.pdfId??""}/view`,liveEnabled:reportLiveEnabled});
        }
        if (delivery?.reviewHash !== reviewHash) return jobsJson({ok:false,mode,sent:false,message:"The invoice, report, recipient or email changed. Review both attachments again. Nothing was sent."},409);
        reportPair = pair;
        reportOrgId = source.source.orgId;
        reportReviewHash = reviewHash;
        reportBinding={version:source.source.version,invoiceId:source.source.invoiceId,pdfId:paymentPreview?.pdfId??""};
      }
      if (input.dryRun === true && !testJob) return jobsJson({ ok: false, mode: "invoiceSend", sent: false, message: "A real job is not emailed from a dry run. Nothing was sent." }, 403);
      if (testJob && input.dryRun === true) {
        const payment = await loadInvoicePayment({ query: opened.query, jobId, number }).catch(() => null);
        const type = payment?.invoiceType || "general";
        const status = notionSentInvoiceStatus(type);
        return jobsJson({
          ok: true,
          mode: "invoiceSend",
          sent: false,
          dryRun: true,
          status,
          notion: false,
          message: `Dry run only. Nothing was emailed, and this invoice is not marked sent. A real send would use ${status}.`,
        });
      }
      // Legacy invoice-only behavior is unchanged. A reviewed pair can only use
      // the trusted registered PDF ID and the exact reviewed bytes.
      const pdfId = reportPair ? paymentPreview?.pdfId ?? "" : invoicePdfFileId(typeof input.pdfUrl === "string" ? input.pdfUrl : "");
      const pdfUrl = reportPair ? `https://drive.google.com/file/d/${pdfId}/view` : typeof input.pdfUrl === "string" ? input.pdfUrl : "";
      const token = !reportPair && pdfId ? await driveFullAccessToken(fetch).catch(() => null) : null;
      let pdf: Uint8Array | undefined = reportPair?.attachments.find(item=>item.kind==="tax_invoice")?.content;
      if (!reportPair && token && pdfId) {
        const downloaded = await fetch(`https://www.googleapis.com/drive/v3/files/${encodeURIComponent(pdfId)}?alt=media&supportsAllDrives=true`, {
          headers: { authorization: `Bearer ${token}` },
          signal: AbortSignal.timeout(30_000),
        });
        if (downloaded.ok) pdf = new Uint8Array(await downloaded.arrayBuffer());
      }
      const root = await resolveRootInvoiceId(opened.query, existing.id);
      if (!root.ok) {
        return jobsJson({
          ok: false,
          mode: "invoiceSend",
          sent: false,
          message: "This invoice send is blocked until manual verification. Nothing was sent.",
        }, 409);
      }
      const familyBarrier = await claimLegacySmtpFamilySend({
        query: opened.query,
        business,
        invoiceId: existing.id,
        invoiceNumber: number,
        rootInvoiceId: root.rootInvoiceId,
      });
      if (!familyBarrier.ok) {
        return jobsJson({
          ok: false,
          mode: "invoiceSend",
          sent: false,
          message: "This invoice send is blocked until manual verification. Nothing was sent.",
        }, 409);
      }
      let companion: DurableAttachmentRecord | undefined;
      if (reportPair) {
        // Use the existing duplicate-send barrier and durable attachment storage.
        // On any storage or read-back failure, release the clean claim before
        // returning; neither PDF is ever sent alone on the dual path.
        if (!familyBarrier.row) return jobsJson({ok:false,mode,sent:false,message:"Report delivery protection is not available. Nothing was sent."},409);
        // Recheck the official invoice identity and registered file after claiming
        // the family barrier; do not send a reviewed pair after a concurrent edit.
        const authority=await loadAuthoritativeInvoiceRecord({query:opened.query,jobId,invoiceNumber:number}).catch(()=>null);
        const currentPayment=await loadInvoicePayment({query:opened.query,jobId,number}).catch(()=>null);
        if(!reportBinding||!authority?.ok||authority.record.liveVersion!==reportBinding.version||authority.record.invoiceId!==reportBinding.invoiceId||
          authority.record.alreadySent||authority.record.inactive||!currentPayment||currentPayment.id!==reportBinding.invoiceId||currentPayment.pdfId!==reportBinding.pdfId||currentPayment.sent||currentPayment.paidAt){
          await failLegacySmtpFamilySend({query:opened.query,business,row:familyBarrier.row}).catch(()=>undefined);
          return jobsJson({ok:false,mode,sent:false,message:"The invoice changed during confirmation. Review both attachments again. Nothing was sent."},409);
        }
        if(catalogueReceipt){
          const latest=await readCatalogueReceiptProof(opened.query,{business,jobId,number}).catch(()=>null);
          if(!latest||JSON.stringify(latest)!==JSON.stringify(catalogueReceipt)){
            await failLegacySmtpFamilySend({query:opened.query,business,row:familyBarrier.row}).catch(()=>undefined);
            return jobsJson({ok:false,mode,sent:false,message:"Reviewed catalogue PDF changed. Nothing was sent."},409);
          }
        }
        const stored = await runQueryTransaction(opened.query,async tx=> {
          const result = await storeReviewedReportPair({store:createPostgresDurableAttachmentStore(tx),orgId:reportOrgId,business,pair:reportPair!});
          if (!result.ok) throw Error("report_attachment_store_failed");
          return result;
        }).catch(()=>null);
        if (!stored) {
          await failLegacySmtpFamilySend({query:opened.query,business,row:familyBarrier.row}).catch(()=>undefined);
          return jobsJson({ok:false,mode,sent:false,message:"The reviewed attachments could not be retained and verified. Nothing was sent."},502);
        }
        pdf = stored.tax.content;
        companion = stored.companion;
      }
      const reportAttachmentReview = reportPair && companion ? {
        reviewHash:reportReviewHash,storeKey:companion.storeKey,reportNumber:reportPair.reportNumber,
        taxSha256:reportPair.attachments[0]!.sha256,reportSha256:companion.sha256,reportFilename:companion.filename,
      } : undefined;
      let invoiceMessageId = "";
      let smtpAttempted = false;
      let smtpUncertain = false;
      const result = await deliverInvoiceEmail({
        testJob,
        live: invoiceLive(),
        pmEmail,
        confirm: input.confirm === true,
        alreadySent: false,
        subject: mail.subject,
        text: mail.text,
        pdf,
        filename: reportPair?.attachments[0]?.filename || invoicePdfName(number),
        ...(companion ? {companionPdf:companion.content,companionFilename:companion.filename} : {}),
        send: async (message) => {
          smtpAttempted = true;
          try {
            const mailed = await sendGmailResult({ ...message, html: invoiceBodyHtml(message.text, business) });
            invoiceMessageId = mailed.messageId;
            return mailed.sent;
          } catch {
            smtpUncertain = true;
            return false;
          }
        },
      });
      if (!result.sent) {
        if (familyBarrier.row) {
          await failLegacySmtpFamilySend({
            query: opened.query,
            business,
            row: familyBarrier.row,
            uncertain: smtpUncertain || (smtpAttempted && smtpUncertain),
          }).catch(() => undefined);
        }
        return jobsJson({ ok: false, mode: "invoiceSend", sent: false, message: result.message, subject: mail.subject, text: mail.text, to: result.to }, result.message.startsWith("Confirm") ? 400 : 502);
      }
      if (familyBarrier.row) {
        const persisted = await completeLegacySmtpFamilySend({
          query: opened.query,
          business,
          row: familyBarrier.row,
          persistInvoiceSent: () => catalogueReceipt&&reportAttachmentReview
            ? persistCatalogueReceipt(opened.query,{business,jobId,number},catalogueReceipt,{messageId:invoiceMessageId,subject:mail.subject,reportAttachmentReview})
            : markInvoiceSent({ query: opened.query, id: existing.id, number, messageId: invoiceMessageId, subject: mail.subject, reportAttachmentReview }),
        });
        if (!persisted.ok) {
          return jobsJson({
            ok: false,
            mode: "invoiceSend",
            sent: true,
            message: "The email was accepted, but the invoice record was not saved. Manual verification is required. Nothing will be sent again.",
          }, 502);
        }
      } else {
        await markInvoiceSent({ query: opened.query, id: existing.id, number, messageId: invoiceMessageId, subject: mail.subject, reportAttachmentReview }).catch(() => undefined);
      }
      if(catalogueReceipt){
        return jobsJson({ok:true,mode:"invoiceSend",sent:true,message:"The reviewed invoice and report were accepted by the mail provider and recorded against the original invoice. No duplicate invoice was created.",to:result.to,subject:mail.subject});
      }
      const payment = paymentPreview;
      const listed = await listJobInvoices(opened.query, jobId).catch(() => []);
      const docId = listed.find((row) => row.invoiceNumber === number)?.docId ?? "";
      const pdfFile = payment?.pdfId || pdfId;
      const noted = await writeNotionInvoiceSent({
        business,
        jobId,
        type: invoiceType,
        number,
        issueDate: payment?.issueDate || melbourneIssueDate(new Date()),
        token: process.env.NOTION_TOKEN?.trim() ?? "",
        fetchImpl: fetch,
        files: { pdfUrl, pdfId: pdfFile, docId },
      }).catch(() => ({ ok: false, pageId: "", created: false, message: "The invoice page was not updated." }));
      const jobStatus = notionInvoicingJobStatus(invoiceType);
      const previous = await setPlatformJobStatus({ query: opened.query, jobId, business, title, status: jobStatus, protectComplete: true }).catch(() => null);
      const jobWritten = !(previous && invoiceStatusWriteAllowed(previous, jobStatus) && previous !== jobStatus) || await patchJob(jobId, { Status: { select: { name: jobStatus } } }).catch(() => false);
      const notes = [noted.ok ? "" : noted.message, jobWritten ? "" : "The job status was not updated."].filter(Boolean);
      const message = notes.length > 0 ? `${result.message} ${notes.join(" ")}` : result.message;
      return jobsJson({ ok: true, mode: "invoiceSend", sent: true, notion: noted.ok, message, to: result.to, subject: mail.subject });
    }
    if (mode === "invoiceList") {
      if (!invoiceModuleOpen(isDepartStyleTestJob(job))) return jobsJson({ ok: true, mode: "invoiceList", invoices: [], live: false });
      const onlyNeon = neonOnlyOn();
      const opened = await openBillingQuery();
      if (onlyNeon && !opened) return jobsJson({ok:false,mode:"invoiceList",message:"Invoice database unavailable. Nothing was changed."},503);
      const invoices = opened ? await listJobInvoices(opened.query, jobId, onlyNeon ? business : undefined).catch(error => { if (onlyNeon) throw error; return []; }) : [];
      const token = process.env.NOTION_TOKEN?.trim() ?? "";
      const loadPages = () => listNotionInvoicesForJob({ business, jobId, type: "", token, fetchImpl: fetch });
      const pages = onlyNeon ? await loadPages() : token ? await loadPages().catch(() => []) : [];
      const current = invoices.map((invoice) => {
        const matches = pages.filter(item=>item.number===invoice.invoiceNumber);
        // A native document can identify the matching legacy mirror for
        // display; without that evidence no arbitrary source row is used.
        const exact = onlyNeon && matches.length>1 ? matches.filter(item=>Boolean(invoice.docId)&&item.docId===invoice.docId) : matches;
        const page = onlyNeon ? (exact.length===1?exact[0]:undefined) : matches[0];
        const docId = invoice.docId || page?.docId || "";
        const nativePdf = Boolean(invoice.pdfId || invoice.pdfUrl);
        const pdfId = onlyNeon && nativePdf ? invoice.pdfId : page?.pdfId || invoice.pdfId || "";
        const href = onlyNeon && nativePdf ? invoice.pdfUrl || currentInvoicePdfUrl(invoice.pdfId) : currentInvoicePdfUrl(page?.pdfId ?? "") || invoice.pdfUrl;
        const desk = page ? notionInvoiceDeskState(page.status, page.paidDate ?? "") : null;
        return {
          ...invoice,
          docId,
          docUrl: invoice.docUrl || (docId ? `https://docs.google.com/document/d/${docId}` : ""),
          pdfId,
          pdfUrl: href,
          status: page?.status || "",
          sent: invoice.sent || desk?.sent === true,
          paidAt: invoice.paidAt || desk?.paidAt || "",
          invoiceType: invoice.invoiceType || page?.invoiceType || "",
        };
      });
      const seen = new Set(current.map((invoice) => invoice.invoiceNumber));
      for (const page of pages) {
        if (!page.number || seen.has(page.number)) continue;
        if (onlyNeon && /^invoice$/i.test(page.number.trim()) && !page.docId && !page.pdfId && !page.status.trim()) continue;
        if (onlyNeon && pages.filter(item=>item.number===page.number).length>1)
          return jobsJson({ok:false,mode:"invoiceList",message:"A historical invoice number has conflicting records. Review is required."},409);
        const desk = notionInvoiceDeskState(page.status, page.paidDate ?? "");
        current.push({
          id: page.pageId,
          invoiceNumber: page.number,
          docId: page.docId,
          docUrl: page.docId ? `https://docs.google.com/document/d/${page.docId}` : "",
          pdfUrl: page.pdfId ? `https://drive.google.com/file/d/${page.pdfId}/view` : "",
          amountEx: "",
          amountInc: "",
          dueDate: "",
          issueDate: "",
          status: page.status,
          sent: desk.sent,
          sentAt: "",
          paidAt: desk.paidAt,
          invoiceType: page.invoiceType,
          pdfId: page.pdfId ?? "",
          reminderSentAt: "",
        });
      }
      return jobsJson({ ok: true, mode: "invoiceList", invoices: current, live: true, driveConnected: await driveIsConnected().catch(() => false) });
    }
    if (allowed !== "ok") {
      const message = allowed === "real-number" ? "A real invoice number was left unchanged. The PDF was not replaced." : "Updating an invoice is only for a TEST job. The PDF was not changed.";
      return jobsJson({ ok: false, mode: "invoiceRefresh", message }, 403);
    }
    const docId = typeof input.docId === "string" ? input.docId.trim() : "";
    if (!docId) return jobsJson({ ok: false, mode: "invoiceRefresh", message: "Open the Google Doc first. The PDF was not changed." }, 400);
    try {
      const token = await quoteDriveToken(fetch);
      const document = await readQuoteDocText(docId, fetch, token);
      const figures = invoiceFiguresFromText(document.text);
      const number = (typeof input.number === "string" && input.number.trim()) || figures.invoiceNumber;
      if (invoiceUpdateAllowed({ title, address, phones, invoiceNumber: number }) !== "ok") {
        return jobsJson({ ok: false, mode: "invoiceRefresh", message: "A real invoice number was left unchanged. The PDF was not replaced." }, 403);
      }
      figures.invoiceNumber = number;
      const catalogueOpened=await openBillingQuery();
      if(!catalogueOpened&&catalogueDocumentsLiveOn())return jobsJson({ok:false,mode,message:"Document authority unavailable. The PDF was not changed."},503);
      if(catalogueOpened){
        try{
          const catalogue=await readStoredCatalogueDraft(catalogueOpened.query,{business,jobId,number,docId,kind:"invoice"});
          if(catalogue){
            if(!token)return jobsJson({ok:false,mode,message:"The reviewed invoice could not be read. Its PDF was not changed."},503);
            const verified= catalogueInvoiceFigures(catalogue,await invoiceDocJson(token,docId,fetch));
            Object.assign(figures,verified);
            if(!catalogueDocumentsLiveOn())return jobsJson({ok:false,mode,message:"Catalogue PDF retention is disabled. The PDF was not changed."},409);
            try { return jobsJson(await refreshCatalogueInvoicePdf({business,jobId,number,docId,fetchImpl:fetch})); }
            catch { return jobsJson({ok:false,mode,message:"The official PDF could not be verified. Review the draft and any existing retention attempt before retrying. No email was sent."},409); }
          }
        }catch{return jobsJson({ok:false,mode,message:"The catalogue price or document identity changed. The PDF was not changed."},409);}
      }
      let pdfId = "";
      let pdfUrl = "";
      let pdfNote = "The PDF was not replaced. Drive is not connected.";
      const action = quotePdfAction({ testOnly: testOnlyJobs(), connected: await driveIsConnected() });
      if (action === "test-guard") pdfNote = "The PDF was not replaced. TEST-only jobs are required.";
      else if (action === "replace") {
        try {
          const full = await driveFullAccessToken(fetch);
          if (!full) pdfNote = "The PDF was not replaced. Drive is not connected.";
          else if (!invoicePdfReplaceAllowed(document.title, number)) pdfNote = "This document belongs to another invoice. Its PDF was not replaced.";
          else {
            const replaced = await replaceQuotePdf({ token: full, docId, title: document.title, business, folderId: recentInvoiceFolder[business], fetchImpl: fetch });
            pdfId = replaced.fileId;
            pdfUrl = quoteFileLink(replaced.fileId, replaced.webViewLink);
            pdfNote = replaced.retained > 0
              ? `Saved ${replaced.fileName} in Recently. ${replaced.retained} older PDF(s) could not be moved to trash; check before another update.`
              : replaced.trashed === 0
              ? `Saved ${replaced.fileName} in Recently. No older PDF had that name.`
              : `Moved ${replaced.trashed} PDF${replaced.trashed === 1 ? "" : "s"} named ${replaced.fileName} to trash and saved the new one in Recently.`;
          }
        } catch {
          pdfNote = "The amounts were read. The PDF was not replaced.";
        }
      }
      const opened = await openBillingQuery();
      if (pdfId && opened && nativeReadyToSendEnabled()) {
        const payment = await loadInvoicePayment({ query: opened.query, jobId, number }).catch(() => null);
        const type = payment?.invoiceType || "general";
        const filed = await writeNotionInvoiceSent({
          business,
          jobId,
          type,
          number,
          issueDate: payment?.issueDate || melbourneIssueDate(new Date()),
          token: process.env.NOTION_TOKEN?.trim() ?? "",
          fetchImpl: fetch,
          files: { pdfUrl, pdfId, docId },
          markSent: false,
        }).catch(() => ({ ok: false }));
        const jobStatus = notionInvoicingJobStatus(type);
        const acceptance = type === "deposit" ? await quoteAcceptance(opened.query, jobId).catch(() => null) : null;
        const depositEarly = type === "deposit" && !acceptance?.accepted;
        const previous = depositEarly ? null : await setPlatformJobStatus({ query: opened.query, jobId, business, title, status: jobStatus, protectComplete: true }).catch(() => null);
        const jobWritten = !depositEarly && Boolean(previous && invoiceStatusWriteAllowed(previous, jobStatus) && previous !== jobStatus)
          && await patchJob(jobId, { Status: { select: { name: jobStatus } } }).catch(() => false);
        const notes = [filed.ok ? "The invoice file was saved. No email was sent." : "The invoice page was not updated.", depositEarly ? "The quote is not approved yet. The job status was not changed." : "", jobWritten ? "The job was updated." : ""].filter(Boolean);
        if (notes.length > 0) pdfNote += ` ${notes.join(" ")}`;
      }
      const refreshed = opened
        ? await refreshInvoiceRecord({ query: opened.query, branchId: opened.branch, env: process.env, business, jobId, title, address, docId, figures, pdfId, pdfUrl })
        : { updated: false, created: false, invoiceNumber: number, pdfUrl };
      const amounts = [figures.amountEx && `${figures.amountEx} ex GST`, figures.amountInc && `${figures.amountInc} incl GST`, figures.dueDate && `due ${figures.dueDate}`].filter(Boolean).join(", ");
      return jobsJson({
        ok: true,
        mode: "invoiceRefresh",
        invoiceNumber: refreshed.invoiceNumber,
        amountEx: figures.amountEx,
        amountInc: figures.amountInc,
        dueDate: figures.dueDate,
        docId,
        docUrl: `https://docs.google.com/document/d/${docId}`,
        pdfId,
        pdfUrl: quoteFileLink(pdfId, refreshed.pdfUrl || pdfUrl),
        message: refreshed.updated
          ? `Invoice record updated from the doc${amounts ? `: ${amounts}` : ""}. ${pdfNote}`
          : `The doc was read, but the invoice record was not saved. ${pdfNote}`,
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : "The invoice document could not be read.";
      return jobsJson({ ok: false, mode: "invoiceRefresh", message: `${message} The PDF was not changed.` }, 502);
    }
  }
  const business = input.business;
  const type = input.type;
  const jobId = typeof input.jobId === "string" ? input.jobId : "";
  if (!isBusiness(business) || !isInvoiceType(type)) {
    return jobsJson({ ok: false, error: "bad_request", message: "Choose the company and the invoice type." }, 400);
  }
  if (mode === "invoiceContext") {
    const shadowJob = { title: typeof input.title === "string" ? input.title : "", address: typeof input.address === "string" ? input.address : "" };
    const nativeJob = isDepartStyleTestJob({ title: shadowJob.title, address: shadowJob.address, phones: phonesOf(input) });
    if (nativeJob || invoiceLive()) {
      const opened = await openBillingQuery();
      const driveToken = await driveFullAccessToken(fetch).catch(() => null);
      let names: string[] = [];
      if (!nativeJob) {
        try {
          names = await existingInvoiceNames({ business, driveToken });
        } catch {
          return jobsJson({ ok: false, message: invoiceScanFailure }, 503);
        }
      }
      const sequenceNext = opened ? await readSequenceNext(opened.query, business) : 0;
      const contextToken = process.env.NOTION_TOKEN?.trim() ?? "";
      const contextRows = opened ? await listJobInvoices(opened.query, jobId).catch(() => []) : [];
      const contextDraft = await findNotionInvoiceDraft({ business, jobId, type, token: contextToken, fetchImpl: fetch }).catch(() => null);
      const contextPlan = invoiceDraftReuse({
        type,
        rows: contextRows.map((row) => ({ invoiceNumber: row.invoiceNumber, invoiceType: row.invoiceType || "general", docId: row.docId, sent: row.sent, paidAt: row.paidAt })),
        notion: contextDraft,
      });
      const gap = nativeJob && opened && !contextPlan.reuseNumber ? await reusableShadowInvoiceNumber(opened.query) : "";
      let testFloor = 0;
      if (nativeJob && !contextPlan.reuseNumber && !gap) {
        try {
          testFloor = highestTestInvoiceSequence(await invoiceNumberTexts({ business, driveToken }));
        } catch {
          return jobsJson({ ok: false, message: invoiceScanFailure }, 503);
        }
      }
      const fresh = contextPlan.reuseNumber || gap
        ? ""
        : nativeJob
          ? ((opened ? await allocateShadowNumber(opened.query, "invoice", testFloor) : null) ?? "TEST invoice")
          : nextRealInvoiceNumber(business, names, sequenceNext);
      const number = previewInvoiceNumber({ reuse: contextPlan.reuseNumber, gap, fresh });
      const facts = await loadJobPhotoFacts(business, photoJobId(jobId), shadowJob.title);
      const stored = opened ? await listStoredInvoiceTypes(opened.query, jobId).catch(() => []) : [];
      const stage = await loadStageSchedule({
        business,
        jobId,
        kind: type,
        driveToken,
        notionToken: contextToken,
        invoices: contextRows.map((row) => ({ type: row.invoiceType, paidAt: row.paidAt })),
        query: opened?.query ?? null,
        fetchImpl: fetch,
      });
      return jobsJson({
        ok: true,
        mode: "invoiceContext",
        brand: business === "emporo" ? "Emporo Plumbing" : "Emoro Building",
        jobId,
        jobUrl: "",
        jobTitle: shadowJob.title,
        customer: { id: "", name: shadowJob.title },
        property: { id: "", name: shadowJob.address },
        suggestedNumber: number,
        latestNumberSeen: "",
        numberNote: nativeJob ? "TEST job. The real invoice counter was not used." : "This number is reserved when you press Create.",
        today: "",
        invoicesOnJob: "",
        existingInvoice: { id: "", url: "", number: "", status: "", docIds: [] },
        reuseExistingPage: false,
        photoNotes: invoicePhotoDictation(facts),
        photoOptions: invoicePhotoOptions(facts),
        priorInvoices: priorStageHint(stored),
        stageAmountsReady: type === "stage1" || type === "stage2" ? Boolean(stage) : true,
        nextRealNumber: nextRealInvoiceNumber(business, names, sequenceNext),
        numberHint: realNumberHint(business, names, sequenceNext),
      });
    }
    const result = await invoiceContext({ business, type, jobId });
    if (!result.body.ok) return jobsJson(result.body, result.status);
    const facts = await loadJobPhotoFacts(business, photoJobId(jobId), result.body.jobTitle);
    return jobsJson({ ...result.body, photoNotes: invoicePhotoDictation(facts), photoOptions: invoicePhotoOptions(facts) }, result.status);
  }
  if (mode === "invoiceDraft") {
    const spoken = typeof input.dictation === "string" ? input.dictation : "";
    const accepted = parseEmailQuoteJson(JSON.stringify(input.acceptedQuote ?? {}));
    const shadowJob = { title: typeof input.title === "string" ? input.title : "", address: typeof input.address === "string" ? input.address : "", phone: typeof input.phone === "string" ? input.phone : "" };
    if (invoiceModuleOpen(isDepartStyleTestJob({ title: shadowJob.title, address: shadowJob.address, phones: phonesOf(input) }))) {
      const carried = await testInvoiceCarry(business, jobId, shadowJob.address, spoken, input);
      try {
        const drafted = await draftFormalInvoice({ brief: carried.brief });
        const nextTasks = invoiceDraftTasks({ tasks: drafted.tasks, quote: carried.quote, selectedPhotoNotes: selectedPhotoNotes(input.selectedPhotoNotes) });
        return jobsJson({
          ok: true,
          mode: "invoiceDraft",
          draft: { ...drafted, tasks: nextTasks, suggestedClauses: [], qaBox: "keep", amountLayoutSuggestion: "combined", scopeArea: "", depositObjective: "", conditions: [], missing: [], questions: [] },
          differences: [],
          suggestions: [],
          amountSuggestion: carried.amountSuggestion,
        });
      } catch (error) {
        const message = error instanceof Error ? error.message : "The invoice could not be written.";
        return jobsJson({ ok: false, error: "upstream", message }, 502);
      }
    }
    const title = typeof input.title === "string" ? input.title : "";
    const facts = await loadJobPhotoFacts(business, photoJobId(jobId), title);
    const dictation = englishInvoiceDictation(spoken);
    const clauses = await platformWordingLibrary().clauses(business, { text: `${title}\n${dictation}`, invoiceType: invoiceTypeLabel(type), document: "invoice" });
    const result = await invoiceDraft({ business, type, jobId, dictation });
    if (!result.body.ok) return jobsJson(result.body, result.status);
    const nextTasks = attachPhotoFacts(result.body.draft.tasks, facts);
    const current = [result.body.draft.primaryObjective, ...nextTasks.map((task) => `${task.label} ${task.text}`), result.body.draft.notesText].join("\n");
    return jobsJson({ ...result.body, draft: { ...result.body.draft, tasks: nextTasks }, suggestions: suggestAdditions(current, clauses) }, result.status);
  }
  if (mode === "invoiceRevise") {
    const instruction = typeof input.message === "string" ? input.message.trim() : "";
    if (!instruction) return jobsJson({ ok: false, error: "bad_request", message: "Say what to change." }, 400);
    const current: DraftSections = {
      primaryObjective: typeof input.primaryObjective === "string" ? input.primaryObjective : "",
      tasks: tasks(input.tasks),
      recommendation: typeof input.recommendation === "string" ? input.recommendation : "",
      notesText: typeof input.notesText === "string" ? input.notesText : "",
    };
    try {
      const library = platformWordingLibrary();
      const hint = {
        text: [current.primaryObjective, ...current.tasks.map((task) => `${task.label} ${task.text}`), current.notesText].join("\n"),
        invoiceType: invoiceTypeLabel(type),
        document: "invoice" as const,
      };
      const [examples, clauses] = await Promise.all([library.examples(business, hint), library.clauses(business, hint)]);
      const next = await reviseInvoiceSections(current, instruction, libraryPrompt(examples, clauses));
      return jobsJson({ ok: true, mode: "invoiceRevise", draft: next });
    } catch (error) {
      const message = error instanceof Error ? error.message : "The draft could not be rewritten.";
      return jobsJson({ ok: false, error: "upstream", message }, 502);
    }
  }
  if (mode === "invoiceCreate") {
    if(input.cataloguePricing!==undefined){
      if(!catalogueDocumentsLiveOn())return jobsJson({ok:false,message:"Reviewed service-library document creation is disabled. Nothing was reserved or copied."},409);
      const result=await createReviewedCatalogueInvoice({business,jobId,invoiceType:type,pricing:input.cataloguePricing,narrative:{primaryObjective:typeof input.primaryObjective==="string"?input.primaryObjective:"",tasks:tasks(input.tasks),recommendation:typeof input.recommendation==="string"?input.recommendation:"",notesText:typeof input.notesText==="string"?input.notesText:"",modules:invoiceModules(input)},fetchImpl:fetch});
      return jobsJson(result.body,result.status);
    }
    if(catalogueDocumentsLiveOn()){
      const opened=await openBillingQuery();
      if(!opened)return jobsJson({ok:false,message:"Financial draft authority unavailable. Nothing was copied."},503);
      try{await assertLegacyCatalogueClear(opened.query,jobId);}catch{return jobsJson({ok:false,message:"Existing catalogue draft requires review. Nothing was copied."},409);}
    }
    const shadowJob = { title: typeof input.title === "string" ? input.title : "", address: typeof input.address === "string" ? input.address : "", phone: typeof input.phone === "string" ? input.phone : "" };
    const creatingTest = isDepartStyleTestJob({ title: shadowJob.title, address: shadowJob.address, phones: phonesOf(input) });
    if (!creatingTest && a10Enabled()) {
      const selection = selectA10Template({ business, kind: type, realInvoice: true });
      if (!invoiceModuleOpen(false) || selection.mode !== "v4") return jobsJson({ ok: false, message: "The V4 template mapping is not ready. Nothing was copied." }, 503);
    }
    if (invoiceModuleOpen(creatingTest)) {
      const carried = await testInvoiceCarry(business, jobId, shadowJob.address, typeof input.dictation === "string" ? input.dictation : "", input);
      const opened = await openBillingQuery();
      const token = await driveFullAccessToken(fetch).catch(() => null);
      const notionToken = process.env.NOTION_TOKEN?.trim() ?? "";
      if (!creatingTest && a10Enabled()) {
        const selection = selectA10Template({ business, kind: type, realInvoice: true });
        try {
          if (selection.mode !== "v4" || !token) throw new Error("V4 template unavailable");
          await verifyA10Template(selection.template, token, fetch);
        } catch { return jobsJson({ ok: false, message: "The V4 template could not be verified. No invoice number was reserved." }, 503); }
      }
      const stored = opened ? await listJobInvoices(opened.query, jobId).catch(() => []) : [];
      const draft = await findNotionInvoiceDraft({ business, jobId, type, token: notionToken, fetchImpl: fetch }).catch(() => null);
      const plan = invoiceDraftReuse({
        type,
        rows: stored.map((row) => ({ invoiceNumber: row.invoiceNumber, invoiceType: row.invoiceType || "general", docId: row.docId, sent: row.sent, paidAt: row.paidAt })),
        notion: draft,
      });
      const requested = typeof input.invoiceNumber === "string" ? input.invoiceNumber.trim() : "";
      const reuseNumber = creatingTest
        ? (/^TEST_INV_S\d+$/.test(plan.reuseNumber) ? plan.reuseNumber : "")
        : (realInvoiceNumber(business, plan.reuseNumber) ? plan.reuseNumber : "");
      const shownReal = realInvoiceNumber(business, requested) ? requested : "";
      let liveNumber = "";
      if (!creatingTest) {
        const wanted = shownReal || reuseNumber;
        const owner = stored.find((row) => row.invoiceNumber === wanted);
        const openOwner = Boolean(owner && !owner.sent && !owner.paidAt);
        if (wanted && owner && (owner.sent || owner.paidAt)) {
          return jobsJson({ ok: false, message: "That invoice number was already sent. Nothing was copied." }, 409);
        }
        if (wanted && opened && (!owner || openOwner)) {
          liveNumber = owner ? wanted : await reserveLegacyWithCatalogueGuard(opened.query,jobId,q=>keepRealInvoiceNumber({ query:q, business, jobId, invoiceType: type, number: wanted })).catch(()=>null) ?? "";
          if (!liveNumber) return jobsJson({ ok: false, message: "The invoice number could not be reserved. Nothing was copied." }, 503);
        } else {
          let names: string[];
          try {
            names = await existingInvoiceNames({ business, driveToken: token });
          } catch {
            return jobsJson({ ok: false, message: invoiceScanFailure }, 503);
          }
          const sequenceNext = opened ? await readSequenceNext(opened.query, business) : 0;
          liveNumber = opened ? await reserveLegacyWithCatalogueGuard(opened.query,jobId,q=>claimRealInvoiceNumber({query:q,business,jobId,invoiceType:type,externalHighest:highestInvoiceSequence(business,names,sequenceNext)})).catch(()=>null) ?? "" : "";
          if (!liveNumber) return jobsJson({ ok: false, message: "The invoice number could not be reserved. Nothing was copied." }, 503);
        }
      }
      let testFloor = 0;
      if (creatingTest && !reuseNumber) {
        try {
          testFloor = highestTestInvoiceSequence(await invoiceNumberTexts({ business, driveToken: token }));
        } catch {
          return jobsJson({ ok: false, message: invoiceScanFailure }, 503);
        }
      }
      const issuing = creatingTest ? (requested || reuseNumber) : (shownReal || reuseNumber);
      const sameDraft = Boolean(issuing) && issuing === plan.reuseNumber;
      const existingDocId = sameDraft ? plan.existingDocId : "";
      const notionPageId = sameDraft ? plan.pageId : "";
      const modules = invoiceModules(input);
      const stage = await loadStageSchedule({
        business,
        jobId,
        kind: type,
        quoteEx: carried.amountEx,
        driveToken: token,
        notionToken,
        invoices: stored.map((row) => ({ type: row.invoiceType, paidAt: row.paidAt })),
        query: opened?.query ?? null,
        fetchImpl: fetch,
      });
      const created = await createTestGeneralInvoice({
        business,
        jobId,
        title: carried.customer || shadowJob.title,
        address: carried.address || shadowJob.address,
        customerName: carried.customer,
        invoiceNumber: requested,
        type,
        primaryObjective: typeof input.primaryObjective === "string" ? input.primaryObjective : "",
        tasks: invoiceDraftTasks({ tasks: tasks(input.tasks), quote: carried.quote, selectedPhotoNotes: selectedPhotoNotes(input.selectedPhotoNotes) }),
        recommendation: modules.recommendation && typeof input.recommendation === "string" ? input.recommendation : "",
        notesMode: modules.customNote ? "custom" : "remove",
        notesText: modules.customNote && typeof input.notesText === "string" ? input.notesText : "",
        modules: modules ?? invoiceModulesOff,
        scopeArea: typeof input.scopeArea === "string" ? input.scopeArea : "",
        amountEx: carried.amountEx,
        stage,
        token,
        query: opened?.query ?? null,
        branchId: opened?.branch ?? "",
        env: process.env,
        fetchImpl: fetch,
        allocate: (query) => allocateShadowNumber(query, "invoice", testFloor),
        liveNumber,
        existingDocId,
        reuseNumber: creatingTest && (!String(input.invoiceNumber ?? "").trim() || String(input.invoiceNumber).trim() === reuseNumber) ? reuseNumber : "",
      });
      const made = typeof created.body.docId === "string" ? created.body.docId : "";
      const number = typeof created.body.invoiceNumber === "string" ? created.body.invoiceNumber : "";
      if (created.body.ok && number) {
        const pageId = await ensureNotionInvoiceDraft({
          business,
          jobId,
          type,
          number,
          docId: made,
          amountEx: carried.amountEx,
          pageId: draft?.number === number ? notionPageId : "",
          token: notionToken,
          fetchImpl: fetch,
        }).catch(() => "");
        if (pageId) {
          created.body.invoicePageId = pageId;
          created.body.notionUrl = `https://www.notion.so/${pageId.replace(/-/g, "")}`;
        }
      }
      return jobsJson(created.body, created.status);
    }
    if (neonOnlyOn()) return jobsJson({ok:false,message:"The native invoice module is unavailable. Nothing was sent to Make."},503);
    let invoiceNumber = typeof input.invoiceNumber === "string" ? input.invoiceNumber : "";
    if (isBillingTestJob(shadowJob)) {
      const requested = invoiceNumber.trim();
      if (!/^TEST_(INV|CN)_S\d+$/.test(requested)) {
        const kind = /_CN_|credit/i.test(requested) ? "credit" : "invoice";
        const opened = await openBillingQuery();
        const shadow = (opened ? await allocateShadowNumber(opened.query, kind) : null) ?? (kind === "credit" ? "TEST credit" : "TEST invoice");
        invoiceNumber = invoiceNumberForJob({ testJob: true, requested, shadowNumber: shadow });
      }
    }
    const result = await invoiceCreate({
      business,
      type,
      jobId,
      invoiceNumber,
      primaryObjective: typeof input.primaryObjective === "string" ? input.primaryObjective : "",
      tasks: tasks(input.tasks),
      recommendation: typeof input.recommendation === "string" ? input.recommendation : "",
      notesMode: isNotesMode(input.notesMode) ? input.notesMode : "remove",
      notesText: typeof input.notesText === "string" ? input.notesText : "",
      qaBox: isQaChoice(input.qaBox) ? input.qaBox : "keep",
      amountLayout: isAmountLayout(input.amountLayout) ? input.amountLayout : "combined",
      labourLabel: typeof input.labourLabel === "string" ? input.labourLabel : "",
      keepCallout: typeof input.keepCallout === "boolean" ? input.keepCallout : undefined,
      variationDesc: typeof input.variationDesc === "string" ? input.variationDesc : "",
      scopeArea: typeof input.scopeArea === "string" ? input.scopeArea : "",
      depositObjective: typeof input.depositObjective === "string" ? input.depositObjective : "",
      conditions: strings(input.conditions),
    });
    if (result.body.ok && (result.body.status === "created" || result.body.status === "exists")) {
      const created = result.body;
      await scheduleBillingTee(() => runBillingTee({
        env: process.env,
        job: {
          title: typeof input.title === "string" ? input.title : "",
          address: typeof input.address === "string" ? input.address : "",
          phone: typeof input.phone === "string" ? input.phone : "",
          isTest: created.isTest,
        },
        doc: {
          kind: "invoice",
          business,
          jobId,
          invoiceType: type,
          sections: {
            primaryObjective: typeof input.primaryObjective === "string" ? input.primaryObjective : "",
            tasks: tasks(input.tasks),
            recommendation: typeof input.recommendation === "string" ? input.recommendation : "",
            notesMode: isNotesMode(input.notesMode) ? input.notesMode : "remove",
            notesText: typeof input.notesText === "string" ? input.notesText : "",
            qaBox: isQaChoice(input.qaBox) ? input.qaBox : "keep",
            amountLayout: isAmountLayout(input.amountLayout) ? input.amountLayout : "combined",
            labourLabel: typeof input.labourLabel === "string" ? input.labourLabel : "",
            keepCallout: typeof input.keepCallout === "boolean" ? input.keepCallout : undefined,
            variationDesc: typeof input.variationDesc === "string" ? input.variationDesc : "",
            scopeArea: typeof input.scopeArea === "string" ? input.scopeArea : "",
            depositObjective: typeof input.depositObjective === "string" ? input.depositObjective : "",
            conditions: strings(input.conditions),
          },
          makeHookUsed: true,
          note: created.invoiceNumber,
        },
      }));
    }
    return jobsJson(result.body, result.status);
  }
  return jobsJson({ ok: false, error: "bad_request", message: "That request was not valid." }, 400);
}
