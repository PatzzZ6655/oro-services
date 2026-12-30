/** Offline list candidate: whole-row selection, never mix fields from sources.
 * False/partial provider results cannot masquerade as successful empty lists. */
type Brand="emoro"|"emporo";
type Row={id:string;business:Brand};
type Authority={job_id:string;business:Brand;phase:"prepared"|"hold"|"promoted";aliases:readonly string[]};
type Result<T>={complete:boolean;rows:readonly T[]};
const canonical=(v:string)=>{const id=v.toLowerCase().replace(/-/g,"");if(!/^[0-9a-f]{32}$/.test(id))throw Error("N2 list invalid identity");return id};
const hold=(v:string):never=>{throw Error("N2 list hold: "+v)};
export function n2ShadowList<T extends Row>(input:{business:Brand;legacy:Result<T>;neon:Result<T>;registry:Result<Authority>;legacyOwns:(row:T)=>boolean}):T[]{
 if(!input.registry.complete||!input.legacy.complete||!input.neon.complete)hold("incomplete_source");
 const db=new Map<string,T>(),old=new Map<string,T>(),identities=new Map<string,Authority>();
 const add=(m:Map<string,T>,r:T)=>{const id=canonical(r.id);if(r.business!==input.business||m.has(id))hold("cross_business_or_duplicate");m.set(id,r)};
 for(const row of input.neon.rows)add(db,row);
 for(const row of input.legacy.rows)add(old,row);
 for(const r of input.registry.rows){
  if(r.business!==input.business)hold("registry_brand");
  for(const id of [r.job_id,...r.aliases].map(canonical)){
   if(identities.has(id))hold("ambiguous_registry");
   identities.set(id,r);
  }
 }
 const result:T[]=[], seen=new Set<string>();
 for(const row of input.legacy.rows){
  const key=canonical(row.id),record=identities.get(key);
  if(record?.phase==="promoted"){
   const canonicalId=canonical(record.job_id),owned=db.get(canonicalId);
   if(!owned)hold("missing_promoted_row");
   if(!seen.has(canonicalId)){result.push(owned!);seen.add(canonicalId)}
   continue;
  }
  if(record&&(!input.legacyOwns(row)))hold("unpromoted_source_conflict");
  if(record&&canonical(record.job_id)!==key)hold("unpromoted_alias_requires_review");
  if(!seen.has(key)){const copy=db.get(key);if(input.legacyOwns(row))result.push(row);else if(copy)result.push(copy);else hold("missing_existing_neon_row");seen.add(key)}
 }
 for(const row of input.neon.rows){
  const key=canonical(row.id),record=identities.get(key);
  if(record?.phase==="promoted"&&canonical(record.job_id)===key&&!seen.has(key)){result.push(row);seen.add(key)}
  else if(!record&&!seen.has(key)&&!input.legacyOwns(row)){result.push(row);seen.add(key)}
 }
 for(const r of input.registry.rows)if(r.phase==="promoted"&&!seen.has(canonical(r.job_id)))hold("missing_promoted_row");
 return result;
}
