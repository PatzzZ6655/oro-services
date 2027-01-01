import { defaultServiceCatalogue } from "./seed";
import { priceVisit } from "./pricing";
import { centsToDollarString, withGst, splitInclusiveGst, applyPercentCents, MATERIALS_ALLOWANCE_PERCENT } from "./money";
import type { MoneyTotals, ServiceCatalogueItem, TradeCategory } from "./types";
import type { Business } from "@/lib/jobs-app/types";

/** Internal catalogue versions. An issued document stores its own priced snapshot. */
export type QuantityUnit = "each" | "linear_metre" | "square_metre" | "fixed";
export type Rate =
  | { kind: "timed"; service: ServiceCatalogueItem }
  | { kind: "quantity"; unit: QuantityUnit; rateExGstCents: number; gstApplicable: boolean }
  | { kind: "indicative"; minIncGstCents: number; maxIncGstCents: number }
  | { kind: "quote_required" };

export type ServiceVersion = {
  orgId: string;
  serviceId: string;
  version: number;
  effectiveFrom: string;
  name: string;
  aliases: readonly string[];
  catalogueBrand: Business;
  trade: TradeCategory;
  active: boolean;
  public: boolean;
  rate: Rate;
  source: string;
};

const cents = (n:number) => { if(!Number.isSafeInteger(n)||n<0||n>100000000)throw new Error("Invalid rate or line amount.");return n; };
const dateValid=(s:string)=>/^\d{4}-\d{2}-\d{2}$/.test(s)&&!Number.isNaN(Date.parse(s+"T00:00:00Z"))&&new Date(s+"T00:00:00Z").toISOString().slice(0,10)===s;
const tidy=(s:string)=>s.trim().toLowerCase().replace(/[^a-z0-9]+/g," ").trim();

const baselineDate="2026-12-26";
const quoteRequired = [
  ["emb-wall-paint-carpentry","Wall / painting / carpentry","emoro","handyman",["wall repair","plaster patch","paint touch up","painting","ceiling crack","cabinet","beam crack","skirting","architrave"]],
  ["emb-fence-gate","Fence / gate","emoro","handyman",["fence leaning","fencing","gate repair","rotted post","loose paling","fence rail","gate hinge"]],
  ["emb-floor-tiles","Flooring / tiles","emoro","handyman",["floor","tile","skirting","threshold","transition strip","floor board","grout repair"]],
  ["emb-minimum-standards","Property minimum standards","emoro","handyman",["rental minimum standards","safety","blind cord anchor","window latch","door lock","draught sealing"]],
  ["emb-external-maintenance","External maintenance","emoro","handyman",["outdoor","garden","external repairs","deck repair","step repair","pressure washing"]],
  ["emp-fixture-service","Tapware / toilet / fixture repair","emporo","plumbing",["tap","tap washer","tap cartridge","toilet","cistern","inlet valve","outlet valve","toilet seat","basin","pan connector"]],
  ["emp-main-drain","Main drain clearance","emporo","plumbing",["blocked drain","jetter","sewer","main drain","mechanical drain","hydro jet"]],
  ["emp-cctv","Drain CCTV inspection","emporo","plumbing",["CCTV","camera inspection"]],
  ["emp-hot-water","Hot water service / replacement","emporo","plumbing",["hot water","water heater","system replacement","hot water service"]],
  ["emp-gas-referral","Gas appliance / licensed specialist assessment","emporo","plumbing",["gas appliance","gas safety"]],
  ["emp-stormwater","Stormwater / roof drainage","emporo","plumbing",["stormwater","roof gutter","downpipe","rainhead","flashing","boundary trap"]],
  ["emp-wet-area","Wet-area water ingress / sealing","emporo","plumbing",["shower leak","water ingress","sealant","wet area","bath seal","epoxy grout"]],
  ["emb-door-window-hardware","Door and window hardware / adjustment","emoro","handyman",["door plane","door hinge","window roller","door closer","sliding door track","latch","striker"]],
  ["emb-cabinet-storage","Cabinetry, drawers and shelving","emoro","handyman",["cupboard hinge","drawer runner","cabinet door","shelf mount"]],
  ["emb-plaster-ceiling","Wall or ceiling patch and preparation","emoro","handyman",["plasterboard","wall hole","ceiling repair","patch sanding"]],
  ["emb-painting-area","Painting by room or measured area","emoro","handyman",["repaint wall","ceiling paint","paint trim","paint coats","square metre"]],
  ["emb-fence-replacement","Fence replacement and demolition","emoro","handyman",["timber paling","colorbond","fence removal","fence linear metre","fence height","gate installation"]],
  ["emb-floor-replacement","Flooring / tile replacement","emoro","handyman",["tile replacement","floorboard replacement","floor area","substrate","skirting replacement"]],
  ["emb-gutter-cleaning","Accessible gutter / downpipe cleaning","emoro","handyman",["gutter clearing","single storey","double storey","debris","gutter guard","roof access"]],
  ["emb-deck-external","Deck and external timber maintenance","emoro","handyman",["deck board","external trim","timber steps","outdoor rail"]],
  ["emb-sealant-replacement","Maintenance sealant replacement","emoro","handyman",["silicone","reseal window","reseal bath","vanity perimeter","sealant length"]],
  ["emb-safety-rectification","Rental safety minor rectification","emoro","handyman",["blind cord anchor","window restricter","latch repair","minor safety repairs"]],
  ["emb-lock-glazing-referral","Specialist locksmith / glazing referral","emoro","specialist_partner",["rekey","lockout","broken glass","glazier"]],
  ["emb-structural-referral","Structural or specialist assessment referral","emoro","specialist_partner",["beam assessment","structural crack","engineer referral"]],
  ["emp-visible-supply","Visible supply leak / pipe & valve repair","emporo","plumbing",["isolation valve","burst pipe","flexible hose","water supply leak"]],
  ["emp-fixture-drain","Fixture drain or trap service","emporo","plumbing",["bath waste","shower waste","sink drain","trap replacement"]],
  ["emp-pipe-replacement","Pipe or drainage replacement","emporo","plumbing",["stormwater replacement","sewer replacement","pipe length","excavation","boundary trap"]],
  ["emp-hot-water-replacement","Hot water replacement / unit and disposal","emporo","plumbing",["hot water install","hot water disposal","new hot water unit"]],
  ["emp-roof-drainage-repair","Roof drainage inspection / repair","emporo","plumbing",["gutter repair","downpipe replacement","roof flashing","roof drainage"]],
  ["emp-specialist-leak-referral","Specialist leak location / external quote","emporo","specialist_partner",["acoustic location","electronic leak location","concealed leak referral"]],

] as const;

