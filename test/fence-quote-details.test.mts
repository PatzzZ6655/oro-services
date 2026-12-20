import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import type { Query } from "@/lib/jobs/queries";
import { amountFromDocumentText, documentAmountCacheSource, isFenceQuoteText } from "@/lib/jobs-app/doc-amount";
import {
  applyStoredDocumentAmounts,
  clearDocumentAmountCache,
  fillMissingDocumentAmounts,
} from "@/lib/jobs-app/doc-amount-read";
import { useDocumentAmountCacheQueryForTests } from "@/lib/jobs-app/doc-amount-cache";
import { deskMainOf, deskMainShown, joinDeskRows } from "@/lib/jobs-app/desk-list";
import { fenceQuoteStatusShown, ordinaryQuoteStatusWording } from "@/lib/jobs-app/status-display";
import { fillQuoteSideDocs, fenceDocName } from "@/lib/jobs-app/quote-side-docs";
import { quoteWordFileName } from "@/lib/platform/drive/quote-word";
import { quoteWordFolder } from "@/lib/platform/drive/quote-word";

const fenceQuoteText = [
  "QUOTATION",
  "BOUNDARY FENCE",
  "Total Fence Cost (Excl. GST):",
  "$ 1,953",
  "GST (10%):",
  "$ 195.30",
  "Total Fence Cost (Incl. GST):",
  "$ 2,148.30",
  "Property A Share (50%):",
  "$ 1,074.15",
  "Property B Share (50%):",
  "$ 1,074.15",
].join("\n");

const ordinaryQuoteText = "ESTIMATED TOTAL (incl. GST): $286";

test("a fence quote amount is the total for both households, including GST", () => {
  const amount = amountFromDocumentText(fenceQuoteText, "quote");
  assert.equal(isFenceQuoteText(fenceQuoteText), true);
  assert.equal(amount.amountInc, "2148.30");
  assert.equal(amount.amountEx, "1953.00");
  assert.equal(amount.fenceQuote, true);
  assert.notEqual(amount.amountInc, "1074.15");
});

test("a fence invoice still reads Property A share and is not treated as a quote split", () => {
  const invoice = `TAX INVOICE\nBOUNDARY FENCE\nTotal Fence Cost (Incl. GST):\n$ 2,148.30\nProperty A Share (50%):\n$ 1,074.15`;
  const amount = amountFromDocumentText(invoice, "invoice");
  assert.equal(amount.amountInc, "1074.15");
  assert.equal(amount.fenceQuote, false);
});

test("fence quote display uses ordinary quote wording and leaves stored wording unused", () => {
  assert.equal(ordinaryQuoteStatusWording("Quote Pending Approve"), "Pending approval");
  assert.equal(ordinaryQuoteStatusWording("Pending Approved (variation 1)"), "Pending approval");
  assert.equal(fenceQuoteStatusShown("Pending Approved (variation 1)", true), "Pending approval");
  assert.equal(fenceQuoteStatusShown("Pending Approved (variation 1)", false), "Pending Approved (variation 1)");
  assert.equal(fenceQuoteStatusShown("Quote Pending Approve", false), "Quote Pending Approve");
  const desk = readFileSync(new URL("../src/components/jobs/desk-list.tsx", import.meta.url), "utf8");
  const board = readFileSync(new URL("../src/components/jobs/desk-board.tsx", import.meta.url), "utf8");
  const display = readFileSync(new URL("../src/lib/jobs-app/status-display.ts", import.meta.url), "utf8");
  assert.equal(board.includes("fenceQuoteMainShown"), false);
  assert.equal(board.includes("fenceQuoteJobStatusShown"), false);
  assert.equal(display.includes("fenceQuoteMainShown"), false);
  assert.equal(display.includes("fenceQuoteJobStatusShown"), false);
  assert.match(desk, /deskRowShown/);
  assert.match(desk, /fenceQuoteStatusShown/);
  assert.equal(desk.includes('fenceQuote ? <p className="text-sm text-slate-900">Not created</p>'), false);
  assert.match(desk, /fenceQuote \? null/);
  assert.match(desk, /label="Fence"/);
  assert.equal(desk.includes('kind: "fence"'), true);
  assert.match(desk, /label="Fence"[\s\S]*Edit/);
  assert.match(board, /from=\{row\.status\}/);
  assert.equal(board.includes('"Fence"'), false);
  assert.equal(desk.includes("Pending Approved (fence)"), false);
});

test("Variation 1 stays In Progress even when the quote is a fence quote", () => {
  const rows = joinDeskRows(
    [{ jobId: "fence-job", business: "emoro", address: "10 Cumberland Av, Balwyn North", title: "10 Cumberland Av, Balwyn North _Rear fence", status: "Variation 1" }],
    [{ pageId: "q", jobId: "fence-job", number: "EMB_Q_0091", docId: "doc", pdfUrl: "", fenceQuote: true, docStatus: "Pending Approved (variation 1)" }],
    [],
  );
  assert.equal(deskMainOf("Variation 1"), "in_progress");
  assert.equal(deskMainShown({ status: "Variation 1" }), "in_progress");
  assert.equal(rows[0]?.status, "Variation 1");
  assert.equal(rows[0]?.main, "in_progress");
  assert.equal(rows[0]?.quote?.fenceQuote, true);
});

