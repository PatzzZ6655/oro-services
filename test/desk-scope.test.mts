import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import {
  deskDocsForJobs,
  deskJobScope,
  deskJobsInScope,
  deskListMainChoices,
  deskListScope,
  deskRowsForListMain,
  deskScopeStatusFilter,
  mergeDeskRows,
  type DeskRow,
} from "@/lib/jobs-app/desk-list";
import { deskJobsQuery, listDeskNotionJobs } from "@/lib/sms-reply-jobs";
import { listNeonDeskJobs } from "@/lib/platform/cutover/neon-jobs";
import type { Query } from "@/lib/jobs/queries";

function row(patch: Partial<DeskRow> & Pick<DeskRow, "jobId" | "status" | "main">): DeskRow {
  return {
    business: "emoro",
    address: "1 Test St",
    title: "1 Test St",
    test: false,
    quote: null,
    invoices: [],
    ...patch,
  };
}

test("desk scopes keep Aftercare and Combined open, and Closed covers Cancelled, Bad Debt, and Refund", () => {
  assert.equal(deskListScope(undefined), "active");
  assert.equal(deskListScope("complete"), "complete");
  assert.equal(deskListScope("closed"), "closed");
  assert.equal(deskJobScope("Quoting"), "active");
  assert.equal(deskJobScope("Aftercare (Scheduled)"), "active");
  assert.equal(deskJobScope("Combined"), "active");
  assert.equal(deskJobScope("Complete"), "complete");
  assert.equal(deskJobScope("Cancelled"), "closed");
  assert.equal(deskJobScope("Bad Debt"), "closed");
  assert.equal(deskJobScope("Refund"), "closed");
  assert.deepEqual(deskJobsInScope([{ status: "In Progress" }, { status: "Complete" }, { status: "Cancelled" }, { status: "Combined" }], "active").map((job) => job.status), ["In Progress", "Combined"]);
  assert.deepEqual(deskScopeStatusFilter("complete", "emoro"), { include: ["Complete"] });
  assert.deepEqual(deskScopeStatusFilter("closed", "emoro").include, ["Cancelled", "Bad Debt", "Refund"]);
  assert.deepEqual(deskScopeStatusFilter("closed", "emporo").include, ["Cancelled", "Bad Debt"]);
  assert.equal(deskScopeStatusFilter("active", "emoro").exclude?.includes("Complete"), true);
  assert.equal(deskScopeStatusFilter("active", "emoro").exclude?.includes("Cancelled"), true);
  assert.equal(deskScopeStatusFilter("active", "emoro").exclude?.includes("Aftercare"), false);
  assert.equal(deskScopeStatusFilter("active", "emporo").exclude?.includes("Combined"), false);
});

test("Complete and Closed stay on the filter bar, All hides history, and docs stay with the returned jobs", () => {
  assert.deepEqual(deskListMainChoices([{ main: "quoting" }]).map((choice) => choice.id), ["all", "quoting", "combined", "complete", "aftercare", "closed"]);
  const open = row({ jobId: "open", status: "Quoting", main: "quoting" });
  const aftercare = row({ jobId: "care", status: "Aftercare (Scheduled)", main: "complete" });
  const done = row({ jobId: "done", status: "Complete", main: "complete" });
  const cancelled = row({ jobId: "gone", status: "Cancelled", main: "closed" });
  const combined = row({ jobId: "pair", status: "Combined", main: "closed" });
  assert.deepEqual(deskListMainChoices([open, aftercare, combined]).map((choice) => choice.id), ["all", "quoting", "combined", "complete", "aftercare", "closed"]);
  assert.deepEqual(deskListMainChoices([open, aftercare, combined]).map((choice) => choice.label), ["All", "Quoting", "Combined", "Complete", "Aftercare", "Closed"]);
  assert.deepEqual(deskRowsForListMain([open, aftercare, done, cancelled, combined], "all").map((item) => item.jobId), ["open", "care", "pair"]);
  assert.deepEqual(deskRowsForListMain([open, aftercare, done, cancelled, combined], "aftercare").map((item) => item.jobId), ["care"]);
  assert.deepEqual(deskRowsForListMain([open, aftercare, done, cancelled, combined], "combined").map((item) => item.jobId), ["pair"]);
  assert.deepEqual(deskRowsForListMain([open, aftercare, done, cancelled, combined], "complete").map((item) => item.jobId), ["done"]);
  assert.deepEqual(deskRowsForListMain([open, aftercare, done, cancelled, combined], "closed").map((item) => item.jobId), ["gone"]);
  assert.deepEqual(deskRowsForListMain([open], "aftercare").map((item) => item.jobId), []);
  assert.deepEqual(deskRowsForListMain([open], "combined").map((item) => item.jobId), []);
  assert.deepEqual(deskDocsForJobs([{ jobId: "open-1" }, { jobId: "done" }], [{ jobId: "open1" }]).map((doc) => doc.jobId), ["open-1"]);
  assert.equal(mergeDeskRows([open], [done, open]).length, 2);
});