/** Proposed internal search categories have no standard price. They cannot be issued as rates. */
export const initialServiceVersions: readonly ServiceVersion[] = [
  ...defaultServiceCatalogue.map((service):ServiceVersion=>({
    orgId:service.orgId,serviceId:service.serviceId,version:1,effectiveFrom:baselineDate,
    name:service.taxInvoiceWording,aliases:[service.priceListWording,service.quotationWording],
    catalogueBrand:service.business,trade:service.tradeCategory,active:service.active,public:true,
    rate:service.billingUnit==="indicative_range"?{kind:"indicative",minIncGstCents:withGst(service.indicativeRangeMinExGstCents!,service.gstApplicable).amountIncGstCents,maxIncGstCents:withGst(service.indicativeRangeMaxExGstCents!,service.gstApplicable).amountIncGstCents}:{kind:"timed",service},
    source:"Existing approved catalogue seed; verify effective date and rates before live activation",
  })),
  // Proposed effective date for offline validation only. Production installation requires a separately approved date.
  ...defaultServiceCatalogue.filter(service=>service.serviceId==="emp-plumb-general-first-hour").map((service):ServiceVersion=>({
    orgId:service.orgId,serviceId:service.serviceId,version:2,effectiveFrom:"2027-01-01",
    name:"General Plumbing Labour (30 mins Minimum)",aliases:["ordinary plumbing","general plumbing labour","standard hours","minor plumbing repair"],
    catalogueBrand:service.business,trade:service.tradeCategory,active:true,public:true,
    rate:{kind:"timed",service:{...service,priceListWording:"General Plumbing Labour (standard hours) — $150.00 incl. GST for the first 30 minutes; $30.00 incl. GST per additional 15 minutes. Materials and specialist services separate.",taxInvoiceWording:"General Plumbing Labour (30 mins Minimum)",standardRateExGstCents:13636,includedMinutes:30,incrementMinutes:15,additionalRateExGstCents:2727,additionalRateIncGstCents:3000}},
    source:"Owner-confirmed standard-hours tariff; candidate only, not installed or published",
  })),
  ...defaultServiceCatalogue.filter(service=>service.tradeCategory==="handyman").map((service):ServiceVersion=>({
    orgId:service.orgId,serviceId:service.serviceId,version:2,effectiveFrom:"2027-01-01",
    name:service.taxInvoiceWording,aliases:service.serviceId==="emb-handy-door-hardware"?["door hardware","gate lock","door lock","handyman repair"]:["handyman","maintenance labour","general repairs"],
    catalogueBrand:service.business,trade:service.tradeCategory,active:true,public:true,
    rate:{kind:"timed",service:{...service,actualTimeOnly:true,standaloneMinimum:{includedMinutes:60,standardRateExGstCents:splitInclusiveGst(12000).amountExGstCents},standardRateExGstCents:2000,includedMinutes:15,incrementMinutes:15,additionalRateExGstCents:2000,priceListWording:service.taxInvoiceWording+" — standalone first hour $120 incl. GST; subsequent 15 minutes $22 incl. GST. When combined with plumbing in one attendance, actual labour time $22 incl. GST per commenced 15 minutes, with no second minimum. Materials and special conditions separate.",quotationWording:service.quotationWording.replace("Charged at $80.00 per hour ex GST in 15-minute increments.","Standalone attendance: $109.09 ex GST ($120 incl. GST) first hour, then $20.00 per commenced 15 minutes. Combined with plumbing in the same attendance: $20.00 per commenced 15 minutes without a separate minimum.")}},
    source:"Owner-confirmed standalone and combined handyman time rates; candidate only, not published",
  })),
  ...quoteRequired.map(([serviceId,name,catalogueBrand,trade,aliases]):ServiceVersion=>({orgId:"oro",serviceId,version:1,effectiveFrom:baselineDate,name,aliases,catalogueBrand,trade,active:true,public:false,rate:{kind:"quote_required"},source:"Internal service category candidate; price not approved"})),
];

