import {readVerifiedFormalPdf} from "@/lib/platform/quotes/online/formal-pdf/proof";
import { isBusiness, type Business } from "@/lib/jobs-app/types";
import { buildQuoteAcceptanceAudit } from "@/lib/platform/quotes/online/audit";
import { quoteOtpSecret } from "@/lib/platform/quotes/online/hash";
import {
  canTransitionQuoteLink,
  effectiveQuoteLinkStatus,
  quoteLinkOpenForDecision,
  quoteLinkUnavailableMessage,
} from "@/lib/platform/quotes/online/lifecycle";
import { createDryRunQuoteOtpMailer, type QuoteOtpMailer } from "@/lib/platform/quotes/online/mail";
import {
  hashQuoteOtp,
  mintQuoteOtpCode,
  nextQuoteOtpAttempts,
  quoteOtpExpired,
  quoteOtpExpiresAt,
  quoteOtpLocked,
  quoteOtpResendBlocked,
  verifyQuoteOtpCode,
} from "@/lib/platform/quotes/online/otp";
import { formatQuoteScopeLines } from "@/lib/platform/quotes/online/scope";
import {
  buildQuoteSnapshot,
  normalizeQuoteLineItems,
  publicQuoteSnapshot,
} from "@/lib/platform/quotes/online/snapshot";
import type { OnlineQuoteStore } from "@/lib/platform/quotes/online/store";
import { hashQuoteToken, mintQuoteToken, quoteTokenLookupHash } from "@/lib/platform/quotes/online/token";
import {
  DEFAULT_ORG_ID,
  QUOTE_LINK_DEFAULT_TTL_MS,
  QUOTE_OTP_MAX_ATTEMPTS,
  type QuoteLinkRow,
  type QuoteOtpMailPlan,
  type QuotePublicView,
  type QuoteRequestMeta,
  type QuoteSnapshot,
} from "@/lib/platform/quotes/online/types";

export type QuoteServiceResult<T> = { ok: true; value: T } | { ok: false; status: number; message: string };

export type MintQuoteLinkInput = {
  orgId?: string;
  business: Business;
  quoteId: string;
  jobId?: string | null;
  recipientEmail: string;
  recipientName?: string;
  customerName?: string;
  address?: string;
  quoteNumber?: string;
  scopeItems?: readonly string[];
  lineItems?: unknown;
  termsSummary?: string;
  expiresAt?: string;
  publish?: boolean;
  formalPdf?: QuoteSnapshot["formalPdf"];
  formalDetails?: QuoteSnapshot["formalDetails"];
};

export type QuoteServiceOptions = {
  store: OnlineQuoteStore;
  mailer?: QuoteOtpMailer;
  secret?: string;
  now?: Date;
};

const unavailable = { ok: false as const, status: 404, message: quoteLinkUnavailableMessage() };

function fail(status: number, message: string): { ok: false; status: number; message: string } {
  return { ok: false, status, message };
}

function normalizeEmail(value: string): string {
  return value.trim().toLowerCase();
}

function validEmail(value: string): boolean {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value);
}

async function loadByToken(store: OnlineQuoteStore, token: string | null | undefined, now: Date): Promise<QuoteLinkRow | null> {
  const hash = quoteTokenLookupHash(token);
  if (!hash) return null;
  const row = await store.findLinkByTokenHash(hash);
  if (!row) return null;
  if(row.snapshot.formalPdf && !await readVerifiedFormalPdf(row,store))return null;
  if(row.snapshot.formalPdf&&row.status==="published"&&(!store.formalSourceOpen||!await store.formalSourceOpen(row)))return null;
  if (row.status === "published" && effectiveQuoteLinkStatus(row, now) === "expired") {
    const expired = { ...row, status: "expired" as const, updatedAt: now.toISOString() };
    await store.updateLink(expired);
    await store.consumeOpenOtps(row.id, now.toISOString());
    return expired;
  }
  return row;
}

