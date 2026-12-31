import { escapeDriveQuery } from "@/lib/reports/paths";
import { cleanJobId } from "@/lib/jobs-app/webhooks";
import {
  attachPhotoFile,
  emptyPhotoBook,
  parsePhotoBook,
  photoFolderName,
  type PhotoBook,
} from "@/lib/jobs-app/photo-book";
import type { Business } from "@/lib/jobs-app/types";

const TOKEN_URL = "https://oauth2.googleapis.com/token";
const FILES_URL = "https://www.googleapis.com/drive/v3/files";
const UPLOAD_URL = "https://www.googleapis.com/upload/drive/v3/files";
const photoApp = "oro-photos";
const rootName = "ORO Before-After";
const bookName = "before-after.json";

type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

/** Drive folders store oroJobId with the hyphens removed. Make's job id still has them. */
export function photoJobId(value: string): string {
  const cleaned = cleanJobId(value) ?? "";
  return cleaned.replace(/-/g, "");
}

export function photoDriveConfigured(): boolean {
  const client = process.env.GOOGLE_CLIENT_ID?.trim() ?? "";
  const secret = process.env.GOOGLE_CLIENT_SECRET?.trim() ?? "";
  const refresh = process.env.GOOGLE_DRIVE_REFRESH_TOKEN?.trim() ?? "";
  return client.length > 0 && secret.length > 0 && refresh.length > 20;
}

function folderQuery(name: string, parentId: string): string {
  return [
    `name = '${escapeDriveQuery(name)}'`,
    "mimeType = 'application/vnd.google-apps.folder'",
    "trashed = false",
    `appProperties has { key='oroApp' and value='${photoApp}' }`,
    `'${escapeDriveQuery(parentId)}' in parents`,
  ].join(" and ");
}

async function driveFetch(token: string, url: string, init: RequestInit | undefined, call: FetchLike): Promise<Response> {
  const headers = new Headers(init?.headers);
  headers.set("Authorization", `Bearer ${token}`);
  headers.set("Accept", "application/json");
  return call(url, { ...init, headers, cache: "no-store" });
}

async function accessToken(call: FetchLike): Promise<string> {
  const body = new URLSearchParams({
    client_id: process.env.GOOGLE_CLIENT_ID?.trim() ?? "",
    client_secret: process.env.GOOGLE_CLIENT_SECRET?.trim() ?? "",
    refresh_token: process.env.GOOGLE_DRIVE_REFRESH_TOKEN?.trim() ?? "",
    grant_type: "refresh_token",
  });
  const response = await call(TOKEN_URL, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded", Accept: "application/json" },
    body,
    cache: "no-store",
  });
  if (!response.ok) throw new Error("Google Drive isn't connected.");
  const json = (await response.json()) as { access_token?: unknown };
  if (typeof json.access_token !== "string") throw new Error("Google Drive isn't connected.");
  return json.access_token;
}

async function findFolder(token: string, name: string, parentId: string, call: FetchLike): Promise<string | null> {
  const params = new URLSearchParams({
    q: folderQuery(name, parentId),
    pageSize: "1",
    fields: "files(id)",
    spaces: "drive",
  });
  const response = await driveFetch(token, `${FILES_URL}?${params}`, undefined, call);
  if (!response.ok) throw new Error("The photo folder could not be opened.");
  const json = (await response.json()) as { files?: { id?: string }[] };
  return json.files?.[0]?.id ?? null;
}

async function createFolder(token: string, name: string, parentId: string, extra: Record<string, string>, call: FetchLike): Promise<string> {
  const response = await driveFetch(token, `${FILES_URL}?fields=id`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      name,
      mimeType: "application/vnd.google-apps.folder",
      parents: [parentId],
      appProperties: { oroApp: photoApp, oroFolder: "1", ...extra },
    }),
  }, call);
  if (!response.ok) throw new Error("The photo folder could not be opened.");
  const json = (await response.json()) as { id?: string };
  if (!json.id) throw new Error("The photo folder could not be opened.");
  return json.id;
}

