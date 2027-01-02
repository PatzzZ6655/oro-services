import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {stripTypeScriptTypes} from 'node:module';
import {readFileSync} from 'node:fs';
const root=new URL('../src/lib/platform/workbench/a12/',import.meta.url).pathname;
const moduleFor=(path)=>new vm.SourceTextModule(stripTypeScriptTypes(readFileSync(root+path,'utf8'),{mode:'strip'}),{identifier:path});
const mock=(exports)=>new vm.SyntheticModule(Object.keys(exports),function(){for(const [k,v] of Object.entries(exports))this.setExport(k,v)});
class StoreUnavailable extends Error{constructor(disabled=false){super('storage unavailable');this.disabled=disabled;}}
const good='postgres://oro_a12_runtime:fixture@working.fixture.invalid/neondb?sslmode=verify-full';
const owner='postgres://owner:fixture@working.fixture.invalid/neondb?sslmode=verify-full';
const flag='PLATFORM_A12_RESTRICTED_RUNTIME_REQUIRED';
async function loadRuntime({ready=true}={}){
 const events=[];const base=async()=>[];const tx=async()=>[];let runner;
 const mods={
 '@/lib/platform/persistent-links/runtime':mock({openA11PersistentQuery:async(env)=>{events.push(['legacy',env.A11_LINK_DATABASE_URL]);return base;},a11DatabaseUrl:(env)=>{events.push(['validate']);const u=new URL(env.A11_LINK_DATABASE_URL);if(u.hostname!=='working.fixture.invalid'||u.pathname!=='/neondb')throw Error('bad target');return u;},A11_PERSISTENCE_FLAG:'LINK_FLAG',A11StorageUnavailable:StoreUnavailable}),
 '@/lib/platform/quotes/online/formal-pdf/schema':mock({formalPdfSchemaReady:async(q)=>{events.push(['formal',q]);return ready}}),
 '@/lib/platform/invoices/query-transaction':mock({runQueryTransaction:async(q,fn)=>{assert.equal(q,base);return fn(tx)},attachQueryTransaction:(q,run)=>{runner=run;return q}}),
 './schema':mock({a12Enabled:(e)=>e.A12==='1',a12SchemaStatus:async(q)=>{events.push(['schema',q]);return 'ready'}}),
 '@/lib/platform/cutover/flags':mock({neonOnlyOn:e=>e.NEON==='1',notionExitGuardOn:e=>e.EXIT==='1'}),
 './runtime-role-profile':moduleFor('runtime-role-profile.ts'),
 './runtime-scoped':mock({openA12ScopedQuery:async(url)=>{events.push(['scoped',url.username]);return base}}),
 };
 const runtime=moduleFor('runtime.ts');await runtime.link(async spec=>{if(!(spec in mods))throw Error('unexpected dependency '+spec);return mods[spec]});await runtime.evaluate();return {fn:runtime.namespace.openA12Query,events,runner:()=>runner,tx};
}
const enabled={A12:'1',NEON:'1',EXIT:'1',PLATFORM_DATABASE_URL:owner};
test('default-off retains original owner compatibility selector and readiness',async()=>{const m=await loadRuntime();await m.fn(enabled);assert.deepEqual(m.events[0],['legacy',owner]);await m.runner()(async q=>assert.equal(q,m.tx));assert.ok(m.events.some(e=>e[0]==='schema'&&e[1]===m.tx))});
test('explicit restricted path invokes dedicated scoped opener only',async()=>{const m=await loadRuntime();await m.fn({...enabled,[flag]:'1',A12_RESTRICTED_DATABASE_URL:good});assert.deepEqual(m.events[0],['validate']);assert.deepEqual(m.events[1],['scoped','oro_a12_runtime']);assert.ok(!m.events.some(e=>e[0]==='legacy'))});
test('explicit scoped misconfiguration cannot fall back',async()=>{for(const raw of [undefined,owner,good.replace('working','old')]){const m=await loadRuntime();await assert.rejects(m.fn({...enabled,[flag]:'1',A12_RESTRICTED_DATABASE_URL:raw}),/storage unavailable/);assert.ok(!m.events.some(e=>e[0]==='legacy'||e[0]==='scoped'))}});
test('feature and exit gates are preserved before any connection',async()=>{for(const k of ['A12','NEON','EXIT']){const m=await loadRuntime();await assert.rejects(m.fn({...enabled,[k]:'0',[flag]:'1',A12_RESTRICTED_DATABASE_URL:good}),/storage unavailable/);assert.deepEqual(m.events,[])}});
test('failed formal catalog readiness fails closed',async()=>{const m=await loadRuntime({ready:false});await assert.rejects(m.fn({...enabled,[flag]:'1',A12_RESTRICTED_DATABASE_URL:good}),/storage unavailable/);assert.ok(!m.events.some(e=>e[0]==='legacy'))});
async function loadScoped(){const events=[];let principal=true;let run;
 class FakePool{constructor(options){events.push(['newPool',options.connectionString]);}on(){}async query(txt,args){events.push(['raw',txt]);return {rows:[]}}async connect(){events.push(['connect']);return {release(){events.push(['release'])}}}}
 const tx=async(q)=>{events.push(['tx-sql',q]);return []};
 const mods={'server-only':mock({}),pg:mock({default:{Pool:FakePool}}),'@/lib/platform/invoices/query-transaction':mock({attachQueryTransaction:(q,r)=>{run=r;return q},withPgClientTransaction:async(_c,fn)=>fn(tx)}),'@/lib/platform/persistent-links/runtime':mock({assertA11LiveTarget:async(q)=>{assert.equal(q,tx);events.push(['target'])},A11StorageUnavailable:StoreUnavailable}),'./runtime-principal':mock({assertA12RuntimePrincipal:async(q)=>{assert.equal(q,tx);events.push(['principal']);if(!principal)throw Error('fixture rejected principal')}}),'./runtime-scoped-tx':mock({markA12ScopedTransaction:q=>{assert.equal(q,tx);events.push(['mark'])}})};
 const m=moduleFor('runtime-scoped.ts');await m.link(async spec=>{if(!(spec in mods))throw Error('unexpected dependency '+spec);return mods[spec]});await m.evaluate();return{fn:m.namespace.openA12ScopedQuery,run:()=>run,events,setPrincipal:v=>principal=v};}