/** Select latest effective version, including retirement; NEVER fall back to older active rate. */
export function catalogueAsOf(rows:readonly ServiceVersion[],orgId:string,date:string):ServiceVersion[]{
  if(!orgId.trim()||!dateValid(date))throw new Error("Invalid catalogue scope or date.");
  const latest=new Map<string,ServiceVersion>();
  const versions=new Set<string>();
  for(const row of rows){
    if(row.orgId!==orgId)continue;
    if(!dateValid(row.effectiveFrom)||!Number.isSafeInteger(row.version)||row.version<1||!row.serviceId.trim())throw new Error("Invalid catalogue version.");
    const key=row.serviceId+":"+row.version;
    if(versions.has(key))throw new Error("Duplicate catalogue version.");
    versions.add(key);
    if(row.effectiveFrom>date)continue;
    const old=latest.get(row.serviceId);
    if(!old||row.effectiveFrom>old.effectiveFrom||row.effectiveFrom===old.effectiveFrom&&row.version>old.version)latest.set(row.serviceId,row);
  }
  return [...latest.values()].filter(x=>x.active).sort((a,b)=>a.name.localeCompare(b.name)||a.serviceId.localeCompare(b.serviceId));
}

/** Search suggestions only; selecting a result is always explicit. */
export function searchServices(rows:readonly ServiceVersion[],query:string):ServiceVersion[]{
  const words=tidy(query).split(" ").filter(Boolean);
  if(!words.length)return [...rows];
  return rows.filter(row=>{const hay=tidy([row.name,...row.aliases].join(" "));return words.every(word=>hay.includes(word));});
}

export function validateQuantity(raw:string,unit:QuantityUnit):number{
  if(!["each","linear_metre","square_metre","fixed"].includes(unit)||typeof raw!=="string"||!/^\d{1,5}(?:\.\d{1,3})?$/.test(raw.trim()))throw new Error("Enter a measured quantity with up to three decimal places.");
  const [whole,fraction=""]=raw.trim().split(".");
  const milli=Number(whole)*1000+Number(fraction.padEnd(3,"0"));
  if(milli<=0||(unit==="each"&&milli%1000!==0)||(unit==="fixed"&&milli!==1000))throw new Error("Invalid quantity for this unit.");
  return milli;
}

