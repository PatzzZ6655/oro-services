import type { Business } from "@/lib/jobs-app/types";
import { DEFAULT_ORG_ID } from "@/lib/platform/outbox/types";

export const PRODUCTION_SEND_AS = {
  emoro: {
    orgId: DEFAULT_ORG_ID,
    business: "emoro" as const,
    displayName: "Emoro Building",
    address: "info.emoro@orosvc.com",
    header: "Emoro Building <info.emoro@orosvc.com>",
  },
  emporo: {
    orgId: DEFAULT_ORG_ID,
    business: "emporo" as const,
    displayName: "Emporo Plumbing",
    address: "info.emporo@orosvc.com",
    header: "Emporo Plumbing <info.emporo@orosvc.com>",
  },
} as const;

export function productionSendAs(business: Business): (typeof PRODUCTION_SEND_AS)[Business] {
  return PRODUCTION_SEND_AS[business];
}

export function assertProductionSendAs(input: {
  orgId?: string;
  business: string;
  fromHeader: string;
}): { ok: true; header: string; address: string } | { ok: false; reason: string } {
  const orgId = (input.orgId ?? DEFAULT_ORG_ID).trim().toLowerCase() || DEFAULT_ORG_ID;
  if (orgId !== DEFAULT_ORG_ID) return { ok: false, reason: "org_mismatch" };
  if (input.business !== "emoro" && input.business !== "emporo") {
    return { ok: false, reason: "brand_mismatch" };
  }
  const expected = PRODUCTION_SEND_AS[input.business];
  const from = input.fromHeader.replace(/[\r\n]+/g, " ").trim();
  if (from !== expected.header) return { ok: false, reason: "send_as_mismatch" };
  const other = input.business === "emoro" ? PRODUCTION_SEND_AS.emporo : PRODUCTION_SEND_AS.emoro;
  if (from.includes(other.address) || from.includes(other.displayName)) {
    return { ok: false, reason: "brand_mixing_rejected" };
  }
  return { ok: true, header: expected.header, address: expected.address };
}

export function invoiceNumberMatchesBrand(business: Business, invoiceNumber: string): boolean {
  const number = invoiceNumber.trim();
  if (business === "emporo") return /^EMP_INV_\d+$/.test(number) || /^TEST_INV_S\d+$/.test(number);
  return /^EMB_INV_\d+$/.test(number) || /^TEST_INV_S\d+$/.test(number);
}