async function rootFolder(token: string, call: FetchLike): Promise<string> {
  const params = new URLSearchParams({
    q: `name = '${rootName}' and mimeType = 'application/vnd.google-apps.folder' and trashed = false and appProperties has { key='oroApp' and value='${photoApp}' } and 'root' in parents`,
    pageSize: "1",
    fields: "files(id)",
    spaces: "drive",
  });
  const response = await driveFetch(token, `${FILES_URL}?${params}`, undefined, call);
  if (!response.ok) throw new Error("The photo folder could not be opened.");
  const json = (await response.json()) as { files?: { id?: string }[] };
  if (json.files?.[0]?.id) return json.files[0].id;
  return createFolder(token, rootName, "root", {}, call);
}

async function findJobFolder(token: string, jobId: string, call: FetchLike): Promise<string | null> {
  const id = photoJobId(jobId);
  if (!id) return null;
  const params = new URLSearchParams({
    q: `mimeType = 'application/vnd.google-apps.folder' and trashed = false and appProperties has { key='oroApp' and value='${photoApp}' } and appProperties has { key='oroJobId' and value='${escapeDriveQuery(id)}' }`,
    pageSize: "1",
    fields: "files(id)",
    spaces: "drive",
  });
  const found = await driveFetch(token, `${FILES_URL}?${params}`, undefined, call);
  if (!found.ok) throw new Error("The photo folder could not be opened.");
  const json = (await found.json()) as { files?: { id?: string }[] };
  return json.files?.[0]?.id ?? null;
}

async function jobFolder(token: string, jobId: string, title: string, call: FetchLike): Promise<string> {
  const id = photoJobId(jobId);
  const existingJob = await findJobFolder(token, id, call);
  if (existingJob) return existingJob;
  const rootId = await rootFolder(token, call);
  const base = photoFolderName(title);
  const taken = await findFolder(token, base, rootId, call);
  const name = taken ? photoFolderName(`${base} ${id.slice(0, 8)}`) : base;
  return createFolder(token, name, rootId, { oroJobId: id }, call);
}

function multipart(metadata: unknown, media: Uint8Array, mime: string): { body: Uint8Array; contentType: string } {
  const boundary = "oro_photo_boundary";
  const head = `--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${JSON.stringify(metadata)}\r\n--${boundary}\r\nContent-Type: ${mime}\r\n\r\n`;
  const tail = `\r\n--${boundary}--`;
  const encoder = new TextEncoder();
  const headBytes = encoder.encode(head);
  const tailBytes = encoder.encode(tail);
  const body = new Uint8Array(headBytes.length + media.length + tailBytes.length);
  body.set(headBytes, 0);
  body.set(media, headBytes.length);
  body.set(tailBytes, headBytes.length + media.length);
  return { body, contentType: `multipart/related; boundary=${boundary}` };
}

async function findClientFile(token: string, folderId: string, clientId: string, call: FetchLike): Promise<string | null> {
  if (!/^[A-Za-z0-9-]{8,80}$/.test(clientId)) return null;
  const params = new URLSearchParams({
    q: [
      "trashed = false",
      `'${escapeDriveQuery(folderId)}' in parents`,
      `appProperties has { key='oroClientId' and value='${escapeDriveQuery(clientId)}' }`,
    ].join(" and "),
    pageSize: "1",
    fields: "files(id)",
    spaces: "drive",
  });
  const response = await driveFetch(token, `${FILES_URL}?${params}`, undefined, call);
  if (!response.ok) throw new Error("The photo could not be saved.");
  const json = (await response.json()) as { files?: { id?: string }[] };
  return json.files?.[0]?.id ?? null;
}

