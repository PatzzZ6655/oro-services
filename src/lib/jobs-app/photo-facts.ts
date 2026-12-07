import { loadPhotoBook } from "@/lib/jobs-app/photo-drive";
import { issuePlace, type PhotoBook, type PhotoIssue } from "@/lib/jobs-app/photo-book";
import type { Business } from "@/lib/jobs-app/types";
import type { InvoiceTask } from "@/lib/jobs-app/invoice";

export type PhotoFact = InvoiceTask & { before: boolean; after: boolean; note?: string };

function noteParts(note: string): string[] {
  return note
    .split(/[,，]/)
    .map((part) => part.replace(/\s+/g, " ").trim())
    .filter(Boolean)
    .slice(0, 8);
}

export function photoFactsFromBook(book: PhotoBook): PhotoFact[] {
  return book.issues.map((issue) => photoFact(issue));
}

function photoFact(issue: PhotoIssue): PhotoFact {
  const parts = noteParts(issue.note);
  const before = issue.angles.some((angle) => angle.beforeId);
  const after = issue.angles.some((angle) => angle.afterId);
  const text = [
    parts.join(". "),
    `Before photo ${before ? "on file" : "not on file"}.`,
    `After photo ${after ? "on file" : "not on file"}.`,
  ]
    .filter(Boolean)
    .join(" ");
  return { label: issuePlace(issue), text, before, after, note: issue.note.trim() };
}

export function photoFactsText(facts: readonly PhotoFact[]): string {
  if (facts.length === 0) return "";
  return ["Site photo record:", ...facts.map((fact) => `${fact.label}: ${fact.text}`)].join("\n");
}

/** One checkbox line: place, then Before/After, then the note. Unticked notes stay out of the invoice. */
export function invoicePhotoOptionLabel(fact: Pick<PhotoFact, "label" | "before" | "after" | "note">): string {
  const place = fact.label.replace(/\s+/g, " ").trim();
  const sides = fact.before && fact.after ? "Before/After" : fact.before ? "Before" : fact.after ? "After" : "";
  const note = (fact.note ?? "").replace(/\s+/g, " ").trim();
  return [place, sides, note].filter(Boolean).join(" ");
}

export function invoicePhotoOptions(facts: readonly PhotoFact[]): string[] {
  const seen = new Set<string>();
  const labels: string[] = [];
  for (const fact of facts) {
    const label = invoicePhotoOptionLabel(fact);
    if (!label || seen.has(label)) continue;
    seen.add(label);
    labels.push(label);
  }
  return labels;
}

/** Before notes plus the After photo status, one block per floor and area. Empty when there are no notes. */
export function invoicePhotoDictation(facts: readonly PhotoFact[]): string {
  return facts
    .map((fact) => {
      const note = fact.text
        .replace(/\s*Before photo (?:on file|not on file)\.\s*/g, " ")
        .replace(/\s*After photo (?:on file|not on file)\.\s*/g, " ")
        .replace(/\s+/g, " ")
        .trim();
      if (!note) return "";
      return `${fact.label}\nBefore: ${note}\nAfter: photo ${fact.after ? "on file" : "not on file"}`;
    })
    .filter(Boolean)
    .join("\n\n");
}

/** The Make draft must stay English when the site notes are Chinese or mixed. */
export function englishInvoiceDictation(text: string): string {
  const notes = text.trim();
  if (!notes || !/[\u3400-\u9fff]/.test(notes)) return notes;
  return `Write the tax invoice in English only. The notes may be Chinese, English, or both.\n\n${notes}`;
}

/** Issue notes only, for the quote Notes box. Photo on-file lines are left out. */
export function photoNotesText(facts: readonly PhotoFact[]): string {
  return facts
    .map((fact) => {
      const raw = fact.note?.trim();
      if (raw) return `${fact.label}: ${raw}`;
      const note = fact.text
        .replace(/\s*Before photo (?:on file|not on file)\.\s*/g, " ")
        .replace(/\s*After photo (?:on file|not on file)\.\s*/g, " ")
        .replace(/\s+/g, " ")
        .trim();
      return note ? `${fact.label}: ${note}` : "";
    })
    .filter(Boolean)
    .join("\n");
}

export async function loadJobPhotoFacts(business: Business, jobId: string, title: string): Promise<PhotoFact[]> {
  try {
    const book = await loadPhotoBook(business, jobId, title);
    return photoFactsFromBook(book);
  } catch {
    return [];
  }
}
