import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { newDb } from "./pg-mem-db";
import { sqlStatements, type Query } from "@/lib/jobs/queries";
import { claimFlourishQuoteNumber, flourishNotionCreate, formatFlourishNumber, listFlourishQuotes, saveFlourishQuote } from "@/lib/platform/drive/flourish-store";
import { flourishFolderId, flourishTemplateId } from "@/lib/platform/drive/flourish-quote";

function memory(): Query {
  const db = newDb({ noAstCoverageCheck: true });
  db.public.none("CREATE SCHEMA IF NOT EXISTS platform");
  let nextId = 1;
  db.public.registerFunction({
    name: "gen_random_uuid",
    returns: "uuid" as never,
    implementation: () => `22222222-2222-4222-8222-${String(nextId++).padStart(12, "0")}`,
    impure: true,
  });
  db.public.registerFunction({
    name: "replace",
    args: ["text", "text", "text"] as never,
    returns: "text" as never,
    implementation: (value: string, from: string, to: string) => value.split(from).join(to),
  });
  const migration = readFileSync(new URL("../db/migrations/051_flourish_quotes.sql", import.meta.url), "utf8");
  for (const statement of sqlStatements(migration)) {
    if (!statement.trim() || statement.includes("notion_backup_outbox")) continue;
    db.public.none(statement);
  }
  return (async (sql: string, params: unknown[] = []) => {
    const result = db.public.many(sql.replace(/\$(\d+)/g, (_match, index) => {
      const value = params[Number(index) - 1];
      if (value === null || value === undefined) return "NULL";
      if (typeof value === "number" || typeof value === "boolean") return String(value);
      return `'${String(value).replace(/'/g, "''")}'`;
    }));
    return result as never;
  }) as Query;
}

test("Flourish numbering starts at 01134 and test quotes stay off that sequence", async () => {
  const query = memory();
  const first = await claimFlourishQuoteNumber(query, false);
  const second = await claimFlourishQuoteNumber(query, false);
  const testNumber = await claimFlourishQuoteNumber(query, true);
  assert.equal(first, "01134");
  assert.equal(second, "01135");
  assert.equal(testNumber, "TEST_FQ_S001");
  assert.equal(formatFlourishNumber(1134), "01134");
  const saved = await saveFlourishQuote(query, {
    quoteNumber: first ?? "",
    jobId: "job-1",
    business: "emoro",
    testJob: false,
    issueDate: "2026-12-20",
    amountEx: "100",
    docId: "doc-flourish",
  });
  assert.equal(Boolean(saved), true);
  const listed = await listFlourishQuotes(query, "job-1");
  assert.equal(listed[0]?.quoteNumber, "01134");
  assert.equal(listed[0]?.docId, "doc-flourish");
});

test("Flourish quotes use their own table, template, and Notion database", () => {
  const migration = readFileSync(new URL("../db/migrations/051_flourish_quotes.sql", import.meta.url), "utf8");
  const route = readFileSync(new URL("../src/app/jobs/api/quote/route.ts", import.meta.url), "utf8");
  const desk = readFileSync(new URL("../src/components/jobs/desk-list.tsx", import.meta.url), "utf8");
  const flourishStart = route.indexOf('input.mode === "quoteFlourish"');
  const flourish = route.slice(flourishStart, route.indexOf("return jobsJson({ ok: false, error: \"bad_request\"", flourishStart));
  assert.match(migration, /platform\.flourish_quotes/);
  assert.match(migration, /1134/);
  assert.equal(migration.includes("INSERT INTO platform.quotes"), false);
  assert.equal(migration.includes("CREATE TABLE IF NOT EXISTS platform.quotes"), false);
  assert.equal(flourish.includes("claimRealQuoteNumber"), false);
  assert.equal(flourish.includes("createQuotePage"), false);
  assert.equal(flourish.includes("platform.quotes"), false);
  assert.equal(flourish.includes("EMB_Q_"), false);
  assert.match(flourish, /claimFlourishQuoteNumber/);
  assert.match(flourish, /saveFlourishQuote/);
  assert.match(route, /fillFlourishPdf/);
  assert.match(desk, /kind: "flourish"/);
  assert.match(flourish, /kind: "flourish"/);
  assert.equal(flourishTemplateId, "1qpsFbrTFPAO3rk26dwwByG3gU6u67bSvhX6n9tj-vOw");
  assert.equal(flourishFolderId, "1Ed-c9LeZ-opZmWMovETC6rupt66QGSjx");
  const created = flourishNotionCreate({ localId: "local-1", quoteNumber: "01134", docId: "doc-1", issueDate: "2026-12-20" });
  assert.equal(created.dataSourceId, "42691037-f9ca-8175-8845-000b0bfb7522");
  assert.match(desk, /quoteGroup\}>Flourish/);
  assert.match(desk, /flourishNote/);
  assert.equal(desk.includes("say(result.message); setConfirm(\"\"); }).catch(() => onError(\"The Flourish quote was not copied.\")"), false);
});
