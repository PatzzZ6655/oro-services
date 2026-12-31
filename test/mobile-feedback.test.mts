import assert from "node:assert/strict";
import test from "node:test";
import {readFileSync} from "node:fs";
import {loadUnscheduled} from "@/lib/jobs-app/calendar-feed";
import type {Query} from "@/lib/jobs/queries";
import {dailyRecordNeedsReview} from "@/lib/jobs-app/daily-queue-scope";
import {preventTodayPullGesture} from "@/lib/jobs-app/home-refresh";
import {statusDisplayLabel} from "@/lib/jobs-app/status-display";

test("calendar tray drops explicit test and incomplete jobs, preserves real Test Street jobs and inactive SQL guard",async()=>{
  const sample={business:"emoro",address:"1 Example Rd",status:"New Work Order",scheduled:"",phones:"",visits:"0",customer:"Owner"};
  let traySql="";
  const query=(async(sql:string)=>{
    if(!sql.includes("AS phones"))return [];
    traySql=sql;
    return [
      {...sample,id:"fixture",title:"TEST_ fixture"},
      {...sample,id:"customer-test",title:"Repair",customer:"TEST"},
      {...sample,id:"real",title:"Repair at Test Street",address:"Test Street"},
      {...sample,id:"incomplete",title:"Repair",address:""},
    ];
  }) as Query;
  assert.deepEqual((await loadUnscheduled(query,false)).map(x=>x.id),["real"]);
  assert.match(traySql,/COALESCE\(j.inactive, false\) = false/);
});
test("only records that need active attention are in maintenance, no blank cancelled rows or test jobs",()=>{
  assert.equal(dailyRecordNeedsReview({title:"Old incomplete",status:""}),true);
  assert.equal(dailyRecordNeedsReview({title:"Closed",status:"Cancelled"}),false);
  assert.equal(dailyRecordNeedsReview({title:"TEST_ fixture",status:""}),false);
  assert.equal(dailyRecordNeedsReview({title:"Vacant job",status:"Scheduled",address:"1 Example Rd"}),false);
});
test("top pull blocks only predominantly downward gestures; scrolling and horizontal actions stay intact",()=>{
  assert.equal(preventTodayPullGesture({dx:1,dy:30,scrolled:false}),true);
  for(const input of [{dx:0,dy:30,scrolled:true},{dx:30,dy:10,scrolled:false},{dx:0,dy:-30,scrolled:false},{dx:0,dy:4,scrolled:false}])assert.equal(preventTodayPullGesture(input),false);
});
test("Today and job details share the Jobs list formal status labels; recommendations are separate",()=>{
  const home=readFileSync(new URL("../src/components/jobs/home-screen.tsx",import.meta.url),"utf8");
  const detail=readFileSync(new URL("../src/components/jobs/job-record-screen.tsx",import.meta.url),"utf8");
  assert.match(home,/statusDisplayLabel\(job\?\.status/);
  assert.match(home,/Next: \{item.label\}/);
  assert.match(detail,/statusDisplayLabel\(job.status\)/);
  assert.ok(home.indexOf("Record maintenance") > home.indexOf("Show all"));
  assert.equal(statusDisplayLabel("Contacting Tenant 3 Cc PM"),"Contacting Tenant 3 Cc PM");
  assert.equal(statusDisplayLabel("In Progress (Purchase Material)"),"In Progress (Purchase Material)");
  assert.equal(statusDisplayLabel("Invoicing (Stage 1)_received"),"Stage 1 received");
});
