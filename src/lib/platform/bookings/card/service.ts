import { businessLabel, isBusiness, type Business } from "@/lib/jobs-app/types";
import { invoiceEditorEntity } from "@/lib/platform/invoices/editor/entities";
import { bookingCardSecret, hashBookingIp } from "@/lib/platform/bookings/card/hash";
import {
  bookingCardChangeNotice,
  bookingCardOpenForReschedule,
  bookingCardPubliclyAvailable,
  bookingCardUnavailableMessage,
  canTransitionBookingCard,
} from "@/lib/platform/bookings/card/lifecycle";
import { createDryRunBookingMailer, type BookingMailer } from "@/lib/platform/bookings/card/mail";
import { bookingAgencyCompanyName, bookingGreeting, bookingTenantFirstName } from "@/lib/platform/bookings/card/names";
import { parseRequestedSlots } from "@/lib/platform/bookings/card/slots";
import type { BookingCardStore } from "@/lib/platform/bookings/card/store";
import { bookingTimezoneAbbreviation, formatBookingWhen, parseBookingInstant } from "@/lib/platform/bookings/card/time";
import { bookingTokenHashesEqual, bookingTokenLookupHash, hashBookingToken, mintBookingToken } from "@/lib/platform/bookings/card/token";
import {
  BOOKING_RESCHEDULE_MAX_PENDING,
  DEFAULT_BOOKING_TIMEZONE,
  DEFAULT_ORG_ID,
  type BookingCardRow,
  type BookingMailPlan,
  type BookingPublicView,
  type BookingRequestMeta,
  type BookingRescheduleRequest,
} from "@/lib/platform/bookings/card/types";
import { formatBookingWorkLines, normalizeBookingWorkItems } from "@/lib/platform/bookings/card/work";

export type BookingServiceResult<T> = { ok: true; value: T } | { ok: false; status: number; message: string };

export type MintBookingCardInput = {
  orgId?: string;
  business: Business;
  jobId: string;
  scheduledStart: string;
  scheduledEnd: string;
  timezone?: string;
  propertySuburb?: string;
  propertyAddress?: string;
  agencyCompanyName?: string;
  tenantFirstName?: string;
  tenantEmail: string;
  pmEmail?: string;
  workItems?: unknown;
  stageNotification?: boolean;
};

export type BookingServiceOptions = {
  store: BookingCardStore;
  mailer?: BookingMailer;
  secret?: string;
  now?: Date;
};

const unavailable = { ok: false as const, status: 404, message: bookingCardUnavailableMessage() };

function fail(status: number, message: string): { ok: false; status: number; message: string } {
  return { ok: false, status, message };
}

function normalizeEmail(value: string): string {
  return value.trim().toLowerCase();
}

function validEmail(value: string): boolean {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value);
}

async function loadByToken(store: BookingCardStore, token: string | null | undefined): Promise<BookingCardRow | null> {
  const hash = bookingTokenLookupHash(token);
  if (!hash) return null;
  const row = await store.findCardByTokenHash(hash);
  if (!row) return null;
  if (!bookingTokenHashesEqual(hash, row.tokenHash)) return null;
  return row;
}

function publicPending(request: BookingRescheduleRequest | null, timezone: string) {
  if (!request) return null;
  return {
    id: request.id,
    requestedSlots: request.requestedSlots.map((slot) => ({
      ...slot,
      whenLabel: formatBookingWhen(slot.start, slot.end, timezone),
    })),
    reason: request.reason,
    createdAt: request.createdAt,
  };
}

