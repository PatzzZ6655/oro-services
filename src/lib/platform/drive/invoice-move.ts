import { pdfParentMove } from "@/lib/platform/billing/invoice-paid";

export type DriveFile = { id: string; name: string; mimeType: string; parents: string[]; trashed: boolean };

/** Reads one file. Templates and folders are not changed. */
export async function readDriveFile(token: string, fileId: string, fetchImpl: typeof fetch): Promise<DriveFile | null> {
  if (!fileId || !/^[A-Za-z0-9_-]+$/.test(fileId)) return null;
  const response = await fetchImpl(`https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}?fields=id,name,mimeType,parents,trashed&supportsAllDrives=true`, {
    headers: { authorization: `Bearer ${token}` },
    signal: AbortSignal.timeout(20_000),
  });
  if (!response.ok) return null;
  const json = (await response.json()) as { id?: unknown; name?: unknown; mimeType?: unknown; parents?: unknown; trashed?: unknown };
  if (typeof json.id !== "string" || json.mimeType !== "application/pdf" || json.trashed === true) return null;
  const parents = Array.isArray(json.parents) ? json.parents.filter((item): item is string => typeof item === "string") : [];
  return { id: json.id, name: typeof json.name === "string" ? json.name : "", mimeType: "application/pdf", parents, trashed: false };
}

/** Changes the parent folder only. The file is not copied or renamed. */
export async function movePdfParent(input: {
  token: string;
  file: DriveFile;
  from: string;
  to: string;
  fetchImpl: typeof fetch;
}): Promise<{ moved: boolean; already: boolean; message: string }> {
  const plan = pdfParentMove({ parents: input.file.parents, from: input.from, to: input.to });
  if ("blocked" in plan) return { moved: false, already: false, message: plan.blocked };
  if ("already" in plan) return { moved: false, already: true, message: "The PDF is already in that folder." };
  const params = new URLSearchParams({
    addParents: plan.add,
    removeParents: plan.remove,
    supportsAllDrives: "true",
    fields: "id,parents",
  });
  const response = await input.fetchImpl(`https://www.googleapis.com/drive/v3/files/${encodeURIComponent(input.file.id)}?${params}`, {
    method: "PATCH",
    headers: { authorization: `Bearer ${input.token}` },
    signal: AbortSignal.timeout(20_000),
  });
  if (!response.ok) return { moved: false, already: false, message: "The PDF was not moved." };
  return { moved: true, already: false, message: "The PDF was moved." };
}
