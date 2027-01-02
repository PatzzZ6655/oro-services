import { randomBytes } from "node:crypto";
import { archiveFilenameAllowed, archiveNamesPermitted, isSensitiveDocument } from "@/lib/platform/sweep/redact";
import { archiveManifestHash, shaArchiveBytes, type ArchiveCopy, type ArchiveManifest, type ArchiveProvider, type ArchiveSourceIdentity, type ArchiveTarget } from "@/lib/platform/sweep/archive-contract";

/** Isolated binary-file pilot only. No fetch implementation, credentials, OAuth,
 * runtime route, or automatic retry is supplied. A future approved transport
 * must use a single authenticated account, fixed Google endpoints, bounded
 * responses, no redirects, and one HTTP attempt for each POST. */
export type DrivePilotTransport = (request: Readonly<{
  method: "GET" | "POST";
  path: string;
  contentType?: string;
  body?: Uint8Array;
}>) => Promise<Readonly<{ status: number; json?: unknown; bytes?: Uint8Array }>>;
export type DrivePilotPolicy = Readonly<{
  orgId: string; legalEntityId: string; scopeId: string;
  accountId: string; // verified Drive user.permissionId, not an email hint
  accountRootId: string; // parent returned by creation with no parents, not an object to read
  rootMarker: string; // unique app-private marker recorded at controlled root creation
  testRootId: string; sourceFolderId: string; targetFolderId: string;
  sourceObjectId: string; // explicitly selected synthetic binary, never a scan
}>;
/** Managed profile stays separate from the proven synthetic root. First pilot is one non-sensitive binary. */
export type ManagedDrivePolicy=Readonly<Omit<DrivePilotPolicy,"testRootId"|"legalEntityId">&{managedRootId:string;legalEntityId:"emoro"|"emporo"}>;
const folderMime = "application/vnd.google-apps.folder";
const maxBytes = 5 * 1024 * 1024;
const driveId = /^[A-Za-z0-9_-]{1,160}$/;
const digest = /^[a-f0-9]{64}$/;
const fields = "id,name,mimeType,parents,trashed,shared,ownedByMe,owners(permissionId),driveId,headRevisionId,size,appProperties,isAppAuthorized,capabilities(canDownload,canAddChildren)";
function record(x: unknown): Record<string,unknown> {
  if (!x || typeof x !== "object" || Array.isArray(x)) throw new Error("Drive pilot returned invalid metadata");
  return x as Record<string,unknown>;
}
function id(x: unknown): string {
  if (typeof x !== "string" || !driveId.test(x)) throw new Error("Drive pilot invalid object identifier");
  return x;
}
function requireValid(p: DrivePilotPolicy): void {
  const ids = [p.accountId,p.accountRootId,p.testRootId,p.sourceFolderId,p.targetFolderId,p.sourceObjectId];
  for (const x of ids) id(x);
  if(typeof p.rootMarker!=="string"||!digest.test(p.rootMarker)||ids.slice(1).some(x=>x==="root"||x==="generateIds"))throw new Error("Drive pilot provisioning identity invalid");
  if (new Set(ids.slice(1)).size !== ids.length-1) throw new Error("Drive pilot paths must be distinct");
  if (![p.orgId,p.legalEntityId,p.scopeId].every(x=>typeof x==="string"&&/^[A-Za-z0-9_.:@-]{1,160}$/.test(x))) throw new Error("Invalid pilot scope");
}
function oneParent(f: Record<string,unknown>, expected: string): boolean {
  return Array.isArray(f.parents) && f.parents.length === 1 && f.parents[0] === expected;
}
/** The caller creates this folder with NO parents (Google places it in My Drive),
 * requests the exact metadata fields, and binds the returned parent and ID before use.
 * The marker is a fresh 256-bit nonce recorded by the trusted provisioning caller,
 * not derived from a user-supplied folder name or an existing folder selection. */
