import { createReviewedCatalogueQuote } from "@/lib/platform/service-catalogue/catalogue-quote-create";
import { neonOnlyOn } from "@/lib/platform/cutover/flags";
import {openN2FinancialScope,readN2QuoteList} from "@/lib/platform/cutover/n2-financial-view";
import {formalMutationGuardOn,frozenFormalMutationBlocked,frozenQuoteUpdateMessage} from "@/lib/platform/quotes/online/formal-pdf/mutation-guard";
import {listFormalArchives} from "@/lib/platform/quotes/online/formal-pdf/archive-list";
import { jobsJson, requireJobsUser } from "@/lib/jobs-app/guard";
import { draftQuoteSections, reviseQuoteSections } from "@/lib/jobs-app/draft-ai";
import { libraryPrompt, suggestionFills, suggestAdditions, type QuoteSections } from "@/lib/jobs-app/draft-copy";
import { loadJobPhotoFacts, photoFactsText } from "@/lib/jobs-app/photo-facts";
import { photoJobId } from "@/lib/jobs-app/photo-drive";
import {
  createQuotePage,
  fillQuotePlaceholders,
  findJobQuotes,
  isIssuedQuoteId,
  highestQuoteSequence,
  listQuoteIds,
  melbourneDate,
  quoteIdForCreate,
  notionPageUrl,
  planQuoteCreate,
  quoteCreateEnabled,
  quoteDocHasPlaceholders,
  quoteAddressee,
  quoteHookBody,
  quoteHookEnv,
  quoteHookUrl,
  quoteValidUntil,
  readJobQuoteContext,
  updateQuotePage,
  waitForQuoteDocId,
  writeQuoteDocId,
  saveQuotePdfLink,
} from "@/lib/jobs-app/quote-doc";
import { platformWordingLibrary } from "@/lib/jobs-app/wording-library";
import { isBusiness } from "@/lib/jobs-app/types";
import { cleanJobId } from "@/lib/jobs-app/webhooks";
import { catalogueDocumentsLiveOn,assertLegacyCatalogueClear,reserveLegacyWithCatalogueGuard } from "@/lib/platform/service-catalogue/live-admission";
import { claimRealQuoteNumber } from "@/lib/platform/billing/quote-number";
import { scheduleBillingTee } from "@/lib/platform/billing/schedule";
import { assertShadowBranch, productionBranchId } from "@/lib/platform/automations/types";
import { existingQuoteDriveNames, quoteScanFailure } from "@/lib/platform/drive/quote-names";
import { emailBodyHtml } from "@/lib/email-signature";
import { sendGmailMessage } from "@/lib/gmail";
import { billingShadowEnabled, isBillingTestJob } from "@/lib/platform/billing/gate";
import { nativeQuotePdfEnabled, planQuotePdfReplace } from "@/lib/platform/billing/native-quote-pdf";
import { quoteDecisionEnabled, runQuoteDecision, type QuoteDecision } from "@/lib/platform/drive/quote-decision";
import { runVariation, variationEnabled, type VariationAction } from "@/lib/platform/drive/quote-variation";
import { driveFullAccessToken, driveIsConnected } from "@/lib/platform/drive/token";
import { isJobsTodayTest } from "@/lib/jobs-app/jobs-today";
import { isDepartStyleTestJob } from "@/lib/jobs-app/leave-test";
import { copyFlourishQuote, flourishOpen, flourishReplacements, writeFlourishTokens } from "@/lib/platform/drive/flourish-quote";
import { claimFlourishQuoteNumber, flourishNotionCreate, listFlourishQuotes, saveFlourishQuote } from "@/lib/platform/drive/flourish-store";
import { aftercareRunOpen, realVariationFileEnabled, variationFileOpen } from "@/lib/platform/drive/aftercare-actions";
import { realSwitchOn } from "@/lib/platform/real-switch";
import { quotePdfAction, replaceQuotePdf } from "@/lib/platform/drive/quote-pdf";
import { createVerifiedNativeQuotePdf } from "@/lib/platform/drive/native-quote-retained-pdf";
import { flourishFolderId } from "@/lib/platform/drive/flourish-quote";
import { fillFlourishPdf, fillQuoteSideDocs, docLink } from "@/lib/jobs-app/quote-side-docs";
import { aftercareQuoteRecentFolder } from "@/lib/platform/drive/aftercare-actions";
import { copyQuoteWord, nativeQuoteWordAllowed, quoteWordBlocked, quoteWordFileName, quoteWordReplacements, writeQuoteWordTokens } from "@/lib/platform/drive/quote-word";
import { smsJobContacts } from "@/lib/sms-reply-jobs";
import { testOnlyJobs } from "@/lib/platform/test-job";
import { bricksAcceptanceMatches, bricksInclusiveAmount, bricksIntendedRecipient, bricksQuoteBody, isBricksAgentAddress, parseBricksAgent } from "@/lib/platform/billing/bricks";
import { approvalPrompt, quotePreviewThread, quoteReply, quoteTestRecipient, replySubject, searchWork, simpleQuoteEmail, type MailNote } from "@/lib/platform/billing/quote-mail";
import { exportQuotePdf, inspectQuotePdf, quoteDriveToken, quotePdfTextReady, readQuoteDocText } from "@/lib/platform/billing/quote-pdf";
import { quoteFiguresFromText } from "@/lib/jobs-app/quote-doc";
import { prepareExplicitQuoteAmount, commitExplicitQuoteAmount, verifyExplicitQuotePdf, saveNativeQuoteDraftDoc } from "@/lib/jobs-app/explicit-quote-amount";
import { beforePhotoNotes, blindQuoteBrief, customerFacingBrief, filledAmount, linesFromEmail, parseEmailQuoteJson, storedEmails, withoutInspectionCaveat, type QuoteLine } from "@/lib/platform/billing/quote-flow";
import { quoteFileLink } from "@/lib/platform/billing/quote-link";
import { deliverQuoteReply } from "@/lib/platform/billing/quote-send";
import { acceptFromBricks, acceptQuote, allocateShadowNumber, fileQuoteFromDoc, listQuoteShadowLinks, listSimpleQuotes, markShadowQuoteSent, openBillingQuery, quoteAcceptance, readQuoteAmounts, saveBricksJob, saveEmailQuote, saveSimpleQuote, undoBricksAcceptance, undoManualAcceptance } from "@/lib/platform/billing/quote-store";
import { runBillingTee } from "@/lib/platform/billing/tee";
import { draftEmailQuote, splitQuoteEmail } from "@/lib/jobs-app/draft-ai";

export const maxDuration = 120;

function variationAction(value: unknown): VariationAction | "" {
  if (value === "copy1" || value === "copy2" || value === "fence" || value === "export1" || value === "export2" || value === "move1" || value === "move2" || value === "reject1" || value === "reject2" || value === "moveFence" || value === "rejectFence" || value === "next") return value;
  return "";
}

function sections(value: unknown): QuoteSections {
  const row = value && typeof value === "object" ? (value as Record<string, unknown>) : {};
  const workItems = Array.isArray(row.workItems)
    ? row.workItems.slice(0, 3).map((item) => {
        const task = item && typeof item === "object" ? (item as { title?: unknown; desc?: unknown }) : {};
        return { title: typeof task.title === "string" ? task.title : "", desc: typeof task.desc === "string" ? task.desc : "" };
      })
    : [];
  while (workItems.length < 3) workItems.push({ title: "", desc: "" });
  const notes = Array.isArray(row.notes) ? row.notes.filter((item): item is string => typeof item === "string").slice(0, 3) : [];
  while (notes.length < 3) notes.push("");
  return {
    serviceOverview: typeof row.serviceOverview === "string" ? row.serviceOverview : "",
    workItems,
    materials: typeof row.materials === "string" ? row.materials : "",
    notes,
  };
}

function quotePlain(value: QuoteSections): string {
  return [value.serviceOverview, ...value.workItems.flatMap((item) => [item.title, item.desc]), value.materials, ...value.notes].join("\n");
}

function kept(message: string, page: { pageId: string; quoteId?: string; docId?: string }) {
  const docId = page.docId ?? "";
  return jobsJson(
    {
      ok: false,
      error: "upstream",
      message: `${message} This quote record is kept. Check the existing draft before creating another.`,
      notionUrl: notionPageUrl(page.pageId),
      quoteId: page.quoteId ?? "",
      docId,
      docUrl: docId ? `https://docs.google.com/document/d/${docId}` : "",
    },
    502,
  );
}

