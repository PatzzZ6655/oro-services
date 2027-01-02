import type {Query} from "@/lib/jobs/queries";
import {openA11PersistentQuery,a11DatabaseUrl,A11_PERSISTENCE_FLAG,A11StorageUnavailable} from "@/lib/platform/persistent-links/runtime";
import {formalPdfSchemaReady} from "@/lib/platform/quotes/online/formal-pdf/schema";
import {runQueryTransaction,attachQueryTransaction} from "@/lib/platform/invoices/query-transaction";
import {a12Enabled,a12SchemaStatus} from "./schema";
import {neonOnlyOn,notionExitGuardOn} from "@/lib/platform/cutover/flags";
import {resolveA12RoleProfile} from "./runtime-role-profile";
import {openA12ScopedQuery} from "./runtime-scoped";
export async function openA12Query(env:Record<string,string|undefined>=process.env):Promise<Query>{
 if(!a12Enabled(env))throw new A11StorageUnavailable(true);
 // Strict A12 reads only the Neon ledger. A mixed Notion/Neon desk is not
 // complete coverage: refuse before opening any connection until the
 // separately approved Neon-only authority switch is live.
 if(!neonOnlyOn(env)||!notionExitGuardOn(env))throw new A11StorageUnavailable();
 // Connection only; does not enable online quote/booking behavior or modify an env flag.
 let profile:ReturnType<typeof resolveA12RoleProfile>;
 try{profile=resolveA12RoleProfile(env,raw=>a11DatabaseUrl({...env,[A11_PERSISTENCE_FLAG]:"1",A11_LINK_DATABASE_URL:raw}));}catch{throw new A11StorageUnavailable()}
 const base=profile.mode==="restricted"?await openA12ScopedQuery(profile.url):await openA11PersistentQuery({...env,[A11_PERSISTENCE_FLAG]:"1",A11_LINK_DATABASE_URL:profile.raw});
 const ready=async(q:Query)=>{if(!await formalPdfSchemaReady(q)||await a12SchemaStatus(q)!=="ready")throw new A11StorageUnavailable()};
 await ready(base);
 const read:Query=async(sql,args=[])=>base(sql,args);
 return attachQueryTransaction(read,async fn=>runQueryTransaction(base,async tx=>{await ready(tx);return fn(tx)}));
}
