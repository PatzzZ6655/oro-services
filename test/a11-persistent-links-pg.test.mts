import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import type {Query} from "@/lib/jobs/queries";
import {openIsolatedPg} from "./isolated-pg";
import {computeMigrationChecksum} from "@/lib/platform/migrations/ledger";
import {A11_LINK_MIGRATION_ID,a11LedgerReady,detectA11LinkSchemaStatus} from "@/lib/platform/persistent-links/schema";
import {a11DatabaseUrl,A11StorageUnavailable,A11_PERSISTENCE_FLAG} from "@/lib/platform/persistent-links/runtime";
import {assertMigrationChecksumIntegrity,PRODUCTION_SCHEMA_MIGRATION_WHITELIST_POST_071,PRODUCTION_NEON_HOST} from "@/lib/platform/gmail-production/production-safe-entry";
import {createSqlOnlineQuoteStore} from "@/lib/platform/quotes/online/sql-store";
import {mintQuoteLink,requestQuoteOtp,acceptQuoteLink,declineQuoteLink,readPublicQuote,withdrawQuoteLink} from "@/lib/platform/quotes/online/service";
import {createDryRunQuoteOtpMailer} from "@/lib/platform/quotes/online/mail";
import {createSqlBookingCardStore} from "@/lib/platform/bookings/card/sql-store";
import {mintBookingCard,readPublicBookingCard,submitBookingReschedule,reviewBookingReschedule} from "@/lib/platform/bookings/card/service";
import {setOnlineQuoteStoreForTests} from "@/lib/platform/quotes/online/runtime";
import {handlePublicQuoteOtp,handlePublicQuoteGet,handlePublicQuoteAccept,handlePublicQuoteDecline,handleStaffMintQuote} from "@/lib/platform/quotes/online/handle";
import {setBookingCardStoreForTests} from "@/lib/platform/bookings/card/runtime";
import {handlePublicBookingGet,handlePublicBookingReschedule,handleStaffMintBookingCard} from "@/lib/platform/bookings/card/handle";
import {buildQuoteSnapshot,parseFrozenQuoteSnapshot,snapshotHashOf} from "@/lib/platform/quotes/online/snapshot";
const secret="isolated-test-secret-with-enough-length";
const migrations=[
"056_email_outbox_invoice_lifecycle.sql","063_schema_migration_ledger.sql","064_invoice_lifecycle_backfill_audit.sql","066_invoice_lifecycle_atomic_write.sql","065_invoice_lifecycle_backfill.sql","067_a9b2_gmail_anti_duplication.sql","068_phase9b2_stage1_production_gmail.sql","069_phase9b2_stage2cd_session_recovery.sql","070_phase9b2_stage2cd_production_admission.sql",A11_LINK_MIGRATION_ID
];
async function database(){
  const db=await openIsolatedPg({migrations});
  for(const name of migrations) await db.query("SELECT platform.register_schema_migration($1,$2,$3,$4)",[name,computeMigrationChecksum(readFileSync(new URL("../db/migrations/"+name, import.meta.url))),"a11-isolated","local rehearsal"]);
  return db;
}
function quoteStores(q:Query){return [createSqlOnlineQuoteStore(q,{orgId:"oro",requireTransaction:true}),createSqlOnlineQuoteStore(q,{orgId:"oro",requireTransaction:true})] as const;}
function bookingStores(q:Query){return [createSqlBookingCardStore(q,{orgId:"oro",requireTransaction:true}),createSqlBookingCardStore(q,{orgId:"oro",requireTransaction:true})] as const;}
function instant(hours:number){return new Date(Date.now()+hours*3600000).toISOString()}
async function quote(q:Query,id:string){
  const [store,second]=quoteStores(q);
  const minted=await mintQuoteLink({business:"emoro",quoteId:id,recipientEmail:"owner@example.invalid",customerName:"Synthetic owner",lineItems:[{label:"Test labour",amountExGstCents:10000,gstCents:1000,amountIncGstCents:11000}],expiresAt:instant(24)},{store,secret});
  assert.ok(minted.ok);
  let code="";
  const mailer={async send(input:Parameters<ReturnType<typeof createDryRunQuoteOtpMailer>["send"]>[0]){code=input.code;return createDryRunQuoteOtpMailer().send(input)}};
  const request=await requestQuoteOtp({token:minted.value.token,email:"owner@example.invalid"},{store,secret,mailer});assert.ok(request.ok);assert.match(code,/^\d{6}$/);
  return {minted:minted.value,store,second,code};
}
async function booking(q:Query,id:string){
  const [store,second]=bookingStores(q);
  const input={business:"emporo" as const,jobId:id,scheduledStart:instant(48),scheduledEnd:instant(49),tenantEmail:"tenant@example.invalid",pmEmail:"pm@example.invalid",tenantFirstName:"Synthetic",propertyAddress:"Test only",stageNotification:true};
  const minted=await mintBookingCard(input,{store});assert.ok(minted.ok);
  return {minted:minted.value,store,second,input};
}

