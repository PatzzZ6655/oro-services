import {archiveManifestHash,shaArchiveBytes,type ArchiveManifest} from "./archive-contract";
import type { DrivePilotPolicy, DrivePilotTransport, ManagedDrivePolicy } from "./drive-pilot";
import { archiveFilenameAllowed, isSensitiveDocument } from "./redact";

// A single synthetic, privately owned Drive pilot. No credentials, OAuth flow,
// default environment lookup, route, or production registration. The caller must
// independently establish the exact policy and admit the manifest/ledger.
const host = "https://www.googleapis.com";
const idShape = /^[A-Za-z0-9_-]{1,160}$/;
const maxBytes = 5 * 1024 * 1024;
const jsonLimit = 64 * 1024;
const metadataFields = "id,name,mimeType,parents,trashed,shared,ownedByMe,owners(permissionId),driveId,headRevisionId,size,appProperties,isAppAuthorized,capabilities(canDownload,canAddChildren)";
const permissionFields = "nextPageToken,permissions(id,type,role,deleted,allowFileDiscovery)";
const mimeTypes = ["application/octet-stream", "application/pdf", "text/plain", "image/jpeg", "image/png"];
const fail = () => new Error("Drive pilot transport rejected request");
function exactParams(url: URL, expected: Record<string,string>): boolean {
  const actual = [...url.searchParams.entries()];
  return actual.length === Object.keys(expected).length &&
    actual.every(([key,value]) => Object.hasOwn(expected,key) && expected[key]===value) &&
    new Set(actual.map(([key])=>key)).size===actual.length;
}
async function boundedBody(response: Response, limit: number): Promise<Uint8Array> {
  const length = response.headers.get("content-length");
  if (length !== null && (!/^\d+$/.test(length) || Number(length)>limit)) {
    await response.body?.cancel().catch(()=>undefined); throw fail();
  }
  const reader = response.body?.getReader();
  if (!reader) throw fail();
  const chunks: Uint8Array[] = [];
  let count=0;
  try {
    for (;;) {
      const next=await reader.read();
      if(next.done) break;
      count+=next.value.byteLength;
      if(count>limit){await reader.cancel().catch(()=>undefined);throw fail();}
      chunks.push(next.value);
    }
  } finally {reader.releaseLock();}
  const out=new Uint8Array(count);let offset=0;
  for(const chunk of chunks){out.set(chunk,offset);offset+=chunk.byteLength;}
  return out;
}
function verifyMultipart(body: Uint8Array | undefined, contentType: string | undefined, policy:DrivePilotPolicy, targetId:string,approved?:ArchiveManifest): void {
  const boundary=/^multipart\/related; boundary=(oro-a13-[a-f0-9]{36})$/.exec(contentType??"")?.[1];
  if (!boundary || !(body instanceof Uint8Array) || body.byteLength>maxBytes+16*1024) throw fail();
  const b=Buffer.from(body);
  const prefix=Buffer.from(`--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n`);
  const separator=Buffer.from(`\r\n--${boundary}\r\nContent-Type: `);
  const end=Buffer.from(`\r\n--${boundary}--\r\n`);
  if(!b.subarray(0,prefix.length).equals(prefix)||!b.subarray(-end.length).equals(end))throw fail();
  const pos=b.indexOf(separator,prefix.length);
  if(pos<0||pos-prefix.length>4096)throw fail();
  let meta:Record<string,unknown>;
  try {meta=JSON.parse(b.subarray(prefix.length,pos).toString("utf8"));}catch{throw fail();}
  if(!meta||Object.keys(meta).sort().join(",")!=="appProperties,id,mimeType,name,parents"||meta.id!==targetId||
      typeof meta.name!=="string"||!archiveFilenameAllowed(meta.name)||isSensitiveDocument(meta.name)||
      typeof meta.mimeType!=="string"||!mimeTypes.includes(meta.mimeType)||
      !Array.isArray(meta.parents)||meta.parents.length!==1||meta.parents[0]!==policy.targetFolderId)throw fail();
  const props=meta.appProperties as Record<string,unknown>|undefined;
  if(!props||Object.keys(props).join(",")!=="a13Manifest"||typeof props.a13Manifest!=="string"||!/^[a-f0-9]{64}$/.test(props.a13Manifest))throw fail();
  const header=Buffer.from(`${meta.mimeType}\r\n\r\n`);
  const start=pos+separator.length;
  if(!b.subarray(start,start+header.length).equals(header))throw fail();
  const payload=b.subarray(start+header.length,b.length-end.length);
  if(payload.length===0||payload.length>maxBytes||payload.includes(Buffer.from(`\r\n--${boundary}`)))throw fail();
  if(approved&&(meta.name!==approved.filename||meta.mimeType!==approved.mimeType||props.a13Manifest!==archiveManifestHash(approved)||payload.length!==approved.sizeBytes||shaArchiveBytes(payload)!==approved.sha256))throw fail();
}
function createBoundDriveHttp(input:{
  policy:DrivePilotPolicy;
  accessToken: string;
  // An already-reserved target may be inspected only; it cannot be created.
  recoveryTargetId?: string;
  fetchImpl?: typeof fetch;
  previewOnly?:boolean; approvedManifest?:ArchiveManifest;
}):DrivePilotTransport {
  const p=Object.freeze({...input.policy});
  const ids=[p.accountRootId,p.testRootId,p.sourceFolderId,p.targetFolderId,p.sourceObjectId];
  if(ids.some(x=>typeof x!=="string"||!idShape.test(x)||x==="root"||x==="generateIds")||new Set(ids).size!==ids.length||typeof p.accountId!=="string"||!idShape.test(p.accountId)||typeof p.rootMarker!=="string"||!/^[a-f0-9]{64}$/.test(p.rootMarker)||
     typeof input.accessToken!=="string"||!input.accessToken.trim()||/[\x00-\x20\x7f]/.test(input.accessToken))throw fail();
  const token=input.accessToken;
  const requestFetch=input.fetchImpl??fetch;
  const recovery=input.recoveryTargetId!==undefined;
  let target=input.recoveryTargetId??input.approvedManifest?.targetObjectId;
  if(target!==undefined&&(!idShape.test(target)||ids.includes(target)||target==="root"||target==="generateIds"))throw fail();
  let idRequested=false, postAttempted=false;
  return async request=>{
    if(typeof request.path!=="string"||!request.path.startsWith("/")||request.path.startsWith("//")||/[\\#%]/.test(request.path.split("?")[0]))throw fail();
    const url=new URL(request.path,host);
    if(url.origin!==host||url.hash||url.pathname!==request.path.split("?")[0])throw fail();
    const path=url.pathname;
    const permittedIds=new Set([...ids.slice(1),...(target?[target]:[])]);
    let media=false, generation=false;
    if(request.method==="GET"){
      if(request.body!==undefined||request.contentType!==undefined)throw fail();
      if(path==="/drive/v3/about"){
        if(!exactParams(url,{fields:"user(permissionId)"}))throw fail();
      }else if(path==="/drive/v3/files/generateIds"){
        if(target||idRequested||!exactParams(url,{count:"1",space:"drive",type:"files"}))throw fail();
        idRequested=true;generation=true;
      }else{
        const match=/^\/drive\/v3\/files\/([A-Za-z0-9_-]{1,160})(\/permissions)?$/.exec(path);
        if(!match||!permittedIds.has(match[1]))throw fail();
        if(match[2]){
          if(!exactParams(url,{fields:permissionFields,pageSize:"100"}))throw fail();
        }else if(exactParams(url,{alt:"media"})){
          if(match[1]!==p.sourceObjectId&&match[1]!==target)throw fail();
          media=true;
        }else if(!exactParams(url,{fields:metadataFields}))throw fail();
      }
    }else if(request.method==="POST"){
      if(recovery||input.previewOnly||!target||postAttempted||path!=="/upload/drive/v3/files"||
          !exactParams(url,{uploadType:"multipart",fields:"id",ignoreDefaultVisibility:"true"}))throw fail();
      verifyMultipart(request.body,request.contentType,p,target,input.approvedManifest);
      // Consume the only attempt even on timeout or an ambiguous provider result.
      postAttempted=true;
    }else throw fail();
    const headers=new Headers({Authorization:`Bearer ${token}`,Accept:media?"*/*":"application/json"});
    if(request.method==="POST")headers.set("Content-Type",request.contentType!);
    const response=await requestFetch(url,{method:request.method,headers,body:request.method==="POST"?Buffer.from(request.body!):undefined,redirect:"error",cache:"no-store",signal:AbortSignal.timeout(20_000)});
    if(response.redirected||response.type==="opaqueredirect")throw fail();
    if(!response.ok){await response.body?.cancel().catch(()=>undefined);return {status:response.status};}
    const bytes=await boundedBody(response,media?maxBytes:jsonLimit);
    if(media)return {status:response.status,bytes};
    if(!/^application\/json(?:;|$)/i.test(response.headers.get("content-type")??""))throw fail();
    let json:unknown;
    try{json=JSON.parse(new TextDecoder("utf-8",{fatal:true}).decode(bytes));}catch{throw fail();}
    if(generation){
      const found=(json as {ids?:unknown}|null)?.ids;
      if(!Array.isArray(found)||found.length!==1||typeof found[0]!=="string"||!idShape.test(found[0])||ids.includes(found[0])||found[0]==="root"||found[0]==="generateIds")throw fail();
      target=found[0];
    }
    return {status:response.status,json};
  };
}

/** Existing synthetic transport keeps its original one-shot restrictions. */
export function createDrivePilotHttp(input:{policy:DrivePilotPolicy;accessToken:string;recoveryTargetId?:string;fetchImpl?:typeof fetch}){return createBoundDriveHttp(input);}
/** Managed preview cannot POST. A separate reviewed execution/recovery uses the
 * exact preallocated ID and complete signed manifest, not a browser-supplied ID.
 * Caller must check approval and reserve in durable ledger before invoking create. */
export function createManagedDriveHttp(input:{policy:ManagedDrivePolicy;accessToken:string;fetchImpl:typeof fetch;mode:"preview"}|{policy:ManagedDrivePolicy;accessToken:string;fetchImpl:typeof fetch;mode:"execute"|"recover";approvedManifest:ArchiveManifest}){
 const {managedRootId,...rest}=input.policy;const policy={...rest,testRootId:managedRootId};
 if(input.mode==="preview")return createBoundDriveHttp({policy,accessToken:input.accessToken,fetchImpl:input.fetchImpl,previewOnly:true});
 const m=Object.freeze({...input.approvedManifest});
 if(m.orgId!==policy.orgId||m.legalEntityId!==policy.legalEntityId||m.scopeId!==policy.scopeId||m.sourceAccountId!==policy.accountId||m.targetAccountId!==policy.accountId||m.sourceObjectId!==policy.sourceObjectId||m.targetRootId!==managedRootId||m.targetFolderId!==policy.targetFolderId||m.sensitive!==false||typeof input.fetchImpl!=="function")throw fail();
 return createBoundDriveHttp({policy,accessToken:input.accessToken,fetchImpl:input.fetchImpl,...(input.mode==="recover"?{recoveryTargetId:m.targetObjectId}:{approvedManifest:m})});
}