function publicViewFor(row: QuoteLinkRow, now: Date, audit?: { signerName: string; signerEmail: string; poNumber: string; createdAt: string; action: "accepted" | "declined" } | null): QuotePublicView {
  const status = effectiveQuoteLinkStatus(row, now);
  if (status === "published") {
    return {
      available: true,
      state: "published",
      snapshot: publicQuoteSnapshot(row.snapshot),
      scopeLines: formatQuoteScopeLines(row.snapshot.scopeItems),
      receipt: null,
    };
  }
  if (status === "accepted" || status === "declined") {
    return {
      available: true,
      state: status,
      snapshot: publicQuoteSnapshot(row.snapshot),
      scopeLines: formatQuoteScopeLines(row.snapshot.scopeItems),
      receipt: {
        action: status,
        signerName: audit?.signerName ?? "",
        signerEmail: audit?.signerEmail ?? "",
        poNumber: audit?.poNumber ?? "",
        decidedAt: audit?.createdAt ?? row.acceptedAt ?? row.declinedAt ?? row.updatedAt,
      },
    };
  }
  return { available: false, state: "unavailable", message: quoteLinkUnavailableMessage() };
}

export async function mintQuoteLink(
  input: MintQuoteLinkInput,
  options: QuoteServiceOptions,
): Promise<QuoteServiceResult<{ link: QuoteLinkRow; token: string; path: string }>> {
  if (options.store.transaction) return options.store.transaction(store => mintQuoteLink(input, {...options,store}));
  if (!isBusiness(input.business)) return fail(400, "Choose Emoro or Emporo.");
  const quoteId = input.quoteId.trim();
  const recipientEmail = normalizeEmail(input.recipientEmail);
  if (!quoteId) return fail(400, "A quote id is required.");
  if (!validEmail(recipientEmail)) return fail(400, "A recipient email is required.");
  const now = options.now ?? new Date();
  const expiresAt = input.expiresAt?.trim() || new Date(now.getTime() + QUOTE_LINK_DEFAULT_TTL_MS).toISOString();
  const normalized=normalizeQuoteLineItems(input.lineItems);
  if ((Array.isArray(input.lineItems)&&normalized.length!==input.lineItems.length)||normalized.some(line=>![line.amountExGstCents,line.gstCents,line.amountIncGstCents].every(Number.isSafeInteger)||line.amountExGstCents+line.gstCents!==line.amountIncGstCents)||
      (input.publish!==false&&!normalized.length)) return fail(400,"Provide complete, consistent quotation prices.");
  const snapshot = buildQuoteSnapshot({
    business: input.business,
    quoteNumber: input.quoteNumber,
    customerName: input.customerName,
    address: input.address,
    recipientName: input.recipientName,
    recipientEmail,
    scopeItems: input.scopeItems,
    lineItems: normalized,
    termsSummary: input.termsSummary,
    expiresAt,
    formalPdf: input.formalPdf,
    formalDetails: input.formalDetails,
  });
  const token = mintQuoteToken();
  const createdAt = now.toISOString();
  const draft: QuoteLinkRow = {
    id: crypto.randomUUID(),
    orgId: input.orgId?.trim() || DEFAULT_ORG_ID,
    legalEntityId: input.business,
    business: input.business,
    quoteId,
    jobId: input.jobId?.trim() || null,
    tokenHash: hashQuoteToken(token),
    status: "draft",
    recipientEmail,
    recipientName: (input.recipientName ?? "").trim(),
    expiresAt,
    withdrawnAt: null,
    withdrawnReason: "",
    snapshot,
    snapshotHash: snapshot.snapshotHash,
    publishedAt: null,
    acceptedAt: null,
    declinedAt: null,
    createdAt,
    updatedAt: createdAt,
  };
  await options.store.insertLink(draft);
  if (input.publish === false) {
    return { ok: true, value: { link: draft, token, path: `/q/${token}` } };
  }
  const published = await publishQuoteLink(draft.id, options);
  if (!published.ok) return published;
  return { ok: true, value: { link: published.value, token, path: `/q/${token}` } };
}

export async function publishQuoteLink(
  quoteLinkId: string,
  options: QuoteServiceOptions,
): Promise<QuoteServiceResult<QuoteLinkRow>> {
  if (options.store.transaction) return options.store.transaction(store => publishQuoteLink(quoteLinkId, {...options,store}));
  const now = options.now ?? new Date();
  const row = await options.store.findLinkById(quoteLinkId);
  if (!row) return fail(404, "That quotation link was not found.");
  if (!canTransitionQuoteLink(row.status, "published")) return fail(409, "That quotation link cannot be published.");
  if(!row.snapshot.lineItems.length)return fail(409,"Provide complete quotation prices before publishing.");
  if(row.snapshot.formalPdf&&!await readVerifiedFormalPdf(row,options.store))return fail(409,"The original formal PDF is not verified.");
  const published: QuoteLinkRow = {
    ...row,
    status: "published",
    publishedAt: now.toISOString(),
    updatedAt: now.toISOString(),
  };
  await options.store.updateLink(published);
  return { ok: true, value: published };
}

