import {formalPdfEnabled} from "@/lib/platform/quotes/online/formal-pdf/schema";
import {QUOTE_PUBLIC_DECISION_ENABLED} from "./decision-mode";
import { A11StorageUnavailable, A11_ORG_ID } from "@/lib/platform/persistent-links/runtime";
import { clientAddress } from "@/lib/rate-limit";
import {
  acceptQuoteLink,
  declineQuoteLink,
  inspectQuoteLink,
  mintQuoteLink,
  parseMintQuoteLinkInput,
  readPublicQuote,
  withdrawQuoteLink,
} from "@/lib/platform/quotes/online/service";
import { allowQuotePublicHit } from "@/lib/platform/quotes/online/rate";
import { onlineQuoteStore } from "@/lib/platform/quotes/online/runtime";
import { quoteLinkUnavailableMessage } from "@/lib/platform/quotes/online/lifecycle";
import type { QuoteRequestMeta } from "@/lib/platform/quotes/online/types";

export function quotePublicJson(body: unknown, status = 200): Response {
  return Response.json(body, {
    status,
    headers: {
      "cache-control": "no-store, private",
      "x-robots-tag": "noindex, nofollow",
    },
  });
}

function requestMeta(request: Request): QuoteRequestMeta {
  return {
    ip: clientAddress(request.headers),
    userAgent: request.headers.get("user-agent") ?? "",
  };
}

function publicKey(request: Request, token: string, action: string): string {
  return `${action}:${clientAddress(request.headers) || "anon"}:${token.slice(0, 12)}`;
}

async function readJson(request: Request): Promise<Record<string, unknown> | null> {
  try {
    const body = await request.json();
    return body && typeof body === "object" ? body as Record<string, unknown> : null;
  } catch {
    return null;
  }
}

async function rawhandlePublicQuoteGet(token: string): Promise<Response> {
  const store = await onlineQuoteStore();
  const view = await readPublicQuote(token, { store });
  if (!view.available) return quotePublicJson({ ok: false, message: view.message }, 404);
  return quotePublicJson({ ok: true, view });
}

async function rawhandlePublicQuoteOtp(request: Request, token: string): Promise<Response> {
  if (!allowQuotePublicHit(publicKey(request, token, "otp"))) {
    return quotePublicJson({ ok: false, message: "Please wait before trying again." }, 429);
  }
  // Delivery is not yet authorized or wired to a real transport. Do not mint
  // a challenge that the recipient cannot receive or claim that it was sent.
  await onlineQuoteStore();
  return quotePublicJson({ok:false,sent:false,dryRun:true,liveSend:false,message:"Verification email is not available yet."},503);
}

async function rawhandlePublicQuoteAccept(request: Request, token: string): Promise<Response> {
  if (!QUOTE_PUBLIC_DECISION_ENABLED) return quotePublicJson({ok:false,message:"Online confirmation is not available yet. Please reply to the quotation email."},503);
  if (!allowQuotePublicHit(publicKey(request, token, "accept"))) {
    return quotePublicJson({ ok: false, message: "Please wait before trying again." }, 429);
  }
  const body = await readJson(request);
  const store = await onlineQuoteStore();
  const result = await acceptQuoteLink({
    token,
    signerName: typeof body?.signerName === "string" ? body.signerName : "",
    signerEmail: typeof body?.signerEmail === "string" ? body.signerEmail : "",
    poNumber: typeof body?.poNumber === "string" ? body.poNumber : "",
    otp: typeof body?.otp === "string" ? body.otp : "",
    meta: requestMeta(request),
  }, { store });
  if (!result.ok) return quotePublicJson({ ok: false, message: result.message }, result.status);
  return quotePublicJson({ ok: true, view: result.value.receipt });
}

async function rawhandlePublicQuoteDecline(request: Request, token: string): Promise<Response> {
  if (!QUOTE_PUBLIC_DECISION_ENABLED) return quotePublicJson({ok:false,message:"Online confirmation is not available yet. Please reply to the quotation email."},503);
  if (!allowQuotePublicHit(publicKey(request, token, "decline"))) {
    return quotePublicJson({ ok: false, message: "Please wait before trying again." }, 429);
  }
  const body = await readJson(request);
  const store = await onlineQuoteStore();
  const result = await declineQuoteLink({
    token,
    signerName: typeof body?.signerName === "string" ? body.signerName : "",
    signerEmail: typeof body?.signerEmail === "string" ? body.signerEmail : "",
    note: typeof body?.note === "string" ? body.note : "",
    otp: typeof body?.otp === "string" ? body.otp : "",
    meta: requestMeta(request),
  }, { store });
  if (!result.ok) return quotePublicJson({ ok: false, message: result.message }, result.status);
  return quotePublicJson({ ok: true, view: result.value.receipt });
}

