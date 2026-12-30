import test from "node:test";
import assert from "node:assert/strict";
import { openIsolatedPg } from "./isolated-pg";
import { decodeNativeNote, findNativeNote, listNativeNotes, nativeEnvelope, patchNativeNote, saveNativeNote } from "@/lib/jobs-app/native-note-store";
import type { ReadNote } from "@/lib/jobs-app/job-notes-store";
import type { StoredNote } from "@/lib/jobs-app/job-notes";

const now = new Date("2026-12-31T00:00:00Z");
const sourceId="11111111-1111-4111-8111-111111111111";
const base:StoredNote={title:"Fixture note",text:"Synthetic note",jobId:"",type:"chore",needsReview:true,draft:false,materials:[],tools:[],notes:["fixture"],todos:[{text:"Fixture task",due:"2027-01-01"}]};
test("existing note storage preserves open unlinked chores, hidden notes, reminders, timestamps and exact identity",async()=>{
 const db=await openIsolatedPg({lifecycle:false,migrations:["013_platform_job_edits.sql"]});
 try {
  const imported:ReadNote={id:sourceId,title:"Fixture source",jobId:"",type:"chore",items:{materials:[],tools:[],notes:["original"],todos:[{text:"Task",due:"2027-01-01"}],reminders:[{id:"fixture-reminder",text:"Fixture",date:"2027-01-01",eventId:"fixture-event"} as never]},cost:15.42,created:"2026-11-30",savedAt:"2026-11-30T03:12:10.000Z",needsReview:true,open:true};
  await db.query("INSERT INTO platform.job_edits(id,job_id,business,actor,action,reason,before_text,after_text,at) VALUES($1,'','','notion-import','job-note',$2,$1,$3,$4)",[sourceId,imported.title,JSON.stringify(nativeEnvelope(imported)),imported.savedAt]);
  const loaded=await findNativeNote(db.query,sourceId.replace(/-/g,""));
  assert.ok(loaded);assert.deepEqual(loaded.note,imported);
  const id=await saveNativeNote(db.query,base,now);
  const listed=await listNativeNotes(db.query,undefined,true);assert.equal(listed.length,2);
  assert.ok(await patchNativeNote(db.query,loaded,{deleted:true}));
  assert.equal(await patchNativeNote(db.query,loaded,{done:true}),false,"stale editor must fail");
  assert.equal((await listNativeNotes(db.query,undefined,true)).length,1);
  assert.equal((await findNativeNote(db.query,sourceId))?.note.items.reminders?.[0]?.eventId,"fixture-event");
  const native=await findNativeNote(db.query,id);
  assert.equal(native?.note.created,"2026-12-31");assert.equal(native?.note.savedAt,now.toISOString());
  assert.equal(native?.note.type,"chore");assert.equal(native?.note.needsReview,true);
  const rows=await db.query<{n:string}>("SELECT count(*) n FROM platform.job_edits WHERE action='job-note' AND job_id='' AND business=''");
  assert.equal(Number(rows[0]!.n),2);
 } finally {await db.close()}
});
test("legacy flattened native notes keep expense and type metadata rather than defaulting every note to job/open",()=>{
 const row={id:sourceId,job_id:"",business:"",reason:"Fixture",after_text:JSON.stringify({...base,materials:[{item:"Fixture",qty:"1",costAud:5,store:"Fixture"}],todos:[]}),at:now};
 const note=decodeNativeNote(row);assert.equal(note.type,"chore");assert.equal(note.cost,5);assert.equal(note.open,false);assert.equal(note.needsReview,true);
});