test("A11 database URL rejects old/unknown endpoint, malformed override and wrong TLS before any connection",()=>{
  assert.throws(()=>a11DatabaseUrl({}),A11StorageUnavailable);
  const enabled={[A11_PERSISTENCE_FLAG]:"1"};
  const uri=`postgres://test:fake@${PRODUCTION_NEON_HOST}/neondb?sslmode=require&channel_binding=require`;
  assert.equal(a11DatabaseUrl({...enabled,PLATFORM_DATABASE_URL:uri}).hostname,PRODUCTION_NEON_HOST);
  for(const bad of [uri.replace(PRODUCTION_NEON_HOST,"example.invalid"),uri.replace("neondb","other"),uri.replace("sslmode=require","sslmode=disable"),uri+"&host=example.invalid",uri+"&options=-c+search_path%3Dfoo",uri+"&sslmode=disable"]){
    assert.throws(()=>a11DatabaseUrl({...enabled,PLATFORM_DATABASE_URL:bad}),A11StorageUnavailable);
  }
});
test("A11 runtime does not fall back to memory, all public/staff responses fail closed when disabled or unavailable",async()=>{
  const env=process.env[A11_PERSISTENCE_FLAG];delete process.env[A11_PERSISTENCE_FLAG];
  try{
    assert.equal((await handlePublicQuoteGet("a".repeat(43))).status,404);
    assert.equal((await handlePublicBookingGet("a".repeat(43))).status,404);
    assert.equal((await handleStaffMintQuote(new Request("https://example.invalid",{method:"POST",body:JSON.stringify({business:"emoro",quoteId:"Q1",recipientEmail:"t@example.invalid"})}))).status,503);
    assert.equal((await handleStaffMintBookingCard(new Request("https://example.invalid",{method:"POST",body:JSON.stringify({business:"emoro",jobId:"J1",tenantEmail:"t@example.invalid",scheduledStart:instant(48),scheduledEnd:instant(49)})}))).status,503);
  }finally{if(env===undefined)delete process.env[A11_PERSISTENCE_FLAG];else process.env[A11_PERSISTENCE_FLAG]=env}
});
test("A11 exact ledger and live migration enforce tables, immutable audit, constraints, partial check",async()=>{
  const db=await database();
  try{
    assert.equal(await detectA11LinkSchemaStatus(db.query),"ready");assert.equal(await a11LedgerReady(db.query),true);
    const result=await assertMigrationChecksumIntegrity({query:db.query,mode:"production"});assert.deepEqual(result,{ok:true});
    assert.equal(PRODUCTION_SCHEMA_MIGRATION_WHITELIST_POST_071.length,10);
    await db.query("ALTER TABLE platform.quote_acceptance_audit DISABLE TRIGGER a11_quote_audit_immutable");
    assert.equal(await detectA11LinkSchemaStatus(db.query),"partial");assert.equal(await a11LedgerReady(db.query),false);
    assert.deepEqual(await assertMigrationChecksumIntegrity({query:db.query,mode:"production"}),{ok:false,reason:"schema_071_incomplete"});
    await db.query("ALTER TABLE platform.quote_acceptance_audit ENABLE TRIGGER a11_quote_audit_immutable");
    assert.equal(await detectA11LinkSchemaStatus(db.query),"ready");
    await assert.rejects(db.query(readFileSync(new URL("../db/migrations/"+A11_LINK_MIGRATION_ID,import.meta.url),"utf8")),/already exist|partially present/);
  }finally{await db.close()}
});
test("A11 real PG quote accept/decline from two stores is exactly-once, audit immutable and org-scoped",async()=>{
  const db=await database();
  try{
    const {minted,store,second,code}=await quote(db.query,"Q-race");
    const payload={token:minted.token,signerName:"Synthetic signer",signerEmail:"owner@example.invalid",otp:code};
    const [a,b]=await Promise.all([acceptQuoteLink(payload,{store,secret}),declineQuoteLink(payload,{store:second,secret})]);
    assert.equal([a,b].filter(r=>r.ok).length,1);
    const row=await second.findLinkById(minted.link.id);assert.ok(row);assert.ok(["accepted","declined"].includes(row.status));
    const receipts=await second.listAudit(row.id);assert.equal(receipts.length,1);assert.equal(receipts[0]?.action,row.status);
    const [raw]=await db.query<{n:number;spent:boolean}>("SELECT count(*)::int AS n,bool_and(consumed_at IS NOT NULL) AS spent FROM platform.quote_otp_challenges WHERE quote_link_id=$1",[row.id]);assert.equal(raw?.n,1);assert.equal(raw?.spent,true);
    const outsider=createSqlOnlineQuoteStore(db.query,{orgId:"other",requireTransaction:true});
    assert.equal(await outsider.findLinkById(row.id),null);assert.equal(await outsider.findLinkByTokenHash(row.tokenHash),null);
    for(const sql of ["UPDATE platform.quote_acceptance_audit SET note='tampered'","DELETE FROM platform.quote_acceptance_audit","TRUNCATE platform.quote_acceptance_audit"])await assert.rejects(db.query(sql),/append-only/);
    await assert.rejects(db.query("UPDATE platform.quote_links SET snapshot_hash='tampered' WHERE id=$1",[row.id]),/immutable/);
    const view=await readPublicQuote(minted.token,{store:second});assert.equal(view.available,true);if(view.available)assert.equal(view.state,row.status);
    // Route OTP never claims a real message or persists a useless challenge.
    setOnlineQuoteStoreForTests(second);
    try{const r=await handlePublicQuoteOtp(new Request("https://example.invalid",{method:"POST",body:JSON.stringify({email:"owner@example.invalid"})}),minted.token);assert.equal(r.status,503);assert.equal((await r.json()).sent,false)}finally{setOnlineQuoteStoreForTests(null)}
  }finally{await db.close()}
});
test("A11 quote failure after OTP consumption rolls back; direct terminal status without audit rejected",async()=>{
  const db=await database();
  try{
    const {minted,store,second,code}=await quote(db.query,"Q-rollback");
    await db.query("CREATE FUNCTION platform.a11_test_fail_audit() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'isolated injected failure'; END $$; CREATE TRIGGER a11_test_fail_audit BEFORE INSERT ON platform.quote_acceptance_audit FOR EACH ROW EXECUTE FUNCTION platform.a11_test_fail_audit()");
    const payload={token:minted.token,signerName:"Synthetic",signerEmail:"owner@example.invalid",otp:code};
    await assert.rejects(acceptQuoteLink(payload,{store,secret}),/isolated injected failure/);
    const link=await second.findLinkById(minted.link.id);assert.equal(link?.status,"published");assert.equal((await second.latestOtp(minted.link.id,"owner@example.invalid"))?.consumedAt,null);
    assert.equal((await second.listAudit(minted.link.id)).length,0);
    await db.query("DROP TRIGGER a11_test_fail_audit ON platform.quote_acceptance_audit");
    await assert.rejects(db.query("UPDATE platform.quote_links SET status='accepted',accepted_at=now() WHERE id=$1",[minted.link.id]),/audit in the same transaction/);
    const ok=await acceptQuoteLink(payload,{store,secret});assert.equal(ok.ok,true);
  }finally{await db.close()}
});
test("A11 wrong OTP attempt race is counted persistently, and repeat email request is blocked",async()=>{
  const db=await database();
  try{
    const {minted,store,second,code}=await quote(db.query,"Q-otp");
    const wrong=code==="000000"?"111111":"000000";
    const input={token:minted.token,signerName:"Synthetic",signerEmail:"owner@example.invalid",otp:wrong};
    const results=await Promise.all([acceptQuoteLink(input,{store,secret}),acceptQuoteLink(input,{store:second,secret})]);assert.ok(results.every(r=>!r.ok));
    assert.equal((await second.latestOtp(minted.link.id,"owner@example.invalid"))?.attempts,2);
    const again=await requestQuoteOtp({token:minted.token,email:"owner@example.invalid"},{store:second,secret});assert.equal(again.ok,false);if(!again.ok)assert.equal(again.status,429);
  }finally{await db.close()}
});
test("A11 two-instance booking request and review races preserve slot, evidence, and one pending row",async()=>{
  const db=await database();
  try{
    const {minted,store,second}=await booking(db.query,"J-race");
    assert.equal(minted.card.firstNotificationSentAt,null);assert.ok(minted.card.firstNotificationPlannedAt);
    const input={token:minted.token,slots:[{start:instant(72),end:instant(73)}],reason:"Synthetic request"};
    const outcomes=await Promise.all([submitBookingReschedule(input,{store}),submitBookingReschedule(input,{store:second})]);assert.equal(outcomes.filter(x=>x.ok).length,1);
    const before=await second.findCardById(minted.card.id);assert.equal(before?.scheduledStart,minted.card.scheduledStart);
    const pending=await second.pendingRequest(minted.card.id);assert.ok(pending);
    const reviews=await Promise.all([reviewBookingReschedule({bookingCardId:minted.card.id,requestId:pending.id,decision:"approve",actorEmail:"staff@example.invalid"},{store}),reviewBookingReschedule({bookingCardId:minted.card.id,requestId:pending.id,decision:"decline",actorEmail:"staff@example.invalid"},{store:second})]);assert.equal(reviews.filter(x=>x.ok).length,1);
    assert.equal(await second.pendingRequest(minted.card.id),null);
    const requests=await second.listRequests(minted.card.id);assert.equal(requests.length,1);
    for(const sql of ["UPDATE platform.booking_reschedule_requests SET reason='modified'","DELETE FROM platform.booking_reschedule_requests","TRUNCATE platform.booking_reschedule_requests"])await assert.rejects(db.query(sql),/immutable|append-only/);
    const other=createSqlBookingCardStore(db.query,{orgId:"other",requireTransaction:true});assert.equal(await other.findCardById(minted.card.id),null);
    assert.equal((await readPublicBookingCard(minted.token,{store:second})).available,true);
  }finally{await db.close()}
});
test("A11 pending request rollback on failed card update and cross-brand child constraints",async()=>{
  const db=await database();
  try{
    const {minted,store,second}=await booking(db.query,"J-rollback");
    await db.query("CREATE FUNCTION platform.a11_test_fail_card() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.status='reschedule_requested' THEN RAISE EXCEPTION 'isolated card update failure'; END IF; RETURN NEW; END $$; CREATE TRIGGER a11_test_fail_card BEFORE UPDATE ON platform.booking_cards FOR EACH ROW EXECUTE FUNCTION platform.a11_test_fail_card()");
    await assert.rejects(submitBookingReschedule({token:minted.token,slots:[{start:instant(72),end:instant(73)}]},{store}),/isolated card update failure/);
    assert.equal((await second.findCardById(minted.card.id))?.status,"confirmed");assert.equal((await second.listRequests(minted.card.id)).length,0);
    await db.query("DROP TRIGGER a11_test_fail_card ON platform.booking_cards");
    const result=await submitBookingReschedule({token:minted.token,slots:[{start:instant(72),end:instant(73)}]},{store});assert.ok(result.ok);
    const req=await second.pendingRequest(minted.card.id);assert.ok(req);
    await assert.rejects(db.query("UPDATE platform.booking_reschedule_requests SET legal_entity_id='emoro',business='emoro' WHERE id=$1",[req.id]),/immutable/);
    setBookingCardStoreForTests(second);
    try {assert.equal((await handlePublicBookingGet(minted.token)).status,200)}finally{setBookingCardStoreForTests(null)}
  }finally{await db.close()}
});

