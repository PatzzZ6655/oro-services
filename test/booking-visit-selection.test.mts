import test from "node:test";
import assert from "node:assert/strict";
import {selectUniqueVisit} from "@/lib/job-status/booking-plan";
test("one visit may be inferred; stale or multiple choices never default to the first",()=>{
 const a={id:"a"},b={id:"b"};
 assert.equal(selectUniqueVisit([a],"")?.id,"a");
 assert.equal(selectUniqueVisit([a],"missing"),undefined);
 assert.equal(selectUniqueVisit([a,b],""),undefined);
 assert.equal(selectUniqueVisit([a,b],"b"),b);
 assert.equal(selectUniqueVisit([a,a],"a"),undefined);
 assert.equal(selectUniqueVisit([{id:""}],""),undefined);
 assert.equal(selectUniqueVisit([a,b],"a",()=>true),undefined);
});