test("Combined and Aftercare chips stay visible with 0 matching jobs, Combined after Quoting, Aftercare after Complete", () => {
  const empty = deskListMainChoices([]);
  assert.deepEqual(empty.map((choice) => choice.id), ["all", "combined", "complete", "aftercare", "closed"]);
  assert.deepEqual(empty.map((choice) => choice.label), ["All", "Combined", "Complete", "Aftercare", "Closed"]);

  const quotingOnly = deskListMainChoices([{ main: "quoting", status: "Quoting" }]);
  const quotingIds = quotingOnly.map((choice) => choice.id);
  assert.equal(quotingIds.includes("combined"), true);
  assert.equal(quotingIds.includes("aftercare"), true);
  assert.equal(quotingIds.indexOf("combined"), quotingIds.indexOf("quoting") + 1);
  assert.equal(quotingIds.indexOf("aftercare"), quotingIds.indexOf("complete") + 1);
  assert.equal(quotingIds.indexOf("closed"), quotingIds.indexOf("aftercare") + 1);

  const full = deskListMainChoices([
    { main: "new", status: "New Work Order" },
    { main: "contacting", status: "Contacting Tenant 1" },
    { main: "quoting", status: "Quoting" },
    { main: "in_progress", status: "In Progress" },
    { main: "finished", status: "Mark as Job Finish" },
    { main: "invoicing", status: "Invoicing (final)" },
    { main: "complete", status: "Complete" },
    { main: "closed", status: "Cancelled" },
  ]);
  assert.deepEqual(full.map((choice) => choice.id), ["all", "new", "contacting", "quoting", "combined", "in_progress", "finished", "invoicing", "complete", "aftercare", "closed"]);
  assert.deepEqual(full.map((choice) => choice.label), ["All", "New", "Contacting Tenant", "Quoting", "Combined", "In Progress", "Finished, to invoice", "Invoicing", "Complete", "Aftercare", "Closed"]);
});

test("Notion and Neon desk queries skip Complete and Cancelled unless that scope is requested", async () => {
  const active = JSON.parse(deskJobsQuery("emoro", "active").body) as { filter?: { and?: { select?: { does_not_equal?: string } }[] } };
  const emporoActive = JSON.parse(deskJobsQuery("emporo", "active").body) as { filter?: { and?: { select?: { does_not_equal?: string } }[] } };
  const complete = JSON.parse(deskJobsQuery("emoro", "complete").body) as { filter?: { or?: { select?: { equals?: string } }[] } };
  const closed = JSON.parse(deskJobsQuery("emporo", "closed").body) as { filter?: { or?: { select?: { equals?: string } }[] } };
  const all = JSON.parse(deskJobsQuery("emoro").body) as { filter?: unknown };
  assert.equal(all.filter, undefined);
  assert.equal(active.filter?.and?.some((item) => item.select?.does_not_equal === "Complete"), true);
  assert.equal(active.filter?.and?.some((item) => item.select?.does_not_equal === "Cancelled"), true);
  assert.deepEqual(complete.filter?.or?.map((item) => item.select?.equals), ["Complete"]);
  assert.equal(closed.filter?.or?.some((item) => item.select?.equals === "Cancelled"), true);
  assert.equal(closed.filter?.or?.some((item) => item.select?.equals === "Combined"), false);
  assert.equal(emporoActive.filter?.and?.some((item) => item.select?.does_not_equal === "Combined"), false);

  const previous = process.env.NOTION_TOKEN;
  process.env.NOTION_TOKEN = "token";
  const bodies: string[] = [];
  try {
    await listDeskNotionJobs("emoro", async (_url, init) => {
      bodies.push(String(init?.body ?? ""));
      return new Response(JSON.stringify({ results: [], has_more: false }), { status: 200, headers: { "content-type": "application/json" } });
    }, "active");
  } finally {
    if (previous === undefined) delete process.env.NOTION_TOKEN;
    else process.env.NOTION_TOKEN = previous;
  }
  assert.match(bodies[0] ?? "", /does_not_equal/);
  assert.match(bodies[0] ?? "", /Complete/);

  const seen: { text: string; params?: unknown[] }[] = [];
  const query: Query = async (text, params) => {
    seen.push({ text, params });
    return [];
  };
  await listNeonDeskJobs("emoro", query, "active");
  await listNeonDeskJobs("emporo", query, "active");
  await listNeonDeskJobs("emoro", query, "complete");
  await listNeonDeskJobs("emporo", query, "closed");
  await listNeonDeskJobs("emoro", query);
  const jobSql = seen.filter((item) => item.text.includes("FROM platform.jobs j"));
  const activeSql = jobSql.find((item) => item.text.includes("NOT (") && item.params?.[0] === "emoro");
  const completeSql = jobSql.find((item) => item.params?.[0] === "emoro" && Array.isArray(item.params?.[1]) && (item.params[1] as string[]).length === 1);
  const emporoActiveSql = jobSql.find((item) => item.text.includes("NOT (") && item.params?.[0] === "emporo");
  const closedSql = jobSql.find((item) => item.params?.[0] === "emporo" && item.text.includes("= ANY($2::text[])") && !item.text.includes("NOT ("));
  const allSql = jobSql.filter((item) => item.params?.[0] === "emoro" && (item.params?.length ?? 0) === 1);
  assert.equal(Boolean(activeSql), true);
  assert.equal((activeSql?.params?.[1] as string[] | undefined)?.includes("Cancelled"), true);
  assert.deepEqual(completeSql?.params?.[1], ["Complete"]);
  assert.equal((closedSql?.params?.[1] as string[] | undefined)?.includes("Cancelled"), true);
  assert.equal((closedSql?.params?.[1] as string[] | undefined)?.includes("Combined"), false);
  assert.equal((emporoActiveSql?.params?.[1] as string[] | undefined)?.includes("Combined"), false);
  assert.equal(allSql.length > 0, true);
});

