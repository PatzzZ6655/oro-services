import test from "node:test";
import assert from "node:assert/strict";
import * as store from "@/lib/platform/library/store";

test("Neon-only wording and clauses never fall back to Notion, even when source data is empty or unavailable", async t => {
  const saved=process.env.PLATFORM_NEON_ONLY;
  const savedNotion=process.env.NOTION_TOKEN;
  let mode:"ok"|"empty"|"failed"="ok";
  let notionCalls=0;
  t.mock.module(new URL("../src/lib/platform/library/store.ts",import.meta.url).href,{namedExports:{
    ...store,
    loadNeonWording:async()=>{if(mode==="failed")throw Error("DB unavailable");return mode==="empty"?[]:[{invoiceNo:"FIXTURE-001",brand:"Emoro Building",jobType:"fence",objective:"Fixture wording",tasks:"Fixture task",notes:"",quality:"Gold (Pat picked)"}]},
    loadNeonClauses:async()=>{if(mode==="failed")throw Error("DB unavailable");return mode==="empty"?[]:[{title:"Fixture keys",text:"Keys returned.",when:"keys",applies:["General","Emoro"],code:"N-HND-02"}]},
  }});
  try {
    process.env.PLATFORM_NEON_ONLY="1";
    process.env.NOTION_TOKEN="synthetic-notion-token";
    const {platformWordingLibrary}=await import("@/lib/jobs-app/wording-library");
    const provider:typeof fetch=async()=>{notionCalls++;throw Error("Forbidden provider read")};
    const library=platformWordingLibrary(provider);
    assert.equal((await library.examples("emoro",{text:"fence"}))[0]?.invoiceNo,"FIXTURE-001");
    assert.equal((await library.clauses("emoro",{text:"return keys",invoiceType:"General",document:"invoice"}))[0]?.title,"Fixture keys");
    mode="empty";
    await assert.rejects(library.examples("emoro"),/Neon wording library/);
    await assert.rejects(library.clauses("emoro"),/Neon clause library/);
    mode="failed";
    await assert.rejects(library.examples("emoro"),/DB unavailable/);
    await assert.rejects(library.clauses("emoro"),/DB unavailable/);
    assert.equal(notionCalls,0);
  } finally {
    if(saved===undefined)delete process.env.PLATFORM_NEON_ONLY;else process.env.PLATFORM_NEON_ONLY=saved;
    if(savedNotion===undefined)delete process.env.NOTION_TOKEN;else process.env.NOTION_TOKEN=savedNotion;
  }
});
