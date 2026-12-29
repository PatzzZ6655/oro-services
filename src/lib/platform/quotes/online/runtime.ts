import {formalPdfEnabled,formalPdfSchemaReady} from "@/lib/platform/quotes/online/formal-pdf/schema";
import { A11_ORG_ID, A11StorageUnavailable, openA11PersistentQuery } from "@/lib/platform/persistent-links/runtime";
import { createSqlOnlineQuoteStore } from "@/lib/platform/quotes/online/sql-store";
import type { OnlineQuoteStore } from "@/lib/platform/quotes/online/store";

let overrideStore: OnlineQuoteStore|null=null;
/** Explicit dependency injection for isolated tests only; no runtime memory fallback. */
export function setOnlineQuoteStoreForTests(store:OnlineQuoteStore|null):void {overrideStore=store;}
export async function onlineQuoteStore():Promise<OnlineQuoteStore>{
  if(overrideStore)return overrideStore;
  const query=await openA11PersistentQuery();
  const paired=formalPdfEnabled();
  if(paired && !await formalPdfSchemaReady(query))throw new A11StorageUnavailable();
  return createSqlOnlineQuoteStore(query,{orgId:A11_ORG_ID,requireTransaction:true,formalPdf:paired});
}
