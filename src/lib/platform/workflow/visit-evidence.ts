import type { Query } from "@/lib/jobs/queries";
import type { Business } from "@/lib/jobs-app/types";

/** Legacy schema is single-organisation. Do not call this adapter for a SaaS tenant. */
export type LegacyJobScope = { orgId: string; business: Business; jobId: string };
export type LegacyVisitRow = { id:string; job_id:string; position:number|null; visit_date:string|null; visit_time:string|null; event_id:string|null; inactive:boolean|null };
export type LegacyDepartureRow = { job_id:string; notion_visit_id:string|null; departed_at:string|null };
export type LegacyLeaveRow = { job_id:string; visit_id:string; left_at:string|null; outcome:string|null };
export type LegacyBookingRow = { id:string; job_id:string; org_id:string; business:string; legal_entity_id:string; status:string; scheduled_start:string|null; revoked_at:string|null; first_notification_sent_at:string|null };
export type LegacyVisitSnapshot = { job_id:string; business:Business; scheduled_at:string|null; completed_at:string|null; status:string|null; visits:LegacyVisitRow[]; departures:LegacyDepartureRow[]; leaves:LegacyLeaveRow[]; bookings:LegacyBookingRow[] };
export type LegacyVisitLoad = { kind:"available"; snapshot:LegacyVisitSnapshot } | { kind:"hold"; reason:"unsupported_scope"|"unavailable"|"ambiguous_job"|"invalid_evidence" };
export function legacyJobKey(id:string):string {
 if(typeof id!=="string")return "";
 const s=id.trim().toLowerCase();
 return /^(?:[a-f0-9]{32}|[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12})$/.test(s)?s.replace(/-/g,""):"";
}
function sameJob(id: string, key:string) { return Boolean(key) && legacyJobKey(id)===key; }
/** Fixed, single snapshot SELECT, no credentials, no SQL-building inputs, no provider calls.
 * Caller must supply already-authorised, database-bound query and identity. Not a route,
 * not an authority resolver, not a write tool. Deliberately no fallback on read errors.
 * Do not remove legacy inactive rows: they may hold the only historical visit link. */
export const LEGACY_VISIT_SNAPSHOT_SQL = `SELECT j.notion_id AS job_id,j.business,j.status,j.scheduled_at,j.completed_at,
 (SELECT coalesce(jsonb_agg(jsonb_build_object('id',v.id,'job_id',v.job_id,'position',v.position,'visit_date',v.visit_date,'visit_time',v.visit_time,'event_id',v.event_id,'inactive',v.inactive)),'[]'::jsonb) FROM platform.job_visits v WHERE lower(replace(v.job_id,'-',''))=$1) AS visits,
 (SELECT coalesce(jsonb_agg(jsonb_build_object('job_id',d.job_id,'notion_visit_id',d.notion_visit_id,'departed_at',d.departed_at)),'[]'::jsonb) FROM platform.departures d WHERE lower(replace(d.job_id,'-',''))=$1) AS departures,
 (SELECT coalesce(jsonb_agg(jsonb_build_object('job_id',l.job_id,'visit_id',l.visit_id,'left_at',l.left_at,'outcome',l.outcome)),'[]'::jsonb) FROM platform.leaves l WHERE lower(replace(l.job_id,'-',''))=$1) AS leaves,
 (SELECT coalesce(jsonb_agg(jsonb_build_object('id',b.id,'job_id',b.job_id,'org_id',b.org_id,'business',b.business,'legal_entity_id',b.legal_entity_id,'status',b.status,'scheduled_start',b.scheduled_start,'revoked_at',b.revoked_at,'first_notification_sent_at',b.first_notification_sent_at)),'[]'::jsonb) FROM platform.booking_cards b WHERE lower(replace(b.job_id,'-',''))=$1 AND b.org_id=$2) AS bookings
 FROM platform.jobs j WHERE lower(replace(j.notion_id,'-',''))=$1 LIMIT 2`;
export async function readLegacyVisitSnapshot(query:Query, scope:LegacyJobScope):Promise<LegacyVisitLoad> {
 const key=legacyJobKey(scope.jobId);
 if(scope.orgId!=="oro"||!key||!["emoro","emporo"].includes(scope.business))return {kind:"hold",reason:"unsupported_scope"};
 let rows:LegacyVisitSnapshot[];
 try { rows=await query<LegacyVisitSnapshot>(LEGACY_VISIT_SNAPSHOT_SQL,[key,scope.orgId]); }
 catch { return {kind:"hold",reason:"unavailable"}; }
 if(rows.length!==1)return {kind:"hold",reason:"ambiguous_job"};
 const row=rows[0]!;
 if(!sameJob(row.job_id,key)||row.business!==scope.business||
 !Array.isArray(row.visits)||!Array.isArray(row.departures)||!Array.isArray(row.leaves)||!Array.isArray(row.bookings)||
 [...row.visits,...row.departures,...row.leaves,...row.bookings].some(v=>!v||!sameJob(v.job_id,key))||
 row.bookings.some(b=>b.org_id!==scope.orgId||b.business!==scope.business||b.legal_entity_id!==scope.business))
   return {kind:"hold",reason:"invalid_evidence"};
 return {kind:"available",snapshot:row};
}
