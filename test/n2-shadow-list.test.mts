import test from "node:test";
import assert from "node:assert/strict";
import {n2ShadowList} from "@/lib/platform/cutover/n2-shadow-list";
const id=(n:number)=>n.toString(16).padStart(32,"0"),row=(n:number,source:string,extras={})=>({id:id(n),business:"emporo" as const,source,...extras});
const o=row(1,"notion",{amount:"two option prices"}),n=row(1,"neon",{amount:null}),legacy={complete:true,rows:[o,row(2,"notion"),row(6,"notion")]},neon={complete:true,rows:[n,row(3,"neon")]};
const registry={complete:true,rows:[{job_id:id(1),business:"emporo" as const,phase:"promoted" as const,aliases:[id(6)]}]};
const input={business:"emporo" as const,legacy,neon,registry,legacyOwns:(r:typeof n|typeof o|ReturnType<typeof row>)=>r.id!==id(3)};
test("N2 shadow list selects entire promoted row, retains NULL and deduplicates aliases without silently selecting old price",()=>{assert.deepEqual(n2ShadowList(input),[n,row(2,"notion"),row(3,"neon")])});
test("N2 shadow list holds on partial sources, missing promoted row, duplicate or cross-brand rows",()=>{assert.throws(()=>n2ShadowList({...input,legacy:{...legacy,complete:false}}),/incomplete_source/);assert.throws(()=>n2ShadowList({...input,neon:{complete:true,rows:[row(3,"neon")]}}),/missing_promoted_row/);assert.throws(()=>n2ShadowList({...input,neon:{complete:true,rows:[n,n]}}),/duplicate/);assert.throws(()=>n2ShadowList({...input,registry:{complete:true,rows:[{...registry.rows[0]!,business:"emoro"}]}}),/registry_brand/)});
