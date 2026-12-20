import type { Query } from "@/lib/jobs/queries";
import { neonOwnsJobId } from "@/lib/platform/cutover/owned-check";
import { enqueueNotionBackup } from "@/lib/platform/cutover/outbox";
import { openBillingQuery } from "@/lib/platform/billing/quote-store";

function textProp(value: string): { rich_text: { type: "text"; text: { content: string } }[] } {
  return { rich_text: value ? [{ type: "text", text: { content: value } }] : [] };
}

function selectProp(value: string): { select: { name: string } | null } {
  return { select: value ? { name: value } : null };
}

async function documents(query: Query, parentKind: string, parentId: string): Promise<Map<string, { externalId: string; url: string }>> {
  const rows = await query<{ label: string; external_id: string | null; url: string | null }>(
    `SELECT label, external_id, url FROM platform.documents WHERE parent_kind = $1 AND parent_id = $2`,
    [parentKind, parentId],
  ).catch(() => []);
  return new Map(rows.map((row) => [row.label, { externalId: row.external_id ?? "", url: row.url ?? "" }]));
}

export async function ownedAftercarePage(jobId: string, pageId: string): Promise<Record<string, unknown> | null> {
  if (!(await neonOwnsJobId(jobId))) return null;
  const opened = await openBillingQuery().catch(() => null);
  if (!opened) return null;
  const warranty = await opened.query<{
    warranty_number: string | null;
    status: string | null;
    aftercare_stage: string | null;
    start_date: string | null;
    title: string | null;
    address: string | null;
  }>(
    `SELECT w.warranty_number, w.status, w.aftercare_stage, w.start_date, j.title, j.address
     FROM platform.warranties w
     LEFT JOIN platform.jobs j ON j.notion_id = w.job_id
     WHERE w.notion_id = $1 OR replace(w.notion_id, '-', '') = replace($1, '-', '')
     LIMIT 1`,
    [pageId],
  ).catch(() => []);
  if (warranty[0]) {
    const docs = await documents(opened.query, "warranty", pageId);
    const ticketDoc = docs.get("aftercare_ticket_doc")?.externalId ?? "";
    const ticketPdf = docs.get("aftercare_ticket_pdf")?.externalId ?? "";
    const ticketUrl = docs.get("aftercare_ticket_url")?.url ?? "";
    return {
      "Warranty ID": { title: [{ plain_text: warranty[0].warranty_number ?? "" }] },
      "Warrenty Status": selectProp(warranty[0].status ?? ""),
      "Aftercare Status": selectProp(warranty[0].aftercare_stage ?? ""),
      "Start Date": { date: warranty[0].start_date ? { start: warranty[0].start_date } : null },
      "Property (rollup)": textProp(warranty[0].address ?? ""),
      Job: { title: [{ plain_text: warranty[0].title ?? "" }] },
      "Doc ID (aftercare ticket)": textProp(ticketDoc),
      "PDF ID (aftercare ticket)": textProp(ticketPdf),
      "URL (aftercare ticket)": { url: ticketUrl },
      "PDF File Moved (aftercare ticket)e)": { checkbox: false },
    };
  }
  const quote = await opened.query<{ status: string | null; quote_number: string | null; address: string | null }>(
    `SELECT q.status, q.quote_number, j.address
     FROM platform.quotes q
     LEFT JOIN platform.jobs j ON j.notion_id = q.job_id
     WHERE q.notion_id = $1 OR replace(q.notion_id, '-', '') = replace($1, '-', '')
     LIMIT 1`,
    [pageId],
  ).catch(() => []);
  if (!quote[0]) return null;
  const docs = await documents(opened.query, "quote", pageId);
  return {
    Status: selectProp(quote[0].status ?? ""),
    "Doc ID (Aftercare)": textProp(docs.get("aftercare_doc")?.externalId ?? ""),
    "PDF (Aftercare)": textProp(docs.get("aftercare_pdf")?.externalId ?? ""),
    "URL (Aftercare)": { url: docs.get("aftercare_pdf")?.url || docs.get("aftercare_url")?.url || "" },
    "PDF Moved (Aftercare)": { checkbox: false },
    "Property (rollup)": textProp(quote[0].address ?? ""),
  };
}

