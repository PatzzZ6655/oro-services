import "server-only";
import pg from "pg";
import type {Query} from "@/lib/jobs/queries";
import {attachQueryTransaction,withPgClientTransaction} from "@/lib/platform/invoices/query-transaction";
import {assertA11LiveTarget,A11StorageUnavailable} from "@/lib/platform/persistent-links/runtime";
import {assertA12RuntimePrincipal} from "./runtime-principal";
import {markA12ScopedTransaction} from "./runtime-scoped-tx";
/** Do not share A11's singleton pool: dedicated credentials must not close a
 * live quotation/booking pool. A running process refuses credential drift. */
let scopedPool:pg.Pool|null=null;
let scopedPoolKey="";
export async function openA12ScopedQuery(url:URL):Promise<Query>{
 const key=url.toString();
 if(scopedPool&&scopedPoolKey!==key)throw new A11StorageUnavailable();
 if(!scopedPool){scopedPool=new pg.Pool({connectionString:key,max:4,connectionTimeoutMillis:5000,statement_timeout:15000,idleTimeoutMillis:15000,ssl:{rejectUnauthorized:true}});scopedPool.on("error",()=>undefined);scopedPoolKey=key;}
 const pool=scopedPool;
 const attest=async(q:Query)=>{await assertA11LiveTarget(q);await assertA12RuntimePrincipal(q);};
 // Every standalone read must be attested on the same pinned connection.
 // A new pool session, revoked role or altered privileges cannot bypass the gate.
 const read:Query=async<T>(text:string,params:unknown[]=[])=>{const client=await pool.connect();try{return await withPgClientTransaction(client,async tx=>{
  await tx("SET TRANSACTION READ ONLY");await tx("SET LOCAL statement_timeout = '15s'");
  await attest(tx);return tx<T>(text,params);
 });}finally{client.release()}};
 try{const client=await pool.connect();try{await withPgClientTransaction(client,attest);}finally{client.release();}}catch{throw new A11StorageUnavailable()}
 return attachQueryTransaction(read,async fn=>{const client=await pool.connect();try{return await withPgClientTransaction(client,async tx=>{
  await tx("SET LOCAL lock_timeout = '5s'");await tx("SET LOCAL statement_timeout = '15s'");
  await attest(tx);markA12ScopedTransaction(tx);return fn(tx);
 });}finally{client.release()}});
}
