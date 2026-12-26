import { SMS_GEMINI_MODEL, geminiSmsUrl } from "@/lib/sms-reply";
import { parsePlumbingReportDraft } from "@/lib/platform/reports/plumbing/draft";
import { buildDualPdfReadyPayload, lockedPlumbingReportFields } from "@/lib/platform/reports/plumbing/payload";
import {
  SPECIALIST_LEAK_RANGE_LABEL,
  type DualPdfReadyPayload,
  type PlumbingPolishNarratives,
  type PlumbingReportDraft,
  type PlumbingReportLockedFields,
} from "@/lib/platform/reports/plumbing/types";

export type PlumbingPolishEnv = {
  readonly GEMINI_API_KEY?: string;
  readonly GEMINI_SMS_API_KEY?: string;
  readonly [key: string]: string | undefined;
};

const polishSystem = [
  "You polish plumbing inspection report narrative only. Australian English. Australian spelling.",
  "Rewrite only Findings Summary, Work Completed, and Recommendations.",
  "Use the facts already present. Do not invent work, visits, prices, GST, ABNs, licence numbers, report numbers, job ids, dates, agency names, or specialist fees.",
  "Never write a dollar amount, rate, GST figure, ABN, licence number, report number, or '+ GST'.",
  `If a specialist leak detection fee is already present, keep the locked indicative range ${SPECIALIST_LEAK_RANGE_LABEL}.`,
  'Return JSON only: {"findingsSummary":"...","workCompleted":"...","recommendations":"..."}.',
].join(" ");

export function plumbingPolishApiKey(env: PlumbingPolishEnv = process.env): string {
  return (env.GEMINI_API_KEY ?? env.GEMINI_SMS_API_KEY ?? "").trim();
}

function geminiText(payload: unknown): string {
  const parts = (payload as { candidates?: { content?: { parts?: { text?: string; thought?: boolean }[] } }[] })
    ?.candidates?.[0]?.content?.parts ?? [];
  return parts.filter((part) => part.thought !== true && part.text).map((part) => part.text).join("");
}

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" ? (value as Record<string, unknown>) : {};
}

/** Keep specialist figures locked if a model tries to rewrite the indicative range. */
export function lockSpecialistFiguresInText(value: string): string {
  return value
    .replace(/\$?\s*550(?:\.00)?\s*[–-]\s*\$?\s*750(?:\.00)?\s*\+\s*GST/gi, SPECIALIST_LEAK_RANGE_LABEL)
    .replace(/\$?\s*550(?:\.00)?\s*[–-]\s*\$?\s*750(?:\.00)?\s*(?:inc(?:luding)?\.?\s*GST)?/gi, SPECIALIST_LEAK_RANGE_LABEL);
}

/** Keep only the three narrative strings. Extra keys from a model or client are dropped. */
export function readPlumbingPolishNarratives(
  payload: unknown,
  fallback: PlumbingPolishNarratives,
): PlumbingPolishNarratives {
  const row = asRecord(payload);
  const findingsSummary = typeof row.findingsSummary === "string" ? row.findingsSummary.trim().slice(0, 8000) : fallback.findingsSummary;
  const workCompleted = typeof row.workCompleted === "string" ? row.workCompleted.trim().slice(0, 8000) : fallback.workCompleted;
  const recommendations = typeof row.recommendations === "string" ? row.recommendations.trim().slice(0, 4000) : fallback.recommendations;
  return {
    findingsSummary: lockSpecialistFiguresInText(findingsSummary || fallback.findingsSummary),
    workCompleted: lockSpecialistFiguresInText(workCompleted || fallback.workCompleted),
    recommendations: lockSpecialistFiguresInText(recommendations || fallback.recommendations),
  };
}

export function parsePlumbingPolishModelText(text: string, fallback: PlumbingPolishNarratives): PlumbingPolishNarratives {
  const trimmed = text.trim();
  const jsonMatch = trimmed.match(/\{[\s\S]*\}/);
  if (!jsonMatch) return fallback;
  try {
    return readPlumbingPolishNarratives(JSON.parse(jsonMatch[0]), fallback);
  } catch {
    return fallback;
  }
}

/**
 * Apply AI output onto a locked report. Only the three narrative fields can change.
 * Entity, ABN, licence, report number, job id, inspection date, agency, trade/mode,
 * selected modules, and specialist price figures stay put even if the model injects them.
 */
