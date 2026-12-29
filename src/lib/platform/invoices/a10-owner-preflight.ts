import { a10Enabled, a10Sha256, freezeA10CandidateManifest } from "@/lib/platform/invoices/a10-production-template";
import { A10_REVIEWED_SKELETON, A10_REVIEWED_SKELETON_SHA } from "@/lib/platform/invoices/a10-reviewed-skeleton";
import { driveFullAccessToken } from "@/lib/platform/drive/token";
import { draftInvoiceFolder } from "@/lib/platform/billing/invoice-copy";
import { primaryPriceListToken } from "@/lib/platform/service-catalogue/price-list-token";
import { invoiceLive } from "@/lib/platform/test-job";

type Env = Record<string, string | undefined>;
type Dependencies = {
  env?: Env;
  fetchImpl?: typeof fetch;
  tokenReader?: (fetchImpl: typeof fetch, env: Env) => Promise<string | null>;
  freeze?: typeof freezeA10CandidateManifest;
};

type Result = {
  ok: boolean; wrote: false; invoiceModuleLive: boolean; priceListConfigured: boolean; a10Enabled: boolean;
  reason?: string; candidateCopies?: number; draftFolders?: number; manifest?: string; sha256?: string; note?: string;
};

/** No customer job, invoice number, Gmail, file write, or configuration mutation. */
export async function runA10OwnerPreflight(input: Dependencies = {}): Promise<Result> {
  const env = input.env ?? process.env;
  const invoiceModuleLive = invoiceLive(env);
  const priceListConfigured = Boolean(primaryPriceListToken(env));
  const common = { wrote: false as const, invoiceModuleLive, priceListConfigured, a10Enabled: a10Enabled(env) };
  if (env.VERCEL_ENV !== "production") return { ...common, ok: false, reason: "production_only" };
  if (common.a10Enabled) return { ...common, ok: false, reason: "activation_must_stay_off" };
  if (priceListConfigured) return { ...common, ok: false, reason: "price_list_policy_changed" };
  if (a10Sha256(A10_REVIEWED_SKELETON) !== A10_REVIEWED_SKELETON_SHA) {
    return { ...common, ok: false, reason: "candidate_checksum_mismatch" };
  }

  const fetchImpl = input.fetchImpl ?? fetch;
  const deadline = AbortSignal.timeout(48_000);
  const boundedFetch: typeof fetch = (url, init) => fetchImpl(url, {
    ...init, cache: "no-store", signal: AbortSignal.any([deadline, ...(init?.signal ? [init.signal] : [])]),
  });
  try {
    // Reuse exactly the already-connected Drive OAuth provider; never expose its token.
    const token = await (input.tokenReader ?? driveFullAccessToken)(boundedFetch, env);
    if (!token) return { ...common, ok: false, reason: "drive_unavailable" };
    // Fixed source set. A request cannot ask for any other file or grant access.
    const fileRead: typeof fetch = (url, init) => {
      if ((init?.method ?? "GET") !== "GET") throw new Error("Read-only preflight");
      return boundedFetch(url, init);
    };
    const frozen = await (input.freeze ?? freezeA10CandidateManifest)({
      rawSkeleton: A10_REVIEWED_SKELETON, expectedSha256: A10_REVIEWED_SKELETON_SHA,
      token, fetchImpl: fileRead, env,
    });
    const rows = JSON.parse(frozen.manifest).templates as Array<{docId: string}>;
    const checked = await Promise.all([
      ...rows.map(row => ({id: row.docId, folder:false})),
      ...Object.values(draftInvoiceFolder).map(id => ({id, folder:true})),
    ].map(async ({id,folder}) => {
      const fields = folder ? "id,mimeType,trashed,capabilities(canAddChildren)" : "id,mimeType,trashed,capabilities(canCopy)";
      const response = await fileRead("https://www.googleapis.com/drive/v3/files/" + encodeURIComponent(id) +
        "?supportsAllDrives=true&fields=" + encodeURIComponent(fields), {
        method: "GET", headers: { Authorization: "Bearer " + token },
      });
      if (!response.ok) return {folder, ok:false};
      const value = await response.json() as {id?:string; mimeType?:string; trashed?:boolean; capabilities?:{canCopy?:boolean; canAddChildren?:boolean}};
      return {folder, ok: value.id === id && value.trashed === false &&
        value.mimeType === (folder ? "application/vnd.google-apps.folder" : "application/vnd.google-apps.document") &&
        (folder ? value.capabilities?.canAddChildren === true : value.capabilities?.canCopy === true)};
    }));
    const candidateCopies = checked.filter(x => !x.folder && x.ok).length;
    const draftFolders = checked.filter(x => x.folder && x.ok).length;
    if (candidateCopies !== 10 || draftFolders !== 2) {
      return { ...common, ok: false, reason: "drive_capability_unverified", candidateCopies, draftFolders };
    }
    // The manifest contains only document IDs/version pins/hashes, never bank or customer data.
    return { ...common, ok: true, candidateCopies, draftFolders, manifest: frozen.manifest, sha256: frozen.sha256,
      note: "Read-only draft mapping; activation is not authorized." };
  } catch {
    return { ...common, ok: false, reason: "candidate_verification_failed" };
  }
}
