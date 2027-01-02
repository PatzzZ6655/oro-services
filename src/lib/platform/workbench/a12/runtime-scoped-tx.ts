import "server-only";
import type {Query} from "@/lib/jobs/queries";
/** Only the explicitly attested runtime marks the actual pinned transaction. */
const restrictedTransactions=new WeakSet<Query>();
export function markA12ScopedTransaction(tx:Query):void{restrictedTransactions.add(tx)}
export function isA12ScopedTransaction(tx:Query):boolean{return restrictedTransactions.has(tx)}
