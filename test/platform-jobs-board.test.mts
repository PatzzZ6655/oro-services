import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import {
  chipCount,
  compareJobs,
  filterJobs,
  gstInc,
  jobMatchesChip,
  sampleJobs,
  scanLabels,
  scanOrder,
  weekRange,
} from "@/lib/platform-jobs/sample";

const monday = "2026-11-30";
const sunday = "2026-11-29";

function ids(today: string, chips: Parameters<typeof filterJobs>[1]): string[] {
  return filterJobs(sampleJobs(today), chips, today).map((job) => job.id);
}

test("sample jobs cover every scan colour and stay off the live database", () => {
  for (const today of [monday, sunday]) {
    const jobs = sampleJobs(today);
    assert.equal(jobs.length, 16);
    for (const scan of scanOrder) {
      assert.equal(jobs.some((job) => job.scan === scan), true, scan);
      assert.ok(scanLabels[scan]);
    }
    assert.deepEqual(
      jobs.map((job) => job.scan),
      [...jobs].sort(compareJobs).map((job) => job.scan),
    );
    assert.equal(jobs[0]?.scan, "overdue");
    assert.equal(jobs.at(-1)?.scan, "paid");
  }
});

test("today, this week, and the company chips combine", () => {
  for (const today of [monday, sunday]) {
    const jobs = sampleJobs(today);
    const todayIds = ids(today, ["today"]);
    assert.deepEqual(todayIds.sort(), ["brunswick-bath", "footscray-hwu", "richmond-tap"]);
    for (const id of todayIds) assert.equal(jobMatchesChip(jobs.find((job) => job.id === id)!, "week", today), true);

    const week = weekRange(today);
    assert.equal(ids(today, ["week"]).includes("sunshine-drain"), true);
    assert.equal(ids(today, ["week"]).includes("werribee-leak"), false);
    assert.equal(ids(today, ["week"]).includes("glen-basin"), false);
    const sunshine = jobs.find((job) => job.id === "sunshine-drain");
    assert.ok(sunshine);
    assert.equal(sunshine.scheduledOn >= week.start && sunshine.scheduledOn <= week.end, true);
    assert.notEqual(sunshine.scheduledOn, today);

    assert.deepEqual(ids(today, ["today", "overdue"]), []);
    assert.deepEqual(ids(today, ["overdue", "emoro"]), ["coburg-fence"]);
    assert.deepEqual(ids(today, ["emoro", "emporo"]).length, 16);
    assert.equal(ids(today, ["contacting", "emporo"]).includes("preston-waste"), true);
    assert.equal(ids(today, ["contacting", "emporo"]).includes("richmond-tap"), false);
  }
});

test("contact pending, key pickup, to invoice, and overdue are separate chips", () => {
  const jobs = sampleJobs(monday);
  assert.deepEqual(ids(monday, ["contact_pending"]).sort(), ["preston-waste", "reservoir-deck"]);
  assert.deepEqual(ids(monday, ["key_pickup"]).sort(), ["box-hill-gas", "frankston-sewer"]);
  assert.deepEqual(ids(monday, ["to_invoice"]).sort(), ["glen-basin", "sunshine-drain"]);
  assert.deepEqual(ids(monday, ["overdue"]).sort(), ["coburg-fence", "williamstown-roof"]);
  assert.equal(jobs.find((job) => job.id === "coburg-fence")?.invoice?.status, "Overdue");
  assert.equal(jobs.find((job) => job.id === "stkilda-toilet")?.scan, "invoiced");
  assert.equal(jobs.find((job) => job.id === "box-hill-gas")?.contactState, "vacant_key_pickup");
  assert.equal(jobs.find((job) => job.id === "preston-waste")?.contactState, "contact_pending");
  assert.equal(gstInc(800), 880);
  assert.equal(chipCount(jobs, "overdue", monday), 2);
  assert.equal(chipCount(jobs, "key_pickup", monday), 2);
});

test("the jobs board reads Notion behind staff login and is not linked from the portal home", () => {
  const page = readFileSync(new URL("../src/app/internal/(portal)/platform/jobs/page.tsx", import.meta.url), "utf8");
  const board = readFileSync(new URL("../src/components/internal/platform-jobs-board.tsx", import.meta.url), "utf8");
  const live = readFileSync(new URL("../src/lib/platform-jobs/live.ts", import.meta.url), "utf8");
  const read = readFileSync(new URL("../src/lib/platform-jobs/read.ts", import.meta.url), "utf8");
  const home = readFileSync(new URL("../src/app/internal/(portal)/page.tsx", import.meta.url), "utf8");
  const frame = readFileSync(new URL("../src/components/internal/portal-frame.tsx", import.meta.url), "utf8");

  assert.match(page, /await requireUser\(\)/);
  assert.match(page, /loadCachedBoard\(today\)/);
  assert.equal(page.includes("sampleJobs"), false);
  assert.match(board, /Notion is only imported/);
  assert.equal(board.includes("Sample data."), false);
  assert.match(board, /sm:hidden/);
  assert.match(board, /hidden min-w-max[\s\S]*sm:table/);
  assert.match(board, /Contact pending/);
  assert.match(board, /Key pickup/);
  assert.match(board, /Invoice overdue/);
  assert.match(live, /process\.env\.NOTION_TOKEN/);
  assert.match(live, /revalidate: boardCacheSeconds/);
  assert.match(read, /queryDataSource/);
  assert.equal(home.includes("/internal/platform/jobs"), false);
  assert.equal(frame.includes("/internal/platform/jobs"), false);
  assert.equal(home.includes("tape.orosvc.com"), false);

  for (const source of [page, board, live, read]) {
    assert.equal(source.includes("PLATFORM_DATABASE_URL"), false);
    assert.equal(source.includes("notion.so"), false);
    assert.equal(source.toLowerCase().includes("make.com"), false);
    assert.equal(source.includes("from \"pg\""), false);
    assert.equal(source.includes("platform/store"), false);
    assert.equal(source.includes("platform/copy"), false);
    assert.equal(source.includes("use server"), false);
    assert.equal(source.includes("tape.orosvc.com"), false);
  }
  assert.equal(page.includes("fetch("), false);
  assert.equal(read.includes("fetch("), false);
});
