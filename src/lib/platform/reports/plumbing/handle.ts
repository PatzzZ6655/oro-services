import { parseDualPdfInvoiceCompanion, planDualPdfEmailBundle } from "@/lib/platform/reports/plumbing/bundle";
import { parsePlumbingReportDraft } from "@/lib/platform/reports/plumbing/draft";
import { plumbingReportModules } from "@/lib/platform/reports/plumbing/modules";
import { buildDualPdfReadyPayload } from "@/lib/platform/reports/plumbing/payload";
import { renderPlumbingReportPdf } from "@/lib/platform/reports/plumbing/pdf";
import { HANDYMAN_NO_FORMAL_REPORT_NOTICE } from "@/lib/platform/reports/plumbing/policy";
import {
  parsePlumbingPolishRequest,
  polishPlumbingNarratives,
  type PlumbingPolishEnv,
} from "@/lib/platform/reports/plumbing/polish";
import { SPECIALIST_LEAK_RANGE_LABEL } from "@/lib/platform/reports/plumbing/types";

export function plumbingReportBootstrap() {
  return {
    ok: true as const,
    draftOnly: true as const,
    livePdf: false as const,
    liveSend: false as const,
    writesDatabase: false as const,
    modules: plumbingReportModules,
    specialistRange: SPECIALIST_LEAK_RANGE_LABEL,
    handymanNotice: HANDYMAN_NO_FORMAL_REPORT_NOTICE,
  };
}

export async function handlePlumbingReportPost(
  body: unknown,
  now = new Date(),
): Promise<{ status: number; body: Record<string, unknown> }> {
  const row = body && typeof body === "object" ? (body as Record<string, unknown>) : {};
  const draft = parsePlumbingReportDraft(row.draft ?? row, now);
  const payload = buildDualPdfReadyPayload(draft);
  return {
    status: 200,
    body: {
      ok: true,
      draft,
      payload,
    },
  };
}

export async function handlePlumbingPolishPost(
  body: unknown,
  options: { env?: PlumbingPolishEnv; fetchImpl?: typeof fetch } = {},
): Promise<{ status: number; body: Record<string, unknown> }> {
  const request = parsePlumbingPolishRequest(body);
  const polished = await polishPlumbingNarratives(request, options);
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
      findingsSummary: polished.findingsSummary,
      workCompleted: polished.workCompleted,
      recommendations: polished.recommendations,
      payload: polished.payload,
    },
  };
}

export async function handlePlumbingReportPdfPost(
  body: unknown,
  now = new Date(),
): Promise<
  | { kind: "pdf"; status: 200; bytes: Uint8Array; filename: string }
  | { kind: "json"; status: number; body: Record<string, unknown> }
> {
  const row = body && typeof body === "object" ? (body as Record<string, unknown>) : {};
  const draft = parsePlumbingReportDraft(row.draft ?? row, now);
  if(draft.photos.some(photo=>photo.fileId))return {kind:"json",status:422,body:{ok:false,error:"report_photo_unverified",message:"Select and verify job photos in the invoice report workspace."}};
  const rendered = await renderPlumbingReportPdf(draft);
  if (!rendered.ok) {
    return {
      kind: "json",
      status: rendered.status,
      body: { ok: false, error: rendered.error, message: rendered.message },
    };
  }
  return { kind: "pdf", status: 200, bytes: rendered.bytes, filename: rendered.filename };
}

export async function handlePlumbingReportBundlePost(
  body: unknown,
  now = new Date(),
): Promise<{ status: number; body: Record<string, unknown> }> {
  const row = body && typeof body === "object" ? (body as Record<string, unknown>) : {};
  const draft = parsePlumbingReportDraft(row.draft ?? row, now);
  if(draft.photos.some(photo=>photo.fileId))return {status:422,body:{ok:false,error:"report_photo_unverified",message:"Select and verify job photos in the invoice report workspace."}};
  const invoice = parseDualPdfInvoiceCompanion(draft, row.invoice ?? row);
  const recipientEmail = typeof row.recipientEmail === "string" ? row.recipientEmail : "";
  const bundle = await planDualPdfEmailBundle({ draft, invoice, recipientEmail, now });
  if (!bundle.ok) {
    return {
      status: bundle.status,
      body: {
        ok: false,
        error: bundle.error,
        message: bundle.message,
        plumbingReportOmittedReason: bundle.plumbingReportOmittedReason,
        dryRun: true,
        liveSend: false,
        writesDatabase: false,
      },
    };
  }
  return {
    status: 200,
    body: {
      ...bundle,
    },
  };
}