async function rememberQuote(input: {
  business: "emoro" | "emporo";
  jobId: string;
  title: string;
  address: string;
  customer: string;
  pricing: "one" | "two";
  quoteSections: QuoteSections;
  issueDate: string;
  validUntil: string;
  quoteId: string;
  amountEx?: string;
}) {
  await scheduleBillingTee(() => runBillingTee({
    env: process.env,
    job: { title: input.title, address: input.address },
    doc: {
      kind: "quote",
      business: input.business,
      jobId: input.jobId,
      pricingType: input.pricing,
      customerName: input.customer,
      propertyAddress: input.address,
      sections: { ...input.quoteSections, pricingType: input.pricing, keepBothPricingParagraphs: true, scope: input.quoteSections.serviceOverview, description: input.quoteSections.serviceOverview, amountEx: input.amountEx ?? "" },
      issueDate: input.issueDate,
      validUntil: input.validUntil,
      makeHookUsed: true,
      note: input.quoteId,
      number: /^TEST_Q_S\d+$/.test(input.quoteId) ? input.quoteId : "",
    },
  }));
}

function inclusivePriceLine(amount: string, optionB: string): string {
  if (filledAmount(amount) && filledAmount(optionB)) {
    return `Option A: ${bricksInclusiveAmount(amount)} including GST.\nOption B: ${bricksInclusiveAmount(optionB)} including GST.`;
  }
  if (!filledAmount(amount)) return "";
  return `Total: ${bricksInclusiveAmount(amount)} including GST.`;
}

function quoteLines(value: unknown): QuoteLine[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((item) => {
    const row = item && typeof item === "object" ? (item as { label?: unknown; amount?: unknown }) : {};
    return typeof row.label === "string" ? [{ label: row.label, amount: typeof row.amount === "string" ? row.amount : "" }] : [];
  });
}

function mailNotes(value: unknown, description: string): MailNote[] {
  const notes = Array.isArray(value)
    ? value.flatMap((item) => {
        const row = item && typeof item === "object" ? (item as { from?: unknown; body?: unknown }) : {};
        if (typeof row.from !== "string" || typeof row.body !== "string") return [];
        return [{ from: row.from, body: row.body }];
      })
    : [];
  const from = /^from:\s*(.+)$/im.exec(description)?.[1]?.trim() ?? "";
  if (from) notes.push({ from, body: description });
  return notes;
}

async function storedQuoteThread(jobId: string): Promise<{ threadId: string; subject: string }> {
  const opened = await openBillingQuery();
  if (!opened) return { threadId: "", subject: "" };
  const chase = await opened.query<{ thread_id: string | null; subject: string | null }>(
    `SELECT thread_id, subject FROM platform.tenant_chases WHERE job_id = $1 AND coalesce(thread_id, '') <> '' ORDER BY recorded_at DESC LIMIT 1`,
    [jobId],
  ).catch(() => []);
  if (chase[0]?.thread_id?.trim()) return { threadId: chase[0].thread_id.trim(), subject: chase[0].subject?.trim() ?? "" };
  const job = await opened.query<{ email_thread_id: string | null }>(
    `SELECT email_thread_id FROM platform.jobs WHERE notion_id = $1 AND coalesce(email_thread_id, '') <> '' LIMIT 1`,
    [jobId],
  ).catch(() => []);
  return { threadId: job[0]?.email_thread_id?.trim() ?? "", subject: "" };
}

