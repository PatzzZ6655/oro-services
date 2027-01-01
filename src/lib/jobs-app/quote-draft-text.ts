import type { Business } from "@/lib/jobs-app/types";
import { withoutScreenshotNote } from "@/lib/jobs-app/tenant-text";
import type { QuoteSections } from "@/lib/jobs-app/draft-copy";
import { bricksInclusiveAmount } from "@/lib/platform/billing/bricks";
import { amountsReady, notesWithPrice } from "@/lib/platform/billing/quote-flow";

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

/** Pure manual quote request: only explicitly entered customer-facing content and prices.
 * No model, raw job notes, automatic recipient, or send action. */
export function manualFormalQuoteFields(input: {
  description: string;
  pricing: "one" | "two";
  totalEx: string;
}): { pricing: "one" | "two"; amount: string; optionB: string; sections: QuoteSections } | null {
  const description = input.description.trim();
  // Two-option documents have distinct range placeholders; never silently use
  // the single-price formatter for them. Keep this path closed until those
  // source templates and PDFs are verified.
  if (input.pricing !== "one" || !description || !amountsReady("one", { one: input.totalEx, a: "", b: "" })) return null;
  const amount = input.totalEx;
  if (!bricksInclusiveAmount(amount)) return null;
  const priceLine = `Total: ${bricksInclusiveAmount(amount)} including GST.`;
  return { pricing: "one", amount, optionB: "", sections: {
    serviceOverview: description, workItems: [{ title: "", desc: "" }, { title: "", desc: "" }, { title: "", desc: "" }],
    materials: "", notes: notesWithPrice(["", "", ""], priceLine),
  } };
}


/** Navigation only. Both desktop entrances open the same quote editor.
 * No amount, report data, approval, or creation action is put into the URL. */
export function quoteWorkspaceHref(input:{business:Business;jobId:string;title:string;address:string;customer?:string;description?:string}):string {
  return `/jobs/job/${encodeURIComponent(input.jobId)}/quote?business=${input.business}&title=${encodeURIComponent(input.title)}&address=${encodeURIComponent(input.address)}&customer=${encodeURIComponent(input.customer??"")}&description=${encodeURIComponent(withoutScreenshotNote(input.description??""))}`;
}