test("the desk page loads Complete and Closed on demand, and the API scopes quotes to those jobs", () => {
  const desk = readFileSync(new URL("../src/components/jobs/desk-list.tsx", import.meta.url), "utf8");
  const route = readFileSync(new URL("../src/app/jobs/api/desk/route.ts", import.meta.url), "utf8");
  const load = readFileSync(new URL("../src/lib/jobs-app/desk-load.ts", import.meta.url), "utf8");
  assert.match(desk, /scope: "active"|scope \}/);
  assert.match(desk, /\{ business: businessId, scope \}/);
  assert.match(desk, /Loading Complete jobs/);
  assert.match(desk, /Loading Closed jobs/);
  assert.match(desk, /Load Complete and Closed to search history/);
  assert.match(desk, /deskListMainChoices/);
  assert.match(desk, /cacheRef/);
  assert.match(route, /deskListScope/);
  assert.match(load, /listDeskNotionJobs\(business, undefined, scope\)/);
  assert.match(load, /listNeonDeskJobs\(business, query, scope\)/);
  assert.match(load, /deskDocsForJobs/);
  assert.match(load, /deskJobsInScope/);
  assert.match(load, /Promise\.all/);
  assert.equal(load.includes("applyLatestDocumentAmounts"), true);
  const quotes = load.slice(load.indexOf("async function deskQuotes"), load.indexOf("async function deskInvoices"));
  assert.equal(quotes.indexOf("deskDocsForJobs") < quotes.indexOf("applyLatestDocumentAmounts"), true);
});

test("desktop jobs list toolbar keeps controls, status chips, and quick filters on three rows", () => {
  const desk = readFileSync(new URL("../src/components/jobs/desk-list.tsx", import.meta.url), "utf8");
  const desktop = desk.slice(desk.indexOf("hidden min-h-dvh min-[1100px]:flex"));
  const controls = desktop.indexOf('aria-label="List controls"');
  const status = desktop.indexOf('aria-label="Status filters"');
  const quick = desktop.indexOf('aria-label="Quick filters"');
  assert.equal(controls >= 0 && status > controls && quick > status, true);
  const row1 = desktop.slice(controls, status);
  const row2 = desktop.slice(status, quick);
  const row3 = desktop.slice(quick);
  assert.equal(row1.indexOf("Emoro") < row1.indexOf("Emporo"), true);
  assert.equal(row1.indexOf("Emporo") < row1.indexOf("SortPicker"), true);
  assert.equal(row1.indexOf("SortPicker") < row1.indexOf("Search address, customer, or number"), true);
  assert.match(row1, /items-center/);
  assert.equal(row1.includes("deskListMainChoices"), false);
  assert.equal(row1.includes("quickChips"), false);
  const hintLine = desktop.indexOf("{deskSortHint}");
  assert.equal(hintLine > controls && hintLine < status, true);
  assert.match(row2, /deskListMainChoices/);
  assert.equal(row2.includes("quickChips"), false);
  assert.equal(row2.includes("Search address, customer, or number"), false);
  assert.match(row3, /quickChips/);
  assert.match(row3, /TEST jobs/);
  assert.equal(row3.includes("deskListMainChoices"), false);
  assert.equal(desk.includes("mt-2 flex w-fit max-w-full flex-col"), false);
  assert.deepEqual(deskListMainChoices([
    { main: "quoting", status: "Quoting" },
    { main: "in_progress", status: "In Progress" },
    { main: "finished", status: "Mark as Job Finish" },
    { main: "invoicing", status: "Invoicing (final)" },
    { main: "contacting", status: "Contacting Tenant 1" },
  ]).map((choice) => choice.label), ["All", "Contacting Tenant", "Quoting", "Combined", "In Progress", "Finished, to invoice", "Invoicing", "Complete", "Aftercare", "Closed"]);
});
