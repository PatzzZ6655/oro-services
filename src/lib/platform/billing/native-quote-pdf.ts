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

/** PDF link fields that already exist on the quote page. Status is never included. */
export function quotePdfLinkProperties(properties: Record<string, unknown> | null | undefined, fileId: string, url: string): Record<string, unknown> | null {
  if (!properties) return null;
  const patch: Record<string, unknown> = {};
  if (Object.prototype.hasOwnProperty.call(properties, "PDF ID")) {
    patch["PDF ID"] = { rich_text: [{ text: { content: fileId } }] };
  }
  if (Object.prototype.hasOwnProperty.call(properties, "URL (Quote)")) {
    patch["URL (Quote)"] = { url };
  }
  return Object.keys(patch).length > 0 ? patch : null;
}
