import test from 'node:test';
import assert from 'node:assert/strict';
import {A12_ROLE_FLAG,A12_RESTRICTED_URL,resolveA12RoleProfile} from '../src/lib/platform/workbench/a12/runtime-role-profile.ts';
const role='oro_a12_runtime',host='working.fixture.invalid',db='fixturedb';
const good=`postgres://${role}:fixturepass@${host}/${db}?sslmode=verify-full&channel_binding=require`;
const owner=`postgres://owner:fixturepass@${host}/${db}?sslmode=verify-full`;
const pinned=(raw:string)=>{const u=new URL(raw);if(u.hostname!==host||u.pathname!==`/${db}`)throw new Error('fixture target mismatch');return u};
const choose=(raw?:string,flag='1')=>resolveA12RoleProfile({[A12_ROLE_FLAG]:flag,[A12_RESTRICTED_URL]:raw,PLATFORM_DATABASE_URL:owner},pinned);
test('default-off uses original configured URL and does not invoke validator',()=>{assert.deepEqual(resolveA12RoleProfile({PLATFORM_DATABASE_URL:owner},()=>{throw Error('must not call')}),{mode:'legacy',raw:owner});assert.deepEqual(choose(good,'0'),{mode:'legacy',raw:owner});assert.deepEqual(resolveA12RoleProfile({A12_WORKBENCH_DATABASE_URL:good,[A12_RESTRICTED_URL]:'staged-invalid'},()=>{throw Error('must not call')}),{mode:'legacy',raw:good})});
test('restricted explicit URL accepted without owner fallback',()=>{let result=choose(good);assert.equal(result.mode,'restricted');if(result.mode==='restricted')assert.equal(result.url.username,role)});
for(const [name,raw] of [['missing',undefined],['empty','  '],['owner',owner],['wrong host',good.replace(host,'old.fixture.invalid')],['wrong db',good.replace(db,'other')],['missing password',good.replace(':fixturepass','')],['ssl downgrade',good.replace('verify-full','require')],['override',good+'&user=owner'],['duplicate SSL',good+'&sslmode=verify-full'],['duplicate channel binding',good+'&channel_binding=require'],['channel downgrade',good.replace('channel_binding=require','channel_binding=disable')],['fragment',good+'#other'],['wrong port',good.replace(host,host+':1234')],['wrong protocol',good.replace('postgres:','https:')],['encoded role alias',good.replace(role,'oro_a12_%72untime')]] as const){test('restricted mode rejects '+name,()=>assert.throws(()=>choose(raw),/profile unavailable/))}
test('enabled never reuses existing legacy A12 variable',()=>assert.throws(()=>resolveA12RoleProfile({[A12_ROLE_FLAG]:'1',A12_WORKBENCH_DATABASE_URL:good},pinned),/profile unavailable/));
test('unknown flag never silently falls back',()=>assert.throws(()=>choose(good,'true'),/profile unavailable/));
test('safe error never includes credentials',()=>{const bad=good.replace(host,'old.fixture.invalid');assert.throws(()=>choose(bad),(err:unknown)=>err instanceof Error&&!err.message.includes('fixturepass')&&!err.message.includes('old.fixture.invalid'))});
