import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { deskMainOrder, deskMainTone } from "@/lib/jobs-app/desk-list";
import { everySafetyKindLinked, safetyHints, safetyLinks } from "@/lib/internal/field-safety";
import { portalActions, portalGroups, portalHrefs } from "@/lib/internal/portal-links";
import { buildPortalOverview } from "@/lib/internal/portal-overview";

const page = readFileSync(new URL("../src/app/internal/(portal)/page.tsx", import.meta.url), "utf8");
const drive = readFileSync(new URL("../src/lib/reports/drive.ts", import.meta.url), "utf8");
const config = readFileSync(new URL("../vercel.json", import.meta.url), "utf8");
const fieldTools = readFileSync(new URL("../src/app/internal/(portal)/field-tools/page.tsx", import.meta.url), "utf8");
const fieldSafety = readFileSync(new URL("../src/components/internal/field-safety.tsx", import.meta.url), "utf8");
const home = readFileSync(new URL("../src/components/internal/portal-home.tsx", import.meta.url), "utf8");

const kept = [
  "/internal/field-tools",
  "/internal/sms-reply",
  "/internal/job-sms",
  "/jobs/photos",
  "/internal/jobs",
  "/internal/draw",
  "/internal/platform/automations",
  "/internal/platform/invoices",
  "/internal/platform/billing",
  "/internal/platform/feedback",
  "/internal/platform/low-scores",
  "/internal/platform/vouchers",
  "/internal/platform/schedule",
  "/internal/platform/contacts",
  "/internal/platform/drive-connect",
  "/jobs/list",
  "/jobs",
];

test("the staff home stops after the groups, and Field tools loads reports after the shell", () => {
  const hubStart = page.indexOf("async function Hub");
  const hubEnd = page.indexOf("function JobsOverviewPlaceholder");
  const hub = page.slice(hubStart, hubEnd);
  assert.match(hub, /await requireUser\(\)/);
  assert.match(hub, /<PortalFrame/);
  assert.equal(page.includes("Recent reports"), false);
  assert.equal(page.includes("Safety"), false);
  assert.equal(page.includes("listCachedRecentReports"), false);
  assert.equal(page.includes("safetyCards"), false);
  assert.equal(hub.includes("listDeskNotionJobs"), false);
  assert.equal(page.includes("tape.orosvc.com"), false);
  const toolsStart = fieldTools.indexOf("async function FieldToolsPage");
  const tools = fieldTools.slice(toolsStart);
  assert.match(tools, /await requireUser\(\)/);
  assert.equal(tools.includes("listCachedRecentReports"), false);
  assert.match(fieldTools, /<Suspense fallback=\{<RecentReportsPlaceholder \/>\}>/);
  assert.match(fieldSafety, /Loading recent reports…/);
  assert.match(fieldSafety, /await listCachedRecentReports\(\)/);
  assert.equal(everySafetyKindLinked(), true);
  assert.equal(safetyLinks.some((link) => link.href === "/internal/training"), true);
  for (const link of safetyLinks) {
    assert.match(link.hint, /[\u3400-\u9fff]/);
    assert.equal(/make|notion/i.test(link.hint), false);
    assert.equal(safetyHints[link.kind], link.hint);
  }
});

test("the home drops the to-do list, inspections, and the quick-action grid", () => {
  assert.equal(page.includes("StaffTodo"), false);
  assert.equal(page.includes("FieldJobTiles"), false);
  assert.equal(page.includes("Gas safety check"), false);
  assert.equal(page.includes("Site job sheet"), false);
  assert.equal(home.includes("New Job"), false);
  assert.equal(page.includes("tape.orosvc.com"), false);
  assert.equal(home.includes("tape.orosvc.com"), false);
  assert.match(fieldTools, /reportCards\.map/);
  assert.match(fieldTools, /\/internal\/reports\/\$\{card\.kind\}/);
  assert.match(fieldTools, /Inspections and job records/);
  assert.match(fieldTools, /<SafetyGroup \/>/);
  assert.match(fieldTools, /Recent reports/);
});

test("every old staff link stays, grouped, with a Chinese hint", () => {
  const hrefs = portalHrefs();
  for (const href of kept) assert.equal(hrefs.includes(href), true, href);
  assert.equal(hrefs.includes("https://tape.orosvc.com"), false);
  assert.equal(portalActions[0]?.href, "/jobs/list");
  assert.equal(portalActions[1]?.href, "/jobs");
  const hints = [...portalActions, ...portalGroups.flatMap((group) => group.links)].map((item) => item.hint);
  for (const hint of hints) {
    assert.match(hint, /[\u3400-\u9fff]/);
    assert.equal(/make|notion/i.test(hint), false);
  }
  for (const id of deskMainOrder) assert.match(deskMainTone[id], /^bg-/);
});

test("status counts and today's next visit come from the desktop list fields", () => {
  const overview = buildPortalOverview([
    { address: "Later St", title: "Later", status: "Quoting", scheduled: "2026-12-13T15:00:00+11:00" },
    { address: "First St", title: "First", status: "In Progress", scheduled: "2026-12-13T09:00:00+11:00" },
    { address: "Yesterday St", title: "Yesterday", status: "Scheduled", scheduled: "2026-12-12" },
    { address: "New St", title: "New", status: "New Work Order", scheduled: "" },
  ], "2026-12-13", true);
  assert.equal(overview.ok, true);
  assert.equal(overview.counts.quoting, 1);
  assert.equal(overview.counts.in_progress, 1);
  assert.equal(overview.counts.new, 1);
  assert.equal(overview.visits.count, 2);
  assert.equal(overview.visits.next?.address, "First St");
  assert.match(overview.visits.next?.when ?? "", /am/);
  const missed = buildPortalOverview([], "2026-12-13", false);
  assert.equal(missed.ok, false);
  assert.equal(missed.visits.count, 0);
});

test("the recent Drive list is cached for under a minute", () => {
  assert.match(drive, /recentReportsCacheSeconds = 45/);
  assert.match(drive, /unstable_cache\(listRecentReports, \["oro-recent-reports"\], \{\s*revalidate: recentReportsCacheSeconds,\s*\}\)/);
  assert.match(drive, /export async function listRecentReports/);
});

test("functions are pinned to a single Sydney region", () => {
  const parsed = JSON.parse(config) as { regions?: string[] };
  assert.deepEqual(parsed.regions, ["syd1"]);
});
