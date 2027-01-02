import test from "node:test";
import assert from "node:assert/strict";
import {projectCalendarSlot} from "@/lib/platform/workflow/calendar-slot-projection";
const zone="Australia/Melbourne" as const;
const p=(date:string,time:string)=>projectCalendarSlot({date,time,timeZone:zone});
test("all-day and date boundary stay dates, not midnight UTC appointments",()=>{
 assert.deepEqual(p("2027-01-31",""),{kind:"all_day",start:{date:"2027-01-31"},end:{date:"2027-02-01"}});
 assert.deepEqual(p("2028-02-29",""),{kind:"all_day",start:{date:"2028-02-29"},end:{date:"2028-03-01"}});
 assert.deepEqual(p("2027-02-29",""),{kind:"review",reason:"invalid_date"});
});
test("summer and winter 09:00 Melbourne each retain intended clock time",()=>{
 assert.deepEqual(p("2027-01-05","09:00"),{kind:"timed",start:{dateTime:"2027-01-04T22:00:00.000Z",timeZone:zone},end:{dateTime:"2027-01-04T23:00:00.000Z",timeZone:zone}});
 assert.deepEqual(p("2027-07-05","09:00"),{kind:"timed",start:{dateTime:"2027-07-04T23:00:00.000Z",timeZone:zone},end:{dateTime:"2027-07-05T00:00:00.000Z",timeZone:zone}});
});
test("morning/afternoon and DST gap/overlap do not invent an exact booking",()=>{
 for(const t of ["morning","afternoon"])assert.deepEqual(p("2027-01-05",t),{kind:"review",reason:"appointment_window"});
 assert.deepEqual(p("2027-10-03","02:30"),{kind:"review",reason:"ambiguous_or_nonexistent_local_time"});
 assert.deepEqual(p("2027-04-04","02:30"),{kind:"review",reason:"ambiguous_or_nonexistent_local_time"});
 assert.deepEqual(p("2027-10-03","25:00"),{kind:"review",reason:"invalid_time"});
 assert.equal(p("2027-10-03","03:30").kind,"timed");
 assert.equal(p("2027-04-04","03:30").kind,"timed");
});
