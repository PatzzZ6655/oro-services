import { primaryPriceListToken } from "@/lib/platform/service-catalogue/price-list-token";
import { invoiceEditorCatalogueGroups } from "@/lib/platform/invoices/editor/catalogue";
import { parseInvoiceEditorDraft } from "@/lib/platform/invoices/editor/draft";
import { parseInvoicePolishRequest, polishInvoiceNarratives, type InvoicePolishEnv } from "@/lib/platform/invoices/editor/polish";
import { buildInvoiceEditorPreview } from "@/lib/platform/invoices/editor/preview";
import {
  invoiceEditorLifecycleView,
  markInvoiceEditorPaidPreview,
  parseInvoiceEditorStaging,
  stageInvoiceEditorSend,
  undoInvoiceEditorSend,
} from "@/lib/platform/invoices/editor/staging";
import type { InvoiceEditorAction } from "@/lib/platform/invoices/editor/types";

function actionOf(value: unknown): InvoiceEditorAction {
  if (value === "stageSend" || value === "undoSend" || value === "markPaidPreview") return value;
  return "preview";
}

export function invoiceEditorBootstrap() {
  return {
    ok: true as const,
    draftOnly: true as const,
    liveSend: false as const,
    writesDatabase: false as const,
    groups: invoiceEditorCatalogueGroups(),
    priceListTokenConfigured: primaryPriceListToken() !== null,
  };
}

export async function handleInvoiceEditorPost(
  body: unknown,
  now = new Date(),
): Promise<{ status: number; body: Record<string, unknown> }> {
  const row = body && typeof body === "object" ? (body as Record<string, unknown>) : {};
  const draft = parseInvoiceEditorDraft(row.draft ?? row, now);
  const staging = parseInvoiceEditorStaging(row);
  const action = actionOf(row.action);
  const preview = buildInvoiceEditorPreview(draft);

  if (action === "preview") {
    return {
      status: 200,
      body: {
        ok: true,
        preview,
        staging: invoiceEditorLifecycleView(draft, staging, now),
      },
    };
  }

  const staged = action === "stageSend"
    ? stageInvoiceEditorSend(draft, staging, now)
    : action === "undoSend"
      ? undoInvoiceEditorSend(draft, staging, now)
      : markInvoiceEditorPaidPreview(draft, staging, now);

  return {
    status: 200,
    body: {
      ok: true,
      message: staged.message,
      preview,
      staging: staged,
    },
  };
}

export async function handleInvoicePolishPost(
  body: unknown,
  options: { env?: InvoicePolishEnv; fetchImpl?: typeof fetch } = {},
): Promise<{ status: number; body: Record<string, unknown> }> {
  const request = parseInvoicePolishRequest(body);
  const polished = await polishInvoiceNarratives(request, options);
  if (!polished.ok) {
    return {
      status: polished.status,
      body: { ok: false, error: polished.error, message: polished.message },
    };
  }
  return {
    status: 200,
    body: {
      ok: true,
      workCompleted: polished.workCompleted,
      recommendation: polished.recommendation,
      preview: polished.preview,
    },
  };
}