async function uploadBytes(
  token: string,
  parentId: string,
  name: string,
  mime: string,
  bytes: Uint8Array,
  call: FetchLike,
  clientId = "",
): Promise<string> {
  const appProperties: Record<string, string> = { oroApp: photoApp, oroKind: "before-after" };
  if (clientId) appProperties.oroClientId = clientId;
  const payload = multipart({ name, mimeType: mime, parents: [parentId], appProperties }, bytes, mime);
  const response = await driveFetch(token, `${UPLOAD_URL}?uploadType=multipart&fields=id`, {
    method: "POST",
    headers: { "Content-Type": payload.contentType },
    body: Buffer.from(payload.body),
  }, call);
  if (!response.ok) throw new Error("The photo could not be saved.");
  const json = (await response.json()) as { id?: string };
  if (!json.id) throw new Error("The photo could not be saved.");
  return json.id;
}

async function findBookFile(token: string, folderId: string, call: FetchLike): Promise<string | null> {
  const params = new URLSearchParams({
    q: `name = '${bookName}' and trashed = false and '${escapeDriveQuery(folderId)}' in parents`,
    pageSize: "1",
    fields: "files(id)",
    spaces: "drive",
  });
  const response = await driveFetch(token, `${FILES_URL}?${params}`, undefined, call);
  if (!response.ok) throw new Error("The photo list could not be opened.");
  const json = (await response.json()) as { files?: { id?: string }[] };
  return json.files?.[0]?.id ?? null;
}

async function writeBookFile(token: string, folderId: string, book: PhotoBook, call: FetchLike): Promise<void> {
  const bytes = new TextEncoder().encode(JSON.stringify(book));
  const existing = await findBookFile(token, folderId, call);
  if (!existing) {
    await uploadBytes(token, folderId, bookName, "application/json", bytes, call);
    return;
  }
  const response = await driveFetch(token, `${UPLOAD_URL}/${encodeURIComponent(existing)}?uploadType=media`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: Buffer.from(bytes),
  }, call);
  if (!response.ok) throw new Error("The photo list could not be saved.");
}

export async function loadPhotoBook(
  business: Business,
  jobId: string,
  title: string,
  fetchImpl?: FetchLike,
): Promise<PhotoBook> {
  if (!photoDriveConfigured()) throw new Error("Google Drive isn't connected.");
  const id = photoJobId(jobId);
  const call = fetchImpl ?? globalThis.fetch;
  const token = await accessToken(call);
  const folderId = await findJobFolder(token, id, call);
  if (!folderId) return emptyPhotoBook(business, id, title);
  const fileId = await findBookFile(token, folderId, call);
  if (!fileId) return emptyPhotoBook(business, id, title);
  const response = await driveFetch(token, `${FILES_URL}/${encodeURIComponent(fileId)}?alt=media`, undefined, call);
  if (!response.ok) throw new Error("The photo list could not be opened.");
  const parsed = parsePhotoBook(await response.json().catch(() => null), { business, jobId: id });
  return parsed ?? emptyPhotoBook(business, id, title);
}

export async function savePhotoBook(book: PhotoBook, fetchImpl?: FetchLike): Promise<void> {
  if (!photoDriveConfigured()) throw new Error("Google Drive isn't connected.");
  const call = fetchImpl ?? globalThis.fetch;
  const token = await accessToken(call);
  const folderId = await jobFolder(token, photoJobId(book.jobId), book.title, call);
  await writeBookFile(token, folderId, book, call);
}

export async function storePhotoBytes(
  book: PhotoBook,
  input: { issueId: string; angleId: string; side: "before" | "after" | "collage"; bytes: Uint8Array; name: string; clientId?: string },
  fetchImpl?: FetchLike,
): Promise<PhotoBook> {
  if (!photoDriveConfigured()) throw new Error("Google Drive isn't connected.");
  const call = fetchImpl ?? globalThis.fetch;
  const token = await accessToken(call);
  const folderId = await jobFolder(token, book.jobId, book.title, call);
  const clientId = input.clientId ?? "";
  const existing = clientId ? await findClientFile(token, folderId, clientId, call) : null;
  const fileId = existing ?? (await uploadBytes(token, folderId, input.name, "image/jpeg", input.bytes, call, clientId));
  const next = attachPhotoFile(book, { ...input, fileId });
  if ("error" in next) throw new Error(next.error);
  await writeBookFile(token, folderId, next, call);
  return next;
}

