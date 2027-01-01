"use client";

import { useMemo,useState } from "react";
import { catalogueAsOf,invoiceAmountTableRows,priceLibrarySelection,searchServices,type PriceSelection,type PriceSnapshot,type ServiceVersion,type AttendanceSelection,type CustomSelection } from "@/lib/platform/service-catalogue/library";
import { dollarsToCents,centsToDollarString } from "@/lib/platform/service-catalogue/money";

type Props={versions:readonly ServiceVersion[];selection:PriceSelection;onChange:(selection:PriceSelection)=>void;onReview:(selection:PriceSelection)=>void;busy?:boolean;reviewed?:PriceSnapshot|null};
const field="min-h-10 rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm w-full";
const button="rounded-lg border border-slate-300 px-3 py-2 font-semibold text-sm disabled:opacity-40";
const units=["each","linear_metre","square_metre","fixed"] as const;
const minutes=(value:string)=>value.trim()===""?undefined:Number(value);
function labelUnit(unit:string){return unit.replace(/_/g," ");}

/** Shared editing surface. The parent must send selections for server review;
 * this component's local estimate is explicitly not an approved document price. */
export function ServicePricingPanel({versions,selection,onChange,onReview,busy=false,reviewed}:Props){
 const [query,setQuery]=useState("");
 const [visitIndex,setVisitIndex]=useState(0);
 const [customOpen,setCustomOpen]=useState(false);
 const [custom,setCustom]=useState<CustomSelection>({description:"",unit:"fixed",quantity:"1",rateExGstCents:0,gstApplicable:true,reason:""});
 const [customRate,setCustomRate]=useState("");
 const [materialText,setMaterialText]=useState<Record<string,string>>({});
 const [error,setError]=useState("");
 const active=useMemo(()=>catalogueAsOf(versions,selection.orgId,selection.asOf),[versions,selection.orgId,selection.asOf]);
 const results=searchServices(active,query);
 const preview=useMemo(()=>{try{return {snapshot:priceLibrarySelection(selection,versions),error:""};}catch(reason){return {snapshot:null,error:reason instanceof Error?reason.message:"Review the line items."};}},[selection,versions]);
 const selected=selection.attendances[visitIndex];
 const invalidMaterials=selection.attendances.some(v=>{if(v.materialsCostExGstCents!==undefined)return true;return ["stockMaterialPriceExGstCents","nonStockMaterialCostExGstCents"].some(key=>{const raw=materialText[v.attendanceId+":"+key];return raw!==undefined&&raw!==""&&!/^\d{1,7}(?:\.\d{1,2})?$/.test(raw);});});
 const patch=(partial:Partial<PriceSelection>)=>{onChange({...selection,...partial});setError("");};
 function updateVisit(index:number,partial:Partial<AttendanceSelection>){patch({attendances:selection.attendances.map((v,i)=>i===index?{...v,...partial}:v)});}
 function addVisit(){
   const visit={attendanceId:globalThis.crypto.randomUUID(),serviceIds:[]};
   patch({attendances:[...selection.attendances,visit]});setVisitIndex(selection.attendances.length);
 }
 function choose(row:ServiceVersion){
   if(row.rate.kind==="timed"){
     if(!selected){const visit={attendanceId:globalThis.crypto.randomUUID(),serviceIds:[row.serviceId]};patch({attendances:[...selection.attendances,visit]});setVisitIndex(selection.attendances.length);return;}
     if(!selected.serviceIds.includes(row.serviceId))updateVisit(visitIndex,{serviceIds:[...selected.serviceIds,row.serviceId]});
   }else if(row.rate.kind==="quantity"){
     if(!selection.items.some(item=>item.serviceId===row.serviceId))patch({items:[...selection.items,{serviceId:row.serviceId,quantity:row.rate.unit==="fixed"?"1":""}]});
   }
 }
 function removeTimed(id:string){
   if(!selected)return;
   const ids=selected.serviceIds.filter(s=>s!==id),plumbing=ids.some(s=>active.find(r=>r.serviceId===s)?.trade==="plumbing"),handyman=ids.some(s=>active.find(r=>r.serviceId===s)?.trade==="handyman");
   updateVisit(visitIndex,{serviceIds:ids,...(plumbing?{}:{plumbingMinutes:undefined}),...(handyman?{}:{handymanMinutes:undefined})});
 }
 const hasTrade=(trade:"plumbing"|"handyman")=>Boolean(selected?.serviceIds.some(id=>active.find(row=>row.serviceId===id)?.trade===trade));
 return <section className="rounded-xl border border-slate-200 bg-white p-4 space-y-4">
  <div><h2 className="font-semibold text-base">Service &amp; pricing</h2><p className="text-sm text-slate-600">Choose work, actual time or quantity. Each attendance is calculated separately; unpriced work needs a confirmed custom price or quote.</p></div>
  <div className="flex flex-wrap gap-2">
   {selection.attendances.map((v,i)=><button type="button" key={v.attendanceId} aria-pressed={visitIndex===i} className={`${button} ${visitIndex===i?"bg-slate-900 text-white":""}`} onClick={()=>setVisitIndex(i)}>Attendance {i+1}</button>)}
   <button type="button" className={button} onClick={addVisit} disabled={busy}>+ Attendance</button>
  </div>
  <label className="block text-sm font-medium">Find a service<input className={field} value={query} onChange={e=>setQuery(e.target.value)} placeholder="Search service or task"/></label>
  <div className="max-h-64 overflow-y-auto divide-y border rounded-lg">
   {results.map(row=><div key={row.serviceId} className="flex items-center justify-between gap-3 px-3 py-2"><div><p className="text-sm font-medium">{row.name}</p><p className="text-xs text-slate-500">{row.trade.replace(/_/g," ")} {row.rate.kind==="quote_required"?" · Quote required":row.rate.kind==="indicative"?" · Indicative only":""}</p></div>{row.rate.kind==="timed"||row.rate.kind==="quantity"?<button type="button" className={button} disabled={busy} onClick={()=>choose(row)}>Add</button>:<button type="button" className={button} disabled={busy} onClick={()=>{setCustomOpen(true);setCustom(v=>({...v,description:row.name,reason:""}));setCustomRate("");}}>{row.rate.kind==="indicative"?"Confirm actual price":"Custom / quote required"}</button>}</div>)}
   {!results.length?<p className="p-3 text-sm">No matching service. Use the approved generic trade rate if appropriate, or a custom price.</p>:null}
  </div>
  {selected?<div className="rounded-lg border border-slate-200 p-3 space-y-3"><div className="flex items-center justify-between"><h3 className="font-semibold">Attendance {visitIndex+1}</h3><button type="button" className="text-sm underline" onClick={()=>{patch({attendances:selection.attendances.filter((_,i)=>i!==visitIndex)});setVisitIndex(0);}}>Remove attendance</button></div>
   {selected.serviceIds.map(id=><div key={id} className="flex justify-between gap-2 text-sm"><span>{active.find(row=>row.serviceId===id)?.name??"Unavailable service"}</span><button type="button" className="underline" onClick={()=>removeTimed(id)}>Remove</button></div>)}
   <div className="grid gap-2 sm:grid-cols-3">
    {hasTrade("plumbing")?<label className="text-sm">Plumbing actual working minutes<input type="number" min="1" max="1440" value={selected.plumbingMinutes??""} className={field} onChange={e=>updateVisit(visitIndex,{plumbingMinutes:minutes(e.target.value)})}/></label>:null}
    {hasTrade("handyman")?<label className="text-sm">Handyman actual working minutes<input type="number" min="1" max="1440" value={selected.handymanMinutes??""} className={field} onChange={e=>updateVisit(visitIndex,{handymanMinutes:minutes(e.target.value)})}/></label>:null}
    {([ ["stockMaterialPriceExGstCents","Stock materials selling price (ex GST)"],["nonStockMaterialCostExGstCents","Non-stock purchase cost (ex GST)"] ] as const).map(([key,label])=>{
      const textKey=selected.attendanceId+":"+key;
      return <label key={key} className="text-sm">{label}<input inputMode="decimal" placeholder="None" value={materialText[textKey]??(selected[key]===undefined?"":centsToDollarString(selected[key]))} className={field} onChange={e=>{const raw=e.target.value;setMaterialText(v=>({...v,[textKey]:raw}));updateVisit(visitIndex,{materialsCostExGstCents:undefined,[key]:raw&&/^\d{1,7}(?:\.\d{1,2})?$/.test(raw)?dollarsToCents(raw):undefined});}}/></label>;
    })}
    <p className="text-xs text-slate-600 sm:col-span-3">Use actual working minutes for each trade. Do not count the same worker’s minutes twice. Standalone Handyman has a first-hour minimum; when combined with Plumbing in this same attendance, Handyman is charged by actual time only. Add a separate attendance for independently dispatched work. Non-stock materials add 30% for procurement and travel; do not charge that collection time again. Stock selling prices must be confirmed.</p>
   </div>
  </div>:null}
  {selection.items.map((item,i)=>{const row=active.find(r=>r.serviceId===item.serviceId);return <div key={item.serviceId} className="grid gap-2 sm:grid-cols-[1fr_110px_auto] items-end"><span className="text-sm">{row?.name??"Unavailable service"}</span><label className="text-sm">{row?.rate.kind==="quantity"?labelUnit(row.rate.unit):"Quantity"}<input className={field} inputMode="decimal" value={item.quantity} onChange={e=>patch({items:selection.items.map((v,j)=>j===i?{...v,quantity:e.target.value}:v)})}/></label><button type="button" className={button} onClick={()=>patch({items:selection.items.filter((_,j)=>j!==i)})}>Remove</button></div>;})}
  {selection.custom.map((item,i)=><div key={i} className="flex items-center justify-between rounded-lg border p-2 text-sm"><span>{item.description} · {item.quantity} {labelUnit(item.unit)} · ${centsToDollarString(item.rateExGstCents)}</span><button type="button" className="underline" onClick={()=>patch({custom:selection.custom.filter((_,j)=>j!==i)})}>Remove</button></div>)}
  <button type="button" className={button} onClick={()=>setCustomOpen(!customOpen)}>{customOpen?"Close custom entry":"+ Custom line"}</button>
  {customOpen?<div className="rounded-lg border p-3 grid gap-2"><label className="text-sm">Description<input className={field} value={custom.description} onChange={e=>setCustom(v=>({...v,description:e.target.value}))}/></label><div className="grid grid-cols-3 gap-2"><label className="text-sm">Unit<select className={field} value={custom.unit} onChange={e=>setCustom(v=>({...v,unit:e.target.value as CustomSelection["unit"]}))}>{units.map(u=><option key={u} value={u}>{labelUnit(u)}</option>)}</select></label><label className="text-sm">Quantity<input className={field} value={custom.quantity} onChange={e=>setCustom(v=>({...v,quantity:e.target.value}))}/></label><label className="text-sm">Rate ex GST<input className={field} inputMode="decimal" value={customRate} onChange={e=>setCustomRate(e.target.value)}/></label></div><label className="text-sm"><input type="checkbox" checked={custom.gstApplicable} onChange={e=>setCustom(v=>({...v,gstApplicable:e.target.checked}))}/> GST applies</label><label className="text-sm">Reason (internal)<input className={field} value={custom.reason} onChange={e=>setCustom(v=>({...v,reason:e.target.value}))}/></label><button type="button" className={button} onClick={()=>{try{const next={...custom,rateExGstCents:dollarsToCents(customRate)};priceLibrarySelection({...selection,attendances:[],items:[],custom:[next]},versions);patch({custom:[...selection.custom,next]});setCustomOpen(false);setCustomRate("");setCustom({description:"",unit:"fixed",quantity:"1",rateExGstCents:0,gstApplicable:true,reason:""});}catch(reason){setError(reason instanceof Error?reason.message:"Invalid custom line.");}}}>Add custom price</button></div>:null}
  {invalidMaterials?<p role="alert" className="text-sm text-red-700">Enter a valid materials cost before reviewing.</p>:null}
  {error?<p role="alert" className="text-sm text-red-700">{error}</p>:null}
  {preview.snapshot?<table className="w-full text-sm"><thead className="bg-slate-100 text-left"><tr><th className="p-2">Description</th><th className="p-2 text-right">Amount (AUD)</th></tr></thead><tbody>{invoiceAmountTableRows(preview.snapshot).map((row,i)=><tr key={i} className={row.kind==="total"?"bg-slate-900 text-white font-semibold":"border-b border-slate-200"}><td className="p-2">{row.description}</td><td className="p-2 text-right tabular-nums whitespace-nowrap">{row.amount}</td></tr>)}</tbody></table>:<p className="text-sm text-slate-600">{preview.error}</p>}
  <button type="button" className="rounded-lg bg-slate-900 px-4 py-3 text-sm font-semibold text-white disabled:opacity-40" disabled={busy||!preview.snapshot||invalidMaterials} onClick={()=>onReview(selection)}>{busy?"Verifying…":"Review calculated prices"}</button>
  <p className="text-xs text-slate-600">{reviewed?"Server review available. Confirm document separately.":"Local estimate only; requires server review before use."}</p>
 </section>;
}