export async function withdrawQuoteLink(
  input: { quoteLinkId: string; reason?: string; actorEmail?: string },
  options: QuoteServiceOptions,
): Promise<QuoteServiceResult<QuoteLinkRow>> {
  if (options.store.transaction) return options.store.transaction(store => withdrawQuoteLink(input, {...options,store}));
  const now = options.now ?? new Date();
  const row = await options.store.findLinkById(input.quoteLinkId);
  if (!row) return fail(404, "That quotation link was not found.");
  const status = effectiveQuoteLinkStatus(row, now);
  if (status !== "published" || !canTransitionQuoteLink(status, "withdrawn")) {
    return fail(409, "That quotation link cannot be withdrawn.");
  }
  const withdrawn: QuoteLinkRow = {
    ...row,
    status: "withdrawn",
    withdrawnAt: now.toISOString(),
    withdrawnReason: (input.reason ?? "").trim().slice(0, 240),
    updatedAt: now.toISOString(),
  };
  await options.store.updateLink(withdrawn);
  await options.store.consumeOpenOtps(row.id, now.toISOString());
  const secret = options.secret ?? quoteOtpSecret();
  await options.store.insertAudit(buildQuoteAcceptanceAudit({
    link: withdrawn,
    action: "withdrawn",
    signerName: "",
    signerEmail: input.actorEmail ?? "",
    note: withdrawn.withdrawnReason,
    secret,
    now,
  }));
  return { ok: true, value: withdrawn };
}

export async function inspectQuoteLink(
  quoteLinkId: string,
  options: QuoteServiceOptions,
): Promise<QuoteServiceResult<{ link: Record<string, unknown>; audit: unknown[] }>> {
  if (options.store.transaction) return options.store.transaction(store => inspectQuoteLink(quoteLinkId, {...options,store}));
  const now = options.now ?? new Date();
  const row = await options.store.findLinkById(quoteLinkId);
  if (!row) return fail(404, "That quotation link was not found.");
  const status = effectiveQuoteLinkStatus(row, now);
  const audit = await options.store.listAudit(row.id);
  return {
    ok: true,
    value: {
      link: {
        id: row.id,
        orgId: row.orgId,
        legalEntityId: row.legalEntityId,
        business: row.business,
        quoteId: row.quoteId,
        jobId: row.jobId,
        status,
        recipientEmail: row.recipientEmail,
        recipientName: row.recipientName,
        expiresAt: row.expiresAt,
        withdrawnAt: row.withdrawnAt,
        withdrawnReason: row.withdrawnReason,
        snapshotHash: row.snapshotHash,
        publishedAt: row.publishedAt,
        acceptedAt: row.acceptedAt,
        declinedAt: row.declinedAt,
        createdAt: row.createdAt,
        updatedAt: row.updatedAt,
      },
      audit: audit.map((item) => ({
        id: item.id,
        action: item.action,
        signerName: item.signerName,
        signerEmail: item.signerEmail,
        poNumber: item.poNumber,
        note: item.note,
        otpVerifiedAt: item.otpVerifiedAt,
        snapshotHash: item.snapshotHash,
        ipHash: item.ipHash,
        userAgent: item.userAgent,
        createdAt: item.createdAt,
      })),
    },
  };
}

export async function readPublicQuote(
  token: string | null | undefined,
  options: QuoteServiceOptions,
): Promise<QuotePublicView> {
  if (options.store.transaction) return options.store.transaction(store => readPublicQuote(token, {...options,store}));
  const now = options.now ?? new Date();
  const row = await loadByToken(options.store, token, now);
  if (!row) return { available: false, state: "unavailable", message: quoteLinkUnavailableMessage() };
  const auditRows = row.status === "accepted" || row.status === "declined" ? await options.store.listAudit(row.id) : [];
  const decision = [...auditRows].reverse().find((item) => item.action === "accepted" || item.action === "declined");
  return publicViewFor(row, now, decision ? {
    signerName: decision.signerName,
    signerEmail: decision.signerEmail,
    poNumber: decision.poNumber,
    createdAt: decision.createdAt,
    action: decision.action === "declined" ? "declined" : "accepted",
  } : null);
}

