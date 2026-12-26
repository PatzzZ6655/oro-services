import { parsePlumbingReportDraft } from "@/lib/platform/reports/plumbing/draft";
import { plumbingReportModules } from "@/lib/platform/reports/plumbing/modules";
import { buildDualPdfReadyPayload } from "@/lib/platform/reports/plumbing/payload";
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
