import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import type { Query } from "@/lib/jobs/queries";
import {
  loadDocumentAmountCache,
  upsertDocumentAmountCache,
  useDocumentAmountCacheQueryForTests,
} from "@/lib/jobs-app/doc-amount-cache";
import { amountFillHint, shouldContinueAmountFill } from "@/lib/jobs-app/doc-amount-fill";
import { documentAmountCacheSource } from "@/lib/jobs-app/doc-amount";
import {
  applyStoredDocumentAmounts,
  clearDocumentAmountCache,
  fillBudgetMs,
  fillConcurrency,
  applyLatestDocumentAmounts,
  fillMissingDocumentAmounts,
  remainingDocumentAmountReads,
} from "@/lib/jobs-app/doc-amount-read";

type CacheRow = {
  file_id: string;
  modified_time: string;
  amount_inc: string;
  amount_ex: string;
  amount_note: string;
  source: string;
  checked_at: string;
};

function memoryStore() {
  const rows = new Map<string, CacheRow>();
  const calls: { text: string; params: unknown[] }[] = [];
  const query: Query = async <T,>(text: string, params: unknown[] = []): Promise<T[]> => {
    calls.push({ text, params });
    if (text.includes("CREATE TABLE IF NOT EXISTS platform.document_amount_cache")) return [];
    if (text.includes("FROM platform.document_amount_cache") && text.includes("ANY($1)")) {
      const ids = Array.isArray(params[0]) ? params[0].map(String) : [];
      return ids.flatMap((id) => {
        const row = rows.get(id);
        return row ? [row] : [];
      }) as T[];
    }
    if (text.includes("INSERT INTO platform.document_amount_cache")) {
      const fileId = String(params[0] ?? "");
      rows.set(fileId, {
        file_id: fileId,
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
  return { query, rows, calls };
}

function tokenEnv() {
  process.env.GOOGLE_CLIENT_ID = "client";
  process.env.GOOGLE_CLIENT_SECRET = "secret";
  process.env.GOOGLE_DRIVE_REFRESH_TOKEN = "refresh";
}

function driveFetch(handlers: {
  modified?: string;
  doc?: { status: number; text: string };
  pdf?: { status: number; text: string };
  delayMs?: number;
  onCall?: (url: string) => void;
}): typeof fetch {
  return (async (input) => {
    const url = String(input);
    handlers.onCall?.(url);
    if (url.includes("oauth2.googleapis.com/token")) return Response.json({ access_token: "drive-token" });
    if (handlers.delayMs) await new Promise((resolve) => setTimeout(resolve, handlers.delayMs));
    if (url.includes("fields=modifiedTime")) return Response.json({ modifiedTime: handlers.modified ?? "2026-12-01T00:00:00.000Z" });
    if (url.includes("/export?")) {
      const doc = handlers.doc ?? { status: 200, text: "" };
      return new Response(doc.text, { status: doc.status });
    }
    if (url.includes("alt=media")) {
      const pdf = handlers.pdf ?? { status: 404, text: "" };
      return new Response(pdf.text, { status: pdf.status });
    }
    return new Response("missing", { status: 404 });
  }) as typeof fetch;
}

test.beforeEach(() => {
  clearDocumentAmountCache();
  useDocumentAmountCacheQueryForTests(null);
  tokenEnv();
});

test.afterEach(() => {
  clearDocumentAmountCache();
  useDocumentAmountCacheQueryForTests(undefined);
});

test("document amount cache migration stays on the copy branch", () => {
  const sql = readFileSync(new URL("../db/migrations/047_document_amount_cache.sql", import.meta.url), "utf8");
  assert.match(sql, /CREATE TABLE IF NOT EXISTS platform\.document_amount_cache/);
  assert.match(sql, /file_id TEXT PRIMARY KEY/);
  assert.match(sql, /checked_at TIMESTAMPTZ NOT NULL DEFAULT now\(\)/);
  assert.match(sql, /br-soft-paper-a7pdzxfd/);
  assert.equal(sql.includes("br-dry-field-a79cq56f"), false);
  const helper = readFileSync(new URL("../src/lib/jobs-app/doc-amount-cache.ts", import.meta.url), "utf8");
  assert.match(helper, /openBillingQuery/);
  assert.match(helper, /assertShadowBranch/);
  assert.match(helper, /CREATE TABLE IF NOT EXISTS/);
  assert.equal(helper.includes("br-dry-field-a79cq56f"), false);
});

test("DB cache batch-loads and upserts amounts in one ANY query", async () => {
  const store = memoryStore();
  useDocumentAmountCacheQueryForTests(store.query);
  await upsertDocumentAmountCache({
    fileId: "doc-a",
    modifiedTime: "t1",
    amountInc: "110.00",
    amountEx: "100.00",
    amountNote: "",
    source: documentAmountCacheSource("doc"),
  });
  await upsertDocumentAmountCache({
    fileId: "pdf-b",
    modifiedTime: "t2",
    amountInc: "220.00",
    amountEx: "",
    amountNote: "",
    source: documentAmountCacheSource("pdf"),
  });
  store.calls.length = 0;
  const loaded = await loadDocumentAmountCache(["doc-a", "pdf-b", "missing"]);
  assert.equal(store.calls.filter((call) => call.text.includes("SELECT")).length, 1);
  assert.match(store.calls.find((call) => call.text.includes("SELECT"))?.text ?? "", /file_id = ANY\(\$1\)/);
  assert.deepEqual(store.calls.find((call) => call.text.includes("SELECT"))?.params[0], ["doc-a", "pdf-b", "missing"]);
  assert.equal(loaded.get("doc-a")?.amountInc, "110.00");
  assert.equal(loaded.get("pdf-b")?.source, documentAmountCacheSource("pdf"));
  assert.equal(loaded.has("missing"), false);

  const rows = [
    { amountInc: "", docId: "doc-a", pdfUrl: "", amountNote: "" },
    { amountInc: "", docId: "", pdfUrl: "https://drive.google.com/file/d/pdf-b/view", amountNote: "" },
  ];
  await applyStoredDocumentAmounts(rows);
  assert.equal(rows[0]?.amountInc, "110.00");
  assert.equal(rows[1]?.amountInc, "220.00");
});

test("recorded quote amounts and frozen data do not fetch mutable documents; missing values are labelled hints", async () => {
  const store = memoryStore();
  useDocumentAmountCacheQueryForTests(store.query);
  const calls: string[] = [];
  const known = { amountInc: "330.00", docId: "synthetic-known", pdfUrl: "", amountNote: "" };
  const missing = { amountInc: "", docId: "synthetic-missing", pdfUrl: "", amountNote: "" };
  await applyLatestDocumentAmounts([known, missing], true, driveFetch({
    doc: { status: 200, text: "Estimated Total (incl. GST): $480.00" },
    onCall: url => calls.push(url),
  }));
  assert.equal(known.amountInc, "330.00");
  assert.equal(known.amountNote, "");
  assert.equal(missing.amountInc, "");
  assert.match(missing.amountNote, /Document only.*480.00/);
  assert.equal(calls.some(url => url.includes("synthetic-known")), false);
  assert.equal(calls.some(url => url.includes("synthetic-missing")), true);
  const cached = { amountInc: "", docId: "synthetic-missing", pdfUrl: "", amountNote: "" };
  await applyLatestDocumentAmounts([cached], false, (async()=>{throw Error("must not fetch")}) as typeof fetch);
  assert.equal(cached.amountInc, "");
  assert.equal(cached.amountNote, missing.amountNote);
  const desk={kind:"quote" as const,amountInc:"",docId:"synthetic-missing",pdfUrl:"",amountNote:""};
  await applyStoredDocumentAmounts([desk]);
  assert.equal(desk.amountInc,"");
  assert.equal(desk.amountNote,missing.amountNote);
});

test("readable empty files cache none, failed reads do not", async () => {
  const store = memoryStore();
  useDocumentAmountCacheQueryForTests(store.query);
  const emptyCalls: string[] = [];
  const emptyRow = [{ amountInc: "", docId: "empty-doc", pdfUrl: "", amountNote: "" }];
  await fillMissingDocumentAmounts(emptyRow, driveFetch({
    doc: { status: 200, text: "TOTAL (incl. GST) — AMOUNT DUE: $ total_inc_gst" },
    onCall: (url) => emptyCalls.push(url),
  }));
  assert.equal(emptyRow[0]?.amountInc, "");
  assert.equal(store.rows.get("empty-doc")?.source, documentAmountCacheSource("none"));
  assert.equal(remainingDocumentAmountReads(emptyRow), 0);

  clearDocumentAmountCache();
  const again: string[] = [];
  await fillMissingDocumentAmounts([{ amountInc: "", docId: "empty-doc", pdfUrl: "", amountNote: "" }], driveFetch({
    doc: { status: 200, text: "TOTAL (incl. GST) — AMOUNT DUE: $ total_inc_gst" },
    onCall: (url) => again.push(url),
  }));
  assert.equal(again.some((url) => url.includes("/export?")), false);

  const failStore = memoryStore();
  useDocumentAmountCacheQueryForTests(failStore.query);
  clearDocumentAmountCache();
  const failed = [{ amountInc: "", docId: "fail-doc", pdfUrl: "", amountNote: "" }];
  await fillMissingDocumentAmounts(failed, driveFetch({ doc: { status: 403, text: "no" } }));
  assert.equal(failStore.rows.has("fail-doc"), false);
  assert.equal(remainingDocumentAmountReads(failed), 1);

  const retry: string[] = [];
  await fillMissingDocumentAmounts(failed, driveFetch({
    doc: { status: 403, text: "no" },
    onCall: (url) => retry.push(url),
  }));
  assert.equal(retry.some((url) => url.includes("/export?")), true);
});

test("uncached reads fetch modified time and doc text together, then PDF only if needed", async () => {
  useDocumentAmountCacheQueryForTests(null);
  const started: string[] = [];
  let release: (() => void) | undefined;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  const fetchImpl: typeof fetch = (async (input) => {
    const url = String(input);
    if (url.includes("oauth2.googleapis.com/token")) return Response.json({ access_token: "drive-token" });
    started.push(url);
    if (started.filter((item) => item.includes("googleapis.com/drive")).length >= 2) release?.();
    await Promise.race([gate, new Promise((_, reject) => setTimeout(() => reject(new Error("serial")), 400))]);
    if (url.includes("fields=modifiedTime")) return Response.json({ modifiedTime: "2026-12-02T00:00:00.000Z" });
    if (url.includes("/export?")) return new Response("TOTAL (incl. GST) — AMOUNT DUE: $ 404.58", { status: 200 });
    if (url.includes("alt=media")) return new Response("pdf", { status: 200 });
    return new Response("missing", { status: 404 });
  }) as typeof fetch;

  const rows = [{ amountInc: "", docId: "doc-parallel", pdfUrl: "https://drive.google.com/file/d/pdf-parallel/view", amountNote: "" }];
  await fillMissingDocumentAmounts(rows, fetchImpl);
  assert.equal(rows[0]?.amountInc, "404.58");
  assert.equal(started.some((url) => url.includes("fields=modifiedTime")), true);
  assert.equal(started.some((url) => url.includes("/export?")), true);
  assert.equal(started.some((url) => url.includes("alt=media")), false);
});

test("remaining counts blank linked rows and skips a fresh none cache", async () => {
  const store = memoryStore();
  useDocumentAmountCacheQueryForTests(store.query);
  store.rows.set("none-doc", {
    file_id: "none-doc",
    modified_time: "t",
    amount_inc: "",
    amount_ex: "",
    amount_note: "",
    source: documentAmountCacheSource("none"),
    checked_at: new Date().toISOString(),
  });
  const rows = [
    { amountInc: "10.00", docId: "has-amount", pdfUrl: "", amountNote: "" },
    { amountInc: "", docId: "need-read", pdfUrl: "", amountNote: "" },
    { amountInc: "", docId: "none-doc", pdfUrl: "", amountNote: "" },
    { amountInc: "", docId: "", pdfUrl: "", amountNote: "" },
    { amountInc: "", docId: "note-row", pdfUrl: "", amountNote: "$10.00–$20.00 inc GST" },
  ];
  await applyStoredDocumentAmounts(rows);
  assert.equal(remainingDocumentAmountReads(rows), 1);
});

test("batched backfill stops at zero remaining, zero progress, cancel, and the round cap", () => {
  assert.equal(shouldContinueAmountFill({ remaining: 0, previousRemaining: 4, roundsCompleted: 1 }), false);
  assert.equal(shouldContinueAmountFill({ remaining: 4, previousRemaining: 4, roundsCompleted: 1 }), false);
  assert.equal(shouldContinueAmountFill({ remaining: 5, previousRemaining: 4, roundsCompleted: 1 }), false);
  assert.equal(shouldContinueAmountFill({ remaining: 3, previousRemaining: 4, roundsCompleted: 1, cancelled: true }), false);
  assert.equal(shouldContinueAmountFill({ remaining: 3, previousRemaining: 4, roundsCompleted: 1, failed: true }), false);
  assert.equal(shouldContinueAmountFill({ remaining: 3, previousRemaining: 4, roundsCompleted: 20 }), false);
  assert.equal(shouldContinueAmountFill({ remaining: 3, previousRemaining: 4, roundsCompleted: 1 }), true);
  assert.equal(amountFillHint(3), "正在补齐旧单金额（剩余 3 张）…");
  assert.equal(amountFillHint(0), "");

  const docs = readFileSync(new URL("../src/components/jobs/doc-list.tsx", import.meta.url), "utf8");
  const route = readFileSync(new URL("../src/app/jobs/api/docs/route.ts", import.meta.url), "utf8");
  const reader = readFileSync(new URL("../src/lib/jobs-app/doc-amount-read.ts", import.meta.url), "utf8");
  assert.match(docs, /remaining \?\? 0/);
  assert.match(docs, /fill: true/);
  assert.match(docs, /amountFillHint/);
  assert.match(docs, /fillNote/);
  assert.match(docs, /shouldContinueAmountFill/);
  assert.match(docs, /fill: true/);
  assert.match(route, /remaining: remainingDocumentAmountReads\(rows\)/);
  assert.match(reader, /fillBudgetMs = 20_000/);
  assert.match(reader, /fillConcurrency = 10/);
  assert.match(reader, /Promise\.all/);
  assert.equal(fillBudgetMs, 20_000);
  assert.equal(fillConcurrency, 10);
});
