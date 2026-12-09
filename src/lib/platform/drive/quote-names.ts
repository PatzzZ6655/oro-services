import { quoteDecisionFolders } from "@/lib/platform/drive/quote-decision";
import { recentQuoteFolder } from "@/lib/platform/drive/quote-pdf";
import { quoteWordFolder } from "@/lib/platform/drive/quote-word";
import type { Business } from "@/lib/jobs-app/types";

export const quoteScanFailure = "Couldn't check existing quote numbers. Nothing was copied. Try again.";

/** Draft, Recently, Approved, and Cancelled. These folders are only listed. */
export function quoteNameFolders(business: Business): string[] {
  return [quoteWordFolder[business], recentQuoteFolder[business], quoteDecisionFolders[business].approve, quoteDecisionFolders[business].reject];
}

async function driveNames(token: string, folderId: string, fetchImpl: typeof fetch): Promise<string[]> {
  const names: string[] = [];
  let pageToken = "";
  for (let page = 0; page < 8; page += 1) {
    const params = new URLSearchParams({
      q: `'${folderId}' in parents and trashed = false`,
      fields: "nextPageToken,files(name)",
      pageSize: "200",
      supportsAllDrives: "true",
      includeItemsFromAllDrives: "true",
    });
    if (pageToken) params.set("pageToken", pageToken);
    const response = await fetchImpl(`https://www.googleapis.com/drive/v3/files?${params}`, {
      headers: { authorization: `Bearer ${token}` },
      signal: AbortSignal.timeout(20_000),
    });
    if (!response.ok) throw new Error(quoteScanFailure);
    const json = (await response.json()) as { files?: { name?: unknown }[]; nextPageToken?: unknown };
    for (const file of json.files ?? []) {
      if (typeof file.name === "string") names.push(file.name);
    }
    pageToken = typeof json.nextPageToken === "string" ? json.nextPageToken : "";
    if (!pageToken) break;
  }
  return names;
}

/** File names in the quote folders. A missing token or any folder error refuses the scan. Nothing is created or moved. */
export async function existingQuoteDriveNames(input: { business: Business; driveToken?: string | null; fetchImpl?: typeof fetch }): Promise<string[]> {
  if (!input.driveToken) throw new Error(quoteScanFailure);
  const fetchImpl = input.fetchImpl ?? fetch;
  const listed = await Promise.all(quoteNameFolders(input.business).map((folder) => driveNames(input.driveToken as string, folder, fetchImpl)));
  return listed.flat().filter(Boolean);
}
