import {Suspense} from 'react';
import {connection} from 'next/server';
import {cookies} from 'next/headers';
import {notFound} from 'next/navigation';
import {staffRole} from '@/lib/auth/session';
import {JOBS_COOKIE,readJobsSession} from '@/lib/jobs-app/session';
import {managedArchivePilot,managedCalendarPilot} from '@/lib/platform/integrations/manual-provider-runtime';
import {providerDatabaseUrl} from '@/lib/platform/integrations/provider-admission';
import {ManualProviderPanel} from '@/components/jobs/manual-provider-panel';
export default function Page(){return <Suspense fallback={<main className="p-4 text-sm text-neutral-600">Opening review…</main>}><ReviewPage/></Suspense>;}
async function ReviewPage(){
 await connection();
 if(process.env.ORO_MANUAL_PROVIDER_ENTRY!=='1')notFound();
 const session=await readJobsSession((await cookies()).get(JOBS_COOKIE)?.value);
 if(!session||staffRole(session.email)!=='owner')notFound();
 const archive=providerDatabaseUrl('archive')?managedArchivePilot(process.env):null;
 const calendar=providerDatabaseUrl('calendar')?managedCalendarPilot(process.env):null;
 if(!archive&&!calendar)notFound();
 return <main className="mx-auto max-w-xl p-4 flex flex-col gap-4"><h1 className="text-lg font-semibold">Manual provider review</h1>
  {calendar?<a className="rounded-xl border border-neutral-200 p-3 min-h-11 text-sm font-medium" href={'/jobs/job/'+calendar.jobId+'?business='+calendar.legalEntityId}>Open selected appointment in its job</a>:null}
  {archive?<ManualProviderPanel selection={{lane:'archive',business:archive.legalEntityId,selectionId:archive.selectionId}}/>:null}
 </main>;
}
