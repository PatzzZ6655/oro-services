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
   {heading:"Minimum charges & combined jobs",body:"Our attendance fee includes travel, setup and the minimum time shown for the selected service. For compatible tasks completed on the same visit, one minimum applies per trade, with additional time charged at the published increments. Group several small repairs together to get better value."},
   {heading:"Access & working height",body:"Difficult access, upper-storey or roof work, and jobs requiring specialist equipment may need an additional charge or a separate quotation. Please let us know about access restrictions in advance."},
   {heading:"Materials",body:"Materials supplied are charged separately. Non-stock materials are charged at cost plus 30% to cover sourcing, collection, travel and vehicle costs. Routine procurement covered by this allowance is not charged again as labour. Standard parts we carry can help avoid an extra trip; basic consumables included under your service terms remain included."},
   {heading:"Urgent work",body:"Same-day urgent or after-hours attendance may carry a premium. If the job can be scheduled flexibly, let us know so we can offer the most economical available appointment."},
   {heading:"Send photos & model details before we attend",body:"Clear photos of the issue, the surrounding area, and any brand, model or serial number help us identify the right parts, prepare tools and reduce repeat visits. A photo-based estimate may still require an on-site assessment."},
   {heading:"GST",body:"Each listed rate states whether GST is included or excluded. Material prices and any additional charges will be confirmed in the quotation or invoice; GST is applied where applicable."},
 ]};
}