export type AttendanceSelection={
  attendanceId:string;
  serviceIds:readonly string[];
  plumbingMinutes?:number;
  handymanMinutes?:number;
  /** Legacy input only; never combine with classified material prices. */
  materialsCostExGstCents?:number;
  stockMaterialPriceExGstCents?:number;
  nonStockMaterialCostExGstCents?:number;
};
export type ItemSelection={serviceId:string;quantity:string};
export type CustomSelection={description:string;unit:QuantityUnit;quantity:string;rateExGstCents:number;gstApplicable:boolean;reason:string};
export type PriceSelection={orgId:string;billingEntity:Business;asOf:string;attendances:readonly AttendanceSelection[];items:readonly ItemSelection[];custom:readonly CustomSelection[]};
export type LibraryLine={label:string;serviceId?:string;version?:number;attendanceId?:string;unit?:QuantityUnit;quantityMilli?:number;rateExGstCents?:number;customReason?:string;amountExGstCents:number;gstCents:number;amountIncGstCents:number};
export type PriceSnapshot=MoneyTotals&{orgId:string;billingEntity:Business;asOf:string;lines:LibraryLine[];selectedVersions:ServiceVersion[];selection:PriceSelection};

function addQuantity(label:string,unit:QuantityUnit,quantity:string,rate:number,gst:boolean):LibraryLine{
  if(typeof gst!=="boolean")throw new Error("GST treatment must be explicit.");
  const milli=validateQuantity(quantity,unit);
  const amount=Math.round(cents(rate)*milli/1000);
  cents(amount);
  return {label,unit,quantityMilli:milli,rateExGstCents:rate,...withGst(amount,gst)};
}

