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

export async function handlePublicBookingGet(token: string): Promise<Response> {
  const store = await bookingCardStore();
  const view = await readPublicBookingCard(decodeToken(token), { store });
  if (!view.available) return bookingPublicJson({ ok: false, message: view.message }, 404);
  return bookingPublicJson({ ok: true, view });
}

export async function handlePublicBookingReschedule(request: Request, token: string): Promise<Response> {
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

export async function handleStaffMintBookingCard(request: Request): Promise<Response> {
  const body = await readJson(request);
  const input = parseMintBookingCardInput(body);
  if (!input) return bookingPublicJson({ ok: false, message: "That request was not valid." }, 400);
  const store = await bookingCardStore();
  const result = await mintBookingCard(input, { store });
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

export async function handleStaffBookingCardStatus(request: Request): Promise<Response> {
  const url = new URL(request.url);
  const bookingCardId = url.searchParams.get("id")?.trim() ?? "";
  if (!bookingCardId) return bookingPublicJson({ ok: false, message: "A booking card id is required." }, 400);
  const store = await bookingCardStore();
  const result = await inspectBookingCard(bookingCardId, { store });
  if (!result.ok) return bookingPublicJson({ ok: false, message: result.message }, result.status);
  return bookingPublicJson({ ok: true, ...result.value });
}

export async function handleStaffUpdateBookingSlot(request: Request, actorEmail = ""): Promise<Response> {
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

export async function handleStaffReviewBookingReschedule(request: Request, actorEmail = ""): Promise<Response> {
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

export async function handleStaffRevokeBookingCard(request: Request, actorEmail = ""): Promise<Response> {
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