async function publicViewFor(store: BookingCardStore, row: BookingCardRow): Promise<BookingPublicView> {
  if (!bookingCardPubliclyAvailable(row)) {
    return { available: false, state: "unavailable", message: bookingCardUnavailableMessage() };
  }
  const pending = row.status === "reschedule_requested" ? await store.pendingRequest(row.id) : null;
  const entity = invoiceEditorEntity(row.business);
  return {
    available: true,
    state: row.status,
    brand: businessLabel(row.business),
    legalName: entity.legalName,
    greeting: bookingGreeting(row.tenantFirstName),
    tenantFirstName: row.tenantFirstName,
    agencyCompanyName: bookingAgencyCompanyName(row.agencyCompanyName),
    propertySuburb: row.propertySuburb,
    propertyAddress: row.propertyAddress,
    scheduledStart: row.scheduledStart,
    scheduledEnd: row.scheduledEnd,
    timezone: row.timezone,
    timezoneAbbreviation: bookingTimezoneAbbreviation(row.scheduledStart, row.timezone),
    whenLabel: formatBookingWhen(row.scheduledStart, row.scheduledEnd, row.timezone),
    workLines: formatBookingWorkLines(row.workItems),
    notice: bookingCardChangeNotice(),
    canRequestReschedule: bookingCardOpenForReschedule(row) && !pending,
    pendingRequest: publicPending(pending, row.timezone),
  };
}

async function stageMail(
  card: BookingCardRow,
  options: BookingServiceOptions,
  input: { token?: string; kind?: "first_booking" | "follow_up"; now: Date },
): Promise<BookingMailPlan> {
  const mailer = options.mailer ?? createDryRunBookingMailer();
  return mailer.stage({
    card,
    token: input.token,
    kind: input.kind,
    jobId: card.jobId,
    bookingCardId: card.id,
    now: input.now,
  });
}

async function supersedePending(store: BookingCardStore, bookingCardId: string, now: Date, actor: string, note: string): Promise<void> {
  const pending = await store.pendingRequest(bookingCardId);
  if (!pending) return;
  await store.updateRequest({
    ...pending,
    status: "superseded",
    reviewedBy: actor,
    reviewedAt: now.toISOString(),
    decisionNote: note,
  });
}

export async function mintBookingCard(
  input: MintBookingCardInput,
  options: BookingServiceOptions,
): Promise<BookingServiceResult<{ card: BookingCardRow; token: string; path: string; mail: BookingMailPlan | null }>> {
  if (options.store.transaction) return options.store.transaction(store => mintBookingCard(input, {...options,store}));
  if (!isBusiness(input.business)) return fail(400, "Choose Emoro or Emporo.");
  const jobId = input.jobId.trim();
  const tenantEmail = normalizeEmail(input.tenantEmail);
  const scheduledStart = parseBookingInstant(input.scheduledStart);
  const scheduledEnd = parseBookingInstant(input.scheduledEnd);
  if (!jobId) return fail(400, "A job id is required.");
  if (!validEmail(tenantEmail)) return fail(400, "A tenant email is required.");
  if (!scheduledStart || !scheduledEnd) return fail(400, "A scheduled start and end are required.");
  if (Date.parse(scheduledEnd) < Date.parse(scheduledStart)) return fail(400, "The scheduled end must be after the start.");
  const pmEmail = normalizeEmail(input.pmEmail ?? "");
  if (pmEmail && !validEmail(pmEmail)) return fail(400, "The property manager email is not valid.");
  const now = options.now ?? new Date();
  const token = mintBookingToken();
  const createdAt = now.toISOString();
  const card: BookingCardRow = {
    id: crypto.randomUUID(),
    orgId: input.orgId?.trim() || DEFAULT_ORG_ID,
    legalEntityId: input.business,
    business: input.business,
    jobId,
    tokenHash: hashBookingToken(token),
    status: "confirmed",
    scheduledStart,
    scheduledEnd,
    timezone: input.timezone?.trim() || DEFAULT_BOOKING_TIMEZONE,
    propertySuburb: (input.propertySuburb ?? "").trim(),
    propertyAddress: (input.propertyAddress ?? "").trim(),
    agencyCompanyName: bookingAgencyCompanyName(input.agencyCompanyName ?? ""),
    tenantFirstName: bookingTenantFirstName(input.tenantFirstName ?? ""),
    tenantEmail,
    pmEmail,
    workItems: normalizeBookingWorkItems(input.workItems),
    firstNotificationSentAt: null,
    firstNotificationPlannedAt: null,
    revokedAt: null,
    createdAt,
    updatedAt: createdAt,
  };
  await options.store.insertCard(card);
  if (input.stageNotification === false) {
    return { ok: true, value: { card, token, path: `/b/${token}`, mail: null } };
  }
  const mail = await stageMail(card, options, { token, kind: "first_booking", now });
  const notified: BookingCardRow = { ...card, firstNotificationPlannedAt: now.toISOString(), updatedAt: now.toISOString() };
  await options.store.updateCard(notified);
  return { ok: true, value: { card: notified, token, path: `/b/${token}`, mail } };
}