/** Price only an explicitly chosen, valid catalogue snapshot. Quote-required/range never become a bill. */
export function priceLibrarySelection(input:PriceSelection,rows:readonly ServiceVersion[]=initialServiceVersions):PriceSnapshot {
  if(input.billingEntity!=="emoro"&&input.billingEntity!=="emporo")throw new Error("Invalid billing entity.");
  if(input.attendances.length>20||input.items.length>100||input.custom.length>50)throw new Error("Too many billing entries.");
  const available=catalogueAsOf(rows,input.orgId,input.asOf);
  const chosen=new Map<string,ServiceVersion>();
  const resolve=(id:string)=>{
    const row=available.find(x=>x.serviceId===id);
    if(!row)throw new Error("Unknown, inactive or out-of-scope service.");
    chosen.set(id,row);return row;
  };
  const lines:LibraryLine[]=[];
  const visitIds=new Set<string>();
  for(const visit of input.attendances){
    if(!visit.attendanceId.trim()||visitIds.has(visit.attendanceId))throw new Error("Each attendance must have a unique identity.");
    visitIds.add(visit.attendanceId);
    if(visit.serviceIds.length===0||new Set(visit.serviceIds).size!==visit.serviceIds.length)throw new Error("Select each attendance service once.");
    const items=visit.serviceIds.map(resolve);
    const catalogue=items.map(row=>{
      if(row.rate.kind!=="timed"||row.rate.service.serviceId!==row.serviceId||row.rate.service.orgId!==row.orgId||row.rate.service.tradeCategory!==row.trade)throw new Error("This service needs a separate confirmed price.");
      const service=row.rate.service;
      if(service.billingUnit!=="hour"||!service.sameVisitEligible||!service.active||service.standardRateExGstCents===null||service.additionalRateExGstCents===null||!Number.isSafeInteger(service.includedMinutes)||service.includedMinutes!<=0||!Number.isSafeInteger(service.incrementMinutes)||service.incrementMinutes<=0)throw new Error("Invalid timed tariff.");
      cents(service.standardRateExGstCents);cents(service.additionalRateExGstCents);
      if(service.actualTimeOnly!==undefined&&(service.actualTimeOnly!==true||row.trade!=="handyman"||service.includedMinutes!==service.incrementMinutes||service.standardRateExGstCents!==service.additionalRateExGstCents||service.additionalRateIncGstCents!==undefined))throw new Error("Invalid actual-time tariff.");
      if(service.standaloneMinimum!==undefined&&(!service.actualTimeOnly||!Number.isSafeInteger(service.standaloneMinimum.includedMinutes)||service.standaloneMinimum.includedMinutes<service.incrementMinutes||service.standaloneMinimum.includedMinutes%service.incrementMinutes!==0||cents(service.standaloneMinimum.standardRateExGstCents)<(service.standaloneMinimum.includedMinutes/service.incrementMinutes)*service.additionalRateExGstCents))throw new Error("Invalid standalone minimum.");
      if(service.additionalRateIncGstCents!==undefined&&(!service.gstApplicable||cents(service.additionalRateIncGstCents)===0||splitInclusiveGst(service.additionalRateIncGstCents).amountExGstCents!==service.additionalRateExGstCents))throw new Error("Invalid inclusive timed tariff.");
      return service;
    });
    for(const trade of ["plumbing","handyman"] as const){
      const group=catalogue.filter(service=>service.tradeCategory===trade);
      if(group.length>1&&group.some(service=>service.incrementMinutes!==group[0]!.incrementMinutes||service.gstApplicable!==group[0]!.gstApplicable||(service.additionalRateIncGstCents!==undefined)!==(group[0]!.additionalRateIncGstCents!==undefined)||service.actualTimeOnly!==group[0]!.actualTimeOnly||(service.actualTimeOnly===true&&(service.additionalRateExGstCents!==group[0]!.additionalRateExGstCents||service.standaloneMinimum?.includedMinutes!==group[0]!.standaloneMinimum?.includedMinutes||service.standaloneMinimum?.standardRateExGstCents!==group[0]!.standaloneMinimum?.standardRateExGstCents))))throw new Error("Selected tariffs have incompatible same-visit rules. Review separately.");
    }
    const plumbing=items.some(row=>row.trade==="plumbing");
    const handyman=items.some(row=>row.trade==="handyman");
    const checkMinutes=(needed:boolean,minutes:number|undefined)=>{
      if(needed&&(!Number.isSafeInteger(minutes)||minutes!<=0||minutes!>24*60)||!needed&&minutes!==undefined)throw new Error("Enter actual positive minutes for each selected trade only.");
    };
    checkMinutes(plumbing,visit.plumbingMinutes);checkMinutes(handyman,visit.handymanMinutes);
    const stock=visit.stockMaterialPriceExGstCents,nonStock=visit.nonStockMaterialCostExGstCents;
    const classified=stock!==undefined||nonStock!==undefined;
    if(classified&&visit.materialsCostExGstCents!==undefined)throw new Error("Choose classified stock/non-stock amounts or the legacy material amount, not both.");
    if(visit.materialsCostExGstCents!==undefined)cents(visit.materialsCostExGstCents);
    if(stock!==undefined)cents(stock);if(nonStock!==undefined)cents(nonStock);
    const priced=priceVisit({tasks:visit.serviceIds.map(serviceId=>({serviceId})),catalogue,plumbingOnSiteMinutes:visit.plumbingMinutes,handymanOnSiteMinutes:visit.handymanMinutes,materialsCostExGstCents:visit.materialsCostExGstCents});
    if(classified){
      if(stock)lines.push({label:"Stock materials supplied",attendanceId:visit.attendanceId,...withGst(stock)});
      if(nonStock){const sell=cents(nonStock+applyPercentCents(nonStock,MATERIALS_ALLOWANCE_PERCENT));lines.push({label:"Non-stock materials supplied (including procurement allowance)",attendanceId:visit.attendanceId,...withGst(sell)});}
    }
    for(const line of priced.lines){
      const base={label:line.label,amountExGstCents:line.amountExGstCents,gstCents:line.gstCents,amountIncGstCents:line.amountIncGstCents};
      if(line.kind==="materials")base.label="Materials"; // Internal cost/allowance is not customer wording.
      lines.push({...base,attendanceId:visit.attendanceId,...(line.serviceId?{serviceId:line.serviceId,version:chosen.get(line.serviceId)!.version}:{})});
    }
  }
  const itemIds=new Set<string>();
  for(const item of input.items){
    if(itemIds.has(item.serviceId))throw new Error("Combine repeated quantities for the same service.");
    itemIds.add(item.serviceId);
    const row=resolve(item.serviceId);
    if(row.rate.kind!=="quantity")throw new Error("This service does not have a confirmed unit price.");
    const line=addQuantity(row.name,row.rate.unit,item.quantity,row.rate.rateExGstCents,row.rate.gstApplicable);
    lines.push({...line,serviceId:row.serviceId,version:row.version});
  }
  for(const custom of input.custom){
    if(!custom.description.trim()||!custom.reason.trim()||custom.description.length>300||custom.reason.length>500)throw new Error("Custom prices require description and a reason.");
    lines.push({...addQuantity(custom.description.trim(),custom.unit,custom.quantity,custom.rateExGstCents,custom.gstApplicable),customReason:custom.reason.trim()});
  }
  if(!lines.length)throw new Error("Enter at least one confirmed billable item.");
  const subtotalExGstCents=lines.reduce((sum,l)=>sum+l.amountExGstCents,0);
  const gstCents=lines.reduce((sum,l)=>sum+l.gstCents,0);
  cents(subtotalExGstCents);cents(gstCents);cents(subtotalExGstCents+gstCents);
  return {orgId:input.orgId,billingEntity:input.billingEntity,asOf:input.asOf,lines,subtotalExGstCents,gstCents,totalIncGstCents:subtotalExGstCents+gstCents,selectedVersions:structuredClone([...chosen.values()]),selection:structuredClone(input)};
}

