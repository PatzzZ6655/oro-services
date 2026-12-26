import type { Business } from "@/lib/jobs-app/types";

export type InvoiceEditorBankDetails = {
  accountName: string;
  bsb: string;
  accountNumber: string;
};

export type InvoiceEditorEntity = {
  business: Business;
  tradingName: string;
  legalName: string;
  abn: string;
  phone: string;
  email: string;
  bank: InvoiceEditorBankDetails;
};

/** Locked legal / payment identity. Billing entity is independent of trade. */
export const invoiceEditorEntities: Record<Business, InvoiceEditorEntity> = {
  emoro: {
    business: "emoro",
    tradingName: "Emoro Building",
    legalName: "Emoro Building Pty Ltd",
    abn: "36 695 596 019",
    phone: "0489 181 188",
    email: "info.emoro@orosvc.com",
    bank: {
      accountName: "Emoro Building Pty Ltd",
      bsb: "033-070",
      accountNumber: "659901",
    },
  },
  emporo: {
    business: "emporo",
    tradingName: "Emporo Plumbing",
    legalName: "Emporo Plumbing Pty Ltd",
    abn: "63 695 532 944",
    phone: "0489 181 188",
    email: "info.emporo@orosvc.com",
    bank: {
      accountName: "Emporo Plumbing Pty Ltd",
      bsb: "033-070",
      accountNumber: "659645",
    },
  },
};

export function invoiceEditorEntity(business: Business): InvoiceEditorEntity {
  return invoiceEditorEntities[business];
}

export function draftInvoiceNumber(business: Business): string {
  return business === "emporo" ? "EMP_INV_DRAFT" : "EMB_INV_DRAFT";
}
