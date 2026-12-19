/** Turns an AI draft into the Description box. Several items use a bullet. One item has no marker. */
export function quoteDescriptionFromDraft(sections: {
  serviceOverview?: string;
  workItems?: { title?: string; desc?: string }[];
}): string {
  const items = (sections.workItems ?? [])
    .map((item) => [item.title, item.desc].map((part) => (part ?? "").trim()).filter(Boolean).join(": "))
    .filter(Boolean);
  const overview = (sections.serviceOverview ?? "").trim();
  if (items.length > 1) {
    const lines = items.map((item) => `• ${item}`);
    return overview ? `${overview}\n${lines.join("\n")}` : lines.join("\n");
  }
  if (items.length === 1) return overview ? `${overview}\n${items[0]}` : items[0] ?? "";
  return overview;
}

/** What still blocks the first-screen quote buttons. Empty means they can be used. */
export function quoteAskGap(input: { description: string; amount: string; amountOk: boolean; createEnabled: boolean; formal: boolean }): string {
  if (!input.description.trim()) return "text";
  if (!input.amount.trim()) return "amount";
  if (!input.amountOk) return "bad";
  if (input.formal && !input.createEnabled) return "off";
  return "";
}