export async function requestQuoteOtp(
  input: { token: string; email: string },
  options: QuoteServiceOptions,
): Promise<QuoteServiceResult<{ sent: true; mail: QuoteOtpMailPlan }>> {
  if (options.store.transaction) return options.store.transaction(store => requestQuoteOtp(input, {...options,store}));
  const now = options.now ?? new Date();
  const secret = options.secret ?? quoteOtpSecret();
  if (!secret) return fail(503, "Verification is not configured.");
  const row = await loadByToken(options.store, input.token, now);
  if (!row || !quoteLinkOpenForDecision(row, now)) return unavailable;
  const email = normalizeEmail(input.email);
  if (!validEmail(email)) return fail(400, "Enter the email address this quotation was sent to.");
  if (email !== row.recipientEmail) return fail(400, "Enter the email address this quotation was sent to.");
  const latest = await options.store.latestOtp(row.id, email);
  if (quoteOtpResendBlocked(latest, now)) return fail(429, "Please wait a minute before requesting another code.");
  if (latest && !latest.consumedAt) {
    await options.store.updateOtp({ ...latest, consumedAt: now.toISOString() });
  }
  const code = mintQuoteOtpCode();
  const challenge = {
    id: crypto.randomUUID(),
    orgId: row.orgId,
    legalEntityId: row.legalEntityId,
    business: row.business,
    quoteLinkId: row.id,
    email,
    codeHash: hashQuoteOtp(code, secret),
    expiresAt: quoteOtpExpiresAt(now).toISOString(),
    attempts: 0,
    maxAttempts: QUOTE_OTP_MAX_ATTEMPTS,
    consumedAt: null,
    lastSentAt: now.toISOString(),
    createdAt: now.toISOString(),
  };
  await options.store.insertOtp(challenge);
  const mailer = options.mailer ?? createDryRunQuoteOtpMailer();
  const mail = await mailer.send({
    to: email,
    code,
    business: row.business,
    quoteLinkId: row.id,
    jobId: row.jobId,
    now,
  });
  return { ok: true, value: { sent: true, mail } };
}

async function consumeVerifiedOtp(
  row: QuoteLinkRow,
  email: string,
  code: string,
  options: QuoteServiceOptions,
  now: Date,
): Promise<QuoteServiceResult<{ verifiedAt: string }>> {
  const secret = options.secret ?? quoteOtpSecret();
  if (!secret) return fail(503, "Verification is not configured.");
  const challenge = await options.store.latestOtp(row.id, email);
  if (!challenge || challenge.consumedAt) return fail(400, "Request a verification code first.");
  if (quoteOtpLocked(challenge)) return fail(429, "Too many attempts. Request a new code later.");
  if (quoteOtpExpired(challenge, now)) return fail(400, "That verification code has expired.");
  if (!verifyQuoteOtpCode(code, challenge.codeHash, secret)) {
    const attempts = nextQuoteOtpAttempts(challenge);
    await options.store.updateOtp({ ...challenge, attempts });
    if (attempts >= challenge.maxAttempts) return fail(429, "Too many attempts. Request a new code later.");
    return fail(400, "That verification code is not correct.");
  }
  const verifiedAt = now.toISOString();
  await options.store.updateOtp({ ...challenge, consumedAt: verifiedAt, attempts: challenge.attempts });
  return { ok: true, value: { verifiedAt } };
}

