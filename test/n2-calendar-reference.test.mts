import test from "node:test";
import assert from "node:assert/strict";
import {classifyN2CalendarReference} from "@/lib/platform/cutover/n2-calendar-reference";
const ref={jobId:"a".repeat(32),eventId:"historical",eventBusiness:"emoro" as const,currentBusiness:"emporo" as const,endedAt:"2026-11-20T10:00:00+11:00",attendeeCount:0,evidenceSha256:"b".repeat(64)};
const input={reference:ref,jobId:ref.jobId,business:"emporo" as const,storedEventId:ref.eventId,scheduledAt:"2026-11-20T09:00:00+11:00",now:"2026-12-30T12:00:00+11:00"};
test("N2 historical event is retained as read-only under original legal entity",()=>assert.deepEqual(classifyN2CalendarReference(input),{kind:"historical",eventId:"historical",calendarBusiness:"emoro",mayMutate:false}));
test("N2 new appointment cannot reuse verified historical cross-brand event",()=>assert.deepEqual(classifyN2CalendarReference({...input,scheduledAt:"2027-01-02T09:00:00+11:00"}),{kind:"hold",reason:"new_schedule_requires_distinct_approved_event"}));
test("N2 wrong brand, changed pointer, future/unverified event and guests remain held",()=>{for(const v of [{...input,business:"emoro" as const},{...input,storedEventId:"changed"},{...input,reference:{...ref,endedAt:"2027-01-02T09:00:00+11:00"}},{...input,reference:{...ref,attendeeCount:1}},{...input,reference:{...ref,evidenceSha256:""}},{...input,scheduledAt:"unknown"}])assert.equal(classifyN2CalendarReference(v).kind,"hold");assert.equal(classifyN2CalendarReference({...input,reference:null}).kind,"ordinary")});
