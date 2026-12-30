import { invoiceKindFrom } from "./recent";
import type { Query } from "@/lib/jobs/queries";
import type { InvoiceBusiness } from "./numbering";

export type OwnedInvoicePointer = { parent_id: string; business: string; label: string; external_id: string | null; url: string | null };
type InvoiceIdentity = { notion_id: string; invoice_number: string; invoice_type: string | null };
const key = (value: string) => value.replace(/-/g, "").toLowerCase();
const validId = (value: string) => /^[A-Za-z0-9_-]+$/.test(value);
function driveUrlId(value: string): string {
  if (!value) return "";
  const parsed = new URL(value);
  if (parsed.protocol !== "https:" || !["drive.google.com", "docs.google.com"].includes(parsed.hostname)
      || parsed.username || parsed.password || parsed.port) throw Error("Unverified invoice file URL");
  const id = parsed.pathname.match(/\/(?:file|document)\/d\/([A-Za-z0-9_-]+)(?:\/|$)/)?.[1] ?? parsed.searchParams.get("id") ?? "";
  if (!validId(id)) throw Error("Unverified invoice file ID");
  return id;
}
function pointerId(pointer: OwnedInvoicePointer | undefined): string {
  if (!pointer) return "";
  const id = (pointer.external_id ?? "").trim();
  const fromUrl = driveUrlId((pointer.url ?? "").trim());
  if ((id && !validId(id)) || (id && fromUrl && id !== fromUrl)) throw Error("Conflicting invoice file pointer");
  return id || fromUrl;
}

/** Only use the file labels belonging to this invoice's document kind. General
 * invoices intentionally store their PDF in the legacy final_pdf/final_url fields. */
export function ownedInvoicePointers(
  row: InvoiceIdentity, business: InvoiceBusiness, pointers: readonly OwnedInvoicePointer[],
): { docId: string; pdfId: string } {
  const byLabel = new Map<string, OwnedInvoicePointer>();
  for (const pointer of pointers) {
    if (key(pointer.parent_id) !== key(row.notion_id) || pointer.business !== business || byLabel.has(pointer.label))
      throw Error("Invoice file identity could not be verified");
    byLabel.set(pointer.label, pointer);
  }
  const { kind } = invoiceKindFrom(row.invoice_type ?? "", row.invoice_number);
  const prefix = kind === "stage1" ? "stage_1" : kind === "stage2" ? "stage_2" : kind;
  const pdfPrefix = kind === "general" ? "final" : prefix;
  // Older General and Final records share the final PDF columns. A single
  // alternate General/Final document on that same invoice is safe only when
  // the intended label is absent and the corresponding final PDF is present.
  const requestedDoc = byLabel.get(`${prefix}_doc`);
  const alternateDoc = kind === "general" || kind === "final"
    ? byLabel.get(kind === "general" ? "final_doc" : "general_doc") : undefined;
  const docId = pointerId(requestedDoc ?? (byLabel.has(`${pdfPrefix}_pdf`) || byLabel.has(`${pdfPrefix}_url`) ? alternateDoc : undefined));
  const pdfId = pointerId(byLabel.get(`${pdfPrefix}_pdf`));
  const urlId = pointerId(byLabel.get(`${pdfPrefix}_url`));
  if (pdfId && urlId && pdfId !== urlId) throw Error("Conflicting invoice PDF pointers");
  return { docId, pdfId: pdfId || urlId };
}

export async function loadOwnedInvoicePointers(
  query: Query, business: InvoiceBusiness, rows: readonly InvoiceIdentity[],
): Promise<Map<string, { docId: string; pdfId: string }>> {
  if (!rows.length) return new Map();
  const ids = rows.map(row => key(row.notion_id));
  if (new Set(ids).size !== ids.length) throw Error("Ambiguous invoice identity");
  const stored = await query<OwnedInvoicePointer>(
    `SELECT parent_id, business, label, external_id, url
      FROM platform.documents WHERE parent_kind='invoice'
       AND lower(replace(parent_id,'-',''))=ANY($1::text[])`,
    [ids],
  );
  const groups = new Map<string, OwnedInvoicePointer[]>();
  for (const pointer of stored) {
    const id = key(pointer.parent_id);
    if (!ids.includes(id)) throw Error("Unexpected invoice file parent");
    const group = groups.get(id) ?? [];
    group.push(pointer);
    groups.set(id, group);
  }
  return new Map(rows.map(row => [row.notion_id, ownedInvoicePointers(row, business, groups.get(key(row.notion_id)) ?? [])]));
}