export async function acceptQuoteLink(
  input: { token: string; signerName: string; signerEmail: string; poNumber?: string; otp: string; meta?: QuoteRequestMeta },
  options: QuoteServiceOptions,
): Promise<QuoteServiceResult<{ receipt: QuotePublicView }>> {
  if (options.store.transaction) return options.store.transaction(store => acceptQuoteLink(input, {...options,store}));
  const now = options.now ?? new Date();
  const row = await loadByToken(options.store, input.token, now);
  if (!row || !quoteLinkOpenForDecision(row, now)) return unavailable;
  if (!canTransitionQuoteLink(effectiveQuoteLinkStatus(row, now), "accepted")) return unavailable;
  const signerName = input.signerName.trim();
  const signerEmail = normalizeEmail(input.signerEmail);
  if (!signerName) return fail(400, "Enter the signer name.");
  if (!validEmail(signerEmail) || signerEmail !== row.recipientEmail) {
    return fail(400, "Enter the email address this quotation was sent to.");
  }
  const verified = await consumeVerifiedOtp(row, signerEmail, input.otp, options, now);
  if (!verified.ok) return verified;
  const accepted: QuoteLinkRow = {
    ...row,
    status: "accepted",
    acceptedAt: now.toISOString(),
    updatedAt: now.toISOString(),
  };
  await options.store.updateLink(accepted);
  await options.store.consumeOpenOtps(row.id, now.toISOString());
  const secret = options.secret ?? quoteOtpSecret();
  await options.store.insertAudit(buildQuoteAcceptanceAudit({
    link: accepted,
    action: "accepted",
    signerName,
    signerEmail,
    poNumber: input.poNumber,
    otpVerifiedAt: verified.value.verifiedAt,
    meta: input.meta,
    secret,
    now,
  }));
  return { ok: true, value: { receipt: await readPublicQuote(input.token, { ...options, now }) } };
}

export async function declineQuoteLink(
  input: { token: string; signerName: string; signerEmail: string; note?: string; otp: string; meta?: QuoteRequestMeta },
  options: QuoteServiceOptions,
): Promise<QuoteServiceResult<{ receipt: QuotePublicView }>> {
  if (options.store.transaction) return options.store.transaction(store => declineQuoteLink(input, {...options,store}));
  const now = options.now ?? new Date();
  const row = await loadByToken(options.store, input.token, now);
  if (!row || !quoteLinkOpenForDecision(row, now)) return unavailable;
  if (!canTransitionQuoteLink(effectiveQuoteLinkStatus(row, now), "declined")) return unavailable;
  const signerName = input.signerName.trim();
  const signerEmail = normalizeEmail(input.signerEmail);
  if (!signerName) return fail(400, "Enter the signer name.");
  if (!validEmail(signerEmail) || signerEmail !== row.recipientEmail) {
    return fail(400, "Enter the email address this quotation was sent to.");
  }
  const verified = await consumeVerifiedOtp(row, signerEmail, input.otp, options, now);
  if (!verified.ok) return verified;
  const declined: QuoteLinkRow = {
    ...row,
    status: "declined",
    declinedAt: now.toISOString(),
    updatedAt: now.toISOString(),
  };
  await options.store.updateLink(declined);
  await options.store.consumeOpenOtps(row.id, now.toISOString());
  const secret = options.secret ?? quoteOtpSecret();
  await options.store.insertAudit(buildQuoteAcceptanceAudit({
    link: declined,
    action: "declined",
    signerName,
    signerEmail,
    note: input.note,
    otpVerifiedAt: verified.value.verifiedAt,
    meta: input.meta,
    secret,
    now,
  }));
  return { ok: true, value: { receipt: await readPublicQuote(input.token, { ...options, now }) } };
}

export function parseMintQuoteLinkInput(body: unknown): MintQuoteLinkInput | null {
  if (!body || typeof body !== "object") return null;
  const row = body as Record<string, unknown>;
  if (!isBusiness(row.business)) return null;
  if (typeof row.quoteId !== "string" || typeof row.recipientEmail !== "string") return null;
  return {
    orgId: typeof row.orgId === "string" ? row.orgId : undefined,
    business: row.business,
    quoteId: row.quoteId,
    jobId: typeof row.jobId === "string" ? row.jobId : null,
    recipientEmail: row.recipientEmail,
    recipientName: typeof row.recipientName === "string" ? row.recipientName : "",
    customerName: typeof row.customerName === "string" ? row.customerName : "",
    address: typeof row.address === "string" ? row.address : "",
    quoteNumber: typeof row.quoteNumber === "string" ? row.quoteNumber : "",
    scopeItems: Array.isArray(row.scopeItems) ? row.scopeItems.filter((item): item is string => typeof item === "string") : [],
    lineItems: row.lineItems,
    termsSummary: typeof row.termsSummary === "string" ? row.termsSummary : undefined,
    expiresAt: typeof row.expiresAt === "string" ? row.expiresAt : undefined,
    publish: row.publish === false ? false : true,
  };
}

export type { QuoteSnapshot };
