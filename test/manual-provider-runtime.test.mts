import test from 'node:test';
import assert from 'node:assert/strict';
import {managedArchivePilot,managedCalendarPilot,managedProviderToken,manualProviderRuntime} from '@/lib/platform/integrations/manual-provider-runtime';
const calendar={selectionId:'fixture-selection',business:'emoro',jobId:'a'.repeat(32),visitId:'v1',intentId:'i1',calendarId:'fixture@group.calendar.google.com',ownerEmail:'owner@example.test',marker:'b'.repeat(64)};
const archive={selectionId:'fixture-archive',business:'emporo',scopeId:'scope-1',filename:'fixture.txt',accountId:'owner-id',accountRootId:'account-root',rootMarker:'c'.repeat(64),managedRootId:'app-root',sourceFolderId:'source-folder',targetFolderId:'target-folder',sourceObjectId:'source-file'};
test('manual selections are exact, separate company profiles and reject root aliases, extra fields and noncanonical job',()=>{
 const c=managedCalendarPilot({ORO_A5_MANUAL_SELECTION:JSON.stringify(calendar)});assert.equal(c?.policy.calendarSummary,'ORO Emoro Visits');
 assert.equal(managedCalendarPilot({ORO_A5_MANUAL_SELECTION:JSON.stringify({...calendar,calendarId:'primary'})}),null);
 assert.equal(managedCalendarPilot({ORO_A5_MANUAL_SELECTION:JSON.stringify({...calendar,jobId:'bad'})}),null);
 assert.equal(managedCalendarPilot({ORO_A5_MANUAL_SELECTION:JSON.stringify({...calendar,orgId:'other'})}),null);
 const a=managedArchivePilot({ORO_A13_MANUAL_SELECTION:JSON.stringify(archive)});assert.equal(a?.policy.legalEntityId,'emporo');
 for(const overrides of [{sourceObjectId:'root'},{targetFolderId:archive.sourceFolderId},{targetAccountId:'other'},{business:'other'}])assert.equal(managedArchivePilot({ORO_A13_MANUAL_SELECTION:JSON.stringify({...archive,...overrides})}),null);
});
test('credential exchange refuses legacy refresh, exact scopes only and never passes redirects',async()=>{
 let calls=0;
 const f=(scope:string):typeof fetch=>async (url,init)=>{calls++;assert.equal(String(url),'https://oauth2.googleapis.com/token');assert.equal(init?.redirect,'error');return Response.json({access_token:'fixture-token',scope,expires_in:3600,token_type:'Bearer'});};
 const auth={ORO_A13_GOOGLE_CLIENT_ID:'fixture-id',ORO_A13_GOOGLE_CLIENT_SECRET:'fixture-secret',ORO_A13_GOOGLE_REFRESH_TOKEN:'fixture-refresh'};
 await assert.rejects(managedProviderToken('archive',{GOOGLE_DRIVE_REFRESH_TOKEN:'fixture-legacy'},f('https://www.googleapis.com/auth/drive.file')));assert.equal(calls,0);
 assert.equal(await managedProviderToken('archive',auth,f('https://www.googleapis.com/auth/drive.file')),'fixture-token');
 await assert.rejects(managedProviderToken('archive',auth,f('https://www.googleapis.com/auth/drive.file https://www.googleapis.com/auth/drive')));
 await assert.rejects(managedProviderToken('archive',auth,f('')));
});
test('real runtime gate is off by default and never opens a provider request',async()=>{
 let calls=0;
 const runtime=manualProviderRuntime({},async()=>{calls++;throw Error('No network expected')});
 const r=await runtime(new Request('https://fixture.example.test/jobs/api/provider-review',{method:'POST',headers:{origin:'https://fixture.example.test','content-type':'application/json'},body:'{}'}));
 assert.equal(r.status,503);assert.equal(calls,0);
});
