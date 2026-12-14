import { escapeDriveQuery } from "@/lib/reports/paths";
import { nativePathOpen, realSwitchOn } from "@/lib/platform/real-switch";
import { isTestJob } from "@/lib/platform/test-job";

/** Off unless the env is exactly 1. The test phone is checked separately. */
export function nativeLeavePhotosEnabled(env: object = process.env): boolean {
  return (env as { PLATFORM_NATIVE_LEAVE_PHOTOS?: string }).PLATFORM_NATIVE_LEAVE_PHOTOS === "1";
}

/** The flag is on and one phone is the test mobile. Real jobs stay on Make. */
export function nativeLeavePhotosAllowed(env: object, phones: readonly string[]): boolean {
  return nativePathOpen({ enabled: nativeLeavePhotosEnabled(env), testJob: phones.some((phone) => isTestJob(phone)), real: realSwitchOn(env, "leave") });
}

/**
 * Make's Job Photos folders. Files are created inside the job folder.
 * The parent folders are not moved.
 * Emoro: Building / Job Photos. Emporo: Plumbing / Job Photos.
 */
export const leavePhotoRoot = {
  emoro: "1t0M1PR8-L4nnaoRyZP-GtmY26_tgIsR0",
  emporo: "1Q95QQ7YyFqor1gbpqTqmrXvAV5iBnM2x",
} as const;

/** Make's first-visit folder: [first 8 characters of the job id] plus the job title. */
export function leavePhotoFolderName(jobId: string, title: string): string {
  const prefix = jobId.trim().slice(0, 8);
  const safe = title.replace(/\\/g, "/").replace(/"/g, "”").replace(/\s+/g, " ").trim();
  return `[${prefix}] ${safe}`.trim();
}

/** Make's file name: Melbourne day, visit number, 1-based index, then the original name. */
export function leavePhotoFileName(day: string, visit: number, index: number, original: string): string {
  const name = original.replace(/[\\/]/g, " ").replace(/\s+/g, " ").trim() || "photo.jpg";
  return `${day}_V${visit}_${index}_${name}`;
}

export function leavePhotoDay(now: Date): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Australia/Melbourne", year: "numeric", month: "2-digit", day: "2-digit" }).format(now).replace(/-/g, "");
}

/** The folder id Make stored on the visit Photos link. Empty when the link is missing. */
export function leavePhotoFolderId(url: string): string {
  const match = url.match(/\/folders\/([A-Za-z0-9_-]+)/);
  return match?.[1] ?? "";
}

export function leavePhotoNote(visit: number, links: readonly string[]): string {
  return `Leave photos for visit ${visit}: ${links.join(" ")}`.slice(0, 1900);
}

export function leavePhotoFolderUrl(folderId: string): string {
  return `https://drive.google.com/drive/folders/${folderId}`;
}

export function leavePhotoFileUrl(fileId: string): string {
  return `https://drive.google.com/file/d/${fileId}/view`;
}

type DriveFile = { id?: string; name?: string };

async function driveJson(fetchImpl: typeof fetch, token: string, url: string, init?: RequestInit): Promise<{ ok: boolean; json: unknown }> {
  const headers = new Headers(init?.headers);
  headers.set("authorization", `Bearer ${token}`);
  if (!headers.has("accept")) headers.set("accept", "application/json");
  const response = await fetchImpl(url, { ...init, headers, signal: AbortSignal.timeout(30_000) });
  const json = await response.json().catch(() => null);
  return { ok: response.ok, json };
}

