import pg from "pg";
import type { Query } from "@/lib/jobs/queries";
import { databaseConnectionString } from "@/lib/jobs/connection";
import { attachQueryTransaction, withPgClientTransaction } from "@/lib/platform/invoices/query-transaction";
import { a11LedgerReady } from "@/lib/platform/persistent-links/schema";
import { PRODUCTION_SAFE_ENTRY_TARGET, PRODUCTION_NEON_HOST, readLiveDatabaseIdentity } from "@/lib/platform/gmail-production/production-safe-entry";

export const A11_PERSISTENCE_FLAG="PLATFORM_LINK_PERSISTENCE_ENABLED";
export const A11_ORG_ID="oro";
export class A11StorageUnavailable extends Error {
  readonly disabled:boolean;
  constructor(disabled=false){super("Link storage unavailable.");this.name="A11StorageUnavailable";this.disabled=disabled;}
}
type Env = Record<string,string|undefined>;
const allowedHosts=new Set([PRODUCTION_NEON_HOST,PRODUCTION_NEON_HOST.replace(".ap-southeast-2","-pooler.ap-southeast-2")]);

/** Refuse unknown hosts and connection-string overrides before opening a socket. */
export function a11DatabaseUrl(env:Env=process.env):URL {
  if(env[A11_PERSISTENCE_FLAG]!=="1") throw new A11StorageUnavailable(true);
  const raw=(env.A11_LINK_DATABASE_URL??env.PLATFORM_DATABASE_URL??"").trim();
  let parsed:URL;
  try {parsed=new URL(raw);} catch {throw new A11StorageUnavailable();}
  if(!["postgres:","postgresql:"].includes(parsed.protocol)||!allowedHosts.has(parsed.hostname.toLowerCase())||
      parsed.pathname!=="/"+PRODUCTION_SAFE_ENTRY_TARGET.database||raw.includes("br-dry-field-a79cq56f")||
      (parsed.port&&parsed.port!=="5432")||!parsed.username||!parsed.password) throw new A11StorageUnavailable();
  for(const key of parsed.searchParams.keys()) if(!["sslmode","channel_binding"].includes(key)) throw new A11StorageUnavailable();
  const modes=parsed.searchParams.getAll("sslmode");
  if(modes.length!==1||!["require","verify-full"].includes(modes[0]!)) throw new A11StorageUnavailable();
  const channel=parsed.searchParams.getAll("channel_binding");
  if(channel.length>1||(channel.length===1&&!["require","prefer"].includes(channel[0]!))) throw new A11StorageUnavailable();
  return parsed;
}
export async function assertA11LiveTarget(query:Query):Promise<void>{
  const identity=await readLiveDatabaseIdentity(query);
  if(identity.project!==PRODUCTION_SAFE_ENTRY_TARGET.project || identity.branch!==PRODUCTION_SAFE_ENTRY_TARGET.branch ||
    identity.endpointId!==PRODUCTION_SAFE_ENTRY_TARGET.endpoint||identity.database!==PRODUCTION_SAFE_ENTRY_TARGET.database||!identity.role) throw new A11StorageUnavailable();
  if(!await a11LedgerReady(query)) throw new A11StorageUnavailable();
}
let pool:pg.Pool|null=null;
let poolKey="";
/** All mutations use a connection-bound transaction with live identity/readiness checks on
 * that SAME connection. No in-memory fallback, no credentials in logs.
 */
export async function openA11PersistentQuery(env:Env=process.env):Promise<Query>{
  const url=a11DatabaseUrl(env);
  const key=url.toString();
  if(!pool||poolKey!==key){
    if(pool) {const old=pool;pool=null;await old.end().catch(()=>undefined);}
    pool=new pg.Pool({connectionString:databaseConnectionString(key),max:4,connectionTimeoutMillis:5000,statement_timeout:15000,idleTimeoutMillis:15000,ssl:{rejectUnauthorized:true}});
    pool.on("error",()=>undefined);poolKey=key;
  }
  const selected=pool;
  const query:Query=async(text,params=[])=>(await selected.query(text,params)).rows as never[];
  try {await assertA11LiveTarget(query);} catch {throw new A11StorageUnavailable();}
  return attachQueryTransaction(query,async fn=>{
    const client=await selected.connect();
    try {
      return await withPgClientTransaction(client,async tx=>{
        await tx("SET LOCAL lock_timeout = '5s'");
        await tx("SET LOCAL statement_timeout = '15s'");
        await assertA11LiveTarget(tx);
        return fn(tx);
      });
    } finally {client.release();}
  });
}
