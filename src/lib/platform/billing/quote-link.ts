export type QuotePdfResult = { pdfId?: string; pdfUrl?: string };

/** The link for the file just uploaded. The file id wins over any older URL. */
export function quoteFileLink(fileId: string, fallback = ""): string {
  const id = fileId.trim();
  if (/^[A-Za-z0-9_-]{10,}$/.test(id)) return `https://drive.google.com/file/d/${id}/view`;
  return fallback.trim();
}

export function quotePdfHref(result: QuotePdfResult): string {
  return quoteFileLink(result.pdfId ?? "", result.pdfUrl ?? "");
}

/** A finger that slid is a scroll, not a tap. */
export function quoteUpdateTap(startY: number, endY: number): boolean {
  return Math.abs(endY - startY) <= 12;
}

/** One in-flight Update. A second tap while it is running does not send again. An empty doc does not send. */
export function quoteUpdateShouldSend(docId: string, lock: { held: boolean }): boolean {
  if (!docId.trim() || lock.held) return false;
  lock.held = true;
  return true;
}

/** Switches the PDF link on the row that was updated, and on any other row for the same quote number. */
export function applyQuotePdfUpdate<T extends { pageId: string; quoteId: string; pdfUrl?: string }>(
  quotes: readonly T[],
  target: { pageId: string; quoteId: string },
  result: QuotePdfResult,
): T[] {
  const href = quotePdfHref(result);
  if (!href) return [...quotes];
  const quoteId = target.quoteId.trim();
  return quotes.map((item) => (
    item.pageId === target.pageId || (quoteId !== "" && item.quoteId === quoteId)
      ? { ...item, pdfUrl: href }
      : item
  ));
}
