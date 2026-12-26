import { SMS_GEMINI_MODEL, geminiSmsUrl } from "@/lib/sms-reply";
import { parseInvoiceEditorDraft } from "@/lib/platform/invoices/editor/draft";
import { buildInvoiceEditorPreview, lockedInvoiceEditorFields } from "@/lib/platform/invoices/editor/preview";
import type { InvoiceEditorDraft, InvoiceEditorLockedFields, InvoiceEditorPreview } from "@/lib/platform/invoices/editor/types";

export const INVOICE_POLISH_FIELDS = ["workCompleted", "recommendation"] as const;

export type InvoicePolishNarratives = {
  workCompleted: string;
  recommendation: string;
};

export type InvoicePolishEnv = {
  readonly GEMINI_API_KEY?: string;
  readonly GEMINI_SMS_API_KEY?: string;
  readonly [key: string]: string | undefined;
};

const polishSystem = [
  "You polish tax-invoice narrative only. Australian English. Australian spelling.",
  "Rewrite only Work Completed and Recommendation.",
  "Use the facts already present. Do not invent work, parts, visits, prices, GST, totals, ABNs, bank details, invoice numbers, or email addresses.",
  "Never write a dollar amount, rate, GST figure, ABN, BSB, account number, invoice number, or recipient email.",
  'Return JSON only: {"workCompleted":"...","recommendation":"..."}.',
].join(" ");

export function invoicePolishApiKey(env: InvoicePolishEnv = process.env): string {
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

/** Keep only the two narrative strings. Extra keys from a model or client are dropped. */
export function readPolishNarratives(payload: unknown, fallback: InvoicePolishNarratives): InvoicePolishNarratives {
  const row = asRecord(payload);
  const workCompleted = typeof row.workCompleted === "string" ? row.workCompleted.trim().slice(0, 8000) : fallback.workCompleted;
  const recommendation = typeof row.recommendation === "string" ? row.recommendation.trim().slice(0, 4000) : fallback.recommendation;
  return {
    workCompleted: workCompleted || fallback.workCompleted,
    recommendation: recommendation || fallback.recommendation,
  };
}

export function parsePolishModelText(text: string, fallback: InvoicePolishNarratives): InvoicePolishNarratives {
  const trimmed = text.trim();
  const jsonMatch = trimmed.match(/\{[\s\S]*\}/);
  if (!jsonMatch) return fallback;
  try {
    return readPolishNarratives(JSON.parse(jsonMatch[0]), fallback);
  } catch {
    return fallback;
  }
}

/**
 * Apply AI output onto a locked invoice. Only workCompleted and recommendation
 * can change. Entity, ABN, bank, number, lines, GST, totals, and recipient stay put
 * even if the model payload tries to inject them.
 */
export function applyInvoicePolishGuard(
  preview: InvoiceEditorPreview,
  aiPayload: unknown,
): InvoiceEditorPreview {
  const narratives = readPolishNarratives(aiPayload, {
    workCompleted: preview.workCompleted,
    recommendation: preview.recommendation,
  });
  const locked: InvoiceEditorLockedFields = {
    ...preview.locked,
    bank: { ...preview.locked.bank },
    lines: preview.locked.lines.map((line) => ({ ...line })),
  };
  return {
    ...preview,
    workCompleted: narratives.workCompleted,
    recommendation: narratives.recommendation,
    entity: preview.entity,
    invoiceNumber: locked.invoiceNumber,
    recipientEmail: locked.recipientEmail,
    pricing: preview.pricing,
    locked,
  };
}

export function lockedFieldsUnchanged(before: InvoiceEditorLockedFields, after: InvoiceEditorLockedFields): boolean {
  return JSON.stringify(before) === JSON.stringify(after);
}

export type InvoicePolishRequest = {
  instruction: string;
  draft: InvoiceEditorDraft;
};

export function parseInvoicePolishRequest(input: unknown): InvoicePolishRequest {
  const row = asRecord(input);
  const draft = parseInvoiceEditorDraft(row.draft ?? row);
  // Narrative may arrive at the top level; locked money fields on the body are ignored.
  if (typeof row.workCompleted === "string") draft.workCompleted = row.workCompleted.trim().slice(0, 8000);
  if (typeof row.recommendation === "string") draft.recommendation = row.recommendation.trim().slice(0, 4000);
  return {
    instruction: typeof row.instruction === "string" ? row.instruction.trim().slice(0, 2000) : "",
    draft,
  };
}

export async function polishInvoiceNarratives(
  request: InvoicePolishRequest,
  options: {
    env?: InvoicePolishEnv;
    fetchImpl?: typeof fetch;
  } = {},
): Promise<
  | { ok: true; workCompleted: string; recommendation: string; preview: InvoiceEditorPreview }
  | { ok: false; status: number; error: string; message: string }
> {
  if (!request.instruction) {
    return { ok: false, status: 400, error: "bad_request", message: "Say how the Work Completed or Recommendation should change." };
  }
  const key = invoicePolishApiKey(options.env ?? process.env);
  if (!key) {
    return {
      ok: false,
      status: 503,
      error: "unavailable",
      message: "AI polish is not set up in this preview. Add GEMINI_API_KEY or GEMINI_SMS_API_KEY.",
    };
  }

  const preview = buildInvoiceEditorPreview(request.draft);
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
              "Polish these two narrative fields only.",
              `Instruction:\n${request.instruction}`,
              `Work Completed:\n${preview.workCompleted || "(blank)"}`,
              `Recommendation:\n${preview.recommendation || "(blank)"}`,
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

  const narratives = parsePolishModelText(geminiText(await response.json()), {
    workCompleted: preview.workCompleted,
    recommendation: preview.recommendation,
  });
  const guarded = applyInvoicePolishGuard(preview, narratives);
  if (!lockedFieldsUnchanged(preview.locked, guarded.locked)) {
    return { ok: false, status: 500, error: "locked", message: "Polish tried to change a locked invoice field." };
  }
  return {
    ok: true,
    workCompleted: guarded.workCompleted,
    recommendation: guarded.recommendation,
    preview: guarded,
  };
}

export function lockedSnapshotFromDraft(draft: InvoiceEditorDraft): InvoiceEditorLockedFields {
  const preview = buildInvoiceEditorPreview(draft);
  return lockedInvoiceEditorFields(draft, preview.pricing);
}
