import assert from "node:assert/strict";
import test from "node:test";
import {privateSyntheticCalendarMetadata,ownerOnlySyntheticCalendarAcl} from "@/lib/platform/workflow/calendar-pilot-http";
const policy={calendarId:"synthetic-test@group.calendar.google.com",ownerEmail:"fixture.owner@example.test",calendarSummary:"ORO synthetic private calendar"};
const metadata={id:policy.calendarId,summary:policy.calendarSummary,description:"One-time synthetic integration validation; no customers"};
const owner={role:"owner",scope:{type:"user",value:policy.ownerEmail}};
const none={role:"none",scope:{type:"default"}};
test("calendar identity requires dedicated secondary id, exact synthetic description and pinned summary",()=>{
 assert.equal(privateSyntheticCalendarMetadata(metadata,policy),true);
 for (const m of [{...metadata,id:"primary"},{...metadata,summary:"business calendar"},{...metadata,description:"unrelated"},{...metadata,primary:true},{...metadata,deleted:true}])
   assert.equal(privateSyntheticCalendarMetadata(m,policy),false);
 const wrong={...policy,calendarId:policy.ownerEmail};
 assert.equal(privateSyntheticCalendarMetadata({...metadata,id:wrong.calendarId},wrong),false);
});
test("ACL admits only the pinned owner, optionally public no-access; any positive unexpected grant remains blocked",()=>{
 assert.equal(ownerOnlySyntheticCalendarAcl({items:[owner]},policy.ownerEmail),true);
 assert.equal(ownerOnlySyntheticCalendarAcl({items:[owner,none]},policy.ownerEmail),true);
 for (const a of [{items:[none]},{items:[]},{items:[owner,owner]},{items:[owner,none,none]},{items:[owner],nextPageToken:"more"},
   ...["reader","freeBusyReader","writer","owner","unknown"].map(role=>({items:[owner,{role,scope:{type:"default"}}]})),
   {items:[owner,{role:"none",scope:{type:"domain",value:"example.test"}}]},
   {items:[owner,{role:"none",scope:{type:"default",value:"unexpected"}}]},
   {items:[{role:"owner",scope:{type:"user",value:"other@example.test"}}]}])
   assert.equal(ownerOnlySyntheticCalendarAcl(a,policy.ownerEmail),false);
});