export async function readPhotoFile(fileId: string, fetchImpl?: FetchLike): Promise<Uint8Array | null> {
  if (!photoDriveConfigured()) return null;
  const call = fetchImpl ?? globalThis.fetch;
  const token = await accessToken(call);
  const meta = await driveFetch(token, `${FILES_URL}/${encodeURIComponent(fileId)}?fields=appProperties,mimeType`, undefined, call);
  if (!meta.ok) return null;
  const json = (await meta.json()) as { appProperties?: { oroApp?: string }; mimeType?: string };
  if (json.appProperties?.oroApp !== photoApp || json.mimeType !== "image/jpeg") return null;
  const media = await driveFetch(token, `${FILES_URL}/${encodeURIComponent(fileId)}?alt=media`, undefined, call);
  if (!media.ok) return null;
  return new Uint8Array(await media.arrayBuffer());
}

export type BoundReportPhoto = { fileId: string; bytes: Uint8Array; location: string; side: "before"|"after" };
type ReportPhotoRef={location:string;level:string;area:string;side:"before"|"after"};
async function boundedBytes(response:Response,limit:number):Promise<Buffer|null>{
  if(!response.ok||!response.body)return null;
  const reader=response.body.getReader(),chunks:Uint8Array[]=[];let size=0;
  try{for(;;){const part=await reader.read();if(part.done)break;size+=part.value.byteLength;
    if(size>limit){await reader.cancel();return null}chunks.push(part.value)}}finally{reader.releaseLock()}
  return Buffer.concat(chunks,size);
}
/** Existing photo store, exact job identity. The report path never creates a
 * folder, and ambiguous duplicate folders/manifests are not picked arbitrarily. */
