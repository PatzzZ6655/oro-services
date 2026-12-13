/** Off unless the env is exactly 1. Real-job quote PDFs only. */
export function nativeQuotePdfEnabled(env: object = process.env): boolean {
  return (env as { PLATFORM_NATIVE_QUOTE_PDF?: string }).PLATFORM_NATIVE_QUOTE_PDF === "1";
}

/** A TEST job may replace its own PDF with the flag off. A real quote file stays untouched. */
export function planQuotePdfReplace(input: { testJob: boolean; flagOn: boolean; quoteId: string; docTitle: string }): { replace: boolean; message: string } {
  const label = `${input.quoteId}\n${input.docTitle}`;
  if (/EMB_Q_0064|TEST_Q_S002/.test(label)) return { replace: false, message: "That quote file was left unchanged." };
  if (input.testJob) {
    if (/\b(?:EMB|EMP)_Q_/.test(label)) return { replace: false, message: "A real quote file was left unchanged." };
    return { replace: true, message: "" };
  }
  if (!input.flagOn) return { replace: false, message: "The quote PDF is not switched on for this job. Nothing was saved." };
  return { replace: true, message: "" };
}

export type QuotePdfFiling = { status?: string; issueDate?: string };

/** PDF ID, the quote URL, and the filing status. These fields exist on both quote databases. */
export function quotePdfLinkProperties(_properties: Record<string, unknown> | null | undefined, fileId: string, url: string, filing?: QuotePdfFiling | null): Record<string, unknown> {
  const patch: Record<string, unknown> = {
    "PDF ID": { rich_text: [{ type: "text", text: { content: fileId.slice(0, 1900) } }] },
    "URL (Quote)": { url },
  };
  const status = filing?.status?.trim() ?? "";
  if (status) patch.Status = { select: { name: status } };
  const issueDate = filing?.issueDate?.trim() ?? "";
  if (/^\d{4}-\d{2}-\d{2}$/.test(issueDate)) patch["Issue Date"] = { date: { start: issueDate } };
  return patch;
}
