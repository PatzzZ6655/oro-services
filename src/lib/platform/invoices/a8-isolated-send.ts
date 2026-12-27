import type { Query } from "@/lib/jobs/queries";
import {
  cancelInvoiceOutbox,
  claimAndDispatchInvoiceOutbox,
  dualInvoicePdfAttachments,
  enqueueInvoiceOutbox,
  invoiceA8OutboxEnabled,
  isSyntheticA8Recipient,
  sha256Buffer,
  type MockMailTransport,
} from "@/lib/platform/billing/invoice-outbox";
import {
  verifyIsolatedExportedPdf,
  type IsolatedExportedPdfArtifact,
} from "@/lib/platform/invoices/native-v4-exported-pdf";
import { nativeV4GateFromEnv, type NativeV4WriteGate } from "@/lib/platform/invoices/native-v4-ids";
import type {
  IsolatedLiveRevisionReader,
  TrustedIsolatedExportRegistry,
} from "@/lib/platform/invoices/native-v4-export-registry";
import type { InvoiceBusiness } from "@/lib/platform/invoices/tokens";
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

function emptyResult(reason: string, status: string): IsolatedA8SendResult {
  return {
    ok: false,
    draftOnly: true,
    liveSend: false,
    writesDatabase: false,
    productionSent: false,
    reason,
    outboxId: null,
    taxInvoiceSha256: "",
    companionSha256: "",
    status,
  };
}

function resolveGate(
  env: Record<string, string | undefined>,
  artifact: IsolatedExportedPdfArtifact,
  gate?: NativeV4WriteGate | null,
): NativeV4WriteGate | null {
  return gate ?? nativeV4GateFromEnv(env, { business: artifact.business, kind: artifact.kind });
}

/**
 * Isolated A8 enqueue. Consumes allowlisted Google Docs-exported PDF bytes.
 * Leaves the outbox row queued and cancellable for the 10-minute undo window.
 * Never generates a PDF and never dispatches.
 */
export async function enqueueIsolatedA8InvoiceSend(input: {
  query: Query | null;
  env?: Record<string, string | undefined>;
  gate?: NativeV4WriteGate | null;
  artifact: IsolatedExportedPdfArtifact;
  registry: TrustedIsolatedExportRegistry;
  liveReader: IsolatedLiveRevisionReader;
  notionId: string;
  recipient: string;
  liveRevisionId: string;
  now?: Date;
}): Promise<IsolatedA8SendResult> {
  const env = input.env ?? process.env;
  if (!invoiceA8OutboxEnabled(env) || !input.query) return emptyResult("isolated_mode_off", "disabled");
  if (!isSyntheticA8Recipient(input.recipient)) return emptyResult("synthetic_recipient_required", "blocked");
  if (!input.liveRevisionId.trim()) return emptyResult("revision_mismatch", "blocked");
  const gate = resolveGate(env, input.artifact, input.gate);
  if (!gate) return emptyResult("allowlist_required", "blocked");
  let artifact: IsolatedExportedPdfArtifact;
  try {
    artifact = verifyIsolatedExportedPdf(input.artifact, gate, {
      registry: input.registry,
      liveReader: input.liveReader,
      liveRevisionId: input.liveRevisionId,
    });
  } catch (error) {
    return emptyResult(error instanceof Error ? error.message : "exported_pdf_rejected", "blocked");
  }
  const attachments = dualInvoicePdfAttachments({
    invoiceNumber: artifact.invoiceNumber,
    taxInvoicePdf: artifact.taxInvoicePdf,
    companionPdf: artifact.companionPdf,
  });
  if (attachments[0]!.sha256 !== artifact.taxInvoiceSha256 || attachments[1]!.sha256 !== artifact.companionSha256) {
    return emptyResult("attachment_hash_mismatch", "blocked");
  }
  const queued = await enqueueInvoiceOutbox({
    query: input.query,
    notionId: input.notionId,
    business: artifact.business,
    invoiceNumber: artifact.invoiceNumber,
    amountExGst: artifact.amountExGst,
    recipient: input.recipient,
    subject: `Tax Invoice ${artifact.invoiceNumber}`,
    text: "Synthetic isolated A8 invoice.",
    attachments,
    revisionId: artifact.revisionId,
    docId: artifact.docId,
    now: input.now,
  });
  if (!queued.row) {
    return {
      ...emptyResult(queued.reason, "blocked"),
      draftOnly: false,
      writesDatabase: true,
    };
  }
  return {
    ok: true,
    draftOnly: false,
    liveSend: false,
    writesDatabase: true,
    productionSent: false,
    reason: "",
    outboxId: queued.row.id,
    taxInvoiceSha256: artifact.taxInvoiceSha256,
    companionSha256: artifact.companionSha256,
    status: queued.row.status,
  };
}

export async function cancelIsolatedA8InvoiceSend(input: {
  query: Query;
  outboxId: string;
  notionId: string;
  business: InvoiceBusiness;
  now?: Date;
}): Promise<IsolatedA8SendResult> {
  const canceled = await cancelInvoiceOutbox(input.query, {
    id: input.outboxId,
    notionId: input.notionId,
    business: input.business,
    now: input.now,
  });
  return {
    ok: canceled.ok,
    draftOnly: false,
    liveSend: false,
    writesDatabase: true,
    productionSent: false,
    reason: canceled.ok ? "" : canceled.reason,
    outboxId: input.outboxId,
    taxInvoiceSha256: "",
    companionSha256: "",
    status: canceled.ok ? canceled.row.status : "queued",
  };
}

/**
 * Test-clock dispatch helper. Advances a simulated clock past the undo window.
 * This is not production staging and never performs a real send.
 */
export async function dispatchIsolatedA8InvoiceAtTestClock(input: {
  query: Query;
  notionId: string;
  business: InvoiceBusiness;
  transport: MockMailTransport;
  liveRevisionId: string;
  registry: TrustedIsolatedExportRegistry;
  liveReader: IsolatedLiveRevisionReader;
  queuedAt: Date;
  taxInvoiceSha256: string;
  companionSha256: string;
}): Promise<IsolatedA8SendResult> {
  if (input.transport.kind !== "mock") return emptyResult("mock_transport_required", "blocked");
  const due = new Date(input.queuedAt.getTime() + UNDO_SEND_WINDOW_MS);
  const dispatched = await claimAndDispatchInvoiceOutbox({
    query: input.query,
    notionId: input.notionId,
    business: input.business,
    transport: {
      kind: "mock",
      async send(message) {
        const tax = message.attachments[0]?.content;
        const companion = message.attachments[1]?.content;
        if (!tax || !companion) return { ok: false, timeout: false, error: "dual_pdf_required" };
        if (sha256Buffer(tax) !== input.taxInvoiceSha256 || sha256Buffer(companion) !== input.companionSha256) {
          return { ok: false, timeout: false, error: "attachment_hash_mismatch" };
        }
        return input.transport.send(message);
      },
    },
    now: due,
    liveRevisionId: input.liveRevisionId,
    registry: input.registry,
    liveReader: input.liveReader,
  });
  return {
    ok: dispatched.mockDelivered,
    draftOnly: false,
    liveSend: false,
    writesDatabase: true,
    productionSent: false,
    reason: dispatched.reason,
    outboxId: dispatched.row?.id ?? null,
    taxInvoiceSha256: input.taxInvoiceSha256,
    companionSha256: input.companionSha256,
    status: dispatched.status,
  };
}