/** Public projection deliberately excludes costs, custom reasons, internal identifiers and snapshots. */
export function describeServiceRate(row:ServiceVersion){
 const dollar=(amount:number)=>"$"+centsToDollarString(amount);
  const rate=row.rate;
  const name=row.name.replace(/\s*\([^)]*minimum\)$/i,"").replace(/\s*\(indicative range[^)]*\)$/i,"");
  let wording:string;
  if(rate.kind==="timed"){
   const service=rate.service;
   if(service.standardRateExGstCents===null||service.additionalRateExGstCents===null||service.includedMinutes===null)throw new Error("Incomplete timed tariff.");
   const first=withGst(service.standardRateExGstCents,service.gstApplicable).amountIncGstCents;
   const extra=service.additionalRateIncGstCents??withGst(service.additionalRateExGstCents,service.gstApplicable).amountIncGstCents;
   const tax=service.gstApplicable?"incl. GST":"GST not applicable";
   wording=service.actualTimeOnly
    ? `${name} — ${service.standaloneMinimum?`Standalone attendance: ${dollar(withGst(service.standaloneMinimum.standardRateExGstCents,service.gstApplicable).amountIncGstCents)} ${tax} first ${service.standaloneMinimum.includedMinutes} minutes (minimum); ${dollar(extra)} ${tax} per additional ${service.incrementMinutes} minutes. Combined with plumbing: `:""}${dollar(extra)} ${tax} per commenced ${service.incrementMinutes} minutes${60%service.incrementMinutes===0?` (${dollar(extra*60/service.incrementMinutes)}/hour)`:""}; no separate minimum for combined work.`
    : `${name} — ${dollar(first)} ${tax} for the first ${service.includedMinutes} minutes (minimum); ${dollar(extra)} ${tax} per additional ${service.incrementMinutes} minutes.`;
  }else if(rate.kind==="quantity"){
   wording=`${name} — ${dollar(withGst(rate.rateExGstCents,rate.gstApplicable).amountIncGstCents)} ${rate.gstApplicable?"incl. GST":"GST not applicable"} / ${rate.unit.replace(/_/g," ")}`;
  }else if(rate.kind==="indicative"){
   wording=`${name} — indicative range ${dollar(rate.minIncGstCents)}–${dollar(rate.maxIncGstCents)} incl. GST; confirm the actual price before proceeding.`;
  }else wording="Quote required — no standard rate.";
  return {name,trade:row.trade,brand:row.catalogueBrand,wording};
}
export function publicServiceRates(rows:readonly ServiceVersion[]){
 return rows.filter(row=>row.active&&row.public&&row.rate.kind!=="quote_required").map(describeServiceRate);
}

/** Public-facing two-column amount table; no custom reason, raw costs, IDs or source. */
export function invoiceAmountTableRows(snapshot:PriceSnapshot):{description:string;amount:string;kind:"line"|"subtotal"|"gst"|"total"}[]{
 const currency=(n:number)=>n<0?"-$"+centsToDollarString(-n):"$"+centsToDollarString(n);
 const rows:{description:string;amount:string;kind:"line"|"subtotal"|"gst"|"total"}[]=snapshot.lines.map(line=>{
   let description=line.label;
   if(line.attendanceId&&snapshot.selection.attendances.length>1){
     const index=snapshot.selection.attendances.findIndex(v=>v.attendanceId===line.attendanceId);
     if(index<0)throw new Error("Attendance line does not match snapshot.");
     description="Attendance "+(index+1)+" — "+description;
   }
   if(line.quantityMilli!==undefined&&line.unit&&line.rateExGstCents!==undefined&&line.unit!=="fixed"){
     description+=" ("+(line.quantityMilli/1000)+" "+line.unit.replace(/_/g," ")+" @ "+currency(line.rateExGstCents)+")";
   }
   return {description,amount:currency(line.amountExGstCents),kind:"line"};
 });
 return [...rows,{description:"Subtotal (excl. GST):",amount:currency(snapshot.subtotalExGstCents),kind:"subtotal"},{description:"GST",amount:currency(snapshot.gstCents),kind:"gst"},{description:"TOTAL (incl. GST) — AMOUNT DUE:",amount:currency(snapshot.totalIncGstCents),kind:"total"}];
}
