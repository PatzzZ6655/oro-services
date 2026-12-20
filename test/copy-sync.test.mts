import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import type { Query } from "@/lib/jobs/queries";
import { productionBranchId, testBranchId } from "@/lib/platform/automations/types";
import { pageIsInactive, runCopySync, syncSources, type SyncSource } from "@/lib/platform/sync/copy";

const job = "42f91037-f9ca-8100-a6aa-d3485b787543";
const source: SyncSource = { kind: "job", business: "emoro", id: "jobs-source" };

function notionPage(extra: Record<string, unknown> = {}) {
  return {
    id: job,
    properties: {
      Job: { title: [{ plain_text: "1 Hopetoun St Mitcham" }] },
      Status: { select: { name: "In Progress" } },
      "Scheduled Date": { date: { start: "2026-12-09T09:00:00+11:00" } },
      "Property Address (rollup)": { rollup: { array: [{ title: [{ plain_text: "1 Hopetoun St" }] }] } },
    },
    ...extra,
  };
}

function fetchPages(pages: unknown[], more = ""): typeof fetch {
  return (async (url: string) => {
    assert.match(String(url), /\/data_sources\/.+\/query$/);
    return Response.json({ results: pages, has_more: Boolean(more), next_cursor: more });
  }) as typeof fetch;
}

test("an archived or trashed page is inactive, and the daily cron is unchanged", () => {
  assert.equal(pageIsInactive({ archived: true }), true);
  assert.equal(pageIsInactive({ in_trash: true }), true);
  assert.equal(pageIsInactive({}), false);
  assert.equal(syncSources.filter((item) => item.kind === "job").length, 2);
  assert.equal(syncSources.some((item) => item.kind === "invoice" && item.business === "emporo"), true);
  const vercel = readFileSync(new URL("../vercel.json", import.meta.url), "utf8");
  assert.equal(vercel.includes("/api/platform/sync"), false);
  assert.match(vercel, /0 7 \* \* \*/);
  const route = readFileSync(new URL("../src/app/api/platform/sync/route.ts", import.meta.url), "utf8");
  const source = readFileSync(new URL("../src/lib/platform/sync/copy.ts", import.meta.url), "utf8");
  assert.match(route, /Bearer/);
  assert.match(route, /dry_run/);
  assert.equal(/gmail|telegram|make\.com|sms/i.test(source), false);
  assert.match(source, /br-dry-field|productionBranchId/);
});

test("outside 07:00–19:00 and on the production branch nothing is written", async () => {
  let called = false;
  const query: Query = async () => {
    called = true;
    return [];
  };
  const closed = await runCopySync({
    dryRun: false,
    branch: testBranchId,
    query,
    token: "token",
    hour: 20,
    fetchImpl: fetchPages([]),
    sources: [source],
  });
  assert.equal(closed.status, 200);
  assert.equal(closed.body.ok && closed.body.skipped, true);
  assert.equal(called, false);
  const refused = await runCopySync({
    dryRun: false,
    branch: productionBranchId,
    query,
    token: "token",
    hour: 10,
    fetchImpl: fetchPages([]),
    sources: [source],
  });
  assert.equal(refused.status, 503);
  assert.equal(called, false);
});

test("a dry run counts the page and does not write, and a real run is idempotent", async () => {
  const sql: string[] = [];
  const query: Query = async (text) => {
    sql.push(text);
    if (text.includes("sync_state") && text.startsWith("SELECT")) return [];
    return [];
  };
  const dry = await runCopySync({
    dryRun: true,
    branch: testBranchId,
    query,
    token: "token",
    hour: 10,
    fetchImpl: fetchPages([notionPage()]),
    sources: [source],
  });
  assert.equal(dry.body.ok, true);
  if (!dry.body.ok) return;
  assert.equal(dry.body.counts.job, 1);
  assert.equal(dry.body.wrote, false);
  assert.equal(dry.body.done, true);
  assert.equal(sql.some((text) => text.startsWith("INSERT INTO platform.jobs")), false);

  sql.length = 0;
  const live = await runCopySync({
    dryRun: false,
    branch: testBranchId,
    query,
    token: "token",
    hour: 10,
    fetchImpl: fetchPages([notionPage({ in_trash: true })]),
    sources: [source],
  });
  assert.equal(live.body.ok, true);
  if (!live.body.ok) return;
  assert.equal(live.body.counts.inactive, 1);
  assert.equal(live.body.wrote, true);
  const insert = sql.find((text) => text.startsWith("INSERT INTO platform.jobs"));
  assert.equal(Boolean(insert), true);
  assert.match(insert ?? "", /notion_created_at/);
  const again = await runCopySync({
    dryRun: false,
    branch: testBranchId,
    query,
    token: "token",
    hour: 10,
    fetchImpl: fetchPages([notionPage()]),
    sources: [source],
  });
  assert.equal(again.body.ok && again.body.counts.job, 1);
  assert.equal(sql.filter((text) => text.startsWith("INSERT INTO platform.jobs")).length, 2);
});

test("a short budget saves a cursor and the next call can continue", async () => {
  let saved = "";
  const query: Query = async (text, params = []) => {
    if (text.includes("INSERT INTO platform.sync_state")) saved = String(params[2] ?? "");
    if (text.startsWith("SELECT")) return [];
    return [];
  };
  const first = await runCopySync({
    dryRun: false,
    branch: testBranchId,
    query,
    token: "token",
    hour: 10,
    budgetMs: 0,
    fetchImpl: fetchPages([notionPage()], "cursor-2"),
    sources: [source, { kind: "invoice", business: "emoro", id: "invoices" }],
  });
  assert.equal(first.body.ok, true);
  if (!first.body.ok) return;
  assert.equal(first.body.resumed, true);
  assert.equal(first.body.done, false);
  assert.equal(saved, "cursor-2");
});