export async function inspectBookingCard(
  bookingCardId: string,
  options: BookingServiceOptions,
): Promise<BookingServiceResult<{ card: Record<string, unknown>; requests: unknown[] }>> {
  if (options.store.transaction) return options.store.transaction(store => inspectBookingCard(bookingCardId, {...options,store}));
  const row = await options.store.findCardById(bookingCardId);
  if (!row) return fail(404, "That booking card was not found.");
  const requests = await options.store.listRequests(row.id);
  return {
    ok: true,
    value: {
      card: {
        id: row.id,
        orgId: row.orgId,
        legalEntityId: row.legalEntityId,
        business: row.business,
        jobId: row.jobId,
        status: row.status,
        scheduledStart: row.scheduledStart,
        scheduledEnd: row.scheduledEnd,
        timezone: row.timezone,
        propertySuburb: row.propertySuburb,
        propertyAddress: row.propertyAddress,
        agencyCompanyName: row.agencyCompanyName,
        tenantFirstName: row.tenantFirstName,
        tenantEmail: row.tenantEmail,
        pmEmail: row.pmEmail,
        workItems: row.workItems,
        firstNotificationSentAt: row.firstNotificationSentAt,
        firstNotificationPlannedAt: row.firstNotificationPlannedAt ?? null,
        revokedAt: row.revokedAt,
        createdAt: row.createdAt,
        updatedAt: row.updatedAt,
      },
      requests: requests.map((item) => ({
        id: item.id,
        requestedSlots: item.requestedSlots,
        reason: item.reason,
        status: item.status,
        reviewedBy: item.reviewedBy,
        reviewedAt: item.reviewedAt,
        decisionNote: item.decisionNote,
        ipHash: item.ipHash,
        userAgent: item.userAgent,
        createdAt: item.createdAt,
      })),
    },
  };
}

export async function readPublicBookingCard(
  token: string | null | undefined,
  options: BookingServiceOptions,
): Promise<BookingPublicView> {
  if (options.store.transaction) return options.store.transaction(store => readPublicBookingCard(token, {...options,store}));
  const row = await loadByToken(options.store, token);
  if (!row) return { available: false, state: "unavailable", message: bookingCardUnavailableMessage() };
  return publicViewFor(options.store, row);
}

export async function submitBookingReschedule(
  input: { token: string; slots: unknown; reason?: string; meta?: BookingRequestMeta },
  options: BookingServiceOptions,
): Promise<BookingServiceResult<{ view: BookingPublicView }>> {
  if (options.store.transaction) return options.store.transaction(store => submitBookingReschedule(input, {...options,store}));
  const now = options.now ?? new Date();
  const row = await loadByToken(options.store, input.token);
  if (!row || !bookingCardPubliclyAvailable(row)) return unavailable;
  if (!bookingCardOpenForReschedule(row)) return fail(409, "This booking cannot be changed from this card.");
  const pending = await options.store.pendingRequest(row.id);
  if (pending) return fail(409, "A reschedule request is already waiting for review.");
  const existing = await options.store.listRequests(row.id);
  const pendingCount = existing.filter((item) => item.status === "pending").length;
  if (pendingCount >= BOOKING_RESCHEDULE_MAX_PENDING) {
    return fail(409, "A reschedule request is already waiting for review.");
  }
  const slots = parseRequestedSlots(input.slots);
  if (!slots) return fail(400, "Choose one to three preferred times.");
  if (!canTransitionBookingCard(row.status, "reschedule_requested")) {
    return fail(409, "This booking cannot be changed from this card.");
  }
  const secret = options.secret ?? bookingCardSecret();
  const request: BookingRescheduleRequest = {
    id: crypto.randomUUID(),
    orgId: row.orgId,
    legalEntityId: row.legalEntityId,
    business: row.business,
    bookingCardId: row.id,
    requestedSlots: slots,
    reason: (input.reason ?? "").trim().slice(0, 400),
    status: "pending",
    reviewedBy: "",
    reviewedAt: null,
    decisionNote: "",
    ipHash: hashBookingIp(input.meta?.ip ?? "", secret),
    userAgent: (input.meta?.userAgent ?? "").trim().slice(0, 240),
    createdAt: now.toISOString(),
  };
  await options.store.insertRequest(request);
  const updated: BookingCardRow = {
    ...row,
    status: "reschedule_requested",
    updatedAt: now.toISOString(),
  };
  await options.store.updateCard(updated);
  return { ok: true, value: { view: await publicViewFor(options.store, updated) } };
}

