import type { Query } from "@/lib/jobs/queries";
import {
  cancelInvoiceOutbox,
  claimAndDispatchInvoiceOutbox,
  dualInvoicePdfAttachments,
  enqueueInvoiceOutbox,
  invoiceA8OutboxEnabled,
  sha256Buffer,
  type MockMailTransport,
} from "@/lib/platform/billing/invoice-outbox";
import { renderNativeV4InvoicePdf, defaultNativeV4Modules, type NativeV4PdfFixture } from "@/lib/platform/invoices/native-v4-pdf";
import type { InvoiceBusiness } from "@/lib/platform/invoices/tokens";
import type { PriceListTokenEnv } from "@/lib/platform/service-catalogue/price-list-token";
import { UNDO_SEND_WINDOW_MS } from "@/lib/platform/outbox/types";

export type IsolatedA8SendResult = {
  ok: boolean;
  draftOnly: boolean;
  liveSend: false;
  writesDatabase: boolean;
  productionSent: false;
  reason: string;
  outboxId: string | null;
  taxInvoiceSha256: string;
  companionSha256: string;
  status: string;
};

/**
 * Isolated A8 integration entry. Default production staging/send stay unchanged
 * unless INVOICE_A8_OUTBOX_ENABLED is exactly 1. Never performs a real send.
 */
export async function runIsolatedA8InvoiceSend(input: {
  query: Query | null;
  env?: Record<string, string | undefined>;
  fixture: NativeV4PdfFixture;
  notionId: string;
  recipient: string;
  tokenEnv?: PriceListTokenEnv;
  now?: Date;
  transport: MockMailTransport;
  undo?: boolean;
}): Promise<IsolatedA8SendResult> {
  const env = input.env ?? process.env;
  const empty = {
    ok: false,
    draftOnly: true,
    liveSend: false as const,
    writesDatabase: false,
    productionSent: false as const,
    reason: "isolated_mode_off",
    outboxId: null,
    taxInvoiceSha256: "",
    companionSha256: "",
    status: "disabled",
  };
  if (!invoiceA8OutboxEnabled(env) || !input.query) return empty;

  const rendered = await renderNativeV4InvoicePdf({
    ...input.fixture,
    modules: input.fixture.modules ?? defaultNativeV4Modules(),
  }, input.tokenEnv ?? {});
  const attachments = dualInvoicePdfAttachments({
    invoiceNumber: input.fixture.invoiceNumber,
    taxInvoicePdf: rendered.taxInvoicePdf,
    companionPdf: rendered.companionPdf,
  });
  const queued = await enqueueInvoiceOutbox({
    query: input.query,
    notionId: input.notionId,
    business: input.fixture.business,
    invoiceNumber: input.fixture.invoiceNumber,
    recipient: input.recipient,
    subject: `Tax Invoice ${input.fixture.invoiceNumber}`,
    text: "Synthetic isolated A8 invoice.",
    attachments,
    now: input.now,
  });
  if (!queued.row) {
    return { ...empty, draftOnly: false, writesDatabase: true, reason: queued.reason, status: "blocked" };
  }
  if (input.undo) {
    const canceled = await cancelInvoiceOutbox(input.query, queued.row.id, input.now);
    return {
      ok: canceled.ok,
      draftOnly: false,
      liveSend: false,
      writesDatabase: true,
      productionSent: false,
      reason: canceled.ok ? "" : canceled.reason,
      outboxId: queued.row.id,
      taxInvoiceSha256: attachments[0]!.sha256,
      companionSha256: attachments[1]!.sha256,
      status: canceled.ok ? canceled.row.status : queued.row.status,
    };
  }
  const due = new Date((input.now ?? new Date()).getTime() + UNDO_SEND_WINDOW_MS);
  const dispatched = await claimAndDispatchInvoiceOutbox({
    query: input.query,
    notionId: input.notionId,
    business: input.fixture.business as InvoiceBusiness,
    transport: input.transport,
    now: due,
  });
  return {
    ok: dispatched.mockDelivered,
    draftOnly: false,
    liveSend: false,
    writesDatabase: true,
    productionSent: false,
    reason: dispatched.reason,
    outboxId: dispatched.row?.id ?? queued.row.id,
    taxInvoiceSha256: sha256Buffer(rendered.taxInvoicePdf),
    companionSha256: sha256Buffer(rendered.companionPdf),
    status: dispatched.status,
  };
}
