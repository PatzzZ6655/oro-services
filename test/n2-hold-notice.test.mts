import test from "node:test";
import assert from "node:assert/strict";
import {createElement} from "react";
import {renderToStaticMarkup} from "react-dom/server";
import {N2HoldNotice} from "@/components/jobs/n2-hold-notice";
import type {DeskN2HoldReview} from "@/lib/platform/cutover/n2-hold-review";
const value:DeskN2HoldReview={business:"emporo",status:"ready",items:[{key:"synthetic",jobId:"a".repeat(32),flow:"pre-visit",dueAt:"2026-12-30T02:00:00Z",observedAt:"2026-12-30T01:00:00Z"}],more:true};
test("desk N2 review notice is scoped to the selected brand and never offers replay",()=>{
 assert.equal(renderToStaticMarkup(createElement(N2HoldNotice,{value,business:"emoro"})),"");
 const markup=renderToStaticMarkup(createElement(N2HoldNotice,{value,business:"emporo"}));
 assert.match(markup,/historical-job reminders to review/);
 assert.match(markup,/Open job/);
 assert.match(markup,/business=emporo/);
 assert.match(markup,/More records exist/);
 assert.doesNotMatch(markup,/<button|mark as sent|replay now/i);
});
test("desk review displays a clear warning when source unavailable; no visual clutter with no holds",()=>{
 assert.equal(renderToStaticMarkup(createElement(N2HoldNotice,{value:{...value,items:[],more:false},business:"emporo"})),"");
 assert.match(renderToStaticMarkup(createElement(N2HoldNotice,{value:{...value,status:"unavailable",items:[],more:false},business:"emporo"})),/Migration review unavailable/);
});