export async function updateBookingCardSlot(
  input: { bookingCardId: string; scheduledStart: string; scheduledEnd: string; actorEmail?: string },
  options: BookingServiceOptions,
): Promise<BookingServiceResult<{ card: BookingCardRow; mail: BookingMailPlan }>> {
  if (options.store.transaction) return options.store.transaction(store => updateBookingCardSlot(input, {...options,store}));
  const now = options.now ?? new Date();
  const row = await options.store.findCardById(input.bookingCardId);
  if (!row) return fail(404, "That booking card was not found.");
  if (row.revokedAt || row.status === "cancelled" || row.status === "completed") {
    return fail(409, "That booking card cannot be updated.");
  }
  const scheduledStart = parseBookingInstant(input.scheduledStart);
  const scheduledEnd = parseBookingInstant(input.scheduledEnd);
  if (!scheduledStart || !scheduledEnd) return fail(400, "A scheduled start and end are required.");
  if (Date.parse(scheduledEnd) < Date.parse(scheduledStart)) return fail(400, "The scheduled end must be after the start.");
  const nextStatus = (row.firstNotificationSentAt || row.firstNotificationPlannedAt) ? "rescheduled" : "confirmed";
  if (row.status !== nextStatus && !canTransitionBookingCard(row.status, nextStatus) && row.status !== "reschedule_requested") {
    return fail(409, "That booking card cannot be updated.");
  }
  await supersedePending(options.store, row.id, now, input.actorEmail ?? "", "Staff updated the booked time.");
  const updated: BookingCardRow = {
    ...row,
    status: nextStatus,
    scheduledStart,
    scheduledEnd,
    updatedAt: now.toISOString(),
  };
  await options.store.updateCard(updated);
  const mail = await stageMail(updated, options, {
    kind: (updated.firstNotificationSentAt || updated.firstNotificationPlannedAt) ? "follow_up" : "first_booking",
    now,
  });
  return { ok: true, value: { card: updated, mail } };
}

