import test from 'node:test';import assert from 'node:assert/strict';
import {sealManualProviderApproval,verifyManualProviderApproval,type ManualProviderApproval} from '@/lib/platform/integrations/manual-provider-approval';
const secret='fixture-only-local-approval-key-32-plus';const now=1_800_000_000_000;
const p:ManualProviderApproval={lane:'calendar',action:'execute',actor:'operator@example.test',orgId:'fixture-org',legalEntityId:'emoro',scopeId:'fixture-job',candidateSha256:'a'.repeat(64)};
test('manual approval matches exact actor, scope, operation and expiry',()=>{
 const t=sealManualProviderApproval(p,secret,now);assert.ok(verifyManualProviderApproval(t,p,secret,now+1));
 for(const q of [{...p,actor:'other@example.test'},{...p,legalEntityId:'emporo'},{...p,scopeId:'other-job'},{...p,action:'recover' as const},{...p,lane:'archive' as const},{...p,candidateSha256:'b'.repeat(64)}])assert.equal(verifyManualProviderApproval(t,q,secret,now+1),false);
 assert.equal(verifyManualProviderApproval(t,p,secret,now-1),false);assert.equal(verifyManualProviderApproval(t,p,secret,now+300000),false);assert.equal(verifyManualProviderApproval(t,p,'different-fixture-key-32-bytes-plus',now+1),false);
});
test('reject tampered signed data, noncanonical encoding and malformed identity',()=>{
 const t=sealManualProviderApproval(p,secret,now);const [data,sig]=t.split('.');
 assert.equal(verifyManualProviderApproval(`${data!.slice(0,-1)}A.${sig}`,p,secret,now+1),false);
 assert.equal(verifyManualProviderApproval(`${data}=.${sig}`,p,secret,now+1),false);
 assert.equal(verifyManualProviderApproval(t+'.x',p,secret,now+1),false);
 assert.throws(()=>sealManualProviderApproval({...p,actor:'Operator@example.test'},secret,now),/denied/);
 assert.throws(()=>sealManualProviderApproval(p,'short',now),/denied/);
});
