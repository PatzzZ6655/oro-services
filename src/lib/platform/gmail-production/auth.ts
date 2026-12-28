import type { StaffSession } from "@/lib/auth/session";
import { DEFAULT_ORG_ID } from "@/lib/platform/outbox/types";
import type { Business } from "@/lib/jobs-app/types";
import { invoiceNumberMatchesBrand } from "@/lib/platform/gmail-production/send-as";

export type ServerBoundActor = {
  email: string;
  orgId: string;
  business: Business;
};

/** Actor identity and org/brand come from the server session and invoice record, never from client approval fields. */
export function bindServerActor(input: {
  session: StaffSession | null;
  business: string;
  invoiceNumber: string;
  clientOrgId?: unknown;
  clientApproved?: unknown;
  clientFrom?: unknown;
  clientTo?: unknown;
  clientTaxSha256?: unknown;
}): { ok: true; actor: ServerBoundActor } | { ok: false; reason: string } {
  if (!input.session?.email) return { ok: false, reason: "unauthorized" };
  if (input.clientApproved !== undefined) return { ok: false, reason: "client_approval_rejected" };
  if (input.clientOrgId !== undefined && String(input.clientOrgId).trim() && String(input.clientOrgId).trim() !== DEFAULT_ORG_ID) {
    return { ok: false, reason: "client_org_rejected" };
  }
  if (input.business !== "emoro" && input.business !== "emporo") return { ok: false, reason: "brand_mismatch" };
  if (!invoiceNumberMatchesBrand(input.business, input.invoiceNumber)) {
    return { ok: false, reason: "brand_invoice_mismatch" };
  }
  void input.clientFrom;
  void input.clientTo;
  void input.clientTaxSha256;
  return {
    ok: true,
    actor: {
      email: input.session.email.trim().toLowerCase(),
      orgId: DEFAULT_ORG_ID,
      business: input.business,
    },
  };
}
