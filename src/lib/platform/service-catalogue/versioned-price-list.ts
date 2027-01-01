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
 return {...buildPriceListView([]),businesses};
}
