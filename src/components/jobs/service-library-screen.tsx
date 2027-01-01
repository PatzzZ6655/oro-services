"use client";
import {useEffect,useMemo,useState} from "react";
import {postJobs} from "./api";
import {catalogueAsOf,searchServices,type ServiceVersion} from "@/lib/platform/service-catalogue/library";
import {centsToDollarString} from "@/lib/platform/service-catalogue/money";
import {buildVersionedPriceListView} from "@/lib/platform/service-catalogue/versioned-price-list";
import {PriceListView} from "@/components/price-list-view";

function rateText(row:ServiceVersion){
 const rate=row.rate;
 if(rate.kind==="quote_required")return "Quote required";
 if(rate.kind==="indicative")return "$"+centsToDollarString(rate.minIncGstCents)+"–$"+centsToDollarString(rate.maxIncGstCents)+" incl GST (indicative)";
 if(rate.kind==="quantity")return "$"+centsToDollarString(rate.rateExGstCents)+" / "+rate.unit.replace(/_/g," ");
 return "$"+centsToDollarString(rate.service.standardRateExGstCents??0)+" minimum · "+rate.service.includedMinutes+" mins, +$"+centsToDollarString(rate.service.additionalRateExGstCents??0)+" / "+rate.service.incrementMinutes+" min";
}
export function ServiceLibraryScreen(){
 const [data,setData]=useState<{orgId:string;asOf:string;versions:ServiceVersion[]}|null>(null);
 const [error,setError]=useState("");
 const [query,setQuery]=useState("");
 const [trade,setTrade]=useState("all");
 const [history,setHistory]=useState(false);
 const [publicPreview,setPublicPreview]=useState(false);
 useEffect(()=>{let ignore=false;postJobs<{orgId:string;asOf:string;versions:ServiceVersion[]}>("/jobs/api/service-library",{action:"library"}).then(r=>{if(!ignore)setData(r);}).catch(()=>{if(!ignore)setError("The verified service library is not yet available.");});return()=>{ignore=true;};},[]);
 const rows=useMemo(()=>data?searchServices(history?data.versions:catalogueAsOf(data.versions,data.orgId,data.asOf),query).filter(r=>trade==="all"||r.trade===trade):[],[data,history,trade,query]);
 return <main className="mx-auto max-w-6xl px-5 py-8 space-y-5">
 <a className="text-sm underline" href="/jobs">Back to workbench</a>
 <div><h1 className="text-2xl font-semibold">Service &amp; Price Library</h1><p className="text-sm text-slate-600">Internal service catalogue. This isolated view is read-only; rate changes and publishing require separate approval.</p></div>
 {error?<p role="alert">{error}</p>:null}
 {!data&&!error?<p>Loading library…</p>:null}
 {data?<><button type="button" onClick={()=>setPublicPreview(p=>!p)} className="rounded-lg border px-3 py-2 text-sm font-semibold">{publicPreview?"Back to internal library":"Preview customer price list"}</button>{publicPreview?<CustomerProjection versions={data.versions} orgId={data.orgId} asOf={data.asOf}/>:<><div className="flex flex-wrap items-end gap-4"><label className="flex-1 min-w-48 text-sm">Search services<input className="block w-full rounded-lg border p-2" value={query} onChange={e=>setQuery(e.target.value)}/></label><label className="text-sm">Trade<select className="block rounded-lg border p-2" value={trade} onChange={e=>setTrade(e.target.value)}><option value="all">All trades</option><option value="plumbing">Plumbing</option><option value="handyman">Handyman</option><option value="specialist_partner">Specialist partner</option></select></label><label className="flex items-center gap-2 text-sm pb-2"><input type="checkbox" checked={history} onChange={e=>setHistory(e.target.checked)}/>Show past versions</label></div>
 <p className="text-sm text-slate-600">{rows.length} matching records · Effective as of {data.asOf}</p>
 <div className="overflow-x-auto rounded-xl border"><table className="min-w-[720px] w-full text-left text-sm"><thead className="bg-slate-100"><tr><th className="p-3">Service</th><th className="p-3">Trade</th><th className="p-3">Rate ex GST unless indicated</th><th className="p-3">Version / effective date</th><th className="p-3">Publication</th></tr></thead><tbody>{rows.map(row=><tr key={row.serviceId+":"+row.version} className="border-t align-top"><td className="p-3 font-medium">{row.name}</td><td className="p-3">{row.trade.replace(/_/g," ")}</td><td className="p-3">{rateText(row)}</td><td className="p-3">v{row.version} · {row.effectiveFrom}</td><td className="p-3">{!row.active?"Retired":row.public?"Public price list eligible":"Internal only"}</td></tr>)}</tbody></table></div></>}</>:null}
 </main>;
}

function CustomerProjection({versions,orgId,asOf}:{versions:ServiceVersion[];orgId:string;asOf:string}){
 try{return <PriceListView view={buildVersionedPriceListView(versions,orgId,asOf)}/>;}catch{return <p role="alert">No publishable rates are available.</p>;}
}
