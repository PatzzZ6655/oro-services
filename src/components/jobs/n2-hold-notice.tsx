import type {DeskN2HoldReview} from "@/lib/platform/cutover/n2-hold-review";
import type {Business} from "@/lib/jobs-app/types";
const fmt=(value:string|null)=>{const date=value?new Date(value):null;return date&&Number.isFinite(date.getTime())?new Intl.DateTimeFormat("en-AU",{dateStyle:"medium",timeStyle:"short",timeZone:"Australia/Melbourne"}).format(date):"Not recorded"};
export function N2HoldNotice({value,business}:{value?:DeskN2HoldReview;business:Business}){
 if(!value||value.business!==business||(value.status==="ready"&&!value.items.length&&!value.more))return null;
 return <aside className="mx-4 mt-3 rounded-lg border border-slate-300 bg-white px-4 py-3 text-sm text-slate-900">
  {value.status==="unavailable"?<p role="status" className="font-semibold">Migration review unavailable. Check critical reminders before acting.</p>:null}
  {value.items.length?<details>
   <summary className="cursor-pointer font-semibold">{value.items.length}{value.more?"+":""} historical-job reminder{value.items.length===1&&!value.more?"":"s"} to review</summary>
   <p className="mt-2 text-xs text-slate-600">Evidence only. No messages were replayed or automatically marked complete.</p>
   <ul className="mt-3 divide-y divide-slate-200">
    {value.items.map(item=><li key={item.key} className="flex flex-wrap items-center justify-between gap-2 py-2">
     <div><p className="capitalize font-medium">{item.flow.replaceAll("-"," ")}</p><p className="text-xs text-slate-600">Due: {fmt(item.dueAt)} · Observed: {fmt(item.observedAt)}</p></div>
     <a className="inline-flex min-h-11 items-center underline" href={`/jobs/job/${encodeURIComponent(item.jobId)}?business=${business}`}>Open job</a>
    </li>)}
   </ul>
   {value.more?<p role="status" className="text-sm">More records exist. Review the complete ledger before migration sign-off.</p>:null}
  </details>:null}
 </aside>;
}
