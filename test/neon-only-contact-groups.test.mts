import assert from "node:assert/strict";
import test from "node:test";
import { groupOwnedContacts, detachOwnedContactGroup, editOwnedContactGroup } from "@/lib/platform/cutover/owned-contact-groups";
import { attachQueryTransaction } from "@/lib/platform/invoices/query-transaction";
import type { Query } from "@/lib/jobs/queries";

const job="11111111111141118111111111111111";
const other="22222222222242228222222222222222";
const canonical={id:"master-id",name:"Fixture Tenant",phone:"0412 345 678",email:"fixture@example.test",role:"tenant",note:"site note"};
const mirror={id:"legacy-id",name:" fixture tenant ",phone:"+61412345678",email:"FIXTURE@example.test"};
const sameId={...mirror,id:canonical.id};
test("a confirmed job contact with an exact legacy tenant mirror becomes one display contact",()=>{
  const result=groupOwnedContacts([canonical],[mirror]);
  assert.equal(result.length,1);
  assert.equal(result[0]!.contact.pageId,canonical.id);
  assert.equal(result[0]!.contact.note,"site note");
  assert.deepEqual(result[0]!.tenantIds,[mirror.id]);
});
test("same ID remains one canonical row, and separate unmatched tenant is never dropped",()=>{
  const result=groupOwnedContacts([canonical],[sameId,{...mirror,id:"unmatched",name:"Different Person"}]);
  assert.equal(result.length,2);
  assert.deepEqual(result[0]!.tenantIds,[canonical.id]);
  assert.equal(result[1]!.contact.pageId,"unmatched");
});
test("shared phones, conflicting email, placeholders, and ambiguous matches are not guessed",()=>{
  for(const item of [
    {...mirror,name:"Other Person"},
    {...mirror,email:"different@example.test"},
    {...mirror,phone:"0411111111"},
  ]) assert.equal(groupOwnedContacts([canonical],[item]).length,2);
  const placeholder={...canonical,name:"Unknown",phone:"0400000000",email:"unknown@gmail.com"};
  assert.equal(groupOwnedContacts([placeholder],[{...placeholder,id:"old-placeholder"}]).length,2);
  assert.equal(groupOwnedContacts([canonical,{...canonical,id:"second-canonical"}],[mirror]).length,3);
  assert.equal(groupOwnedContacts([canonical],[mirror,{...mirror,id:"second-mirror"}]).length,3);
});
test("role boundaries are respected; non-tenant linked contact never merges by fuzzy identity",()=>{
  assert.equal(groupOwnedContacts([{...canonical,role:"owner"}],[mirror]).length,2);
});
type Call={sql:string;params:unknown[]};
function fixture() {
  const calls:Call[]=[];
  const q=(async (sql:string,params:unknown[]=[])=>{
    calls.push({sql,params});
    if(sql.includes("SELECT c.notion_id id"))return [canonical];
    if(sql.includes("SELECT t.id,t.name"))return [params[0]===other?{...mirror,id:"other-legacy"}:mirror];
    if(sql.includes("SELECT DISTINCT jc.job_id"))return [{job_id:job},{job_id:other}];
    return [];
  }) as Query;
  return {calls,query:attachQueryTransaction(q,async fn=>fn(q))};
}
test("detach removes the exact canonical link and same-job mirror, never the shared master",async()=>{
  const {calls,query}=fixture();
  await detachOwnedContactGroup(query,"emoro",job,canonical.id);
  const writes=calls.filter(c=>c.sql.startsWith("DELETE"));
  assert.equal(writes.length,2);
  assert.deepEqual(writes[0]!.params,[job,"emoro",[mirror.id]]);
  assert.deepEqual(writes[1]!.params,[job,canonical.id]);
  assert.ok(!writes.some(c=>c.sql.includes("DELETE FROM platform.contacts")));
});
test("edit preserves a shared master and updates only identity-verified mirror rows on linked jobs",async()=>{
  const {calls,query}=fixture();
  await editOwnedContactGroup(query,"emoro",job,{pageId:canonical.id,name:"Fixture New",phone:"+61400000001",email:"new@example.test",role:"tenant"});
  const writes=calls.filter(c=>c.sql.startsWith("UPDATE"));
  assert.equal(writes.filter(c=>c.sql.includes("UPDATE platform.contacts")).length,1);
  assert.equal(writes.filter(c=>c.sql.includes("UPDATE platform.job_tenants")).length,2);
  assert.ok(writes.some(c=>JSON.stringify(c.params)===JSON.stringify([job,"emoro","Fixture New","+61400000001","new@example.test",[mirror.id]])));
  assert.ok(writes.some(c=>JSON.stringify(c.params)===JSON.stringify([other,"emoro","Fixture New","+61400000001","new@example.test",["other-legacy"]])));
  assert.ok(writes.some(c=>c.sql.includes("UPDATE platform.job_contacts")&&c.params[0]===job));
});
test("an unknown or unlinked contact is refused before writes",async()=>{
  const {calls,query}=fixture();
  await assert.rejects(detachOwnedContactGroup(query,"emoro",job,"unlinked"),/identity/);
  assert.ok(!calls.some(c=>/^(INSERT|UPDATE|DELETE)/.test(c.sql)));
});
