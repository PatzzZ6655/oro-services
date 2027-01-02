import assert from "node:assert/strict";
import test from "node:test";
import {privateSyntheticCalendarMetadata,ownerOnlySyntheticCalendarAcl} from "@/lib/platform/workflow/calendar-pilot-http";
const policy={calendarId:"synthetic-test@group.calendar.google.com",ownerEmail:"fixture.owner@example.test",calendarSummary:"ORO synthetic private calendar"};
const metadata={id:policy.calendarId,summary:policy.calendarSummary,description:"One-time synthetic integration validation; no customers",dataOwner:policy.ownerEmail};
const owner={id:"user:"+policy.ownerEmail,role:"owner",scope:{type:"user",value:policy.ownerEmail}};
const self={id:"user:"+policy.calendarId,role:"owner",scope:{type:"user",value:policy.calendarId}};
const none={id:"default",role:"none",scope:{type:"default"}};
test("calendar identity requires dedicated secondary id, exact synthetic description and pinned summary",()=>{
 assert.equal(privateSyntheticCalendarMetadata(metadata,policy),true);
 for (const m of [{...metadata,id:"primary"},{...metadata,summary:"business calendar"},{...metadata,description:"unrelated"},{...metadata,dataOwner:"other@example.test"},{...metadata,dataOwner:undefined},{...metadata,primary:true},{...metadata,deleted:true}])
   assert.equal(privateSyntheticCalendarMetadata(m,policy),false);
 const wrong={...policy,calendarId:policy.ownerEmail};
 assert.equal(privateSyntheticCalendarMetadata({...metadata,id:wrong.calendarId},wrong),false);
});
test("ACL admits only the pinned owner, optionally public no-access; any positive unexpected grant remains blocked",()=>{
 assert.equal(ownerOnlySyntheticCalendarAcl({items:[owner]},policy.ownerEmail,policy.calendarId),true);
 assert.equal(ownerOnlySyntheticCalendarAcl({items:[owner,none]},policy.ownerEmail,policy.calendarId),true);
 assert.equal(ownerOnlySyntheticCalendarAcl({items:[self,owner]},policy.ownerEmail,policy.calendarId),true);
 assert.equal(ownerOnlySyntheticCalendarAcl({items:[self,owner,none]},policy.ownerEmail,policy.calendarId),true);
 for (const a of [{items:[self]},{items:[self,self,owner]},{items:[owner,{...self,id:"user:wrong"}]},{items:[owner,{id:"user:other@group.calendar.google.com",role:"owner",scope:{type:"user",value:"other@group.calendar.google.com"}}]},{items:[none]},{items:[]},{items:[owner,owner]},{items:[owner,none,none]},{items:[self,owner,none,none]},{items:[owner],nextPageToken:"more"},
   ...["reader","freeBusyReader","writer","owner","unknown"].map(role=>({items:[owner,{role,scope:{type:"default"}}]})),
   {items:[owner,{role:"none",scope:{type:"domain",value:"example.test"}}]},
   {items:[owner,{role:"none",scope:{type:"default",value:"unexpected"}}]},
   {items:[{role:"owner",scope:{type:"user",value:"other@example.test"}}]}])
   assert.equal(ownerOnlySyntheticCalendarAcl(a,policy.ownerEmail,policy.calendarId),false);
});
