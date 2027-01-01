import { catalogueAsOf,publicServiceRates,type ServiceVersion } from "./library";
import { buildPriceListView,type PriceListView,type PriceListBusinessView,type PriceListTradeView } from "./price-list";
import type { Business } from "@/lib/jobs-app/types";
import type { TradeCategory } from "./types";

const brands:readonly Business[]=["emoro","emporo"];
const trades:readonly TradeCategory[]=["plumbing","handyman","specialist_partner"];
const tradeName:Record<TradeCategory,string>={plumbing:"Plumbing",handyman:"Handyman",specialist_partner:"Specialist Leak Detection"};
const brandName:Record<Business,string>={emoro:"Emoro Building",emporo:"Emporo Plumbing"};

/** Customer view is generated from the exact current approved internal
 * versions. No draft rate, identifiers, approval history or internal costs. */
export function buildVersionedPriceListView(versions:readonly ServiceVersion[],orgId:string,asOf:string):PriceListView{
 const rates=publicServiceRates(catalogueAsOf(versions,orgId,asOf));
 const businesses:PriceListBusinessView[]=brands.flatMap(business=>{
   const grouped:PriceListTradeView[]=trades.flatMap(trade=>{
     const items=rates.filter(r=>r.brand===business&&r.trade===trade).map(r=>({wording:r.wording}));
     return items.length?[{tradeCategory:trade,heading:tradeName[trade],items}]:[];
   });
   return grouped.length?[{business,heading:brandName[business],trades:grouped}]:[];
 });
 if(!businesses.length)throw new Error("No published service rates were verified.");
 const base=buildPriceListView([]);
 return {...base,businesses,intro:"Clear pricing for property maintenance and plumbing. The final price depends on the work required, access, materials and timing; we will explain any additional charges before proceeding where practicable.",rulesHeading:"How we charge & how to save",rules:[
   {heading:"Minimum charges & combined jobs",body:"Plumbing minimum charges apply only where specified. For compatible plumbing tasks completed during one visit, overlapping minimum charges are waived and additional time is calculated once. Standalone Handyman has a first-hour minimum, as listed, followed by 15-minute increments. When plumbing and handyman work are combined in one attendance, Handyman labour is charged by actual time in 15-minute increments without a second minimum. Work independently dispatched is a separate attendance. The same worker’s time is never counted twice. Group several small repairs to get better value."},
   {heading:"Access & working height",body:"Difficult access, upper-storey or roof work, and jobs requiring specialist equipment may need an additional charge or a separate quotation. Please let us know about access restrictions in advance."},
   {heading:"Materials",body:"Materials supplied are charged separately. Non-stock materials are charged at cost plus 30% to cover sourcing, collection, travel and vehicle costs. Routine procurement covered by this allowance is not charged again as labour. Standard parts we carry can help avoid an extra trip; basic consumables included under your service terms remain included."},
   {heading:"Urgent work",body:"Same-day urgent or after-hours attendance may carry a premium. If the job can be scheduled flexibly, let us know so we can offer the most economical available appointment."},
   {heading:"Send photos & model details before we attend",body:"Clear photos of the issue, the surrounding area, and any brand, model or serial number help us identify the right parts, prepare tools and reduce repeat visits. A photo-based estimate may still require an on-site assessment."},
   {heading:"GST",body:"Listed customer rates include GST where applicable; any GST-free amounts are identified. Materials and any additional charges are confirmed in the quotation or invoice."},
 ]};
}


/** Private draft projection for signed-in staff only. Never used by a public
 * price-list route and never persists or changes publication eligibility. */
export function buildDraftPriceListPreview(versions:readonly ServiceVersion[],orgId:string,asOf:string):PriceListView{
 const current=catalogueAsOf(versions,orgId,asOf);
 const draft=current.filter(row=>row.rate.kind!=="quote_required").map(row=>({...row,public:true}));
 const view=buildVersionedPriceListView(draft,orgId,asOf);
 return {...view,title:"Draft Price List — Internal Preview",termsNote:"Unpublished internal preview. Not approved for distribution."};
}
