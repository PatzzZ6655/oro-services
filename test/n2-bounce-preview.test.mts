import test from "node:test";
import assert from "node:assert/strict";
import {openIsolatedPg} from "./isolated-pg";
import {pollIntroBounces} from "@/lib/platform/intro/bounce-run";
import {parseBounceSearch,parseBounceFetch} from "@/lib/platform/intro/bounce-imap";
import type {Query} from "@/lib/jobs/queries";
test("IMAP negative/incomplete/capped reads never become a successful empty scan",()=>{
 assert.deepEqual(parseBounceSearch("* SEARCH\r\nA3 OK done\r\n"),{ok:true,ids:[]});
 assert.deepEqual(parseBounceSearch("A3 NO failed\r\n"),{ok:false,reason:"search"});
 assert.deepEqual(parseBounceSearch("A3 OK but missing SEARCH\r\n"),{ok:false,reason:"search"});
 assert.deepEqual(parseBounceSearch("* SEARCH 1 1\r\nA3 OK done\r\n"),{ok:false,reason:"search"});
 assert.deepEqual(parseBounceSearch("* SEARCH 1 2 3\r\nA3 OK done\r\n",2),{ok:false,reason:"scan_cap"});
 const raw="Final-Recipient: rfc822; fixture@example.test\r\nSubject: 测试\r\n";
 const reply=Buffer.concat([Buffer.from(`* 1 FETCH (UID 42 BODY[] {${Buffer.byteLength(raw)}}\r\n`),Buffer.from(raw),Buffer.from(")\r\nA4 OK done\r\n")]);
 assert.deepEqual(parseBounceFetch(reply,["42"]),{ok:true,messages:[raw]});
 assert.deepEqual(parseBounceFetch(reply,["42","43"]),{ok:false,reason:"fetch"});
 assert.deepEqual(parseBounceFetch(reply,["99"]),{ok:false,reason:"fetch"});
 const second="another";
 const multiple=Buffer.concat([Buffer.from(`* 1 FETCH (UID 42 BODY[] {${Buffer.byteLength(raw)}}\r\n`),Buffer.from(raw),Buffer.from(`)\r\n* 2 FETCH (BODY[] {${Buffer.byteLength(second)}}\r\n${second} UID 43)\r\nA4 OK done\r\n`)]);
 assert.deepEqual(parseBounceFetch(multiple,["43","42"]),{ok:true,messages:[second,raw]});
 assert.deepEqual(parseBounceFetch(Buffer.from("A4 NO failed\r\n"),["42"]),{ok:false,reason:"fetch"});
 assert.deepEqual(parseBounceFetch(Buffer.from("* 1 FETCH (UID 42 BODY[] {999}\r\nincomplete)\r\nA4 OK done\r\n"),["42"]),{ok:false,reason:"fetch"});
});
test("mailbox read error refuses before querying or mutating a bounce",async()=>{
 let queries=0;const query:Query=async()=>{queries++;throw Error("query not expected")};
 const failed=await pollIntroBounces({query,fetchMail:async()=>({ok:false,reason:"connection"}),dryRun:true});
 assert.equal(failed.ok,false);assert.equal(queries,0);
});
test("bounce dry-run uses real PG SELECT only, exact ID and recipient, ambiguous matches remain unprocessed",async()=>{
 const d=await openIsolatedPg({lifecycle:false,migrations:["028_intro_emails.sql","043_tenant_mute_and_bounce.sql"]});
 const old=process.env.PLATFORM_N2_AUTHORITY_REQUIRED;delete process.env.PLATFORM_N2_AUTHORITY_REQUIRED;
 try{
   const a="a".repeat(32),b="b".repeat(32);
   await d.query("INSERT INTO platform.intro_emails(job_id,business,status,subject,to_address,message_id,sent_at) VALUES($1,'emoro','sent','Fixture','fixture@example.test','<first@example.test>',now()),($2,'emporo','sent','Fixture','fixture@example.test','<second@example.test>',now())",[a,b]);
   const reads:string[]=[];
   const query:Query=async(sql,params)=>{reads.push(sql);assert.match(sql,/^\s*SELECT\b/i);return d.query(sql,params)};
   const raw=(messageId:string,recipient="fixture@example.test")=>`Final-Recipient: rfc822; ${recipient}\n${messageId?"Original-Message-ID: <"+messageId+">\n":""}Status: 5.1.1\nDiagnostic-Code: smtp; 550 5.1.1 Unavailable\n`;
   const result=await pollIntroBounces({query,mail:[raw("second@example.test"),raw(""),raw("unknown@example.test"),raw("first@example.test","wrong@example.test")],dryRun:true});
   assert.ok(result.ok);assert.equal(result.poll.scanned,4);assert.equal(result.poll.matched,1);assert.equal(result.poll.unmatched,3);assert.equal(result.poll.jobs[0]?.jobId,b);assert.equal(result.poll.alerted,0);
   assert.ok(reads.length>=4);
   assert.deepEqual(await d.query("SELECT job_id FROM platform.intro_bounces"),[]);
   const denied:Query=async()=>{throw Error("fixture query lost")};
   const failure=await pollIntroBounces({query:denied,mail:[raw("first@example.test")],dryRun:true});assert.equal(failure.ok,false);
 }finally{if(old===undefined)delete process.env.PLATFORM_N2_AUTHORITY_REQUIRED;else process.env.PLATFORM_N2_AUTHORITY_REQUIRED=old;await d.close()}
});
