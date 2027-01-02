import {readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import type {Query} from '@/lib/jobs/queries';
import {n2LoopbackIdentity,readN2DatabaseIdentity} from '@/lib/platform/cutover/n2-formal-schema';
const sha=(s:string)=>createHash('sha256').update(s).digest('hex');
const specs={
 '084':{file:'084_a5_a13_schema_only.sql',wrapper:'682cfaab4e17e404758e17d0a45311cdc4074a699910a2b53de62a3546a44928',body:'79e08680ea3e3497cb675603db9d91799c3f126ced498226050130b9053ac87b',start:'-- Source:'},
 '085':{file:'085_a5_a13_permission_foundation.sql',wrapper:'10b40c7074f16004d474047ac8a0a2b679c5550e1c553d75e25a5f7ea549c084',body:'488fe288e1ee88d4e142766a0973651bd2802d9ed8ea511f69cc0f636bd29743',start:'-- Review body.'},
} as const;
/** Deliberately fixture-only: never expose the portable body without first proving the database is isolated. */
export async function reviewedFixtureSql(q:Query,id:keyof typeof specs){
 if(!n2LoopbackIdentity(await readN2DatabaseIdentity(q)))throw Error('Admission replay requires an isolated loopback fixture.');
 const s=specs[id],wrapper=readFileSync(new URL('../db/admission/'+s.file,import.meta.url),'utf8');
 if(sha(wrapper)!==s.wrapper)throw Error('Reviewed wrapper hash differs.');
 const a=wrapper.indexOf(s.start),b=wrapper.indexOf('DO $postflight$',a);if(a<0||b<a)throw Error('Reviewed body boundary unavailable.');
 const body=wrapper.slice(a,b).trimEnd()+'\n';if(sha(body)!==s.body)throw Error('Reviewed body hash differs.');
 return {body,postflight:wrapper.slice(b),wrapper};
}
export function fixtureRoleSql(sql:string,dispatcher:string,archiver:string){
 if(!/^wf_(?:writer|fixture)_[a-f0-9]{12,32}$/.test(dispatcher)||!/^a13_fixture_[a-f0-9]{12,32}$|^archive_fixture_[a-f0-9]{12,32}$/.test(archiver))throw Error('Fixture roles required.');
 return sql.replaceAll('oro_a5_dispatcher',dispatcher).replaceAll('oro_a13_archiver',archiver);
}
