import assert from "node:assert/strict";
import test from "node:test";
import {openIsolatedPg} from "./isolated-pg";
import {writeNeonJobPatch} from "@/lib/platform/cutover/neon-jobs";
import {readOwnedQuoteDecision,saveOwnedQuoteDecision} from "@/lib/platform/drive/quote-decision";

test("owned quote filing uses only the exact main PDF and compare-and-set status",async()=>{
 const db=await openIsolatedPg({lifecycle:false,migrations:["007_platform_schedule_fields.sql","013_platform_job_edits.sql","017_platform_job_status.sql"]});
 try {
  await db.query("ALTER TABLE platform.quotes ADD COLUMN IF NOT EXISTS inactive boolean");
  const id="10000000-0000-4000-8000-000000000001",job="20000000-0000-4000-8000-000000000001";
  const other="10000000-0000-4000-8000-000000000002",otherJob="20000000-0000-4000-8000-000000000002";
  await db.query("INSERT INTO platform.jobs(notion_id,business,title,contact_state) VALUES($1,'emoro','Synthetic','contact_pending'),($2,'emporo','Synthetic','contact_pending')",[job,otherJob]);
  await db.query("INSERT INTO platform.quotes(notion_id,business,quote_number,job_id,status,inactive) VALUES($1,'emoro','EMB_Q_TEST',$2,'Quote Pending Approve',false),($3,'emporo','EMP_Q_TEST',$4,'Quote Pending Approve',false)",[id,job,other,otherJob]);
  await db.query("INSERT INTO platform.documents(id,business,parent_kind,parent_id,label,external_id) VALUES('source','emoro','quote',$1,'quote_doc','SOURCE_DOC'),('var','emoro','quote',$1,'variation_1_pdf','VAR_PDF'),('main','emoro','quote',$1,'quote_pdf','MAIN_PDF'),('other','emporo','quote',$2,'quote_pdf','OTHER_PDF')",[id,other]);
  const args={business:"emoro" as const,jobId:job.replaceAll("-",""),pageId:id.replaceAll("-","")};
  const found=await readOwnedQuoteDecision(db.query,args);assert.ok(found);assert.equal(found.pdfId,"MAIN_PDF");
  assert.equal((await readOwnedQuoteDecision(db.query,{business:"emporo",jobId:otherJob,pageId:other}))?.pdfId,"OTHER_PDF");
  assert.equal(await readOwnedQuoteDecision(db.query,{...args,business:"emporo"}),null);
  assert.equal(await readOwnedQuoteDecision(db.query,{...args,jobId:otherJob}),null);
  assert.equal(await readOwnedQuoteDecision(db.query,{...args,pageId:id+"extra"}),null);
  await db.query("UPDATE platform.documents SET external_id='CHANGED_PDF' WHERE id='main'");
  assert.equal(await saveOwnedQuoteDecision(db.query,found,"Quote Approved_Webhook"),false);
  await db.query("UPDATE platform.documents SET external_id='MAIN_PDF' WHERE id='main'");
  await db.query("INSERT INTO platform.documents(id,business,parent_kind,parent_id,label,external_id) VALUES('collision','emoro','quote',$1,'quote_pdf','OTHER_PDF')",[id.replaceAll("-","")]);
  assert.equal(await readOwnedQuoteDecision(db.query,args),null);
  assert.equal(await saveOwnedQuoteDecision(db.query,found,"Quote Approved_Webhook"),false);
  await db.query("DELETE FROM platform.documents WHERE id='collision'");
  await db.query("UPDATE platform.quotes SET status='Void' WHERE notion_id=$1",[id]);
  assert.equal(await saveOwnedQuoteDecision(db.query,found,"Quote Approved_Webhook"),false);
  await db.query("UPDATE platform.quotes SET status='Quote Pending Approve' WHERE notion_id=$1",[id]);
  await db.query("CREATE FUNCTION platform.fail_quote_status() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'simulated save failure'; END $$; CREATE TRIGGER fail_quote_status BEFORE UPDATE ON platform.quotes FOR EACH ROW EXECUTE FUNCTION platform.fail_quote_status()");
  assert.equal(await saveOwnedQuoteDecision(db.query,found,"Quote Approved_Webhook"),false);
  await db.query("DROP TRIGGER fail_quote_status ON platform.quotes");
  assert.equal(await saveOwnedQuoteDecision(db.query,found,"Quote Approved_Webhook"),true);
  assert.equal(await saveOwnedQuoteDecision(db.query,found,"Quote Rejected_Webhook"),false);
  assert.equal((await readOwnedQuoteDecision(db.query,args))?.status,"Quote Approved_Webhook");
  assert.equal((await readOwnedQuoteDecision(db.query,{business:"emporo",jobId:otherJob,pageId:other}))?.status,"Quote Pending Approve");
  const properties={Status:{select:{name:"Quote (Approved)"}}};
  await db.query("UPDATE platform.jobs SET status='Complete',status_raw='Complete' WHERE notion_id=$1",[job]);
  assert.equal(await writeNeonJobPatch(job,properties,db.query,"Quoting"),false);
  assert.deepEqual(await db.query("SELECT status FROM platform.jobs WHERE notion_id=$1",[job]),[{status:"Complete"}]);
  await db.query("UPDATE platform.jobs SET status='Quoting',status_raw='Quoting' WHERE notion_id=$1",[job]);
  assert.equal(await writeNeonJobPatch(job,properties,db.query,"Quoting"),true);
  assert.deepEqual(await db.query("SELECT status FROM platform.jobs WHERE notion_id=$1",[job]),[{status:"Quote (Approved)"}]);
 }finally {await db.close()}
});