async function openBoundReportPhotoFolder(
  input:{business:Business;jobId:string}, fetchImpl?:FetchLike,
):Promise<{folder:string;refs:Map<string,ReportPhotoRef[]>;get:(url:string)=>Promise<Response>}|null>{
  if(!photoDriveConfigured())return null;
  const id=photoJobId(input.jobId);if(!id)return null;
  const delegate=fetchImpl??globalThis.fetch;
  const call:FetchLike=(url,init)=>delegate(url,{...init,redirect:"error",signal:AbortSignal.timeout(15_000)});
  const token=await accessToken(call);
  const get=(url:string)=>driveFetch(token,url,{method:"GET",redirect:"error"},call);
  const find=async(q:string):Promise<string|null>=>{
    const params=new URLSearchParams({q,pageSize:"2",fields:"nextPageToken,files(id)",spaces:"drive"});
    const response=await get(`${FILES_URL}?${params}`);if(!response.ok)return null;
    const data=await response.json() as {files?:{id?:string}[];nextPageToken?:string};
    return !data.nextPageToken&&data.files?.length===1&&typeof data.files[0].id==="string"?data.files[0].id:null;
  };
  const folder=await find(`mimeType = 'application/vnd.google-apps.folder' and trashed = false and appProperties has { key='oroApp' and value='${photoApp}' } and appProperties has { key='oroJobId' and value='${escapeDriveQuery(id)}' }`);
  if(!folder)return null;
  const bookId=await find(`name = '${bookName}' and trashed = false and '${escapeDriveQuery(folder)}' in parents`);
  if(!bookId)return null;
  const manifest=await get(`${FILES_URL}/${encodeURIComponent(bookId)}?alt=media`);
  const manifestBytes=await boundedBytes(manifest,512_000);if(!manifestBytes)return null;
  const book=parsePhotoBook(JSON.parse(manifestBytes.toString("utf8")),{business:input.business,jobId:id});if(!book)return null;
  const refs=new Map<string,ReportPhotoRef[]>();
  for(const issue of book.issues)for(const angle of issue.angles)for(const side of ["before","after"] as const){
    const fileId=side==="before"?angle.beforeId:angle.afterId;
    if(fileId){const current=refs.get(fileId)??[];current.push({location:[issue.level,issue.area].filter(Boolean).join(" / "),level:issue.level,area:issue.area,side});refs.set(fileId,current)}
  }
  return {folder,refs,get};
}
type PhotoMetadata={id?:string;appProperties?:{oroApp?:string;oroKind?:string};mimeType?:string;size?:string;parents?:string[];trashed?:boolean};
function validPhotoMeta(m:PhotoMetadata,fileId:string,folder:string):boolean{
  return m.id===fileId&&m.appProperties?.oroApp===photoApp&&m.appProperties.oroKind==="before-after"&&m.mimeType==="image/jpeg"&&m.trashed===false&&m.parents?.length===1&&m.parents[0]===folder;
}
export async function listBoundReportPhotoChoices(input:{business:Business;jobId:string},fetchImpl?:FetchLike):Promise<{fileId:string;label:string;level:string;area:string}[]|null>{
  try{
    const opened=await openBoundReportPhotoFolder(input,fetchImpl);if(!opened)return null;
    // One bounded list from the same verified folder. Never return files merely
    // because a client-editable photo book mentions their Drive IDs.
    const params=new URLSearchParams({q:`trashed = false and mimeType = 'image/jpeg' and '${escapeDriveQuery(opened.folder)}' in parents`,pageSize:"100",fields:"nextPageToken,files(id,appProperties,mimeType,parents,trashed)",spaces:"drive"});
    const response=await opened.get(`${FILES_URL}?${params}`);if(!response.ok)return null;
    const data=await response.json() as {files?:PhotoMetadata[]};
    return (data.files??[]).flatMap(meta=>{
      const id=meta.id??"",refs=opened.refs.get(id);
      return refs?.length===1&&validPhotoMeta(meta,id,opened.folder)?[{fileId:id,label:`${refs[0].location} / ${refs[0].side}`,level:refs[0].level,area:refs[0].area}]:[];
    }).slice(0,100);
  }catch{return null}
}
/** Read only selected original photos, and recheck both identity and bytes at send. */
export async function readBoundReportPhotos(
  input:{business:Business;jobId:string;fileIds:readonly string[]},fetchImpl?:FetchLike,
):Promise<BoundReportPhoto[]|null>{
  const maxPhotoBytes=1_500_000,maxTotalBytes=1_650_000;
  if(input.fileIds.length===0)return [];
  if(input.fileIds.length>8||new Set(input.fileIds).size!==input.fileIds.length||input.fileIds.some(id=>!(/^[A-Za-z0-9_-]{8,80}$/).test(id)))return null;
  try{
    const opened=await openBoundReportPhotoFolder(input,fetchImpl);if(!opened)return null;
    const {folder,refs,get}=opened;
    if(input.fileIds.some(fileId=>refs.get(fileId)?.length!==1))return null;
    let total=0;const evidence:BoundReportPhoto[]=[];
    for(const fileId of input.fileIds){
      const path=`${FILES_URL}/${encodeURIComponent(fileId)}`;
      const meta=await get(path+"?fields=id,appProperties,mimeType,size,parents,trashed");if(!meta.ok)return null;
      const m=await meta.json() as PhotoMetadata,size=Number(m.size);
      if(!validPhotoMeta(m,fileId,folder)||!Number.isSafeInteger(size)||size<4||size>maxPhotoBytes||total+size>maxTotalBytes)return null;
      const media=await get(path+"?alt=media");
      if(media.headers.get("content-type")?.split(";")[0]!=="image/jpeg")return null;
      const bytes=await boundedBytes(media,size);
      if(!bytes||bytes.length!==size||bytes[0]!==0xff||bytes[1]!==0xd8||bytes[size-2]!==0xff||bytes[size-1]!==0xd9)return null;
      total+=size;evidence.push({fileId,bytes,...refs.get(fileId)![0]});
    }
    return evidence;
  }catch{return null}
}