test("gated note API store performs no Notion or Calendar requests; unavailable/wrong branch never falls back", async t => {
  const db=await openIsolatedPg({lifecycle:false,migrations:["013_platform_job_edits.sql"]});
  const keys=["PLATFORM_NEON_ONLY","PLATFORM_NATIVE_JOB_NOTES_ENABLED","NOTION_TOKEN","NOTION_JOB_NOTES_DATA_SOURCE"];
  const previous=Object.fromEntries(keys.map(k=>[k,process.env[k]]));
  let branch="br-soft-paper-a7pdzxfd";
  let providerCalls=0;
  const forbidden:typeof fetch=async()=>{providerCalls++;throw Error("provider must not be used");};
  try {
    Object.assign(process.env,{PLATFORM_NEON_ONLY:"1",PLATFORM_NATIVE_JOB_NOTES_ENABLED:"1",NOTION_TOKEN:"fictional-token",NOTION_JOB_NOTES_DATA_SOURCE:sourceId});
    const actual=await import("@/lib/platform/billing/quote-store");
    t.mock.module(new URL("../src/lib/platform/billing/quote-store.ts",import.meta.url).href,{namedExports:{...actual,openBillingQuery:async()=>({query:db.query,branch})}});
    const {saveJobNote,listJobNotes,readJobNotes,loadJobNote,patchJobNoteItems,hideJobNote}=await import("@/lib/jobs-app/job-notes-store");
    const saved=await saveJobNote(base,forbidden,now);assert.ok(saved.ok);if(!saved.ok)throw Error("not saved");
    const list=await listJobNotes(forbidden);assert.ok(list.ok);if(list.ok){assert.equal(list.notes.length,1);assert.equal(list.notes[0]!.type,"chore")}
    const todos=await readJobNotes({openTodos:true},forbidden);assert.ok(todos.ok);if(todos.ok)assert.equal(todos.notes.length,1);
    const load=await loadJobNote(saved.pageId,forbidden);assert.ok(load.ok);
    assert.equal((await patchJobNoteItems(saved.pageId,{reminders:[]},forbidden)).ok,true);
    assert.equal((await hideJobNote(saved.pageId,forbidden)).ok,true);
    const todosAfter=await readJobNotes({openTodos:true},forbidden);assert.ok(todosAfter.ok);if(todosAfter.ok)assert.equal(todosAfter.notes.length,0);
    branch="wrong";
    const failed=await listJobNotes(forbidden);assert.equal(failed.ok,false);
    const failedSave=await saveJobNote(base,forbidden,now);assert.equal(failedSave.ok,false);
    assert.equal(providerCalls,0);
    branch="br-soft-paper-a7pdzxfd";
    // Simulate prepared import with activation still OFF. Original Notion copy
    // must remain the only visible historical version before the cutover.
    const oldRow:ReadNote={id:sourceId,title:"Fixture imported",jobId:"",type:"chore",items:{materials:[],tools:[],notes:["fixture old"],todos:[]},cost:0,created:"2026-11-30",savedAt:"2026-11-30T03:12:10.000Z",needsReview:false,open:false};
    await db.query("INSERT INTO platform.job_edits(id,job_id,business,actor,action,reason,before_text,after_text,at) VALUES($1,'','','notion-import','job-note',$2,$1,$3,$4)",[sourceId,oldRow.title,JSON.stringify(nativeEnvelope(oldRow)),oldRow.savedAt]);
    delete process.env.PLATFORM_NATIVE_JOB_NOTES_ENABLED;
    const legacy=await listJobNotes(async()=>Response.json({results:[{id:sourceId,created_time:oldRow.savedAt,properties:{Name:{title:[{plain_text:oldRow.title}]},Job:{rich_text:[]},Type:{select:{name:"Chore"}},Items:{rich_text:[{plain_text:JSON.stringify(oldRow.items)}]},Created:{date:{start:oldRow.created}},Open:{checkbox:false},Review:{checkbox:false},Cost:{number:0}}}],has_more:false}));
    assert.ok(legacy.ok);if(legacy.ok)assert.equal(legacy.notes.filter(n=>n.id.replace(/-/g,"")===sourceId.replace(/-/g,"")).length,1);
  }finally{
    for(const k of keys){if(previous[k]===undefined)delete process.env[k];else process.env[k]=previous[k];}
    await db.close();
  }
});