function plainText(value: unknown): string {
  if (!value || typeof value !== "object") return "";
  const row = value as { rich_text?: { text?: { content?: string }; plain_text?: string }[]; select?: { name?: string }; url?: string; checkbox?: boolean };
  if (typeof row.url === "string") return row.url;
  if (typeof row.select?.name === "string") return row.select.name;
  const parts = row.rich_text ?? [];
  return parts.map((part) => part.text?.content ?? part.plain_text ?? "").join("").trim();
}

export async function writeOwnedAftercare(jobId: string, pageId: string, properties: Record<string, unknown>): Promise<boolean> {
  if (!(await neonOwnsJobId(jobId))) return false;
  const opened = await openBillingQuery().catch(() => null);
  if (!opened) return false;
  const warranty = await opened.query<{ notion_id: string; business: string }>(
    `SELECT notion_id, business FROM platform.warranties WHERE notion_id = $1 OR replace(notion_id, '-', '') = replace($1, '-', '') LIMIT 1`,
    [pageId],
  ).catch(() => []);
  if (warranty[0]) {
    const status = plainText(properties["Warrenty Status"]);
    const stage = plainText(properties["Aftercare Status"]);
    if (status || stage) {
      await opened.query(
        `UPDATE platform.warranties SET status = COALESCE(NULLIF($2, ''), status), aftercare_stage = COALESCE(NULLIF($3, ''), aftercare_stage) WHERE notion_id = $1`,
        [warranty[0].notion_id, status, stage],
      );
    }
    await saveDoc(opened.query, warranty[0].business, "warranty", warranty[0].notion_id, "aftercare_ticket_doc", plainText(properties["Doc ID (aftercare ticket)"]), "");
    await saveDoc(opened.query, warranty[0].business, "warranty", warranty[0].notion_id, "aftercare_ticket_pdf", plainText(properties["PDF ID (aftercare ticket)"]), plainText(properties["URL (aftercare ticket)"]));
    await enqueueNotionBackup({
      kind: "warranty",
      business: warranty[0].business,
      notionId: warranty[0].notion_id,
      payload: { properties },
      query: opened.query,
    });
    return true;
  }
  const quote = await opened.query<{ notion_id: string; business: string }>(
    `SELECT notion_id, business FROM platform.quotes WHERE notion_id = $1 OR replace(notion_id, '-', '') = replace($1, '-', '') LIMIT 1`,
    [pageId],
  ).catch(() => []);
  if (!quote[0]) return false;
  const status = plainText(properties.Status);
  if (status) await opened.query(`UPDATE platform.quotes SET status = $2 WHERE notion_id = $1`, [quote[0].notion_id, status]);
  await saveDoc(opened.query, quote[0].business, "quote", quote[0].notion_id, "aftercare_doc", plainText(properties["Doc ID (Aftercare)"]), "");
  await saveDoc(opened.query, quote[0].business, "quote", quote[0].notion_id, "aftercare_pdf", plainText(properties["PDF (Aftercare)"]), plainText(properties["URL (Aftercare)"]));
  await enqueueNotionBackup({
    kind: "quote",
    business: quote[0].business,
    notionId: quote[0].notion_id,
    payload: { properties },
    query: opened.query,
  });
  return true;
}

async function saveDoc(query: Query, business: string, parentKind: string, parentId: string, label: string, externalId: string, url: string): Promise<void> {
  if (!externalId && !url) return;
  await query(
    `INSERT INTO platform.documents (id, business, parent_kind, parent_id, label, external_id, url)
     VALUES ($1, $2, $3, $4, $5, $6, $7)
     ON CONFLICT (id) DO UPDATE SET external_id = EXCLUDED.external_id, url = EXCLUDED.url`,
    [`${parentId}:${label}`, business, parentKind, parentId, label, externalId || null, url || null],
  ).catch(() => undefined);
}
