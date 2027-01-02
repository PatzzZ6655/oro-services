import type {CalendarDispatchPlan} from "./calendar-dispatch-plan";
type Slot=NonNullable<CalendarDispatchPlan["slot"]>;
export type GoogleCalendarSlot=
 | {kind:"all_day";start:{date:string};end:{date:string}}
 | {kind:"timed";start:{dateTime:string;timeZone:"Australia/Melbourne"};end:{dateTime:string;timeZone:"Australia/Melbourne"}}
 | {kind:"review";reason:"invalid_date"|"appointment_window"|"ambiguous_or_nonexistent_local_time"|"invalid_time"};
const zone="Australia/Melbourne" as const;
const formatter=new Intl.DateTimeFormat("en-AU",{timeZone:zone,year:"numeric",month:"2-digit",day:"2-digit",hour:"2-digit",minute:"2-digit",hourCycle:"h23"});
const local=(stamp:number)=>{
 const p=Object.fromEntries(formatter.formatToParts(new Date(stamp)).map(x=>[x.type,x.value]));
 return p.year+"-"+p.month+"-"+p.day+"T"+p.hour+":"+p.minute;
};
/** Isolated projection: date-only remains all-day, exact time is not silently
 * changed on DST boundaries, and a broad appointment window is not a clock
 * booking. Its display policy must be confirmed before production dispatch. */
export function projectCalendarSlot(slot:Slot):GoogleCalendarSlot{
 const date=slot.date,time=slot.time;
 if(slot.timeZone!==zone||!/^\d{4}-\d{2}-\d{2}$/.test(date)||!Number.isFinite(Date.parse(date))||new Date(date+"T00:00:00Z").toISOString().slice(0,10)!==date)
  return {kind:"review",reason:"invalid_date"};
 if(time===""){
  const next=new Date(Date.parse(date+"T00:00:00Z")+86400000).toISOString().slice(0,10);
  return {kind:"all_day",start:{date},end:{date:next}};
 }
 if(time==="morning"||time==="afternoon")return {kind:"review",reason:"appointment_window"};
 if(!/^([01]\d|2[0-3]):[0-5]\d$/.test(time))return {kind:"review",reason:"invalid_time"};
 // Probe both sides of Melbourne's modern DST transition. Validate the
 // actual local round-trip; nonexistent or duplicated 02:xx must be reviewed.
 const naive=Date.parse(date+"T"+time+":00Z");
 const candidates=[10,11].map(h=>naive-h*3600000).filter(ms=>local(ms)===date+"T"+time);
 if(candidates.length!==1)return {kind:"review",reason:"ambiguous_or_nonexistent_local_time"};
 const start=candidates[0]!;
 return {kind:"timed",start:{dateTime:new Date(start).toISOString(),timeZone:zone},end:{dateTime:new Date(start+3600000).toISOString(),timeZone:zone}};
}