function quoteLinks(page: { pageId: string; quoteId: string; docId: string }) {
  return {
    pageId: page.pageId,
    quoteId: page.quoteId,
    docId: page.docId,
    docUrl: page.docId ? `https://docs.google.com/document/d/${page.docId}` : "",
    notionUrl: notionPageUrl(page.pageId),
  };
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
  const business = input.business;
  const jobId = cleanJobId(typeof input.jobId === "string" ? input.jobId : "") ?? "";
  if (!isBusiness(business) || !jobId) return jobsJson({ ok: false, error: "bad_request", message: "Choose a job." }, 400);
  try{const scope=await openN2FinancialScope({jobId,business});if(scope){if(input.mode==="quoteList")return jobsJson({ok:true,mode:"quoteList",quotes:await readN2QuoteList(scope),sent:false,driveConnected:false,decision:false,variation:false,createEnabled:false,flourish:false,variationFile:false,aftercareRun:false,reviewRequired:true,message:"Historical quote documents are read-only pending action review."});return jobsJson({ok:false,error:"upstream",message:"This historical job requires a verified financial action. Nothing was changed."},409)}}catch{return jobsJson({ok:false,error:"upstream",message:"Historical financial authority or documents could not be verified. Nothing was changed."},503)}
  const kind = input.kind === "inspection" ? "inspection" : "rough";
  const pricing = input.pricing === "two" ? "two" : "one";
  const title = typeof input.title === "string" ? input.title : "";
  const address = typeof input.address === "string" ? input.address : "";
  const customer = typeof input.customer === "string" ? input.customer : "";
  const spoken = typeof input.brief === "string" ? input.brief : "";
  const shadowJob = { title, address, phone: typeof input.phone === "string" ? input.phone : "" };
  const phones = Array.isArray(input.phones) ? input.phones.filter((item): item is string => typeof item === "string") : [];

  // A reviewed catalogue quote uses only its verified original and A11 pair.
  // Do not permit legacy replace/send or manual decisions to bypass the proof.
  if(["quoteRefresh","quoteDocRefresh","quoteSend","quoteDecision","quoteVariation"].includes(String(input.mode))){
    const opened=await openBillingQuery();
    if(!opened&&catalogueDocumentsLiveOn())return jobsJson({ok:false,message:"Quotation authority unavailable. Nothing changed."},503);
    if(opened){try{await assertLegacyCatalogueClear(opened.query,jobId);}catch{return jobsJson({ok:false,message:"This job has a reviewed financial document. Use its verified original PDF and formal pair; nothing changed or was sent."},409);}}
  }
  if (input.mode === "quoteDecision") {
    if (!quoteDecisionEnabled()) {
      return jobsJson({ ok: false, error: "disabled", message: "Quote approve is off. Nothing was moved.", changed: false, sent: false }, 403);
    }
    const decision: QuoteDecision | "" = input.decision === "approve" || input.decision === "reject" ? input.decision : "";
    const pageId = typeof input.pageId === "string" ? input.pageId.trim() : "";
    if (!decision || !pageId) return jobsJson({ ok: false, error: "bad_request", message: "Choose approve or reject.", changed: false, sent: false }, 400);
    const driveToken = await driveFullAccessToken().catch(() => null);
    const result = await runQuoteDecision({
      decision,
      business,
      jobId,
      pageId,
      fetchImpl: fetch,
      driveToken,
      notionToken: process.env.NOTION_TOKEN?.trim() ?? "",
    });
    return jobsJson({ ok: result.ok, mode: "quoteDecision", changed: result.changed, status: result.status, message: result.message, sent: false }, result.http);
  }

  if (input.mode === "quoteVariation") {
    if (!variationEnabled()) {
      return jobsJson({ ok: false, error: "disabled", message: "Variation is off. Nothing was copied.", changed: false, sent: false }, 403);
    }
    const action = variationAction(input.action);
    const pageId = typeof input.pageId === "string" ? input.pageId.trim() : "";
    if (!action || !pageId) return jobsJson({ ok: false, error: "bad_request", message: "Choose a variation.", changed: false, sent: false }, 400);
    const variationTest = isDepartStyleTestJob({ title, address, phones });
    if (action === "export1" || action === "export2" || action === "move1" || action === "move2" || action === "reject1" || action === "reject2" || action === "moveFence" || action === "rejectFence") {
      if (!variationFileOpen(process.env, variationTest)) {
        return jobsJson({ ok: false, message: "Export or move of an existing variation is off for this job. Nothing was changed.", changed: false, sent: false }, 403);
      }
    }
    const driveToken = await driveFullAccessToken().catch(() => null);
    const result = await runVariation({
      allowRealFile: !variationTest && realVariationFileEnabled(),
      action,
      business,
      jobId,
      pageId,
      force: input.force === true,
      fetchImpl: fetch,
      driveToken,
      notionToken: process.env.NOTION_TOKEN?.trim() ?? "",
    });
    return jobsJson({ ok: result.ok, mode: "quoteVariation", changed: result.changed, status: result.status, message: result.message, docId: result.docId ?? "", sent: false }, result.http);
  }

  if (input.mode === "quotePmSearch" || input.mode === "quoteApproval") {
    if (!billingShadowEnabled() || !isBillingTestJob(shadowJob)) {
      return jobsJson({ ok: true, mode: input.mode, work: "", threadId: "", subject: "", pmEmail: "", show: false, excerpt: "", sent: false });
    }
    const opened = await openBillingQuery();
    const stored = opened
      ? await opened.query<{ pm_email: string | null; thread_id: string | null; subject: string | null }>(
          `SELECT pm_email, thread_id, subject FROM platform.tenant_chases WHERE job_id = $1 ORDER BY recorded_at DESC LIMIT 1`,
          [jobId],
        ).catch(() => [])
      : [];
    const pmEmail = (typeof input.pmEmail === "string" ? input.pmEmail : stored[0]?.pm_email ?? "").trim();
    const messages = mailNotes(input.messages, typeof input.description === "string" ? input.description : "");
    const work = searchWork({ description: typeof input.description === "string" ? input.description : "", pmEmail, messages });
    const bricksMail = parseBricksAgent({
      from: typeof input.from === "string" ? input.from : pmEmail,
      subject: typeof input.subject === "string" ? input.subject : stored[0]?.subject ?? "",
      body: typeof input.description === "string" ? input.description : "",
    });
    if (bricksMail && input.mode === "quoteApproval" && bricksMail.kind === "accepted" && isBricksAgentAddress(typeof input.from === "string" ? input.from : "")) {
      const remembered = opened
        ? await opened.query<{ agency_job_number: string | null; reference_number: string | null }>(
            `SELECT agency_job_number, reference_number FROM platform.billing_agency_jobs WHERE job_id = $1`,
            [jobId],
          ).catch(() => [])
        : [];
      const storedJob = { jobNumber: remembered[0]?.agency_job_number || bricksMail.jobNumber, reference: remembered[0]?.reference_number || bricksMail.reference };
      if (bricksAcceptanceMatches({ from: String(input.from), subject: String(input.subject ?? ""), body: String(input.description ?? "") }, storedJob)) {
        const marked = await acceptFromBricks({
          env: process.env,
          job: shadowJob,
          jobId,
          emailId: typeof input.emailId === "string" ? input.emailId : bricksMail.jobNumber,
          at: new Date().toISOString(),
          query: opened?.query ?? null,
          branchId: opened?.branch ?? "",
        });
        return jobsJson({ ok: true, mode: input.mode, work, threadId: stored[0]?.thread_id ?? "", subject: stored[0]?.subject ?? "", pmEmail, show: false, excerpt: "", autoAccepted: marked.reason === "accepted" || marked.reason === "already accepted", note: "Accepted automatically from B+A email", sent: false });
      }
    }
    if (bricksMail && bricksMail.kind !== "accepted") {
      await saveBricksJob({
        env: process.env,
        job: shadowJob,
        jobId,
        jobNumber: bricksMail.jobNumber,
        reference: bricksMail.reference,
        tradeUrl: bricksMail.tradeUrl,
        threadId: stored[0]?.thread_id ?? "",
        query: opened?.query ?? null,
        branchId: opened?.branch ?? "",
      });
    }
    const approval = approvalPrompt(messages, pmEmail);
    return jobsJson({
      ok: true,
      mode: input.mode,
      work,
      threadId: stored[0]?.thread_id ?? "",
      subject: stored[0]?.subject ?? "",
      pmEmail,
      show: approval.show,
      excerpt: approval.excerpt,
      sent: false,
    });
  }

  if (input.mode === "quoteUndoBa") {
    const opened = await openBillingQuery();
    const result = await undoBricksAcceptance({ env: process.env, job: shadowJob, jobId, query: opened?.query ?? null, branchId: opened?.branch ?? "" });
    return jobsJson({ ok: result.undone, mode: "quoteUndoBa", ...result, sent: false });
  }

  if (input.mode === "quotePdfCheck") {
    if (!billingShadowEnabled() || !isBillingTestJob(shadowJob)) {
      return jobsJson({ ok: false, mode: "quotePdfCheck", sent: false, message: "PDF check is only for a TEST job. Nothing was sent." }, 403);
    }
    const docId = typeof input.docId === "string" ? input.docId.trim() : "";
    if (!docId) return jobsJson({ ok: false, mode: "quotePdfCheck", sent: false, message: "The quote document is not ready. Nothing was sent." }, 400);
    try {
      const token = await quoteDriveToken(fetch);
      const amountEx = typeof input.amount === "string" ? input.amount : "";
      const reviewed = await inspectQuotePdf(docId, fetch, token);
      const problems = quotePdfTextReady(reviewed.text, amountEx);
      const message = problems.length > 0
        ? `${problems.join(" ")} Nothing was sent.`
        : `PDF export ok. ${reviewed.bytes.byteLength} bytes. The totals are in the file and no placeholder is left. Nothing was sent.`;
      return jobsJson({ ok: true, mode: "quotePdfCheck", sent: false, ready: problems.length === 0, bytes: reviewed.bytes.byteLength, pdfBase64: Buffer.from(reviewed.bytes).toString("base64"), message });
    } catch (error) {
      const message = error instanceof Error ? error.message : "The quote PDF could not be exported.";
      return jobsJson({ ok: false, mode: "quotePdfCheck", sent: false, message }, 502);
    }
  }

  if (input.mode === "quotePreview") {
    const storedThread = await storedQuoteThread(jobId);
    const thread = quotePreviewThread({
      clientThread: typeof input.threadId === "string" ? input.threadId : "",
      storedThread: storedThread.threadId,
      clientSubject: typeof input.subject === "string" ? input.subject : "",
      storedSubject: storedThread.subject,
      fallbackSubject: `Quote for ${address}`,
    });
    const subject = thread.subject;
    const scope = typeof input.scope === "string" ? input.scope : "";
    const amount = typeof input.amount === "string" ? input.amount : "";
    const optionB = typeof input.optionB === "string" ? input.optionB : "";
    const priceLine = inclusivePriceLine(amount, optionB);
    const bricks = parseBricksAgent({
      from: typeof input.from === "string" ? input.from : "",
      subject,
      body: typeof input.description === "string" ? input.description : "",
    });
    if (bricks && bricks.kind !== "accepted") {
      const extra = filledAmount(optionB) ? `Option B: ${bricksInclusiveAmount(optionB)} including GST.` : "";
      const body = bricksQuoteBody({ company: business, amountEx: amount, comments: [scope, extra].filter(Boolean).join("\n") });
      return jobsJson({
        ok: true,
        mode: "quotePreview",
        bricks: true,
        subject: replySubject(subject),
        text: body.text,
        amountLabel: body.amountLine.replace(/^Quote Amount:\s*/, ""),
        comment: scope,
        tradeUrl: bricks.tradeUrl,
        intendedTo: bricksIntendedRecipient(),
        sendsTo: quoteTestRecipient,
        sent: false,
        to: isBillingTestJob(shadowJob) ? quoteTestRecipient : bricksIntendedRecipient(),
        reply: thread.reply,
        threadId: thread.threadId,
        attachment: input.kind === "formal" ? "quote.pdf" : "",
      });
    }
    const mail = quoteReply({
      company: business,
      kind: input.kind === "formal" ? "formal" : "email",
      address,
      subject,
      scope,
      lines: quoteLines(input.lines),
      amount,
      priceLine,
    });
    return jobsJson({
      ok: true,
      mode: "quotePreview",
      bricks: false,
      ...mail,
      sent: false,
      to: isBillingTestJob(shadowJob) ? quoteTestRecipient : (typeof input.pmEmail === "string" && input.pmEmail.includes("@") ? input.pmEmail : "property manager"),
      reply: thread.reply,
      threadId: thread.threadId,
      attachment: input.kind === "formal" ? "quote.pdf" : "",
    });
  }

  if (input.mode === "quoteSend") {
    try {
      let pdf: Uint8Array | undefined;
      const amount = typeof input.amount === "string" ? input.amount : "";
      const optionB = typeof input.optionB === "string" ? input.optionB : "";
      const priceLine = inclusivePriceLine(amount, optionB);
      if (!filledAmount(amount) || (optionB.trim() && !filledAmount(optionB))) {
        return jobsJson({ ok: false, mode: "quoteSend", sent: false, message: "Enter the amount before sending." }, 400);
      }
      if (input.kind === "formal") {
        const docId = typeof input.docId === "string" ? input.docId.trim() : "";
        if (!docId) return jobsJson({ ok: false, mode: "quoteSend", sent: false, message: "The quote document is not ready. Nothing was sent." }, 400);
        const token = await quoteDriveToken(fetch);
        pdf = await exportQuotePdf(docId, fetch, token, amount, optionB);
      }
      const work = typeof input.scope === "string" ? input.scope : "";
      const bricks = input.bricks === true || Boolean(parseBricksAgent({
        from: typeof input.from === "string" ? input.from : "",
        subject: typeof input.subject === "string" ? input.subject : "",
        body: typeof input.description === "string" ? input.description : "",
      })?.jobNumber);
      const result = await deliverQuoteReply({
        env: process.env,
        job: shadowJob,
        company: business,
        kind: input.kind === "formal" ? "formal" : "email",
        address,
        subject: typeof input.subject === "string" ? input.subject : "",
        threadId: typeof input.threadId === "string" ? input.threadId : "",
        scope: bricks && filledAmount(optionB) ? [work, `Option B: ${bricksInclusiveAmount(optionB)} including GST.`].filter(Boolean).join("\n") : work,
        lines: quoteLines(input.lines),
        amount,
        priceLine,
        bricks,
        pdf,
        send: (message) => sendGmailMessage({ ...message, html: emailBodyHtml(message.text, business) }),
      });
      if (result.sent) {
        const opened = await openBillingQuery();
        await markShadowQuoteSent({ env: process.env, job: shadowJob, jobId, query: opened?.query ?? null, branchId: opened?.branch ?? "" });
      }
      return jobsJson({ ok: result.sent, mode: "quoteSend", ...result });
    } catch (error) {
      const message = error instanceof Error ? error.message : "The email was not sent.";
      return jobsJson({ ok: false, mode: "quoteSend", sent: false, message }, 502);
    }
  }

  if (input.mode === "quoteEmails") {
    const sent = Array.isArray(input.sent)
      ? input.sent.flatMap((item) => {
          const row = item && typeof item === "object" ? (item as { id?: unknown; subject?: unknown; body?: unknown }) : {};
          if (typeof row.id !== "string" || typeof row.body !== "string") return [];
          return [{ id: row.id, subject: typeof row.subject === "string" ? row.subject : "", body: row.body }];
        })
      : [];
    return jobsJson({ ok: true, mode: "quoteEmails", emails: storedEmails({ description: typeof input.description === "string" ? input.description : "", sent }) });
  }

  if (input.mode === "quoteList") {
    const strict=neonOnlyOn();
    try {
      const pages = await findJobQuotes(business, jobId, fetch);
      const formalArchives = await listFormalArchives(business,jobId).catch(error=>{if(strict)throw error;return []});
      const opened = await openBillingQuery();
      if(strict&&!opened)throw Error("Owned quote database unavailable");
      const simple = opened ? await listSimpleQuotes(opened.query, jobId,business).catch(error=>{if(strict)throw error;return []}) : [];
      const links = opened ? await listQuoteShadowLinks(opened.query, jobId,business).catch(error=>{if(strict)throw error;return []}) : [];
      const flourishQuotes = opened ? await listFlourishQuotes(opened.query, jobId,business,strict) : [];
      const linkFor = (quoteId: string) => links.find((link) => link.number === quoteId.trim());
      const driveToken = await driveFullAccessToken(fetch).catch(() => null);
      const flourishListed = await Promise.all(flourishQuotes.map(async (quote) => ({
        pageId: quote.id,
        quoteId: quote.quoteNumber,
        docId: quote.docId,
        docUrl: quote.docUrl || docLink(quote.docId),
        pdfUrl: driveToken ? await fillFlourishPdf(driveToken, quote.quoteNumber, "", fetch) : "",
        status: quote.status || "Quote Created",
        source: "flourish",
        description: "",
        amountEx: "",
        amountInc: "",
        emailText: "",
        notionUrl: "",
      })));
      const formalListed = await Promise.all(pages.map(async (page) => {
            const link = linkFor(page.quoteId);
            const side = driveToken ? await fillQuoteSideDocs({
              business,
              quoteId: page.quoteId,
              address,
              issueDate: page.issueDate,
              docId: page.docId,
              doc1: page.doc1 ?? "",
              doc2: page.doc2 ?? "",
              pdf1Url: page.pdf1Url ?? "",
              pdf2Url: page.pdf2Url ?? "",
              aftercareDocId: page.aftercareDocId ?? "",
              aftercarePdfUrl: page.aftercarePdfUrl ?? "",
              fenceDocId: page.fenceDocId ?? "",
              fencePdfUrl: page.fencePdfUrl ?? "",
              token: driveToken,
              fetchImpl: fetch,
            }) : null;
            const docId = side?.docId ?? page.docId;
            const fenceDocId = side?.fenceDocId ?? page.fenceDocId ?? "";
            return {
              pageId: page.pageId,
              quoteId: page.quoteId,
              docId,
              docUrl: docId ? `https://docs.google.com/document/d/${docId}` : "",
              fenceQuote: Boolean(fenceDocId) && !docId,
              doc1: side?.doc1 ?? page.doc1 ?? "",
              doc2: side?.doc2 ?? page.doc2 ?? "",
              doc1Url: docLink(side?.doc1 ?? page.doc1 ?? ""),
              doc2Url: docLink(side?.doc2 ?? page.doc2 ?? ""),
              pdf1Url: side?.pdf1Url ?? page.pdf1Url ?? "",
              pdf2Url: side?.pdf2Url ?? page.pdf2Url ?? "",
              moved1: page.moved1 === true,
              moved2: page.moved2 === true,
              aftercareDocId: side?.aftercareDocId ?? page.aftercareDocId ?? "",
              aftercareDocUrl: docLink(side?.aftercareDocId ?? page.aftercareDocId ?? ""),
              aftercarePdfUrl: side?.aftercarePdfUrl ?? page.aftercarePdfUrl ?? "",
              fenceDocId,
              fenceDocUrl: docLink(fenceDocId),
              fencePdfUrl: side?.fencePdfUrl ?? page.fencePdfUrl ?? "",
              fenceFiled: side?.fenceFiled ?? "",
              pdfUrl: link?.pdfUrl || page.pdfUrl || "",
              formalPdfVersions:formalArchives.filter(item=>item.quoteNumber===page.quoteId),
              status: link?.status || page.status || "Draft",
              decisionStatus: page.status || "",
              source: "formal",
              description: "",
              amountEx: "",
              amountInc: "",
              emailText: "",
              notionUrl: notionPageUrl(page.pageId),
            };
          }));
      return jobsJson({
        ok: true,
        mode: "quoteList",
        quotes: [
          ...flourishListed,
          ...simple.map((quote) => ({
            pageId: quote.id,
            quoteId: quote.number,
            docId: "",
            docUrl: "",
            pdfUrl: quote.pdfUrl,
            status: quote.status,
            source: "simple",
            description: quote.description,
            amountEx: quote.amountEx,
            amountInc: quote.amountInc,
            emailText: quote.emailText,
            notionUrl: "",
          })),
          ...formalListed,
        ],
        sent: false,
        driveConnected: await driveIsConnected().catch(() => false),
        decision: quoteDecisionEnabled() && (isJobsTodayTest({ title, address, phones }) || realSwitchOn(process.env, "quoteDecision")),
        variation: variationEnabled() && (isJobsTodayTest({ title, address, phones }) || realSwitchOn(process.env, "variation")),
        createEnabled: quoteCreateEnabled(),
        flourish: flourishOpen({ testJob: isDepartStyleTestJob({ title, address, phones }), business }),
        variationFile: variationFileOpen(process.env, isDepartStyleTestJob({ title, address, phones })),
        aftercareRun: business === "emoro" && aftercareRunOpen(process.env, isDepartStyleTestJob({ title, address, phones })),
      });
    } catch {
      if(strict)return jobsJson({ok:false,mode:"quoteList",message:"Quotation history could not be verified. No document was created or changed."},503);
      return jobsJson({ ok: true, mode: "quoteList", quotes: [], sent: false, driveConnected: await driveIsConnected().catch(() => false), decision: false, variation: false });
    }
  }

  if (input.mode === "quoteMarkSent") {
    if (!isBillingTestJob(shadowJob)) return jobsJson({ ok: false, mode: "quoteMarkSent", sent: false, message: "Only a TEST job can mark a shadow quote sent. Nothing was emailed." }, 403);
    const opened = await openBillingQuery();
    const marked = await markShadowQuoteSent({ env: process.env, job: shadowJob, jobId, query: opened?.query ?? null, branchId: opened?.branch ?? "", number: typeof input.number === "string" ? input.number : "" });
    return jobsJson({ ok: marked.updated, mode: "quoteMarkSent", ...marked, sent: false, message: marked.updated ? `Shadow quote marked sent. ${marked.number}` : "The shadow quote was not updated. Nothing was emailed." });
  }

  if (input.mode === "quoteUndo") {
    if (!isBillingTestJob(shadowJob)) return jobsJson({ ok: false, error: "test_only", message: "Only a TEST job can change a quote. Nothing was sent.", sent: false }, 403);
    const opened = await openBillingQuery();
    const result = await undoManualAcceptance({ env: process.env, job: shadowJob, jobId, query: opened?.query ?? null, branchId: opened?.branch ?? "", number: typeof input.number === "string" ? input.number : "" });
    return jobsJson({ ok: result.undone, mode: "quoteUndo", ...result, sent: false });
  }

  if (input.mode === "quoteEmail" || input.mode === "quoteImport" || input.mode === "quoteImportSave" || input.mode === "quoteAccept" || input.mode === "quoteCheck") {
    if (!isBillingTestJob(shadowJob)) return jobsJson({ ok: false, error: "test_only", message: "Email quote is only for a TEST job. Nothing was sent.", sent: false }, 403);
    try {
      if (input.mode === "quoteCheck") {
        const opened = await openBillingQuery();
        if (!opened) return jobsJson({ ok: true, mode: "quoteCheck", quoteCount: 0, accepted: false, quote: null, sent: false });
        const state = await quoteAcceptance(opened.query, jobId);
        return jobsJson({ ok: true, mode: "quoteCheck", ...state, sent: false });
      }
      if (input.mode === "quoteAccept") {
        const opened = await openBillingQuery();
        const result = await acceptQuote({ env: process.env, job: shadowJob, jobId, query: opened?.query ?? null, branchId: opened?.branch ?? "", detail: { source: "manual" }, number: typeof input.number === "string" ? input.number : "" });
        const message = result.accepted ? "Saved as accepted." : ("message" in result && result.message ? result.message : "The quote was not marked accepted.");
        return jobsJson({ ok: result.accepted, mode: "quoteAccept", ...result, message, sent: false }, result.accepted ? 200 : 409);
      }
      const emailBody = typeof input.email === "string" ? input.email : "";
      const quote = input.mode === "quoteImport" || input.mode === "quoteImportSave"
        ? await splitQuoteEmail(emailBody).catch(() => parseEmailQuoteJson(emailBody) ?? { scope: "", lines: linesFromEmail(emailBody), amount: "", text: emailBody })
        : await draftEmailQuote({ kind, pricing, brief: spoken });
      if (input.mode === "quoteImport") return jobsJson({ ok: true, mode: "quoteImport", quote, sent: false });
      const opened = await openBillingQuery();
      const saved = await saveEmailQuote({
        env: process.env,
        job: shadowJob,
        business,
        jobId,
        quote,
        address,
        customer,
        query: opened?.query ?? null,
        branchId: opened?.branch ?? "",
      });
      return jobsJson({ ok: true, mode: input.mode, quote, saved: saved.saved, sent: false });
    } catch (error) {
      const message = error instanceof Error ? error.message : "The quote could not be written.";
      return jobsJson({ ok: false, error: "upstream", message, sent: false }, 502);
    }
  }

  if (input.mode === "quoteDraft" || input.mode === "quoteRevise") {
    try {
      const library = platformWordingLibrary();
      const hint = { text: [title, spoken].filter(Boolean).join("\n"), document: "quote" as const };
      const [examples, clauses, job, facts] = await Promise.all([
        library.examples(business, hint),
        library.clauses(business, hint),
        readJobQuoteContext(business, jobId, fetch),
        loadJobPhotoFacts(business, photoJobId(jobId), title),
      ]);
      const photo = customerFacingBrief(input.photos === "before" ? beforePhotoNotes(facts) : photoFactsText(facts));
      const context = blindQuoteBrief({ note: customerFacingBrief(spoken), photoNotes: photo, pmText: customerFacingBrief(typeof input.pmText === "string" ? input.pmText : "") });
      const fills = suggestionFills({ agency: job?.customerName, tenant: customer, address: job?.address || address });
      if (input.mode === "quoteRevise") {
        const message = typeof input.message === "string" ? input.message.trim() : "";
        if (!message) return jobsJson({ ok: false, error: "bad_request", message: "Say what to change." }, 400);
        const next = await reviseQuoteSections(sections(input.sections), message);
        return jobsJson({ ok: true, mode: "quoteRevise", sections: next, suggestions: suggestAdditions(quotePlain(next), clauses, context, { minScore: 1, fills }).filter((item) => !/subject to (a )?site inspection/i.test(item)) });
      }
      const brief = blindQuoteBrief({ note: customerFacingBrief(spoken), photoNotes: photo && !customerFacingBrief(spoken).includes(photo) ? photo : "", pmText: customerFacingBrief(typeof input.pmText === "string" ? input.pmText : "") });
      if (!brief) return jobsJson({ ok: false, error: "bad_request", message: "Add the work order notes or the site notes." }, 400);
      const drafted = await draftQuoteSections({ kind, brief, library: libraryPrompt(examples, clauses), title });
      drafted.serviceOverview = customerFacingBrief(withoutInspectionCaveat(drafted.serviceOverview));
      drafted.workItems = drafted.workItems.map((item) => ({ title: customerFacingBrief(item.title), desc: customerFacingBrief(withoutInspectionCaveat(item.desc)) }));
      drafted.notes = drafted.notes.map((note) => customerFacingBrief(withoutInspectionCaveat(note)));
      return jobsJson({ ok: true, mode: "quoteDraft", sections: drafted, suggestions: suggestAdditions(quotePlain(drafted), clauses, context, { minScore: 1, fills }).filter((item) => !/subject to (a )?site inspection/i.test(item)) });
    } catch (error) {
      const message = error instanceof Error ? error.message : "The quote could not be written.";
      return jobsJson({ ok: false, error: "upstream", message }, 502);
    }
  }

  if (input.mode === "quoteRefresh") {
    const testJob = isBillingTestJob(shadowJob);
    const flagOn = nativeQuotePdfEnabled();
    if ((testJob && !billingShadowEnabled()) || (!testJob && !flagOn)) {
      return jobsJson({ ok: false, mode: "quoteRefresh", sent: false, message: "Updating a quote record is only for a TEST job. The PDF was not changed." }, 403);
    }
    const docId = typeof input.docId === "string" ? input.docId.trim() : "";
    if (!docId) return jobsJson({ ok: false, mode: "quoteRefresh", sent: false, message: "Open the Google Doc first. The PDF was not changed." }, 400);
    try {
      const protectFormal = formalMutationGuardOn();
      const openedForGuard = protectFormal ? await openBillingQuery() : null;
      const pageId = typeof input.pageId === "string" ? input.pageId.trim() : "";
      const requestedNumber = typeof input.number === "string" ? input.number.trim() : "";
      if (protectFormal) {
        if (!openedForGuard) return jobsJson({ok:false,mode:"quoteRefresh",sent:false,message:"Formal quotation authority unavailable. Nothing was changed."},503);
        if (await frozenFormalMutationBlocked(openedForGuard.query,{business,jobId,number:requestedNumber,pageId,docId})) return jobsJson({ok:false,mode:"quoteRefresh",sent:false,message:frozenQuoteUpdateMessage},409);
      }
      const token = await quoteDriveToken(fetch);
      const document = await readQuoteDocText(docId, fetch, token);
      const figures = quoteFiguresFromText(document.text);
      const openedForAmounts = openedForGuard ?? await openBillingQuery();
      const quoteNumber = requestedNumber || figures.quoteId;
      if (protectFormal && openedForAmounts && await frozenFormalMutationBlocked(openedForAmounts.query,{business,jobId,number:figures.quoteId || quoteNumber,pageId,docId})) return jobsJson({ok:false,mode:"quoteRefresh",sent:false,message:frozenQuoteUpdateMessage},409);
      // Quote lists are passive. Capture the exact original price before any
      // PDF change so only this explicit Update can commit a new total.
      const explicitAmount = neonOnlyOn() && !testJob && openedForAmounts
        ? await prepareExplicitQuoteAmount(openedForAmounts.query, {business,jobId,pageId,number:quoteNumber,docId}, document.text, figures.quoteId)
        : null;
      const saved = openedForAmounts ? await readQuoteAmounts(openedForAmounts.query, jobId, quoteNumber).catch(() => null) : null;
      const plan = planQuotePdfReplace({ testJob, flagOn, quoteId: quoteNumber || figures.quoteId, docTitle: document.title });
      const realQuote = testJob && (/^EMB_Q_|^EMP_Q_/.test(quoteNumber.trim()) || figures.quoteId.trim() === "EMB_Q_0064");
      if (realQuote || !plan.replace) {
        return jobsJson({ ok: false, mode: "quoteRefresh", sent: false, message: realQuote ? "A real quote was left unchanged. The PDF was not replaced." : plan.message }, 403);
      }
      let pdfId = "";
      let pdfPointerSaved = false;
      let pdfUrl = saved?.pdfUrl ?? "";
      let pdfNote = "The PDF was not replaced. Drive is not connected.";
      const connected = await driveIsConnected();
      const action = testJob ? quotePdfAction({ testOnly: testOnlyJobs(), connected }) : (connected ? "replace" : "not-connected");
      if (action === "test-guard") pdfNote = "The PDF was not replaced. TEST-only jobs are required.";
      else if (action === "replace") {
        try {
          const full = await driveFullAccessToken(fetch);
          if (!full) pdfNote = "The PDF was not replaced. Drive is not connected.";
          else {
            const replaced = explicitAmount
              ? await createVerifiedNativeQuotePdf({token:full,docId,title:document.title,business,fetchImpl:fetch,
                  verifyExport:(bytes)=>verifyExplicitQuotePdf(explicitAmount,bytes)})
              : await replaceQuotePdf({token:full,docId,title:document.title,business,fetchImpl:fetch});
            pdfId = replaced.fileId;
            pdfUrl = quoteFileLink(replaced.fileId, replaced.webViewLink);
            pdfNote = explicitAmount
              ? "Saved the new PDF. Previous versions retained."
              : replaced.retained > 0
              ? `Saved ${replaced.fileName} in Recently. ${replaced.retained} older PDF(s) could not be moved to trash; check before another update.`
              : replaced.trashed === 0
              ? `Saved ${replaced.fileName} in Recently. No older PDF had that name.`
              : `Moved ${replaced.trashed} PDF${replaced.trashed === 1 ? "" : "s"} named ${replaced.fileName} to trash and saved the new one in Recently.`;
            if(explicitAmount&&openedForAmounts){
              // Commit the exact new file pointer and verified total together.
              // The old PDF remains accessible if this transaction fails.
              pdfUrl=quoteFileLink(pdfId,"");
              pdfPointerSaved=await commitExplicitQuoteAmount(openedForAmounts.query,explicitAmount,{id:pdfId,url:pdfUrl,issueDate:melbourneDate(new Date())}).catch(()=>false);
              if(!pdfPointerSaved)return jobsJson({ok:false,mode:"quoteRefresh",sent:false,pdfId,pdfUrl,pdfReplaced:true,message:"New PDF saved, previous PDF retained, but the quotation record was not changed. Check before retrying."},409);
            } else if (pageId) {
              const noted = await saveQuotePdfLink(pageId, replaced.fileId, pdfUrl, fetch, { status: "Quote Pending Approve", issueDate: melbourneDate(new Date()) }).catch(() => false);
              pdfPointerSaved = noted;
              if (!noted) pdfNote += " The quote page was not updated.";
            }
          }
        } catch (error) {
          pdfNote = error instanceof Error && error.message === "The exported PDF does not match the verified quotation total."
            ? error.message + " The previous PDF was retained."
            : "The amounts were read. The PDF was not replaced.";
        }
      }
      if(neonOnlyOn()&&!testJob&&(!pdfId||!pdfPointerSaved))
        return jobsJson({ok:false,mode:"quoteRefresh",sent:false,quoteId:quoteNumber,pdfId,pdfUrl,pdfReplaced:Boolean(pdfId),message:pdfNote+" The recorded quote was not changed."},409);
      const opened = openedForAmounts ?? await openBillingQuery();
      const refreshed = opened ? await fileQuoteFromDoc({ query: opened.query, business, jobId, quoteId: quoteNumber, figures: { ...figures, pdfId, pdfUrl, preserveAmounts: neonOnlyOn() && !testJob && (!explicitAmount?.amount || !pdfId || !pdfPointerSaved) }, testJob }).catch(()=>({updated:false,created:false,number:quoteNumber,pdfUrl})) : { updated: false, created: false, number: quoteNumber, pdfUrl };
      const amounts = neonOnlyOn() && !testJob && !explicitAmount?.amount ? "" : [figures.amountEx && `${figures.amountEx} ex GST`, figures.amountInc && `${figures.amountInc} incl GST`, figures.depositInc && `deposit ${figures.depositInc}`, figures.finalInc && `final ${figures.finalInc}`].filter(Boolean).join(", ");
      const filed = Boolean(pdfId);
      let amountNote = "";
      if (neonOnlyOn() && !testJob) {
        if (!filed || !pdfPointerSaved) return jobsJson({ok:false,mode:"quoteRefresh",sent:false,quoteId:refreshed.number,pdfId,pdfUrl:quoteFileLink(pdfId,refreshed.pdfUrl||pdfUrl),pdfReplaced:filed,message:pdfNote+" The recorded quote was not changed."},409);
        amountNote = explicitAmount?.amount ? " Recorded quote amount verified." : " The recorded amount was left unchanged because the document does not establish one fixed total.";
        if(!refreshed.updated)amountNote+=" The billing copy was not updated; check before sending.";
      }
      return jobsJson({
        ok: neonOnlyOn() && !testJob ? pdfPointerSaved && refreshed.updated : refreshed.updated || filed,
        mode: "quoteRefresh",
        sent: false,
        quoteId: refreshed.number,
        scope: figures.scope,
        amountEx: figures.amountEx,
        amountInc: figures.amountInc,
        depositInc: figures.depositInc,
        finalInc: figures.finalInc,
        pdfId,
        pdfUrl: quoteFileLink(pdfId, refreshed.pdfUrl || pdfUrl),
        pdfReplaced: filed,
        message: filed
          ? `Quote PDF saved${amounts ? `: ${amounts}` : ""}. ${pdfNote}${amountNote}`
          : refreshed.updated
            ? `Quote record updated from the doc${amounts ? `: ${amounts}` : ""}. ${pdfNote}${amountNote}`
            : `The doc was read, but there is no saved quote record to update. ${pdfNote}`,
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : "The quote document could not be read.";
      return jobsJson({ ok: false, mode: "quoteRefresh", sent: false, message: `${message} The PDF was not changed.` }, 502);
    }
  }

  if (input.mode === "quoteSimple") {
    if(input.cataloguePricing!==undefined)return jobsJson({ok:false,message:"Reviewed service-library prices cannot yet be issued through this route. Nothing was saved."},409);
    if (!billingShadowEnabled() || !isBillingTestJob(shadowJob)) {
      return jobsJson({ ok: false, mode: "quoteSimple", sent: false, message: "An email quote record is only saved for a TEST job. Nothing was sent." }, 403);
    }
    // TEST-only admission is evaluated before catalogue authority; this
    // preserves the existing disabled/real-job contract without permitting
    // a reviewed job to bypass its frozen financial document.
    const catalogueOpened=await openBillingQuery();
    if(!catalogueOpened&&catalogueDocumentsLiveOn())return jobsJson({ok:false,message:"Quotation authority unavailable. Nothing changed."},503);
    if(catalogueOpened){try{await assertLegacyCatalogueClear(catalogueOpened.query,jobId);}catch{return jobsJson({ok:false,message:"This job has a reviewed financial document. Nothing changed or was sent."},409);}}
    const written = simpleQuoteEmail({
      company: business,
      address,
      description: typeof input.description === "string" ? input.description : "",
      amountEx: typeof input.amount === "string" ? input.amount : "",
    });
    if (!written) return jobsJson({ ok: false, mode: "quoteSimple", sent: false, message: "Enter the description and the amount. Nothing was sent." }, 400);
    const opened = await openBillingQuery();
    const saved = await saveSimpleQuote({
      env: process.env,
      job: shadowJob,
      business,
      jobId,
      address,
      customer,
      description: typeof input.description === "string" ? input.description : "",
      amountEx: written.amountEx,
      amountInc: written.amountInc,
      emailText: written.text,
      issueDate: melbourneDate(new Date()),
      query: opened?.query ?? null,
      branchId: opened?.branch ?? "",
    });
    return jobsJson({
      ok: saved.saved,
      mode: "quoteSimple",
      sent: false,
      quoteId: saved.number,
      subject: written.subject,
      text: written.text,
      amountEx: written.amountEx,
      amountInc: written.amountInc,
      message: saved.saved ? `Saved ${saved.number}. Copy the email and send it yourself. Nothing was sent.` : "The quote text is ready, but it was not saved on the test branch. Nothing was sent.",
    });
  }

  if (input.mode === "quoteCreate") {
    if(input.cataloguePricing!==undefined){
      if(!catalogueDocumentsLiveOn()||!quoteCreateEnabled())return jobsJson({ok:false,message:"Reviewed formal quotation creation is disabled. Nothing was reserved or copied."},409);
      const result=await createReviewedCatalogueQuote({business,jobId,quotePricing:pricing,pricing:input.cataloguePricing,scope:typeof input.catalogueScope==="string"?input.catalogueScope:"",fetchImpl:fetch});
      return jobsJson(result.body,result.status);
    }
    if(catalogueDocumentsLiveOn()){
      const existing=await openBillingQuery();
      if(!existing)return jobsJson({ok:false,message:"Financial draft authority unavailable. Nothing was copied."},503);
      try{await assertLegacyCatalogueClear(existing.query,jobId);}catch{return jobsJson({ok:false,message:"Existing catalogue draft requires review. Nothing was copied."},409);}
    }
    if (!quoteCreateEnabled()) {
      return jobsJson({ ok: false, error: "disabled", message: "Create is switched off. The quote draft stays on this screen." }, 503);
    }
    const onlyNeon = neonOnlyOn();
    const hook = onlyNeon ? null : quoteHookUrl(business, pricing);
    if (!onlyNeon && !hook) {
      return jobsJson({ ok: false, error: "unconfigured", message: `Set ${quoteHookEnv(business, pricing)} to the existing quote button webhook. Make was not changed.` }, 503);
    }
    let pageId = "";
    let quoteId = "";
    let docId = "";
    let pendingRecord: Parameters<typeof rememberQuote>[0] | null = null;
    let recorded = false;
    const recordOnce = async () => {
      if (recorded || !pendingRecord) return;
      recorded = true;
      await rememberQuote(pendingRecord);
    };
    try {
      const job = await readJobQuoteContext(business, jobId, fetch);
      if (!job) return jobsJson({ ok: false, error: "upstream", message: "The job could not be read, so the quote page was not created." }, 502);
      const pages = await findJobQuotes(business, jobId, fetch);
      const draftWithDoc = pages.find((page) => page.status === "Draft" && page.docId);
      const quoteAddress = job.address || address;
      const testJob = isBillingTestJob({ title, address: quoteAddress });
      if (draftWithDoc && !testJob) {
        pageId = draftWithDoc.pageId;
        quoteId = draftWithDoc.quoteId;
        docId = draftWithDoc.docId;
      }
      const choice = planQuoteCreate(pages, !testJob && draftWithDoc ? await quoteDocHasPlaceholders(draftWithDoc.docId, fetch) : false, testJob);
      if (choice.action === "exists") {
        return jobsJson({
          ok: true,
          mode: "quoteCreate",
          status: "exists",
          ...quoteLinks(choice.page),
          message: "This job already has a quote document. A new copy was not made.",
        });
      }
      if (formalMutationGuardOn() && (choice.action === "fill" || choice.action === "reuse")) {
        const opened=await openBillingQuery();
        if(!opened)return jobsJson({ok:false,mode:"quoteCreate",message:"Formal quotation authority unavailable. Nothing was changed."},503);
        if(await frozenFormalMutationBlocked(opened.query,{business,jobId,number:choice.page.quoteId,pageId:choice.page.pageId,docId:choice.page.docId}))
          return jobsJson({ok:false,mode:"quoteCreate",message:frozenQuoteUpdateMessage},409);
      }
      // Decide the document provider before claiming a real number or writing a page.
      // A native quote does not require a legacy Make URL.
      let useNativeWord = false;
      if (choice.action !== "fill" && process.env.PLATFORM_NATIVE_QUOTE_WORD === "1") {
        const listed = await smsJobContacts(business, jobId, fetch, true).catch(() => null);
        const phones = listed?.body.ok ? listed.body.contacts.map(contact => contact.phone) : [];
        useNativeWord = (!onlyNeon || listed?.body.ok === true) && nativeQuoteWordAllowed(process.env, phones);
      }
      if (onlyNeon && choice.action !== "fill" && !useNativeWord) {
        return jobsJson({ ok: false, mode: "quoteCreate", message: "The native quote document path is unavailable. Nothing was reserved or copied." }, 503);
      }
      const issueDate = melbourneDate(new Date());
      const addressee = quoteAddressee({ agency: job.customerName, tenant: customer, address: quoteAddress });
      const previousIssueDate = choice.action === "fill" ? choice.page.issueDate : "";
      const existingQuoteId = choice.action === "create" ? "" : choice.page.quoteId;
      const needsNewNumber = choice.action === "create" || (choice.action === "reuse" && !isIssuedQuoteId(existingQuoteId, business) && !/^TEST_Q_S\d+$/.test(existingQuoteId.trim()));
      let realNext = "";
      let shadowNumber = "";
      if (needsNewNumber && testJob) {
        const opened = await openBillingQuery();
        shadowNumber = (opened ? await allocateShadowNumber(opened.query, "quote") : null) ?? "TEST quote";
      } else if (needsNewNumber) {
        const openedForNumber = await openBillingQuery();
        let branchOk = false;
        if (openedForNumber) {
          try {
            assertShadowBranch(openedForNumber.branch);
            branchOk = !openedForNumber.branch.includes(productionBranchId);
          } catch {
            branchOk = false;
          }
        }
        if (!openedForNumber || !branchOk) return jobsJson({ ok: false, mode: "quoteCreate", message: "The quote number could not be reserved. Nothing was copied." }, 503);
        const driveToken = await driveFullAccessToken(fetch).catch(() => null);
        let notionIds: string[];
        let driveNames: string[];
        try {
          [notionIds, driveNames] = await Promise.all([
            listQuoteIds(business, fetch),
            existingQuoteDriveNames({ business, driveToken, fetchImpl: fetch }),
          ]);
        } catch {
          return jobsJson({ ok: false, mode: "quoteCreate", message: quoteScanFailure }, 503);
        }
        realNext = (await reserveLegacyWithCatalogueGuard(openedForNumber.query,jobId,q=>claimRealQuoteNumber({
          query:q, business, jobId, externalHighest:highestQuoteSequence(business,[...notionIds,...driveNames]),
        })).catch(()=>null)) ?? "";
        if (!realNext) return jobsJson({ ok: false, mode: "quoteCreate", message: "The quote number could not be reserved. Nothing was copied." }, 503);
      }
      if (choice.action === "fill" || choice.action === "reuse") {
        pageId = choice.page.pageId;
        docId = choice.page.docId;
      }
      quoteId = quoteIdForCreate({
        testJob,
        action: choice.action,
        existingQuoteId,
        business,
        realNext,
        shadowNumber,
      });
      if (quoteWordBlocked(quoteId)) {
        return jobsJson({ ok: false, mode: "quoteCreate", message: "That quote document is left unchanged." }, 403);
      }
      pendingRecord = {
        business,
        jobId,
        title,
        address: quoteAddress,
        customer: addressee,
        pricing,
        quoteSections: sections(input.sections),
        issueDate,
        validUntil: quoteValidUntil(issueDate),
        quoteId,
        amountEx: typeof input.amount === "string" ? input.amount : "",
      };
      const quotedAmount = typeof input.amount === "string" && input.amount.trim() ? Number(input.amount.replace(/[$,]/g, "")) : null;
      const optionA = pricing === "two" ? quotedAmount : null;
      const optionBAmount = pricing === "two" && typeof input.optionB === "string" && input.optionB.trim() ? Number(input.optionB.replace(/[$,]/g, "")) : null;
      const amountEx = typeof input.amount === "string" ? input.amount : "";
      const fields = {
        business,
        jobPageId: jobId,
        quoteId,
        pricing,
        issueDate,
        customerId: job.customerId,
        propertyId: job.propertyId,
        quotedAmount: pricing === "two" ? optionA : quotedAmount,
        optionA,
        optionB: optionBAmount,
      } satisfies {
        business: typeof business;
        jobPageId: string;
        quoteId: string;
        pricing: "one" | "two";
        issueDate: string;
        customerId: string;
        propertyId: string;
        quotedAmount: number | null;
        optionA: number | null;
        optionB: number | null;
      };
      if (choice.action === "fill" || choice.action === "reuse") await updateQuotePage({ ...fields, pageId }, fetch);
      else pageId = await createQuotePage(fields, fetch);
      if (choice.action === "fill") {
        await fillQuotePlaceholders(docId, sections(input.sections), fetch, {
          previousIssueDate,
          today: issueDate,
          validUntil: quoteValidUntil(issueDate),
          addressee,
          quoteId,
          address: quoteAddress,
          amountEx,
        });
        await recordOnce();
        return jobsJson({
          ok: true,
          mode: "quoteCreate",
          status: "filled",
          ...quoteLinks({ pageId, quoteId, docId }),
          message: "Quote wording was written on the existing document.",
        });
      }
      if (useNativeWord) {
          if (docId.trim()) {
            return jobsJson({
              ok: true,
              mode: "quoteCreate",
              status: "exists",
              ...quoteLinks({ pageId, quoteId, docId }),
              message: "This job already has a quote document. A new copy was not made.",
            });
          }
          const token = await driveFullAccessToken(fetch).catch(() => null);
          if (!token) return kept("The quote copy was not made.", { pageId, quoteId, docId });
          const copied = await copyQuoteWord({
            token,
            business,
            pricing,
            name: quoteWordFileName(business, quoteId, quoteAddress, issueDate),
            fetchImpl: fetch,
          });
          if(neonOnlyOn()){
            const opened=await openBillingQuery();
            if(!opened||!await saveNativeQuoteDraftDoc(opened.query,{business,jobId,pageId,number:quoteId,docId:copied.id}))
              return kept("The new draft file was created but its authoritative record could not be saved. Do not create another copy.",{pageId,quoteId,docId:copied.id});
          }else await writeQuoteDocId(pageId, copied.id, fetch);
          await writeQuoteWordTokens({
            token,
            docId: copied.id,
            replacements: quoteWordReplacements({
              customer: addressee,
              address: quoteAddress,
              quoteId,
              issueDate,
              validUntil: quoteValidUntil(issueDate),
              quotedAmount: pricing === "two" ? optionA : quotedAmount,
            }),
            fetchImpl: fetch,
          });
          docId = copied.id;
          await fillQuotePlaceholders(docId, sections(input.sections), fetch, {
            today: issueDate,
            validUntil: quoteValidUntil(issueDate),
            addressee,
            quoteId,
            address: quoteAddress,
            amountEx,
          });
          await recordOnce();
          return jobsJson({
            ok: true,
            mode: "quoteCreate",
            status: "created",
            ...quoteLinks({ pageId, quoteId, docId }),
            message: "Quote draft is ready.",
          });
      }
      if (!hook) return kept("The native quote copy did not finish; legacy Make is retired.", { pageId, quoteId, docId });
      const posted = await fetch(hook, {
        method: "POST",
        headers: { "content-type": "application/json", accept: "application/json" },
        body: JSON.stringify(quoteHookBody({
          pageId,
          quoteId,
          customer: addressee,
          address: quoteAddress,
          issueDate,
          validUntil: quoteValidUntil(issueDate),
          quotedAmount: pricing === "two" ? optionA : quotedAmount,
          optionA,
          optionB: optionBAmount,
        })),
        signal: AbortSignal.timeout(25_000),
      });
      if (!posted.ok && posted.status !== 202) return kept("The quote copy was not made.", { pageId, quoteId, docId });
      docId = await waitForQuoteDocId(pageId, fetch);
      if (!docId) return kept("The quote page is in Notion. The Word copy did not come back yet.", { pageId, quoteId, docId });
      await fillQuotePlaceholders(docId, sections(input.sections), fetch, {
        today: issueDate,
        validUntil: quoteValidUntil(issueDate),
        addressee,
        quoteId,
        address: quoteAddress,
        amountEx,
      });
      await recordOnce();
      return jobsJson({
        ok: true,
        mode: "quoteCreate",
        status: "created",
        ...quoteLinks({ pageId, quoteId, docId }),
        message: "Quote draft is ready.",
      });
    } catch (error) {
      await recordOnce();
      const message = error instanceof Error ? error.message : "The quote could not be created.";
      if (pageId) return kept(message, { pageId, quoteId, docId });
      return jobsJson({ ok: false, error: "upstream", message }, 502);
    }
  }

  if (input.mode === "quoteDocRefresh") {
    if (input.confirm !== true) return jobsJson({ ok: false, mode: "quoteDocRefresh", message: "Confirm the update. The PDF was not changed." }, 400);
    const kind = input.kind === "variation1" || input.kind === "variation2" || input.kind === "fence" || input.kind === "aftercare" || input.kind === "flourish" ? input.kind : "";
    const docId = typeof input.docId === "string" ? input.docId.trim() : "";
    const pageId = typeof input.pageId === "string" ? input.pageId.trim() : "";
    if (!kind || !docId || !pageId) return jobsJson({ ok: false, mode: "quoteDocRefresh", message: "Open that document first. The PDF was not changed." }, 400);
    try {
      if(formalMutationGuardOn()){
        const opened=await openBillingQuery();
        if(!opened)return jobsJson({ok:false,mode:"quoteDocRefresh",sent:false,message:"Formal quotation authority unavailable. Nothing was changed."},503);
        // A genuine variation has a different source Doc; do not block it merely
        // because the original quotation has an active online link.
        if(await frozenFormalMutationBlocked(opened.query,{business,jobId,docId}))
          return jobsJson({ok:false,mode:"quoteDocRefresh",sent:false,message:frozenQuoteUpdateMessage},409);
      }
      const full = await driveFullAccessToken(fetch);
      if (!full) return jobsJson({ ok: false, mode: "quoteDocRefresh", message: "Drive is not connected. The PDF was not changed." }, 503);
      const named = await fetch(`https://www.googleapis.com/drive/v3/files/${encodeURIComponent(docId)}?fields=name&supportsAllDrives=true`, {
        headers: { authorization: `Bearer ${full}` },
        signal: AbortSignal.timeout(15_000),
      });
      const file = named.ok ? await named.json() as { name?: unknown } : null;
      const titleName = typeof file?.name === "string" ? file.name : "";
      if (!titleName) return jobsJson({ ok: false, mode: "quoteDocRefresh", message: "That document could not be read. The PDF was not changed." }, 502);
      const folderId = kind === "flourish" ? flourishFolderId : kind === "aftercare" ? aftercareQuoteRecentFolder : undefined;
      const replaced = await replaceQuotePdf({ token: full, docId, title: kind === "flourish" ? `${(typeof input.number === "string" ? input.number : titleName).trim()}.pdf` : titleName, business, folderId, fetchImpl: fetch });
      return jobsJson({ ok: true, mode: "quoteDocRefresh", sent: false, pdfUrl: replaced.webViewLink, message: replaced.retained ? `PDF saved; ${replaced.retained} older PDF(s) could not be moved to trash. Check before another update. Nothing was sent.` : `PDF saved for this document. Nothing was sent.` });
    } catch (error) {
      const message = error instanceof Error ? error.message : "The PDF was not changed.";
      return jobsJson({ ok: false, mode: "quoteDocRefresh", message }, 502);
    }
  }

  if (input.mode === "quoteFlourish") {
    const flourishTest = isDepartStyleTestJob({ title, address, phones });
    if (!flourishOpen({ testJob: flourishTest, business })) return jobsJson({ ok: false, mode: "quoteFlourish", message: "Flourish quotes are off for this job. Nothing was copied." }, 403);
    if (input.confirm !== true) return jobsJson({ ok: false, mode: "quoteFlourish", message: "Confirm the Flourish quote. Nothing was copied." }, 400);
    const opened = await openBillingQuery();
    if (!opened) return jobsJson({ ok: false, mode: "quoteFlourish", message: "The quote number could not be reserved. Nothing was copied." }, 503);
    if (!flourishTest) {
      let branchOk = false;
      try {
        assertShadowBranch(opened.branch);
        branchOk = !opened.branch.includes(productionBranchId);
      } catch {
        branchOk = false;
      }
      if (!branchOk) return jobsJson({ ok: false, mode: "quoteFlourish", message: "The quote number could not be reserved. Nothing was copied." }, 503);
    }
    const quoteId = await claimFlourishQuoteNumber(opened.query, flourishTest);
    if (!quoteId || (flourishTest ? !quoteId.startsWith("TEST_FQ_S") : !/^\d{5}$/.test(quoteId) || quoteId < "01134")) {
      return jobsJson({ ok: false, mode: "quoteFlourish", message: flourishTest ? "A TEST quote number was not available. Nothing was copied." : "The quote number could not be reserved. Nothing was copied." }, 503);
    }
    const token = await driveFullAccessToken(fetch).catch(() => null);
    if (!token) return jobsJson({ ok: false, mode: "quoteFlourish", message: "Drive is not connected. Nothing was copied." }, 503);
    try {
      const job = await readJobQuoteContext(business, jobId, fetch);
      if (!job) return jobsJson({ ok: false, mode: "quoteFlourish", message: "The job could not be read. Nothing was copied." }, 502);
      const issueDate = melbourneDate(new Date());
      const validUntil = quoteValidUntil(issueDate);
      const copied = await copyFlourishQuote({ token, name: quoteId, fetchImpl: fetch });
      const amount = typeof input.amount === "string" ? input.amount : "";
      const note = typeof input.note === "string" ? input.note : "";
      await writeFlourishTokens({
        token,
        docId: copied.id,
        replacements: flourishReplacements({
          attention: quoteAddressee({ agency: job.customerName, tenant: customer, address: job.address || address }),
          address: job.address || address,
          quoteId,
          issueDate,
          validUntil,
          amountEx: amount,
          note,
          items: [{ heading: title, desc: typeof input.description === "string" ? input.description : "", amount }],
        }),
        fetchImpl: fetch,
      });
      const savedId = await saveFlourishQuote(opened.query, {
        quoteNumber: quoteId,
        jobId,
        business,
        testJob: flourishTest,
        issueDate,
        amountEx: amount,
        docId: copied.id,
      });
      if (!savedId) return jobsJson({ ok: false, mode: "quoteFlourish", message: "The Flourish copy was made. The Flourish quote was not stored." }, 502);
      const { enqueueNotionBackup } = await import("@/lib/platform/cutover/outbox");
      await enqueueNotionBackup({
        kind: "flourish",
        business: "flourish",
        notionId: savedId,
        payload: { create: flourishNotionCreate({ localId: savedId, quoteNumber: quoteId, docId: copied.id, issueDate }), number: quoteId },
        subject: { number: quoteId, title, address },
        query: opened.query,
      });
      return jobsJson({ ok: true, mode: "quoteFlourish", quoteId, docId: copied.id, docUrl: `https://docs.google.com/document/d/${copied.id}`, message: "Flourish quote is ready. Nothing was sent." });
    } catch (error) {
      const message = error instanceof Error ? error.message : "The Flourish quote was not copied.";
      return jobsJson({ ok: false, mode: "quoteFlourish", message }, 502);
    }
  }

  return jobsJson({ ok: false, error: "bad_request", message: "That request was not valid." }, 400);
}
