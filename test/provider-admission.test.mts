import assert from 'node:assert/strict';
import test from 'node:test';
import {providerDatabaseUrl,attestProviderRuntime,attestIsolatedProviderPrincipal} from '@/lib/platform/integrations/provider-admission';
const endpoint='ep-floral-hill-a7fyjkwf.ap-southeast-2.aws.neon.tech';
const cal=`postgresql://oro_a5_dispatcher:fixture@${endpoint}/neondb?sslmode=verify-full`;
const arc=`postgresql://oro_a13_archiver:fixture@${endpoint}/neondb?sslmode=verify-full`;
const cenv={ORO_A5_DISPATCH_DATABASE_URL:cal,ORO_A5_DISPATCH_MODE:'manual-pilot',PLATFORM_WORKFLOW_RUNTIME_ENABLED:'1',PLATFORM_WORKFLOW_LEGACY_FENCE_REQUIRED:'1'};
const aenv={ORO_A13_ARCHIVE_DATABASE_URL:arc,ORO_A13_ARCHIVE_MODE:'manual-pilot'};
test('manual pilot credentials only: no missing mode or owner fallback',()=>{
 assert.equal(providerDatabaseUrl('calendar',cenv),cal);assert.equal(providerDatabaseUrl('archive',aenv),arc);
 for(const v of [undefined,'1','true','automatic',''])assert.equal(providerDatabaseUrl('calendar',{...cenv,ORO_A5_DISPATCH_MODE:v}),null);
 assert.equal(providerDatabaseUrl('calendar',{...cenv,PLATFORM_WORKFLOW_RUNTIME_ENABLED:'0'}),null);
 assert.equal(providerDatabaseUrl('calendar',{...cenv,PLATFORM_WORKFLOW_LEGACY_FENCE_REQUIRED:undefined}),null);
 assert.equal(providerDatabaseUrl('archive',{...aenv,ORO_A13_ARCHIVE_DATABASE_URL:undefined,DATABASE_URL:arc,PLATFORM_DATABASE_URL:arc}),null);
});
test('reject wrong host role database SSL and query options; explicit pooler accepted',()=>{
 for(const bad of [cal.replace('oro_a5_dispatcher','neondb_owner'),cal.replace(endpoint,'other.neon.tech'),cal.replace('/neondb','/wrong'),cal.replace('verify-full','require'),cal+'&sslmode=verify-full',cal+'&options=-c%20role=neondb_owner',cal+'#fragment',cal.replace(':fixture@','@'),cal.replace('/neondb',':5433/neondb')])assert.equal(providerDatabaseUrl('calendar',{...cenv,ORO_A5_DISPATCH_DATABASE_URL:bad}),null,bad);
 assert.equal(providerDatabaseUrl('archive',{...aenv,ORO_A13_ARCHIVE_DATABASE_URL:cal}),null);
 const pooler=arc.replace('ep-floral-hill-a7fyjkwf.','ep-floral-hill-a7fyjkwf-pooler.');assert.equal(providerDatabaseUrl('archive',{...aenv,ORO_A13_ARCHIVE_DATABASE_URL:pooler}),pooler);
});
test('runtime refuses wrong working database and fixture attestation refuses Neon',async()=>{
 const wrong: any=async()=>[{db:'neondb',project:'wrong',branch:'wrong',endpoint:'wrong'}];
 await assert.rejects(attestProviderRuntime(wrong,'calendar'),/admission denied/);
 const real: any=async()=>[{db:'neondb',host:'127.0.0.1',project:'holy-heart-67062063',branch:'br-soft-paper-a7pdzxfd',endpoint:'ep-floral-hill-a7fyjkwf'}];
 await assert.rejects(attestIsolatedProviderPrincipal(real,'calendar','wf_writer_'+'a'.repeat(32)),/admission denied/);
});