export function proveDrivePilotRootProvision(value:unknown,accountId:string,rootMarker:string):{testRootId:string;accountRootId:string} {
  const f=record(value);
  if(typeof rootMarker!=="string"||!digest.test(rootMarker)||f.mimeType!==folderMime||typeof f.name!=="string"||!f.name.startsWith("ORO synthetic A13 ")||
    f.isAppAuthorized!==true||f.trashed!==false||f.shared!==false||f.ownedByMe!==true||f.driveId||
    !Array.isArray(f.owners)||f.owners.length!==1||record(f.owners[0]).permissionId!==accountId||
    record(f.appProperties).a13PilotRoot!==rootMarker||!Array.isArray(f.parents)||f.parents.length!==1||
    record(f.capabilities).canAddChildren!==true) throw new Error("Drive app-created root proof mismatch");
  const testRootId=id(f.id),accountRootId=id(f.parents[0]);
  if(testRootId===accountRootId||["root","generateIds"].some(v=>v===testRootId||v===accountRootId)) throw new Error("Drive root identity mismatch");
  return {testRootId,accountRootId};
}
export function proveManagedDriveRootProvision(value:unknown,policy:ManagedDrivePolicy):{testRootId:string;accountRootId:string}{
 const f=record(value),props=record(f.appProperties);
 if(!digest.test(policy.rootMarker)||f.mimeType!==folderMime||f.name!==(policy.legalEntityId==="emoro"?"ORO Emoro Archive":"ORO Emporo Archive")||f.isAppAuthorized!==true||f.trashed!==false||f.shared!==false||f.ownedByMe!==true||f.driveId||!Array.isArray(f.owners)||f.owners.length!==1||record(f.owners[0]).permissionId!==policy.accountId||props.a13ManagedRoot!==policy.rootMarker||props.a13LegalEntity!==policy.legalEntityId||props.a13PilotRoot!==undefined||!Array.isArray(f.parents)||f.parents.length!==1||record(f.capabilities).canAddChildren!==true)throw new Error("Drive managed root proof mismatch");
 const testRootId=id(f.id),accountRootId=id(f.parents[0]);
 if(testRootId===accountRootId||["root","generateIds"].some(v=>v===testRootId||v===accountRootId))throw new Error("Drive managed root identity mismatch");
 return {testRootId,accountRootId};
}
function query(path:string,params:Record<string,string>):string {return `${path}?${new URLSearchParams(params).toString()}`;}
function metadataPath(objectId:string):string{return query(`/drive/v3/files/${id(objectId)}`,{fields});}
function hashPrivateBoundary(p:DrivePilotPolicy,managed=false):string {
  // This hash is produced only after readback proves the fixed single-owner
  // account/root/parent/permission layout, not from user-supplied metadata.
  return shaArchiveBytes(new TextEncoder().encode(JSON.stringify(managed?["drive-managed-v1",p.orgId,p.legalEntityId,p.scopeId,p.accountId,p.accountRootId,p.testRootId,p.rootMarker,p.sourceFolderId,p.targetFolderId,"owner-only"]:["drive-private-pilot-v2",p.accountId,p.accountRootId,p.testRootId,p.rootMarker,p.sourceFolderId,p.targetFolderId,"owner-only"])));
}
function fileCopyFields(m:ArchiveManifest,f:Record<string,unknown>):ArchiveCopy {
  const props=record(f.appProperties);
  return {objectId:id(f.id),filename:String(f.name),targetAccountId:m.targetAccountId,targetRootId:m.targetRootId,targetFolderId:m.targetFolderId,
    mimeType:String(f.mimeType),sharingSha256:m.sharingSha256,marker:typeof props.a13Manifest==="string"?props.a13Manifest:"",parents:Array.isArray(f.parents)?f.parents as string[]:[],trashed:f.trashed!==false,appProperties:props as Record<string,string>};
}

