/** Off unless the env is exactly 1. Emoro and Emporo one-price quotes do not read this. */
export function nativeFlourishEnabled(env: Record<string, string | undefined> = process.env): boolean {
  return env.PLATFORM_NATIVE_FLOURISH_QUOTE === "1";
}

/** Off unless the env is exactly 1. Real Emoro jobs stay on the test gate until this is on. */
export function realFlourishEnabled(env: Record<string, string | undefined> = process.env): boolean {
  return env.PLATFORM_REAL_FLOURISH_QUOTE === "1";
}

/** The native flag is on, and the job is TEST or a real Emoro job with the real switch. */
export function flourishOpen(input: { env?: Record<string, string | undefined>; testJob: boolean; business: "emoro" | "emporo" }): boolean {
  const env = input.env ?? process.env;
  if (!nativeFlourishEnabled(env)) return false;
  if (input.testJob) return true;
  return input.business === "emoro" && realFlourishEnabled(env);
}

/** Copied, never edited. */
export const flourishTemplateId = "1qpsFbrTFPAO3rk26dwwByG3gU6u67bSvhX6n9tj-vOw";

/** The Flourish draft folder. It is not created or renamed. */
export const flourishFolderId = "1Ed-c9LeZ-opZmWMovETC6rupt66QGSjx";

export const flourishCreatedStatus = "Quote Created";

export type FlourishItem = { heading?: string; desc?: string; title?: string; amount?: string };

/** DD/MM/YYYY. A blank or partial date stays blank. */
export function flourishDay(iso: string): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(iso.trim());
  return match ? `${match[3]}/${match[2]}/${match[1]}` : "";
}

/** GST is 10% of the ex-GST amount. A blank amount leaves the three totals blank. */
export function flourishMoney(amountEx: string): { subtotal: string; gst: string; total: string } {
  const number = Number(amountEx.replace(/[$,\s]/g, ""));
  if (!Number.isFinite(number)) return { subtotal: "", gst: "", total: "" };
  const gst = Math.round(number * 10) / 100;
  const total = Math.round(number * 110) / 100;
  return { subtotal: number.toFixed(2), gst: gst.toFixed(2), total: total.toFixed(2) };
}

/** The bracket tokens on the Flourish template. Missing lines are cleared. */
export function flourishReplacements(input: {
  attention: string;
  address: string;
  quoteId: string;
  issueDate: string;
  validUntil: string;
  items?: readonly FlourishItem[];
  amountEx?: string;
  note?: string;
}): { oldText: string; newText: string }[] {
  const money = flourishMoney(input.amountEx ?? "");
  const items = [0, 1, 2].map((index) => input.items?.[index] ?? {});
  const rows = items.flatMap((item, index) => {
    const n = index + 1;
    return [
      { oldText: `[[item_${n}_heading]]`, newText: item.heading ?? "" },
      { oldText: `[[item_${n}_desc]]`, newText: item.desc ?? "" },
      { oldText: `[[item_${n}_title]]`, newText: item.title ?? "" },
      { oldText: `[[item_${n}_amount]]`, newText: item.amount ?? "" },
    ];
  });
  return [
    { oldText: "[[attention]]", newText: input.attention },
    { oldText: "[[site_address]]", newText: input.address },
    { oldText: "[[quote_number]]", newText: input.quoteId },
    { oldText: "[[issue_date]]", newText: flourishDay(input.issueDate) },
    { oldText: "[[valid_until]]", newText: flourishDay(input.validUntil) },
    ...rows,
    { oldText: "[[subtotal]]", newText: money.subtotal },
    { oldText: "[[gst]]", newText: money.gst },
    { oldText: "[[total]]", newText: money.total },
    { oldText: "[[quote_note]]", newText: input.note ?? "" },
  ];
}

export function flourishDocProperties(docId: string): Record<string, unknown> {
  const url = `https://docs.google.com/document/d/${docId}`;
  return {
    "Google Doc ID": { rich_text: [{ type: "text", text: { content: docId } }] },
    "URL (Quote)": { url },
    Status: { select: { name: flourishCreatedStatus } },
  };
}

export async function writeFlourishTokens(input: { token: string; docId: string; replacements: readonly { oldText: string; newText: string }[]; fetchImpl: typeof fetch }): Promise<void> {
  if (input.docId === flourishTemplateId) throw new Error("The Flourish template was not copied.");
  const requests = input.replacements.map((pair) => ({
    replaceAllText: { containsText: { text: pair.oldText, matchCase: true }, replaceText: pair.newText },
  }));
  const response = await input.fetchImpl(`https://docs.googleapis.com/v1/documents/${encodeURIComponent(input.docId)}:batchUpdate`, {
    method: "POST",
    headers: { authorization: `Bearer ${input.token}`, "content-type": "application/json" },
    body: JSON.stringify({ requests }),
    signal: AbortSignal.timeout(20_000),
  });
  if (!response.ok) throw new Error("The Flourish wording could not be written.");
}

export async function copyFlourishQuote(input: { token: string; name: string; fetchImpl: typeof fetch }): Promise<{ id: string; name: string }> {
  const response = await input.fetchImpl(
    `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(flourishTemplateId)}/copy?supportsAllDrives=true&fields=id,name`,
    {
      method: "POST",
      headers: { authorization: `Bearer ${input.token}`, "content-type": "application/json" },
      body: JSON.stringify({ name: input.name, parents: [flourishFolderId] }),
      signal: AbortSignal.timeout(30_000),
    },
  );
  if (!response.ok) throw new Error("The Flourish template was not copied.");
  const saved = (await response.json()) as { id?: unknown; name?: unknown };
  if (typeof saved.id !== "string" || !saved.id || saved.id === flourishTemplateId) throw new Error("The Flourish template was not copied.");
  return { id: saved.id, name: typeof saved.name === "string" ? saved.name : input.name };
}