function multipart(metadata: unknown, media: Uint8Array, mime: string): { body: Uint8Array; contentType: string } {
  const boundary = "oro_leave_photo";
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

/** Finds the job folder by Make's name. Does not move a folder that already exists. */
export async function findLeavePhotoFolder(input: {
  token: string;
  parentId: string;
  name: string;
  fetchImpl: typeof fetch;
}): Promise<string> {
  const params = new URLSearchParams({
    q: [
      `name = '${escapeDriveQuery(input.name)}'`,
      "mimeType = 'application/vnd.google-apps.folder'",
      "trashed = false",
      `'${escapeDriveQuery(input.parentId)}' in parents`,
    ].join(" and "),
    fields: "files(id,name)",
    spaces: "drive",
    supportsAllDrives: "true",
    includeItemsFromAllDrives: "true",
    pageSize: "10",
  });
  const found = await driveJson(input.fetchImpl, input.token, `https://www.googleapis.com/drive/v3/files?${params}`);
  if (!found.ok) return "";
  const files = (found.json as { files?: DriveFile[] } | null)?.files ?? [];
  return files.find((file) => file.id && file.name === input.name)?.id ?? "";
}

/** Creates the job folder only when Make has not already made one. The parent stays where it is. */
export async function createLeavePhotoFolder(input: {
  token: string;
  parentId: string;
  name: string;
  fetchImpl: typeof fetch;
}): Promise<string> {
  const created = await driveJson(
    input.fetchImpl,
    input.token,
    "https://www.googleapis.com/drive/v3/files?supportsAllDrives=true&fields=id,parents",
    {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: input.name, mimeType: "application/vnd.google-apps.folder", parents: [input.parentId] }),
    },
  );
  if (!created.ok) return "";
  const saved = created.json as { id?: string; parents?: string[] } | null;
  if (!saved?.id || saved.parents?.some((parent) => parent !== input.parentId)) return "";
  await driveJson(input.fetchImpl, input.token, `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(saved.id)}/permissions?supportsAllDrives=true`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ role: "reader", type: "anyone" }),
  });
  return saved.id;
}

export async function uploadLeavePhoto(input: {
  token: string;
  folderId: string;
  name: string;
  mime: string;
  bytes: Uint8Array;
  fetchImpl: typeof fetch;
}): Promise<string> {
  const payload = multipart({ name: input.name, parents: [input.folderId] }, input.bytes, input.mime || "image/jpeg");
  const response = await input.fetchImpl(
    `https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&supportsAllDrives=true&fields=id,parents`,
    {
      method: "POST",
      headers: { authorization: `Bearer ${input.token}`, "content-type": payload.contentType },
      body: Buffer.from(payload.body),
      signal: AbortSignal.timeout(30_000),
    },
  );
  if (!response.ok) return "";
  const saved = (await response.json()) as { id?: string; parents?: string[] };
  if (!saved.id || saved.parents?.some((parent) => parent !== input.folderId)) return "";
  return saved.id;
}

export type LeavePhotoFile = { name: string; mime: string; bytes: Uint8Array };

/** Find the Make-named job folder, or create it in Job Photos. An existing folder is not moved. */
export async function ensureLeavePhotoFolder(input: {
  token: string;
  business: "emoro" | "emporo";
  jobId: string;
  title: string;
  fetchImpl: typeof fetch;
}): Promise<{ folderId: string; folderUrl: string; created: boolean }> {
  const name = leavePhotoFolderName(input.jobId, input.title);
  const parentId = leavePhotoRoot[input.business];
  const existing = await findLeavePhotoFolder({ token: input.token, parentId, name, fetchImpl: input.fetchImpl });
  if (existing) return { folderId: existing, folderUrl: leavePhotoFolderUrl(existing), created: false };
  const folderId = await createLeavePhotoFolder({ token: input.token, parentId, name, fetchImpl: input.fetchImpl });
  return { folderId, folderUrl: folderId ? leavePhotoFolderUrl(folderId) : "", created: Boolean(folderId) };
}

/** Uploads into the visit folder, or into a folder created with Make's name. Nothing is moved. */
export async function saveLeavePhotos(input: {
  token: string;
  business: "emoro" | "emporo";
  jobId: string;
  title: string;
  visit: number;
  existingFolderUrl: string;
  files: readonly LeavePhotoFile[];
  now: Date;
  fetchImpl: typeof fetch;
}): Promise<{ folderId: string; folderUrl: string; created: boolean; links: string[] }> {
  const existing = leavePhotoFolderId(input.existingFolderUrl);
  let folderId = existing;
  let created = false;
  if (!folderId) {
    const ensured = await ensureLeavePhotoFolder(input);
    folderId = ensured.folderId;
    created = ensured.created;
  }
  if (!folderId) return { folderId: "", folderUrl: "", created: false, links: [] };
  const day = leavePhotoDay(input.now);
  const links: string[] = [];
  for (let index = 0; index < input.files.length; index += 1) {
    const file = input.files[index];
    const id = await uploadLeavePhoto({
      token: input.token,
      folderId,
      name: leavePhotoFileName(day, input.visit, index + 1, file.name),
      mime: file.mime,
      bytes: file.bytes,
      fetchImpl: input.fetchImpl,
    });
    if (id) links.push(leavePhotoFileUrl(id));
  }
  return { folderId, folderUrl: leavePhotoFolderUrl(folderId), created, links };
}