test("A11 preserved historical snapshot is not reconstructed from today's legal entity configuration",()=>{
  const base=buildQuoteSnapshot({business:"emoro",recipientEmail:"owner@example.invalid",expiresAt:instant(2),lineItems:[{label:"Test",amountExGstCents:100,gstCents:10,amountIncGstCents:110}]});
  const frozen={...base,legalName:"Synthetic historical legal name",email:"historic@example.invalid"};
  frozen.snapshotHash=snapshotHashOf(frozen);
  assert.deepEqual(parseFrozenQuoteSnapshot(frozen),frozen);
  assert.equal(parseFrozenQuoteSnapshot({...frozen,totalIncGstCents:111}),null);
  assert.equal(parseFrozenQuoteSnapshot({...frozen,legalName:"changed without rehash"}),null);
});
test("A11 disabled live public decision endpoints cannot consume valid OTP; core acceptance and booking request survive independent reads",async()=>{
  const db=await database();
  const old=process.env.QUOTE_OTP_SECRET;
  process.env.QUOTE_OTP_SECRET=secret;
  try{
    const q=await quote(db.query,"Q-route");
    setOnlineQuoteStoreForTests(q.store);
    const input={signerName:"Synthetic signer",signerEmail:"owner@example.invalid",otp:q.code};
    const make=()=>new Request("https://example.invalid",{method:"POST",body:JSON.stringify(input)});
    assert.equal((await handlePublicQuoteAccept(make(),q.minted.token)).status,503);
    assert.equal((await handlePublicQuoteDecline(make(),q.minted.token)).status,503);
    assert.equal((await q.second.findLinkById(q.minted.link.id))?.status,"published");
    assert.equal((await q.second.listAudit(q.minted.link.id)).length,0);
    assert.ok((await acceptQuoteLink({...input,token:q.minted.token},{store:q.store,secret})).ok);
    setOnlineQuoteStoreForTests(q.second);
    const replay=await handlePublicQuoteAccept(make(),q.minted.token);assert.notEqual(replay.status,200);
    assert.equal((await q.second.findLinkById(q.minted.link.id))?.status,"accepted");
    assert.equal((await q.second.listAudit(q.minted.link.id)).length,1);
    const b=await booking(db.query,"J-route");
    setBookingCardStoreForTests(b.store);
    const req=new Request("https://example.invalid",{method:"POST",body:JSON.stringify({slots:[{start:instant(72),end:instant(73)}],reason:"Synthetic"})});
    const requested=await handlePublicBookingReschedule(req,b.minted.token);assert.equal(requested.status,200);
    setBookingCardStoreForTests(b.second);
    assert.equal((await b.second.findCardById(b.minted.card.id))?.status,"reschedule_requested");
    assert.ok(await b.second.pendingRequest(b.minted.card.id));
  }finally{
    setOnlineQuoteStoreForTests(null);setBookingCardStoreForTests(null);
    if(old===undefined)delete process.env.QUOTE_OTP_SECRET;else process.env.QUOTE_OTP_SECRET=old;
    await db.close();
  }
});
