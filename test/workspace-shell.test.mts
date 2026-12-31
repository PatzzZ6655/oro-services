import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { focusedTodayRow, prioritizeTodayRows, todayFocusGroup, todayFocusKey } from "@/lib/jobs-app/today-focus";
import type { TodoJob, TodoRow } from "@/lib/jobs-app/next-step";

const today = new Date("2026-12-31T00:30:00Z");
function job(business: string, jobId: string, extra: Partial<TodoJob> = {}): TodoJob {
  return { business, jobId, address: "Fictional address", tenant: "", ...extra };
}
function row(j: TodoJob): TodoRow {
  return {...j, label:"Next step", href:`/jobs/job/${j.jobId}?business=${j.business}`, createdAt:"", stage:"Scheduled"};
}
const source = (path: string) => readFileSync(new URL(`../${path}`,import.meta.url),"utf8");

test("Today emphasis promotes open visits and same Melbourne-day appointments without deleting or duplicating waiting records", () => {
  const jobs=[job("emoro","a"),job("emporo","a",{scheduled:"2026-12-30T23:30:00+11:00"}),job("emoro","b",{scheduled:"2026-12-31T09:00:00+11:00"}),job("emporo","b",{openDeparture:true}),job("emoro","c",{scheduled:"2026-12-31"})];
  const rows=jobs.map(row); const facts=new Map(jobs.map(x=>[todayFocusKey(x),x]));
  assert.deepEqual(prioritizeTodayRows(rows,facts,today).map(todayFocusKey),["emporo:b","emoro:b","emoro:c","emoro:a","emporo:a"]);
  assert.deepEqual(rows.map(todayFocusKey),["emoro:a","emporo:a","emoro:b","emporo:b","emoro:c"]);
  assert.equal(todayFocusGroup(job("emoro","invalid",{scheduled:"bad"}),today),"next");
});
test("focused work is scoped to brand plus job; a removed selection cannot expose another job's action",()=>{
  const rows=[row(job("emoro","shared")),row(job("emporo","shared"))];
  assert.equal(focusedTodayRow(rows,"emporo:shared")?.business,"emporo");
  assert.equal(focusedTodayRow(rows.slice(0,1),"emporo:shared"),undefined);
  assert.equal(focusedTodayRow([], "emoro:shared"),undefined);
  assert.equal(focusedTodayRow(rows,"")?.business,"emoro");
});
test("workspace nav uses one shared frame only on the attached browse screens and preserves field routes",()=>{
  const files=["home-screen","desk-list","doc-list","library-desk","workbench-screen"];
  for(const name of files){
    const s=source(`src/components/jobs/${name}.tsx`);
    assert.equal((s.match(/<WorkspaceFrame current=/g)??[]).length,1,name);
    assert.doesNotMatch(s,/<DeskNav current=/,name);
  }
  const chrome=source("src/components/jobs/desk-nav.tsx");
  for(const href of ["/jobs","/jobs/list","/jobs/workbench?tab=review","/jobs/workbench","/jobs/calendar","/jobs/quotes","/jobs/invoices","/jobs/invoices/editor","/jobs/reports/plumbing","/jobs/sweep","/jobs/library"])assert.ok(chrome.includes(`href: "${href}"`),href);
  assert.match(chrome,/aria-current=\{on \? "page" : undefined\}/);
  assert.match(chrome,/prefetch=\{false\}/);
  const css=source("src/app/globals.css");
  assert.match(css,/\.oro-workspace-content \{ padding-bottom: var\(--oro-mobile-nav\); \}/);
  assert.match(css,/@media \(min-width: 1100px\)/);
  assert.match(css,/@media \(min-width: 1280px\)/);
  assert.match(source("src/components/jobs/calendar-screen.tsx"),/h-dvh.*overflow-hidden/);
  for(const name of ["depart-screen","leave-screen","invoice-editor","quote-wizard"])assert.doesNotMatch(source(`src/components/jobs/${name}.tsx`),/<WorkspaceFrame/);
});
test("Today preview is presentation-only, verifies selected company and job and hides new action when stale",()=>{
  const home=source("src/components/jobs/home-screen.tsx");
  const focus=home.slice(home.indexOf("function TodayFocusPanel"),home.indexOf("function asTodo"));
  assert.match(focus,/todayFocusKey\(row\) !== todayFocusKey\(job\)/);
  assert.match(focus,/stale \? <p role="alert"/);
  assert.doesNotMatch(focus,/postJobs|fetch\(|onClick|\\bform\\b/);
  assert.match(home,/showAllWaiting \? waiting : waiting\.slice\(0, 12\)/);
  assert.match(home,/jobByKey.get\(todayFocusKey\(item\)\)/);
  assert.match(home,/href="\/jobs\/new"/);
  assert.match(home,/href="\/jobs\/schedule"/);
});
test("Review can be opened directly from the shared route and retains internal tab URL without another write",()=>{
  const wb=source("src/components/jobs/workbench-screen.tsx");
  assert.match(wb,/requestedTab === "review" \|\| requestedTab === "activity"/);
  assert.match(wb,/window.history.replaceState\(null, "", url\)/);
});