function boundedDriveProvider(transport:DrivePilotTransport, policy:DrivePilotPolicy, managed?:ManagedDrivePolicy): ArchiveProvider & { prepareTarget():Promise<ArchiveTarget>; generateTargetId():Promise<string>; previewManifest(filename:string):Promise<ArchiveManifest> } {
  const p=Object.freeze({...policy});requireValid(p);
  async function json(path:string):Promise<Record<string,unknown>> {
    const r=await transport({method:"GET",path});if(r.status!==200)throw new Error("Drive pilot read failed");return record(r.json);
  }
  async function file(objectId:string):Promise<Record<string,unknown>> {
    const f=await json(metadataPath(objectId));if(f.id!==objectId)throw new Error("Drive object identity mismatch");return f;
  }
  async function ownerOnly(objectId:string,f:Record<string,unknown>):Promise<void> {
    if (f.trashed!==false || f.shared!==false || f.ownedByMe!==true || f.driveId || (managed && f.isAppAuthorized!==true)
      || !Array.isArray(f.owners) || f.owners.length!==1 || record(f.owners[0]).permissionId!==p.accountId) throw new Error("Drive object is not private owned content");
    const permissions=await json(query(`/drive/v3/files/${id(objectId)}/permissions`,{fields:"nextPageToken,permissions(id,type,role,deleted,allowFileDiscovery)",pageSize:"100"}));
    if (permissions.nextPageToken || !Array.isArray(permissions.permissions) || permissions.permissions.length!==1) throw new Error("Drive sharing boundary could not be proven");
    const owner=record(permissions.permissions[0]);if(owner.id!==p.accountId || owner.type!=="user" || owner.role!=="owner" || owner.deleted===true || owner.allowFileDiscovery===true)throw new Error("Drive sharing boundary is not owner-only");
  }
  async function privateFolder(idValue:string,parent:string,addChildren:boolean):Promise<void> {
    const f=await file(idValue);await ownerOnly(idValue,f);
    if(f.mimeType!==folderMime || !oneParent(f,parent) || (addChildren && record(f.capabilities).canAddChildren!==true))throw new Error("Drive test folder ancestry or write capability mismatch");
  }
  async function prepareTarget():Promise<ArchiveTarget> {
    const about=await json(query("/drive/v3/about",{fields:"user(permissionId)"}));if(record(about.user).permissionId!==p.accountId)throw new Error("Drive account mismatch");
    // drive.file does not grant access to the user's pre-existing My Drive root.
    // Verify only the app-created anchor, its recorded parent and private ACL.
    const root=await file(p.testRootId),proof=managed?proveManagedDriveRootProvision(root,managed):proveDrivePilotRootProvision(root,p.accountId,p.rootMarker);
    if(proof.accountRootId!==p.accountRootId||proof.testRootId!==p.testRootId)throw new Error("Drive pilot root moved");
    await ownerOnly(p.testRootId,root);
    await privateFolder(p.sourceFolderId,p.testRootId,false);await privateFolder(p.targetFolderId,p.testRootId,true);
    return {orgId:p.orgId,legalEntityId:p.legalEntityId,scopeId:p.scopeId,sourceAccountId:p.accountId,targetAccountId:p.accountId,targetRootId:p.testRootId,targetFolderId:p.targetFolderId,sharingSha256:hashPrivateBoundary(p,!!managed)};
  }
  async function inspectTarget(m:ArchiveManifest):Promise<ArchiveTarget> {
    if(m.orgId!==p.orgId || m.legalEntityId!==p.legalEntityId || m.scopeId!==p.scopeId || m.sourceAccountId!==p.accountId || m.targetAccountId!==p.accountId
      || m.sourceObjectId!==p.sourceObjectId || m.targetRootId!==p.testRootId || m.targetFolderId!==p.targetFolderId || m.targetObjectId===m.sourceObjectId
      || !["application/octet-stream","application/pdf","text/plain","image/jpeg","image/png"].includes(m.mimeType)
      || !archiveFilenameAllowed(m.filename) || !archiveFilenameAllowed(m.sourceFilename) || !archiveNamesPermitted(m.sourceFilename, m.filename, m.sensitive)
      || isSensitiveDocument(m.filename) || isSensitiveDocument(m.sourceFilename) || m.sensitive!==false
      || !digest.test(m.sha256) || !Number.isSafeInteger(m.sizeBytes) || m.sizeBytes<1 || m.sizeBytes>maxBytes)throw new Error("Drive manifest outside synthetic pilot scope");
    id(m.targetObjectId);id(m.sourceRevision);const t=await prepareTarget();if(t.sharingSha256!==m.sharingSha256)throw new Error("Drive sharing fingerprint changed");return t;
  }
  async function downloadHead(f:Record<string,unknown>,objectId:string,revision:string,size:number):Promise<Uint8Array> {
    if(f.headRevisionId!==revision || Number(f.size)!==size || record(f.capabilities).canDownload!==true)throw new Error("Drive binary revision or size mismatch");
    // Google Drive can refuse revisions.get alt=media for unpinned blob revisions.
    // Read only the current head, without changing keepForever or the source.
    // Callers must re-attest headRevisionId/size/name/private ancestry after
    // the read, and archiveOnce verifies the admitted SHA-256 over the bytes.
    id(revision);
    const r=await transport({method:"GET",path:query(`/drive/v3/files/${id(objectId)}`,{alt:"media"})});
    if(r.status!==200 || !(r.bytes instanceof Uint8Array) || r.bytes.length!==size)throw new Error("Drive binary read failed");return new Uint8Array(r.bytes);
  }
  async function copyMetadata(m:ArchiveManifest,marker:string):Promise<Record<string,unknown>> {
    const f=await file(m.targetObjectId);await ownerOnly(m.targetObjectId,f);
    if(f.name!==m.filename || f.mimeType!==m.mimeType || !oneParent(f,p.targetFolderId) || Number(f.size)!==m.sizeBytes || record(f.appProperties).a13Manifest!==marker)throw new Error("Drive copied object metadata mismatch");
    return f;
  }
  async function sourceSnapshot(m:ArchiveManifest){
      await inspectTarget(m);const f=await file(m.sourceObjectId);await ownerOnly(m.sourceObjectId,f);
      if(f.mimeType!==m.mimeType || !oneParent(f,p.sourceFolderId) || String(f.mimeType).startsWith("application/vnd.google-apps."))throw new Error("Source is not the selected private binary");
      const sourceFilename=typeof f.name==="string"?f.name:"";
      if(sourceFilename!==m.sourceFilename || !archiveNamesPermitted(sourceFilename, m.filename, m.sensitive) || isSensitiveDocument(sourceFilename))throw new Error("Source filename is outside synthetic pilot scope");
      if(f.headRevisionId!==m.sourceRevision)throw new Error("Drive binary revision or size mismatch");
      return {identity:{sourceAccountId:p.accountId,sourceObjectId:m.sourceObjectId,sourceRevision:m.sourceRevision,mimeType:m.mimeType,sourceFilename},metadata:f};
  }
  async function generateTargetId(){await prepareTarget();const r=await json(query("/drive/v3/files/generateIds",{count:"1",space:"drive",type:"files"}));if(!Array.isArray(r.ids)||r.ids.length!==1)throw new Error("Drive generated ID missing");const target=id(r.ids[0]);if([p.accountRootId,p.testRootId,p.sourceFolderId,p.targetFolderId,p.sourceObjectId].includes(target))throw new Error("Drive generated existing pilot ID");return target;}
  return {
    prepareTarget,generateTargetId,
    async previewManifest(filename:string){
      if(!managed||!archiveFilenameAllowed(filename)||isSensitiveDocument(filename))throw new Error("Managed Drive preview denied");
      const target=await prepareTarget(),f=await file(p.sourceObjectId);await ownerOnly(p.sourceObjectId,f);
      const sourceFilename=typeof f.name==="string"?f.name:"",mimeType=String(f.mimeType),sizeBytes=Number(f.size),sourceRevision=id(f.headRevisionId);
      if(!oneParent(f,p.sourceFolderId)||!["application/octet-stream","application/pdf","text/plain","image/jpeg","image/png"].includes(mimeType)||!archiveNamesPermitted(sourceFilename,filename,false)||isSensitiveDocument(sourceFilename)||!Number.isSafeInteger(sizeBytes)||sizeBytes<1||sizeBytes>maxBytes)throw new Error("Managed Drive source preview denied");
      const bytes=await downloadHead(f,p.sourceObjectId,sourceRevision,sizeBytes);const after=await file(p.sourceObjectId);await ownerOnly(p.sourceObjectId,after);
      if(after.name!==sourceFilename||after.headRevisionId!==sourceRevision||after.mimeType!==mimeType||Number(after.size)!==sizeBytes||!oneParent(after,p.sourceFolderId))throw new Error("Managed source changed during preview");
      return {...target,sourceObjectId:p.sourceObjectId,sourceRevision,targetObjectId:await generateTargetId(),mimeType,sizeBytes,sha256:shaArchiveBytes(bytes),sourceFilename,filename,sensitive:false};
    },
    inspectTarget,
    async inspectSource(m){return (await sourceSnapshot(m)).identity;},
    async readSource(m){
      // The immediately preceding snapshot checked the exact source metadata,
      // scope and ACL. Use it for this one read; never cache across operations.
      const {identity:before,metadata:f}=await sourceSnapshot(m);
      const bytes=await downloadHead(f,m.sourceObjectId,m.sourceRevision,m.sizeBytes);const again=await file(m.sourceObjectId);await ownerOnly(m.sourceObjectId,again);
      if(again.name!==m.sourceFilename || again.headRevisionId!==m.sourceRevision || again.mimeType!==m.mimeType || !oneParent(again,p.sourceFolderId) || Number(again.size)!==m.sizeBytes)throw new Error("Source changed while reading");
      return {...before,bytes};},
    async createOnly(m,marker,bytes){
      // sourceSnapshot checks the complete target boundary immediately
      // before the source snapshot. Do not repeat that identical nested read.
      await sourceSnapshot(m);
      if(marker!==archiveManifestHash(m) || bytes.length!==m.sizeBytes || shaArchiveBytes(bytes)!==m.sha256 || !digest.test(marker))throw new Error("Drive copy manifest mismatch");
      const boundary=`oro-a13-${randomBytes(18).toString("hex")}`;
      const metadata={id:m.targetObjectId,name:m.filename,mimeType:m.mimeType,parents:[p.targetFolderId],appProperties:{a13Manifest:marker}};
      const body=Buffer.concat([Buffer.from(`--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${JSON.stringify(metadata)}\r\n--${boundary}\r\nContent-Type: ${m.mimeType}\r\n\r\n`),Buffer.from(bytes),Buffer.from(`\r\n--${boundary}--\r\n`)]);
      // Exactly one create with pre-generated ID. A conflict, timeout or lost
      // response becomes unknown at the contract level; no update or retry.
      const r=await transport({method:"POST",path:query("/upload/drive/v3/files",{uploadType:"multipart",fields:"id",ignoreDefaultVisibility:"true"}),contentType:`multipart/related; boundary=${boundary}`,body});
      if((r.status!==200 && r.status!==201) || record(r.json).id!==m.targetObjectId)throw new Error("Drive create result not confirmed");
      await inspectTarget(m);
      const sourceAfter=await file(m.sourceObjectId);await ownerOnly(m.sourceObjectId,sourceAfter);
      if(sourceAfter.name!==m.sourceFilename || sourceAfter.headRevisionId!==m.sourceRevision || sourceAfter.mimeType!==m.mimeType || !oneParent(sourceAfter,p.sourceFolderId) || Number(sourceAfter.size)!==m.sizeBytes)throw new Error("Original source changed during pilot copy");
      return fileCopyFields(m,await copyMetadata(m,marker));},
    async readCopy(m,expected){await inspectTarget(m);const marker=archiveManifestHash(m);
      if(expected.objectId!==m.targetObjectId || expected.marker!==marker)throw new Error("Drive recovery object does not match reserved ID");
      // Read actual provider metadata rather than echoing the expectations.
      const f=await copyMetadata(m,marker);const revision=id(f.headRevisionId);
      const bytes=await downloadHead(f,m.targetObjectId,revision,m.sizeBytes);const again=await copyMetadata(m,marker);
      if(again.headRevisionId!==revision)throw new Error("Drive copy changed while reading");
      // Includes a fresh target boundary and source ACL after binary readback.
      await sourceSnapshot(m);
      return {...fileCopyFields(m,again),bytes};},
  };
}

export function createDrivePilot(transport:DrivePilotTransport,policy:DrivePilotPolicy){return boundedDriveProvider(transport,policy);}
export function createManagedDrivePilot(transport:DrivePilotTransport,policy:ManagedDrivePolicy){
 const managed=Object.freeze({...policy});const {managedRootId,...rest}=managed;
 return boundedDriveProvider(transport,{...rest,testRootId:managedRootId},managed);
}
