import { A11StorageUnavailable, A11_ORG_ID } from "@/lib/platform/persistent-links/runtime";
import { clientAddress } from "@/lib/rate-limit";
import { bookingCardUnavailableMessage } from "@/lib/platform/bookings/card/lifecycle";
import { allowBookingPublicHit } from "@/lib/platform/bookings/card/rate";
import { bookingCardStore } from "@/lib/platform/bookings/card/runtime";
import {
  inspectBookingCard,
  mintBookingCard,
  parseMintBookingCardInput,
  readPublicBookingCard,
  reviewBookingReschedule,
  revokeBookingCard,
  submitBookingReschedule,
  updateBookingCardSlot,
} from "@/lib/platform/bookings/card/service";
import type { BookingRequestMeta } from "@/lib/platform/bookings/card/types";

export function bookingPublicJson(body: unknown, status = 200): Response {
  return Response.json(body, {
    status,
    headers: {
      "cache-control": "no-store, private",
      "x-robots-tag": "noindex, nofollow",
    },
  });
}

function requestMeta(request: Request): BookingRequestMeta {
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

function decodeToken(token: string): string {
  try {
    return decodeURIComponent(token);
  } catch {
    return "";
  }
}

async function rawhandlePublicBookingGet(token: string): Promise<Response> {
  const store = await bookingCardStore();
  const view = await readPublicBookingCard(decodeToken(token), { store });
  if (!view.available) return bookingPublicJson({ ok: false, message: view.message }, 404);
  return bookingPublicJson({ ok: true, view });
}

async function rawhandlePublicBookingReschedule(request: Request, token: string): Promise<Response> {
  const given = decodeToken(token);
  if (!allowBookingPublicHit(publicKey(request, given, "reschedule"))) {
    return bookingPublicJson({ ok: false, message: "Please wait before trying again." }, 429);
  }
  const body = await readJson(request);
  const store = await bookingCardStore();
  const result = await submitBookingReschedule({
    token: given,
    slots: body?.slots,
    reason: typeof body?.reason === "string" ? body.reason : "",
    meta: requestMeta(request),
  }, { store });
  if (!result.ok) return bookingPublicJson({ ok: false, message: result.message }, result.status);
  return bookingPublicJson({ ok: true, view: result.value.view });
}

async function rawhandleStaffMintBookingCard(request: Request): Promise<Response> {
  const body = await readJson(request);
  const input = parseMintBookingCardInput(body);
  if (!input) return bookingPublicJson({ ok: false, message: "That request was not valid." }, 400);
  if(input.orgId && input.orgId!==A11_ORG_ID) return bookingPublicJson({ok:false,message:"Invalid organization."},400);
  const store = await bookingCardStore();
  const result = await mintBookingCard({...input,orgId:A11_ORG_ID}, { store });
  if (!result.ok) return bookingPublicJson({ ok: false, message: result.message }, result.status);
  return bookingPublicJson({
    ok: true,
    bookingCardId: result.value.card.id,
    status: result.value.card.status,
    path: result.value.path,
    token: result.value.token,
    mail: result.value.mail,
    dryRun: true,
    liveSend: false,
  });
}

async function rawhandleStaffBookingCardStatus(request: Request): Promise<Response> {
  const url = new URL(request.url);
  const bookingCardId = url.searchParams.get("id")?.trim() ?? "";
  if (!bookingCardId) return bookingPublicJson({ ok: false, message: "A booking card id is required." }, 400);
  const store = await bookingCardStore();
  const result = await inspectBookingCard(bookingCardId, { store });
  if (!result.ok) return bookingPublicJson({ ok: false, message: result.message }, result.status);
  return bookingPublicJson({ ok: true, ...result.value });
}

async function rawhandleStaffUpdateBookingSlot(request: Request, actorEmail = ""): Promise<Response> {
  const body = await readJson(request);
  const bookingCardId = typeof body?.bookingCardId === "string" ? body.bookingCardId : typeof body?.id === "string" ? body.id : "";
  if (!bookingCardId) return bookingPublicJson({ ok: false, message: "A booking card id is required." }, 400);
  const store = await bookingCardStore();
  const result = await updateBookingCardSlot({
    bookingCardId,
    scheduledStart: typeof body?.scheduledStart === "string" ? body.scheduledStart : "",
    scheduledEnd: typeof body?.scheduledEnd === "string" ? body.scheduledEnd : "",
    actorEmail,
  }, { store });
  if (!result.ok) return bookingPublicJson({ ok: false, message: result.message }, result.status);
  return bookingPublicJson({
    ok: true,
    bookingCardId: result.value.card.id,
    status: result.value.card.status,
    scheduledStart: result.value.card.scheduledStart,
    scheduledEnd: result.value.card.scheduledEnd,
    mail: result.value.mail,
    dryRun: true,
    liveSend: false,
  });
}

async function rawhandleStaffReviewBookingReschedule(request: Request, actorEmail = ""): Promise<Response> {
  const body = await readJson(request);
  const bookingCardId = typeof body?.bookingCardId === "string" ? body.bookingCardId : typeof body?.id === "string" ? body.id : "";
  const decision = body?.decision === "approve" || body?.decision === "decline" ? body.decision : null;
  if (!bookingCardId) return bookingPublicJson({ ok: false, message: "A booking card id is required." }, 400);
  if (!decision) return bookingPublicJson({ ok: false, message: "Choose approve or decline." }, 400);
  const store = await bookingCardStore();
  const result = await reviewBookingReschedule({
    bookingCardId,
    requestId: typeof body?.requestId === "string" ? body.requestId : undefined,
    decision,
    scheduledStart: typeof body?.scheduledStart === "string" ? body.scheduledStart : undefined,
    scheduledEnd: typeof body?.scheduledEnd === "string" ? body.scheduledEnd : undefined,
    decisionNote: typeof body?.decisionNote === "string" ? body.decisionNote : "",
    actorEmail,
  }, { store });
  if (!result.ok) return bookingPublicJson({ ok: false, message: result.message }, result.status);
  return bookingPublicJson({
    ok: true,
    bookingCardId: result.value.card.id,
    status: result.value.card.status,
    scheduledStart: result.value.card.scheduledStart,
    scheduledEnd: result.value.card.scheduledEnd,
    requestId: result.value.request.id,
    requestStatus: result.value.request.status,
    mail: result.value.mail,
    dryRun: true,
    liveSend: false,
  });
}

async function rawhandleStaffRevokeBookingCard(request: Request, actorEmail = ""): Promise<Response> {
  const body = await readJson(request);
  const bookingCardId = typeof body?.bookingCardId === "string" ? body.bookingCardId : typeof body?.id === "string" ? body.id : "";
  if (!bookingCardId) return bookingPublicJson({ ok: false, message: "A booking card id is required." }, 400);
  const store = await bookingCardStore();
  const result = await revokeBookingCard({ bookingCardId, actorEmail }, { store });
  if (!result.ok) return bookingPublicJson({ ok: false, message: result.message }, result.status);
  return bookingPublicJson({
    ok: true,
    bookingCardId: result.value.id,
    status: result.value.status,
    revokedAt: result.value.revokedAt,
  });
}

export { bookingCardUnavailableMessage };

function safeHandler<A extends unknown[]>(fn:(...args:A)=>Promise<Response>,isPublic:boolean):(...args:A)=>Promise<Response> {
  return async (...args)=>{
    try{return await fn(...args)} catch(error){
      if(error instanceof A11StorageUnavailable && error.disabled && isPublic) return bookingPublicJson({ok:false,message:bookingCardUnavailableMessage()},404);
      if((error as {code?:string})?.code==="23505") return bookingPublicJson({ok:false,message:"A matching record already exists. Refresh before retrying."},409);
      return bookingPublicJson({ok:false,message:isPublic?"This link is temporarily unavailable. Please try again later.":"Storage is unavailable. Refresh before retrying."},503);
    }
  };
}
export const handlePublicBookingGet=safeHandler(rawhandlePublicBookingGet,true);
export const handlePublicBookingReschedule=safeHandler(rawhandlePublicBookingReschedule,true);
export const handleStaffMintBookingCard=safeHandler(rawhandleStaffMintBookingCard,false);
export const handleStaffBookingCardStatus=safeHandler(rawhandleStaffBookingCardStatus,false);
export const handleStaffUpdateBookingSlot=safeHandler(rawhandleStaffUpdateBookingSlot,false);
export const handleStaffReviewBookingReschedule=safeHandler(rawhandleStaffReviewBookingReschedule,false);
export const handleStaffRevokeBookingCard=safeHandler(rawhandleStaffRevokeBookingCard,false);
