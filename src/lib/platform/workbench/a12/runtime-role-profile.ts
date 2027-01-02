/** Isolated A12 profile contract. This does not open a connection. */
export const A12_ROLE_FLAG = 'PLATFORM_A12_RESTRICTED_RUNTIME_REQUIRED';
export const A12_ROLE_NAME = 'oro_a12_runtime';
export const A12_RESTRICTED_URL = 'A12_RESTRICTED_DATABASE_URL';
export type A12Env = Readonly<Record<string,string|undefined>>;
export type A12Profile = { mode:'legacy'; raw:string|undefined } | { mode:'restricted'; url:URL };
class A12ProfileError extends Error { constructor(){super('Workbench restricted database profile unavailable.');this.name='A12ProfileError'} }

/** Caller supplies the existing A11 canonical target validator, forcing the
 * explicitly selected restricted A12 URL into that validator. The legacy owner URL is
 * intentionally ignored whenever restricted mode is enabled. */
export function resolveA12RoleProfile(env:A12Env, validatePinnedTarget:(url:string)=>URL):A12Profile {
  const flag=env[A12_ROLE_FLAG];
  if(flag===undefined||flag===''||flag==='0')return {mode:'legacy',raw:env.A12_WORKBENCH_DATABASE_URL??env.PLATFORM_DATABASE_URL};
  if(flag!=='1')throw new A12ProfileError();
  const raw=env[A12_RESTRICTED_URL];
  if(!raw||!raw.trim())throw new A12ProfileError();
  let u:URL;
  try {u=validatePinnedTarget(raw.trim());} catch {throw new A12ProfileError();}
  if(!['postgres:','postgresql:'].includes(u.protocol)||u.hash||u.username!==A12_ROLE_NAME||!u.password||u.port&&u.port!=='5432')throw new A12ProfileError();
  const keys=[...u.searchParams.keys()];
  if(new Set(keys).size!==keys.length||keys.some(k=>!['sslmode','channel_binding'].includes(k))||u.searchParams.get('sslmode')!=='verify-full')throw new A12ProfileError();
  if(u.searchParams.has('channel_binding')&&!['require','prefer'].includes(u.searchParams.get('channel_binding')??''))throw new A12ProfileError();
  return {mode:'restricted',url:u};
}
