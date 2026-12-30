import type {Query} from "@/lib/jobs/queries";
import {openA11PersistentQuery,A11_PERSISTENCE_FLAG,A11StorageUnavailable} from "@/lib/platform/persistent-links/runtime";
import {formalPdfSchemaReady} from "@/lib/platform/quotes/online/formal-pdf/schema";
import {runQueryTransaction,attachQueryTransaction} from "@/lib/platform/invoices/query-transaction";
import {a12Enabled,a12SchemaStatus} from "./schema";
import {neonOnlyOn,notionExitGuardOn} from "@/lib/platform/cutover/flags";
export async function openA12Query(env:Record<string,string|undefined>=process.env):Promise<Query>{
 if(!a12Enabled(env))throw new A11StorageUnavailable(true);
 // Strict A12 reads only the Neon ledger. A mixed Notion/Neon desk is not
 // complete coverage: refuse before opening any connection until the
 // separately approved Neon-only authority switch is live.
 if(!neonOnlyOn(env)||!notionExitGuardOn(env))throw new A11StorageUnavailable();
 // Connection only; does not enable online quote/booking behavior or modify an env flag.
 const base=await openA11PersistentQuery({...env,[A11_PERSISTENCE_FLAG]:"1",A11_LINK_DATABASE_URL:env.A12_WORKBENCH_DATABASE_URL??env.PLATFORM_DATABASE_URL});
 const ready=async(q:Query)=>{if(!await formalPdfSchemaReady(q)||await a12SchemaStatus(q)!=="ready")throw new A11StorageUnavailable()};
 await ready(base);
 const read:Query=async(sql,args=[])=>base(sql,args);
 return attachQueryTransaction(read,async fn=>runQueryTransaction(base,async tx=>{await ready(tx);return fn(tx)}));
}