async function rawhandleStaffMintQuote(request: Request): Promise<Response> {
  if(formalPdfEnabled())return quotePublicJson({ok:false,message:"Use the existing formal quotation to prepare the PDF and online link."},409);
  const body = await readJson(request);
  const input = parseMintQuoteLinkInput(body);
  if (!input) return quotePublicJson({ ok: false, message: "That request was not valid." }, 400);
  if(input.orgId && input.orgId!==A11_ORG_ID) return quotePublicJson({ok:false,message:"Invalid organization."},400);
  const store = await onlineQuoteStore();
  const result = await mintQuoteLink({...input,orgId:A11_ORG_ID}, { store });
  if (!result.ok) return quotePublicJson({ ok: false, message: result.message }, result.status);
  return quotePublicJson({
    ok: true,
    quoteLinkId: result.value.link.id,
    status: result.value.link.status,
    path: result.value.path,
    token: result.value.token,
    snapshotHash: result.value.link.snapshotHash,
    expiresAt: result.value.link.expiresAt,
    notificationSent:false, publicDecisionEnabled:QUOTE_PUBLIC_DECISION_ENABLED,
  });
}

async function rawhandleStaffQuoteStatus(request: Request): Promise<Response> {
  const url = new URL(request.url);
  const quoteLinkId = url.searchParams.get("id")?.trim() ?? "";
  if (!quoteLinkId) return quotePublicJson({ ok: false, message: "A quotation link id is required." }, 400);
  const store = await onlineQuoteStore();
  const result = await inspectQuoteLink(quoteLinkId, { store });
  if (!result.ok) return quotePublicJson({ ok: false, message: result.message }, result.status);
  return quotePublicJson({ ok: true, ...result.value });
}

async function rawhandleStaffWithdrawQuote(request: Request, actorEmail = ""): Promise<Response> {
  const body = await readJson(request);
  const quoteLinkId = typeof body?.quoteLinkId === "string" ? body.quoteLinkId : typeof body?.id === "string" ? body.id : "";
  if (!quoteLinkId) return quotePublicJson({ ok: false, message: "A quotation link id is required." }, 400);
  const store = await onlineQuoteStore();
  const result = await withdrawQuoteLink({
    quoteLinkId,
    reason: typeof body?.reason === "string" ? body.reason : "",
    actorEmail,
  }, { store });
  if (!result.ok) return quotePublicJson({ ok: false, message: result.message }, result.status);
  return quotePublicJson({
    ok: true,
    quoteLinkId: result.value.id,
    status: result.value.status,
    withdrawnAt: result.value.withdrawnAt,
  });
}

export { quoteLinkUnavailableMessage };

function safeHandler<A extends unknown[]>(fn:(...args:A)=>Promise<Response>,isPublic:boolean):(...args:A)=>Promise<Response> {
  return async (...args)=>{
    try{return await fn(...args)} catch(error){
      if(error instanceof A11StorageUnavailable && error.disabled && isPublic) return quotePublicJson({ok:false,message:quoteLinkUnavailableMessage()},404);
      if((error as {code?:string})?.code==="23505") return quotePublicJson({ok:false,message:"A matching record already exists. Refresh before retrying."},409);
      return quotePublicJson({ok:false,message:isPublic?"This link is temporarily unavailable. Please try again later.":"Storage is unavailable. Refresh before retrying."},503);
    }
  };
}
export const handlePublicQuoteGet=safeHandler(rawhandlePublicQuoteGet,true);
export const handlePublicQuoteOtp=safeHandler(rawhandlePublicQuoteOtp,true);
export const handlePublicQuoteAccept=safeHandler(rawhandlePublicQuoteAccept,true);
export const handlePublicQuoteDecline=safeHandler(rawhandlePublicQuoteDecline,true);
export const handleStaffMintQuote=safeHandler(rawhandleStaffMintQuote,false);
export const handleStaffQuoteStatus=safeHandler(rawhandleStaffQuoteStatus,false);
export const handleStaffWithdrawQuote=safeHandler(rawhandleStaffWithdrawQuote,false);
