import { clientAddress } from "@/lib/rate-limit";
import {
  acceptQuoteLink,
  declineQuoteLink,
  inspectQuoteLink,
  mintQuoteLink,
  parseMintQuoteLinkInput,
  readPublicQuote,
  requestQuoteOtp,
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

export async function handlePublicQuoteGet(token: string): Promise<Response> {
  const store = await onlineQuoteStore();
  const view = await readPublicQuote(token, { store });
  if (!view.available) return quotePublicJson({ ok: false, message: view.message }, 404);
  return quotePublicJson({ ok: true, view });
}

export async function handlePublicQuoteOtp(request: Request, token: string): Promise<Response> {
  if (!allowQuotePublicHit(publicKey(request, token, "otp"))) {
    return quotePublicJson({ ok: false, message: "Please wait before trying again." }, 429);
  }
  const body = await readJson(request);
  const email = typeof body?.email === "string" ? body.email : "";
  const store = await onlineQuoteStore();
  const result = await requestQuoteOtp({ token, email }, { store });
  if (!result.ok) return quotePublicJson({ ok: false, message: result.message }, result.status);
  return quotePublicJson({
    ok: true,
    sent: true,
    dryRun: result.value.mail.dryRun,
    liveSend: false,
    delayMs: result.value.mail.delayMs,
  });
}

export async function handlePublicQuoteAccept(request: Request, token: string): Promise<Response> {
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

export async function handlePublicQuoteDecline(request: Request, token: string): Promise<Response> {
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

export async function handleStaffMintQuote(request: Request): Promise<Response> {
  const body = await readJson(request);
  const input = parseMintQuoteLinkInput(body);
  if (!input) return quotePublicJson({ ok: false, message: "That request was not valid." }, 400);
  const store = await onlineQuoteStore();
  const result = await mintQuoteLink(input, { store });
  if (!result.ok) return quotePublicJson({ ok: false, message: result.message }, result.status);
  return quotePublicJson({
    ok: true,
    quoteLinkId: result.value.link.id,
    status: result.value.link.status,
    path: result.value.path,
    token: result.value.token,
    snapshotHash: result.value.link.snapshotHash,
    expiresAt: result.value.link.expiresAt,
  });
}

export async function handleStaffQuoteStatus(request: Request): Promise<Response> {
  const url = new URL(request.url);
  const quoteLinkId = url.searchParams.get("id")?.trim() ?? "";
  if (!quoteLinkId) return quotePublicJson({ ok: false, message: "A quotation link id is required." }, 400);
  const store = await onlineQuoteStore();
  const result = await inspectQuoteLink(quoteLinkId, { store });
  if (!result.ok) return quotePublicJson({ ok: false, message: result.message }, result.status);
  return quotePublicJson({ ok: true, ...result.value });
}

export async function handleStaffWithdrawQuote(request: Request, actorEmail = ""): Promise<Response> {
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
