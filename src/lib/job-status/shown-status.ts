/**
 * The phone header reads the Notion page. A hand save is remembered beside it.
 * While the page still shows the status from before that save, show the saved one.
 * A later Notion status, including a move backward, wins.
 */
export function statusShown(notionStatus: string, saved: { from: string; to: string } | null): string {
  const current = notionStatus.trim();
  const to = saved?.to.trim() ?? "";
  if (!to) return current;
  if (!current || current === (saved?.from ?? "").trim()) return to;
  return current;
}
