/** N2 isolated policy for a verified historical event belonging to the
 * original legal entity. A historical event is never a live appointment. */
export type CalendarReference={jobId:string;eventId:string;eventBusiness:"emoro"|"emporo";currentBusiness:"emoro"|"emporo";endedAt:string;attendeeCount:number;evidenceSha256:string};
const validId=(id:string)=>/^[0-9a-f]{32}$/.test(id);
export function classifyN2CalendarReference(input:{reference:CalendarReference|null;jobId:string;business:"emoro"|"emporo";storedEventId:string;scheduledAt:string|null;now:string}){
 const ref=input.reference;
 if(!ref)return {kind:"ordinary" as const};
 const end=Date.parse(ref.endedAt),now=Date.parse(input.now);
 if(!validId(ref.jobId)||ref.jobId!==input.jobId||input.business!==ref.currentBusiness||ref.eventBusiness===ref.currentBusiness||!ref.eventId||!Number.isFinite(end)||!Number.isFinite(now)||end>=now||ref.attendeeCount!==0||!(/^[0-9a-f]{64}$/.test(ref.evidenceSha256)))return {kind:"hold" as const,reason:"unverified_historical_reference"};
 if(input.storedEventId!==ref.eventId)return {kind:"hold" as const,reason:"historical_pointer_changed_requires_review"};
 const next=input.scheduledAt?Date.parse(input.scheduledAt):NaN;
 if(input.scheduledAt&&!Number.isFinite(next))return {kind:"hold" as const,reason:"schedule_unverified"};
 if(Number.isFinite(next)&&next>now)return {kind:"hold" as const,reason:"new_schedule_requires_distinct_approved_event"};
 return {kind:"historical" as const,eventId:ref.eventId,calendarBusiness:ref.eventBusiness,mayMutate:false};
}
