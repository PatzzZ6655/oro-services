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

/** PDF link fields that already exist on the quote page. A TEST filing may also set status and the issue date. */
export function quotePdfLinkProperties(properties: Record<string, unknown> | null | undefined, fileId: string, url: string, filing?: QuotePdfFiling | null): Record<string, unknown> | null {
  if (!properties) return null;
  const patch: Record<string, unknown> = {};
  if (Object.prototype.hasOwnProperty.call(properties, "PDF ID")) {
    patch["PDF ID"] = { rich_text: [{ text: { content: fileId } }] };
  }
  if (Object.prototype.hasOwnProperty.call(properties, "URL (Quote)")) {
    patch["URL (Quote)"] = { url };
  }
  const status = filing?.status?.trim() ?? "";
  if (status && Object.prototype.hasOwnProperty.call(properties, "Status")) {
    patch.Status = { select: { name: status } };
  }
  const issueDate = filing?.issueDate?.trim() ?? "";
  if (/^\d{4}-\d{2}-\d{2}$/.test(issueDate) && Object.prototype.hasOwnProperty.call(properties, "Issue Date")) {
    patch["Issue Date"] = { date: { start: issueDate } };
  }
  return Object.keys(patch).length > 0 ? patch : null;
}