test("a cached Property A share does not keep showing after the fence total parser", async () => {
  const storeRows = new Map<string, { file_id: string; modified_time: string; amount_inc: string; amount_ex: string; amount_note: string; source: string; checked_at: string }>();
  const query: Query = async <T,>(text: string, params: unknown[] = []): Promise<T[]> => {
    if (text.includes("CREATE TABLE IF NOT EXISTS platform.document_amount_cache")) return [];
    if (text.includes("FROM platform.document_amount_cache") && text.includes("ANY($1)")) {
      const ids = Array.isArray(params[0]) ? params[0].map(String) : [];
      return ids.flatMap((id) => {
        const row = storeRows.get(id);
        return row ? [row] : [];
      }) as T[];
    }
    if (text.includes("INSERT INTO platform.document_amount_cache")) {
      storeRows.set(String(params[0] ?? ""), {
        file_id: String(params[0] ?? ""),
        modified_time: String(params[1] ?? ""),
        amount_inc: String(params[2] ?? ""),
        amount_ex: String(params[3] ?? ""),
        amount_note: String(params[4] ?? ""),
        source: String(params[5] ?? ""),
        checked_at: new Date().toISOString(),
      });
      return [];
    }
    return [];
  };
  storeRows.set("fence-doc", {
    file_id: "fence-doc",
    modified_time: "2026-12-17T11:39:23.209Z",
    amount_inc: "1074.15",
    amount_ex: "",
    amount_note: "",
    source: "doc",
    checked_at: new Date().toISOString(),
  });
  useDocumentAmountCacheQueryForTests(query);
  clearDocumentAmountCache();
  process.env.GOOGLE_CLIENT_ID = "client";
  process.env.GOOGLE_CLIENT_SECRET = "secret";
  process.env.GOOGLE_DRIVE_REFRESH_TOKEN = "refresh";
  const stale = [{ amountInc: "", docId: "fence-doc", pdfUrl: "", amountNote: "", kind: "quote" as const }];
  await applyStoredDocumentAmounts(stale);
  assert.equal(stale[0]?.amountInc, "");
  const filled: { amountInc: string; docId: string; pdfUrl: string; amountNote: string; kind: "quote"; fenceQuote?: boolean }[] = [{ amountInc: "", docId: "fence-doc", pdfUrl: "", amountNote: "", kind: "quote" }];
  await fillMissingDocumentAmounts(filled, (async (input) => {
    const url = String(input);
    if (url.includes("oauth2.googleapis.com/token")) return Response.json({ access_token: "drive-token" });
    if (url.includes("fields=modifiedTime")) return Response.json({ modifiedTime: "2026-12-17T11:39:23.209Z" });
    if (url.includes("/export?")) return new Response(fenceQuoteText, { status: 200 });
    return new Response("missing", { status: 404 });
  }) as typeof fetch);
  assert.equal(filled[0]?.amountInc, "2148.30");
  assert.equal(filled[0]?.fenceQuote, true);
  assert.equal(storeRows.get("fence-doc")?.amount_inc, "2148.30");
  assert.equal(storeRows.get("fence-doc")?.source, documentAmountCacheSource("doc"));
  clearDocumentAmountCache();
  useDocumentAmountCacheQueryForTests(undefined);
});

test("fence file names match ordinary quotes, and only a fence document moves to the Fence section", async () => {
  const quoteId = "EMB_Q_0091";
  const address = "10 Cumberland Av, Balwyn North";
  const issueDate = "2026-12-17";
  assert.equal(fenceDocName(quoteId, address, issueDate), quoteWordFileName("emoro", quoteId, address, issueDate));

  const fenceFetch = driveSideFetch({
    "fence-doc": { name: fenceDocName(quoteId, address, issueDate), text: fenceQuoteText },
  });
  const fence = await fillQuoteSideDocs({
    business: "emoro",
    quoteId,
    address,
    issueDate,
    docId: "fence-doc",
    doc1: "",
    doc2: "",
    pdf1Url: "",
    pdf2Url: "",
    aftercareDocId: "",
    aftercarePdfUrl: "",
    fenceDocId: "",
    fencePdfUrl: "",
    token: "drive-token",
    fetchImpl: fenceFetch,
  });
  assert.equal(fence.docId, "");
  assert.equal(fence.fenceDocId, "fence-doc");

  const ordinaryFetch = driveSideFetch({
    "quote-doc": { name: fenceDocName(quoteId, address, issueDate), text: ordinaryQuoteText },
  });
  const ordinary = await fillQuoteSideDocs({
    business: "emoro",
    quoteId,
    address,
    issueDate,
    docId: "quote-doc",
    doc1: "",
    doc2: "",
    pdf1Url: "",
    pdf2Url: "",
    aftercareDocId: "",
    aftercarePdfUrl: "",
    fenceDocId: "",
    fencePdfUrl: "",
    token: "drive-token",
    fetchImpl: ordinaryFetch,
  });
  assert.equal(ordinary.docId, "quote-doc");
  assert.equal(ordinary.fenceDocId, "");
});

function driveSideFetch(files: Record<string, { name: string; text: string }>): typeof fetch {
  return (async (input) => {
    const url = String(input);
    const id = decodeURIComponent(url.match(/\/files\/([^/?]+)/)?.[1] ?? "");
    if (url.includes("fields=name")) return Response.json({ name: files[id]?.name ?? "" });
    if (url.includes("/export?")) return new Response(files[id]?.text ?? "", { status: files[id] ? 200 : 404 });
    if (url.includes("/drive/v3/files?")) {
      const query = new URL(url).searchParams.get("q") ?? "";
      const match = Object.entries(files).find(([, file]) => query.includes(`name = '${file.name}'`) && query.includes(quoteWordFolder.emoro));
      return Response.json({ files: match ? [{ id: match[0], webViewLink: `https://docs.google.com/document/d/${match[0]}` }] : [] });
    }
    return new Response("missing", { status: 404 });
  }) as typeof fetch;
}
