import { staffRole, type StaffSession } from "@/lib/auth/session";
import type { Business } from "@/lib/jobs-app/types";
import { DEFAULT_ORG_ID } from "@/lib/platform/outbox/types";

export type ServerBoundActor = {
  email: string;
  orgId: string;
  role: "owner";
};

export type AuthoritativeInvoiceIdentity = {
  orgId: string;
  business: Business;
  invoiceId: string;
  invoiceNumber: string;
  notionId: string;
  rootInvoiceId: string;
  liveVersion: string;
};

/** Owner-only. Org/brand/family come from the authenticated invoice record, never the client. */
export function bindOwnerActor(input: {
  session: StaffSession | null;
  record: AuthoritativeInvoiceIdentity | null;
  clientOrgId?: unknown;
  clientBusiness?: unknown;
  clientApproved?: unknown;
  allowlistRaw?: string;
}): { ok: true; actor: ServerBoundActor; record: AuthoritativeInvoiceIdentity } | { ok: false; reason: string; status: number } {
  if (!input.session?.email) return { ok: false, reason: "unauthorized", status: 401 };
  if (staffRole(input.session.email, input.allowlistRaw) !== "owner") {
    return { ok: false, reason: "owner_required", status: 403 };
  }
  if (input.clientApproved !== undefined) return { ok: false, reason: "client_approval_rejected", status: 403 };
  if (!input.record) return { ok: false, reason: "invoice_record_required", status: 404 };
  const orgId = input.record.orgId.trim() || DEFAULT_ORG_ID;
  if (input.clientOrgId !== undefined && String(input.clientOrgId).trim() && String(input.clientOrgId).trim() !== orgId) {
    return { ok: false, reason: "client_org_rejected", status: 403 };
  }
  if (input.clientBusiness !== undefined && String(input.clientBusiness).trim() && String(input.clientBusiness).trim() !== input.record.business) {
    return { ok: false, reason: "cross_brand_rejected", status: 403 };
  }
  if (input.record.business !== "emoro" && input.record.business !== "emporo") {
    return { ok: false, reason: "brand_mismatch", status: 403 };
  }
  return {
    ok: true,
    actor: {
      email: input.session.email.trim().toLowerCase(),
      orgId,
      role: "owner",
    },
    record: { ...input.record, orgId },
  };
}

export function bindServerActor(input: {
  session: StaffSession | null;
  business: string;
  invoiceNumber: string;
  clientOrgId?: unknown;
  clientApproved?: unknown;
}): { ok: true; actor: ServerBoundActor & { business: Business } } | { ok: false; reason: string } {
  const bound = bindOwnerActor({
    session: input.session,
    record: input.business === "emoro" || input.business === "emporo"
      ? {
        orgId: DEFAULT_ORG_ID,
        business: input.business,
        invoiceId: "pending",
        invoiceNumber: input.invoiceNumber,
        notionId: "",
        rootInvoiceId: "",
        liveVersion: "",
      }
      : null,
    clientOrgId: input.clientOrgId,
    clientBusiness: input.business,
    clientApproved: input.clientApproved,
  });
  if (!bound.ok) return { ok: false, reason: bound.reason };
  return { ok: true, actor: { ...bound.actor, business: bound.record.business } };
}