test('scoped opener attests live target and role on initial pinned connection, tx reattests and marks only after both',async()=>{const m=await loadScoped();await m.fn(new URL(good));await m.run()(async()=>{m.events.push(['application'])});const names=m.events.map(e=>e[0]);assert.deepEqual(names,['newPool','connect','target','principal','release','connect','tx-sql','tx-sql','target','principal','mark','application','release']);});
test('role failure never hands application an admitted transaction',async()=>{const m=await loadScoped();await m.fn(new URL(good));m.setPrincipal(false);await assert.rejects(m.run()(async()=>m.events.push(['application'])),/fixture rejected principal/);assert.ok(!m.events.some(e=>e[0]==='mark'||e[0]==='application'));assert.equal(m.events.at(-1)[0],'release')});
test('credential drift refuses rather than reusing owner or closing shared pool',async()=>{const m=await loadScoped();await m.fn(new URL(good));await assert.rejects(m.fn(new URL(good.replace(':fixture@',':different@'))),/storage unavailable/);assert.equal(m.events.filter(x=>x[0]==='newPool').length,1)});
test('standalone read reattests the same pinned client rather than pool.query',async()=>{const m=await loadScoped();const query=await m.fn(new URL(good));await query('SELECT synthetic');const names=m.events.map(e=>e[0]);assert.deepEqual(names,['newPool','connect','target','principal','release','connect','tx-sql','tx-sql','target','principal','tx-sql','release']);assert.equal(m.events.at(-2)[1],'SELECT synthetic');});
test('drift after opening denies standalone read before application query',async()=>{const m=await loadScoped();const query=await m.fn(new URL(good));m.setPrincipal(false);await assert.rejects(query('SELECT synthetic'),/fixture rejected principal/);assert.ok(!m.events.some(e=>e[1]==='SELECT synthetic'||e[0]==='raw'));assert.equal(m.events.at(-1)[0],'release');});