export function applyPlumbingPolishGuard(
  payload: DualPdfReadyPayload,
  aiPayload: unknown,
  draft: PlumbingReportDraft,
): DualPdfReadyPayload {
  const narratives = readPlumbingPolishNarratives(aiPayload, {
    findingsSummary: payload.report.findingsSummary,
    workCompleted: payload.report.workCompleted,
    recommendations: payload.report.recommendations,
  });
  const nextDraft: PlumbingReportDraft = {
    ...draft,
    findingsSummary: narratives.findingsSummary,
    workCompleted: narratives.workCompleted,
    recommendations: narratives.recommendations,
    reportNumber: draft.reportNumber,
    jobId: draft.jobId,
    inspectionDate: draft.inspectionDate,
    agencyCompanyName: draft.agencyCompanyName,
    trade: draft.trade,
    reportMode: draft.reportMode,
    selectedModules: [...draft.selectedModules],
    billingEntity: draft.billingEntity,
  };
  return buildDualPdfReadyPayload(nextDraft);
}

export function lockedReportFieldsUnchanged(
  before: PlumbingReportLockedFields,
  after: PlumbingReportLockedFields,
): boolean {
  return JSON.stringify(before) === JSON.stringify(after);
}

export type PlumbingPolishRequest = {
  instruction: string;
  draft: PlumbingReportDraft;
};

export function parsePlumbingPolishRequest(input: unknown): PlumbingPolishRequest {
  const row = asRecord(input);
  const draft = parsePlumbingReportDraft(row.draft ?? row);
  if (typeof row.findingsSummary === "string") draft.findingsSummary = row.findingsSummary.trim().slice(0, 8000);
  if (typeof row.workCompleted === "string") draft.workCompleted = row.workCompleted.trim().slice(0, 8000);
  if (typeof row.recommendations === "string") draft.recommendations = row.recommendations.trim().slice(0, 4000);
  return {
    instruction: typeof row.instruction === "string" ? row.instruction.trim().slice(0, 2000) : "",
    draft,
  };
}

export async function polishPlumbingNarratives(
  request: PlumbingPolishRequest,
  options: {
    env?: PlumbingPolishEnv;
    fetchImpl?: typeof fetch;
  } = {},
): Promise<
  | { ok: true; findingsSummary: string; workCompleted: string; recommendations: string; payload: DualPdfReadyPayload }
  | { ok: false; status: number; error: string; message: string }
> {
  if (!request.instruction) {
    return { ok: false, status: 400, error: "bad_request", message: "Say how the findings, work completed, or recommendations should change." };
  }
  const key = plumbingPolishApiKey(options.env ?? process.env);
  if (!key) {
    return {
      ok: false,
      status: 503,
      error: "unavailable",
      message: "AI polish is not set up in this preview. Add GEMINI_API_KEY or GEMINI_SMS_API_KEY.",
    };
  }

  const preview = buildDualPdfReadyPayload(request.draft);
  const fetchImpl = options.fetchImpl ?? fetch;
  let response: Response;
  try {
    response = await fetchImpl(geminiSmsUrl(SMS_GEMINI_MODEL), {
      method: "POST",
      headers: { "content-type": "application/json", "x-goog-api-key": key },
      body: JSON.stringify({
        systemInstruction: { parts: [{ text: polishSystem }] },
        contents: [{
          role: "user",
          parts: [{
            text: [
              "Polish these three narrative fields only.",
              `Instruction:\n${request.instruction}`,
              `Findings Summary:\n${preview.report.findingsSummary || "(blank)"}`,
              `Work Completed:\n${preview.report.workCompleted || "(blank)"}`,
              `Recommendations:\n${preview.report.recommendations || "(blank)"}`,
            ].join("\n\n"),
          }],
        }],
        generationConfig: { temperature: 0.2, maxOutputTokens: 2048 },
      }),
      signal: AbortSignal.timeout(30_000),
    });
  } catch {
    return { ok: false, status: 502, error: "upstream", message: "The polish writer could not be reached." };
  }
  if (!response.ok) {
    return { ok: false, status: 502, error: "upstream", message: "The polish writer could not rewrite the narrative." };
  }

  const narratives = parsePlumbingPolishModelText(geminiText(await response.json()), {
    findingsSummary: preview.report.findingsSummary,
    workCompleted: preview.report.workCompleted,
    recommendations: preview.report.recommendations,
  });
  const guarded = applyPlumbingPolishGuard(preview, narratives, request.draft);
  if (!lockedReportFieldsUnchanged(preview.locked, guarded.locked)) {
    return { ok: false, status: 500, error: "locked", message: "Polish tried to change a locked report field." };
  }
  return {
    ok: true,
    findingsSummary: guarded.report.findingsSummary,
    workCompleted: guarded.report.workCompleted,
    recommendations: guarded.report.recommendations,
    payload: guarded,
  };
}

export function lockedSnapshotFromDraft(draft: PlumbingReportDraft): PlumbingReportLockedFields {
  return lockedPlumbingReportFields(draft);
}