export async function reviewBookingReschedule(
  input: {
    bookingCardId: string;
    requestId?: string;
    decision: "approve" | "decline";
    scheduledStart?: string;
    scheduledEnd?: string;
    decisionNote?: string;
    actorEmail?: string;
  },
  options: BookingServiceOptions,
): Promise<BookingServiceResult<{ card: BookingCardRow; request: BookingRescheduleRequest; mail: BookingMailPlan }>> {
  if (options.store.transaction) return options.store.transaction(store => reviewBookingReschedule(input, {...options,store}));
  const now = options.now ?? new Date();
  const row = await options.store.findCardById(input.bookingCardId);
  if (!row) return fail(404, "That booking card was not found.");
  if (row.revokedAt || row.status === "cancelled" || row.status === "completed") {
    return fail(409, "That booking card cannot be reviewed.");
  }
  const pending = input.requestId
    ? await options.store.findRequestById(input.requestId)
    : await options.store.pendingRequest(row.id);
  if (!pending || pending.bookingCardId !== row.id || pending.status !== "pending") {
    return fail(409, "There is no pending reschedule request to review.");
  }
  const actor = (input.actorEmail ?? "").trim();
  const note = (input.decisionNote ?? "").trim().slice(0, 400);
  if (input.decision === "decline") {
    if (!canTransitionBookingCard(row.status, "confirmed") && row.status !== "confirmed") {
      return fail(409, "That booking card cannot be reviewed.");
    }
    const declined: BookingRescheduleRequest = {
      ...pending,
      status: "declined",
      reviewedBy: actor,
      reviewedAt: now.toISOString(),
      decisionNote: note,
    };
    await options.store.updateRequest(declined);
    const restored: BookingCardRow = {
      ...row,
      status: "confirmed",
      updatedAt: now.toISOString(),
    };
    await options.store.updateCard(restored);
    const mail = await stageMail(restored, options, { kind: "follow_up", now });
    return { ok: true, value: { card: restored, request: declined, mail } };
  }
  const scheduledStart = parseBookingInstant(input.scheduledStart ?? pending.requestedSlots[0]?.start ?? "");
  const scheduledEnd = parseBookingInstant(input.scheduledEnd ?? pending.requestedSlots[0]?.end ?? "");
  if (!scheduledStart || !scheduledEnd) return fail(400, "Approve with a confirmed start and end.");
  if (Date.parse(scheduledEnd) < Date.parse(scheduledStart)) return fail(400, "The scheduled end must be after the start.");
  if (!canTransitionBookingCard(row.status, "rescheduled") && row.status !== "rescheduled") {
    return fail(409, "That booking card cannot be reviewed.");
  }
  const approved: BookingRescheduleRequest = {
    ...pending,
    status: "approved",
    reviewedBy: actor,
    reviewedAt: now.toISOString(),
    decisionNote: note,
  };
  await options.store.updateRequest(approved);
  const rescheduled: BookingCardRow = {
    ...row,
    status: "rescheduled",
    scheduledStart,
    scheduledEnd,
    updatedAt: now.toISOString(),
  };
  await options.store.updateCard(rescheduled);
  const mail = await stageMail(rescheduled, options, { kind: "follow_up", now });
  return { ok: true, value: { card: rescheduled, request: approved, mail } };
}

export async function revokeBookingCard(
  input: { bookingCardId: string; actorEmail?: string },
  options: BookingServiceOptions,
): Promise<BookingServiceResult<BookingCardRow>> {
  if (options.store.transaction) return options.store.transaction(store => revokeBookingCard(input, {...options,store}));
  const now = options.now ?? new Date();
  const row = await options.store.findCardById(input.bookingCardId);
  if (!row) return fail(404, "That booking card was not found.");
  if (row.revokedAt) return fail(409, "That booking card is already revoked.");
  await supersedePending(options.store, row.id, now, input.actorEmail ?? "", "Booking card revoked.");
  const revoked: BookingCardRow = {
    ...row,
    status: "cancelled",
    revokedAt: now.toISOString(),
    updatedAt: now.toISOString(),
  };
  await options.store.updateCard(revoked);
  return { ok: true, value: revoked };
}

export function parseMintBookingCardInput(body: unknown): MintBookingCardInput | null {
  if (!body || typeof body !== "object") return null;
  const row = body as Record<string, unknown>;
  if (!isBusiness(row.business)) return null;
  if (typeof row.jobId !== "string" || typeof row.tenantEmail !== "string") return null;
  if (typeof row.scheduledStart !== "string" || typeof row.scheduledEnd !== "string") return null;
  return {
    orgId: typeof row.orgId === "string" ? row.orgId : undefined,
    business: row.business,
    jobId: row.jobId,
    scheduledStart: row.scheduledStart,
    scheduledEnd: row.scheduledEnd,
    timezone: typeof row.timezone === "string" ? row.timezone : undefined,
    propertySuburb: typeof row.propertySuburb === "string" ? row.propertySuburb : "",
    propertyAddress: typeof row.propertyAddress === "string" ? row.propertyAddress : "",
    agencyCompanyName: typeof row.agencyCompanyName === "string" ? row.agencyCompanyName : "",
    tenantFirstName: typeof row.tenantFirstName === "string" ? row.tenantFirstName : "",
    tenantEmail: row.tenantEmail,
    pmEmail: typeof row.pmEmail === "string" ? row.pmEmail : "",
    workItems: row.workItems,
    stageNotification: row.stageNotification === false ? false : true,
  };
}
