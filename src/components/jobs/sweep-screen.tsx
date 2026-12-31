"use client";

import { useEffect, useMemo, useState } from "react";
import { JobsClientError, getJobs, postJobs } from "@/components/jobs/api";
import { DeskNav } from "@/components/jobs/desk-nav";
import { Alert, JobsButton, Spinner } from "@/components/jobs/ui";
import type { SweepClassifiedItem, SweepDestination, SweepExecutionRecord, SweepSnapshot } from "@/lib/platform/sweep/types";

const filters: { id: "all" | SweepDestination; label: string }[] = [
  { id: "all", label: "All" },
  { id: "box_personal", label: "Box Personal" },
  { id: "dropbox_emoro", label: "Dropbox Emoro" },
  { id: "dropbox_emporo", label: "Dropbox Emporo" },
  { id: "onedrive_study", label: "OneDrive Study" },
  { id: "platform_job", label: "Platform Job" },
  { id: "manual_review", label: "Manual Review" },
];

const executableDestinations = filters.filter((item) => item.id !== "all" && item.id !== "manual_review");

type SweepExecuteResponse = {
  ok: true;
  execution: SweepExecutionRecord;
  ledger: SweepExecutionRecord[];
};

function destinationClass(destination: SweepDestination): string {
  if (destination === "dropbox_emoro") return "border-[#c4a35a] bg-[#f8f1de] text-[#8a6a22]";
  if (destination === "dropbox_emporo") return "border-brand-blue bg-blue-50 text-brand-blue";
  if (destination === "box_personal") return "border-black bg-white text-black";
  if (destination === "onedrive_study") return "border-neutral-500 bg-neutral-50 text-neutral-800";
  if (destination === "platform_job") return "border-neutral-700 bg-neutral-100 text-neutral-900";
  return "border-amber-700 bg-amber-50 text-amber-950";
}

function destinationLabel(destination: SweepDestination): string {
  return filters.find((item) => item.id === destination)?.label ?? destination;
}

function ItemBadges({ item }: { item: SweepClassifiedItem }) {
  return (
    <div className="flex flex-wrap gap-2">
      <span className={`rounded-full border px-2 py-0.5 text-xs font-semibold ${destinationClass(item.suggestedDestination)}`}>
        {destinationLabel(item.suggestedDestination)}
      </span>
      {item.sensitiveRequiresManual ? (
        <span className="rounded-full bg-amber-100 px-2 py-0.5 text-xs font-semibold text-amber-950">
          Sensitive · Manual Confirm Required
        </span>
      ) : null}
      {item.dedupeStatus === "candidate_new_version" ? (
        <span className="rounded-full bg-sky-100 px-2 py-0.5 text-xs font-semibold text-sky-950">Candidate New Version</span>
      ) : null}
      {item.dedupeStatus === "exact_duplicate" ? (
        <span className="rounded-full bg-neutral-200 px-2 py-0.5 text-xs font-semibold text-neutral-800">Exact Duplicate</span>
      ) : null}
      <span className="rounded-full border border-neutral-300 px-2 py-0.5 text-xs font-semibold text-neutral-700">
        {item.sourceProvenance}
      </span>
    </div>
  );
}

function ItemActions({
  item,
  previewAvailable,
  sensitiveConfirmed,
  approvedDestination,
  approvedFolderPath,
  busy,
  onSensitiveChange,
  onDestinationChange,
  onFolderChange,
  onExecute,
}: {
  item: SweepClassifiedItem;
  previewAvailable: boolean;
  sensitiveConfirmed: boolean;
  approvedDestination: string;
  approvedFolderPath: string;
  busy: boolean;
  onSensitiveChange: (value: boolean) => void;
  onDestinationChange: (value: string) => void;
  onFolderChange: (value: string) => void;
  onExecute: () => void;
}) {
  if (!previewAvailable) {
    return <p className="mt-3 text-sm text-neutral-600">Suggestion only. Real copy and verification are not yet enabled.</p>;
  }
  const duplicate = item.dedupeStatus === "exact_duplicate";
  const needsManual = item.suggestedDestination === "manual_review";
  const blockedSensitive = item.sensitiveRequiresManual && !sensitiveConfirmed;
  const blockedManual = needsManual && (!approvedDestination || !approvedFolderPath.trim());
  return (
    <div className="mt-3 flex flex-col gap-2">
      {needsManual ? (
        <div className="grid gap-2 min-[1100px]:grid-cols-2">
          <label className="text-sm">
            Approved destination
            <select
              className="mt-1 min-h-11 w-full rounded-xl border border-neutral-300 px-3"
              value={approvedDestination}
              onChange={(event) => onDestinationChange(event.target.value)}
            >
              <option value="">Choose destination</option>
              {executableDestinations.map((option) => (
                <option key={option.id} value={option.id}>{option.label}</option>
              ))}
            </select>
          </label>
          <label className="text-sm">
            Approved folder path
            <input
              className="mt-1 min-h-11 w-full rounded-xl border border-neutral-300 px-3"
              value={approvedFolderPath}
              onChange={(event) => onFolderChange(event.target.value)}
            />
          </label>
        </div>
      ) : null}
      {item.sensitiveRequiresManual ? (
        <label className="flex items-start gap-2 text-sm">
          <input
            type="checkbox"
            className="mt-1"
            checked={sensitiveConfirmed}
            onChange={(event) => onSensitiveChange(event.target.checked)}
          />
          <span>Confirm sensitive document routing</span>
        </label>
      ) : null}
      <button
        type="button"
        className="min-h-11 w-full rounded-2xl border border-black bg-white px-3 text-sm font-semibold text-black disabled:opacity-40"
        disabled={duplicate || busy || blockedSensitive || blockedManual}
        onClick={onExecute}
      >
        {busy ? "Running dry-run…" : "Preview Copy → Verify → Register (Dry-Run)"}
      </button>
    </div>
  );
}

function ItemCard({
  item,
  ...actions
}: {
  item: SweepClassifiedItem;
} & Omit<Parameters<typeof ItemActions>[0], "item">) {
  return (
    <article className="rounded-2xl border border-neutral-200 bg-white p-4">
      <ItemBadges item={item} />
      <h3 className="mt-3 break-words text-lg font-semibold">{item.filename}</h3>
      <p className="mt-1 text-sm text-neutral-700">{item.suggestedFolderPath || "No folder suggested"}</p>
      <p className="mt-2 text-sm">{item.evidenceSummary}</p>
      <p className="mt-2 text-xs text-neutral-500">
        {item.confidence} confidence · {item.dedupeStatus.replaceAll("_", " ")} · {item.status}
      </p>
      <ItemActions item={item} {...actions} />
    </article>
  );
}

export function SweepScreen() {
  const [snapshot, setSnapshot] = useState<SweepSnapshot | null>(null);
  const [filter, setFilter] = useState<(typeof filters)[number]["id"]>("all");
  const [loading, setLoading] = useState(true);
  const [scanning, setScanning] = useState(false);
  const [executingKey, setExecutingKey] = useState("");
  const [error, setError] = useState("");
  const [ledger, setLedger] = useState<SweepExecutionRecord[]>([]);
  const [sensitiveConfirm, setSensitiveConfirm] = useState<Record<string, boolean>>({});
  const [manualDestination, setManualDestination] = useState<Record<string, string>>({});
  const [manualFolder, setManualFolder] = useState<Record<string, string>>({});

  useEffect(() => {
    Promise.all([
      getJobs<SweepSnapshot>("/jobs/api/sweep"),
      getJobs<{ ledger: SweepExecutionRecord[] }>("/jobs/api/sweep/execute"),
    ])
      .then(([data, executeState]) => {
        setSnapshot(data);
        setLedger(executeState.ledger ?? []);
        setError("");
      })
      .catch((caught: unknown) => {
        setError(caught instanceof JobsClientError ? caught.message : "The sweep suggestions could not be loaded.");
      })
      .finally(() => setLoading(false));
  }, []);

  async function refreshScan() {
    setScanning(true);
    try {
      const data = await postJobs<SweepSnapshot>("/jobs/api/sweep/scan", {});
      setSnapshot(data);
      setError("");
    } catch (caught: unknown) {
      setError(caught instanceof JobsClientError ? caught.message : "The read-only sweep could not finish.");
    } finally {
      setScanning(false);
    }
  }

  async function executeItem(item: SweepClassifiedItem) {
    setExecutingKey(item.sourceKey);
    try {
      const data = await postJobs<SweepExecuteResponse>("/jobs/api/sweep/execute", {
        sourceKey: item.sourceKey,
        explicitSensitiveApproval: sensitiveConfirm[item.sourceKey] === true,
        approvedDestination: item.suggestedDestination === "manual_review" ? manualDestination[item.sourceKey] : undefined,
        approvedFolderPath: item.suggestedDestination === "manual_review" ? manualFolder[item.sourceKey] : undefined,
        mode: "dry_run",
      });
      setLedger(data.ledger);
      setError(data.execution.status === "registered" ? "" : (data.execution.blockReason || data.execution.errorMessage));
    } catch (caught: unknown) {
      setError(caught instanceof JobsClientError ? caught.message : "The dry-run Copy → Verify → Register pipeline could not finish.");
    } finally {
      setExecutingKey("");
    }
  }

  const items = useMemo(() => {
    const rows = snapshot?.items ?? [];
    if (filter === "all") return rows;
    return rows.filter((item) => item.suggestedDestination === filter);
  }, [filter, snapshot]);

  function actionsFor(item: SweepClassifiedItem) {
    return {
      previewAvailable: snapshot?.sourceMode === "sample",
      sensitiveConfirmed: sensitiveConfirm[item.sourceKey] === true,
      approvedDestination: manualDestination[item.sourceKey] ?? "",
      approvedFolderPath: manualFolder[item.sourceKey] ?? "",
      busy: executingKey === item.sourceKey,
      onSensitiveChange: (value: boolean) => setSensitiveConfirm((current) => ({ ...current, [item.sourceKey]: value })),
      onDestinationChange: (value: string) => setManualDestination((current) => ({ ...current, [item.sourceKey]: value })),
      onFolderChange: (value: string) => setManualFolder((current) => ({ ...current, [item.sourceKey]: value })),
      onExecute: () => void executeItem(item),
    };
  }

  return (
    <div className="min-h-dvh bg-white text-black">
      <header className="border-b border-black px-4 py-3 min-[1100px]:px-6">
        <div className="mx-auto flex max-w-7xl flex-col gap-2">
          <div className="flex items-center justify-between gap-3">
            <a href="/jobs" className="text-sm font-semibold underline">Jobs</a>
            <span className="hidden min-[1100px]:flex"><DeskNav current="sweep" /></span>
          </div>
          <h1 className="text-xl font-semibold min-[1100px]:text-2xl">Document Sweep</h1>
          <p className="text-sm text-neutral-600">Gmail and Google Drive classification suggestions for Box, Dropbox, OneDrive, and live jobs.</p>
        </div>
      </header>

      <div className="mx-auto flex max-w-7xl flex-col gap-4 px-4 py-4 min-[1100px]:px-6">
        <p role="status" className="rounded-2xl border border-black bg-neutral-50 px-4 py-3 text-base font-semibold">
          Read-Only Sweep (Suggestions Only — Zero Moves / Uploads)
        </p>
        <p className="rounded-2xl border border-neutral-300 bg-white px-4 py-3 text-sm font-semibold">
          Dry-Run Copy → Verify → Register (Zero Live Writes / Deletes / Moves / Overwrites)
        </p>
        {error ? <Alert>{error}</Alert> : null}

        <div className="flex flex-wrap items-center gap-2">
          <JobsButton type="button" className="w-auto px-4 text-base" onClick={() => void refreshScan()} disabled={scanning}>
            {scanning ? "Scanning…" : "Scan sources (Read-Only)"}
          </JobsButton>
          {snapshot?.sourceMode ? (
            <span className="rounded-full border border-neutral-300 px-3 py-1 text-xs font-semibold uppercase tracking-wide">
              Source: {snapshot.sourceMode === "mixed" ? "Live · some sources unavailable" : snapshot.sourceMode === "sample" ? "Demo only" : snapshot.sourceMode}
            </span>
          ) : null}
          {(snapshot?.sources ?? []).map((chip) => (
            <span key={chip.source} className="rounded-full border border-neutral-300 px-3 py-1 text-xs font-semibold">
              {chip.label}: {chip.status}
            </span>
          ))}
        </div>

        {snapshot ? (
          <dl className="grid grid-cols-2 gap-2 text-sm min-[1100px]:grid-cols-4">
            <div className="rounded-2xl border border-neutral-200 px-3 py-2"><dt className="text-neutral-500">Suggestions</dt><dd className="text-lg font-semibold">{snapshot.counts.suggested}</dd></div>
            <div className="rounded-2xl border border-neutral-200 px-3 py-2"><dt className="text-neutral-500">Exact duplicates</dt><dd className="text-lg font-semibold">{snapshot.counts.exactDuplicate}</dd></div>
            <div className="rounded-2xl border border-neutral-200 px-3 py-2"><dt className="text-neutral-500">New versions</dt><dd className="text-lg font-semibold">{snapshot.counts.candidateNewVersion}</dd></div>
            <div className="rounded-2xl border border-neutral-200 px-3 py-2"><dt className="text-neutral-500">Sensitive locks</dt><dd className="text-lg font-semibold">{snapshot.counts.sensitive}</dd></div>
          </dl>
        ) : null}

        <div className="flex flex-wrap gap-2" role="group" aria-label="Destination filter">
          {filters.map((item) => (
            <button
              key={item.id}
              type="button"
              className={`min-h-11 rounded-full border px-4 text-sm font-semibold ${filter === item.id ? "border-black bg-black text-white" : "border-neutral-300 bg-white"}`}
              onClick={() => setFilter(item.id)}
            >
              {item.label}
            </button>
          ))}
        </div>

        {loading ? <Spinner label="Opening document sweep" /> : null}

        {!loading && items.length === 0 ? (
          <p className="rounded-2xl border border-neutral-200 px-4 py-8 text-center text-sm text-neutral-600">No suggestions in this filter.</p>
        ) : null}

        {!loading && items.length > 0 ? (
          <>
            <div className="grid gap-3 min-[1100px]:hidden">
              {items.map((item) => <ItemCard key={item.sourceKey} item={item} {...actionsFor(item)} />)}
            </div>
            <div className="hidden overflow-x-auto min-[1100px]:block">
              <table className="w-full min-w-[1100px] border-collapse text-left text-sm">
                <thead>
                  <tr className="border-b border-black">
                    <th className="px-2 py-2 font-semibold">File</th>
                    <th className="px-2 py-2 font-semibold">Destination</th>
                    <th className="px-2 py-2 font-semibold">Folder</th>
                    <th className="px-2 py-2 font-semibold">Dedupe</th>
                    <th className="px-2 py-2 font-semibold">Flags</th>
                    <th className="px-2 py-2 font-semibold">Source</th>
                    <th className="sticky right-0 min-w-[240px] bg-white px-2 py-2 font-semibold">Dry-Run</th>
                  </tr>
                </thead>
                <tbody>
                  {items.map((item) => (
                    <tr key={item.sourceKey} className="border-b border-neutral-200 align-top">
                      <td className="px-2 py-3">
                        <p className="font-semibold">{item.filename}</p>
                        <p className="mt-1 text-xs text-neutral-600">{item.evidenceSummary}</p>
                      </td>
                      <td className="px-2 py-3">{destinationLabel(item.suggestedDestination)}</td>
                      <td className="px-2 py-3">{item.suggestedFolderPath || "—"}</td>
                      <td className="px-2 py-3">{item.dedupeStatus.replaceAll("_", " ")}</td>
                      <td className="px-2 py-3">
                        {item.sensitiveRequiresManual ? "Sensitive · Manual Confirm Required" : item.confidence}
                        {item.dedupeStatus === "candidate_new_version" ? " · Candidate New Version" : ""}
                        {item.dedupeStatus === "exact_duplicate" ? " · Exact Duplicate" : ""}
                      </td>
                      <td className="px-2 py-3">{item.sourceProvenance}</td>
                      <td className="sticky right-0 min-w-[240px] bg-white px-2 py-3">
                        <ItemActions item={item} {...actionsFor(item)} />
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </>
        ) : null}

        <section className="rounded-2xl border border-neutral-200 p-4">
          <h2 className="text-lg font-semibold">Execution Audit Ledger</h2>
          <p className="mt-1 text-sm text-neutral-600">Append-only dry-run results. Live Box, Dropbox, OneDrive, and Drive writes stay off.</p>
          {ledger.length === 0 ? (
            <p className="mt-3 text-sm text-neutral-600">No Copy → Verify → Register runs yet.</p>
          ) : (
            <div className="mt-3 overflow-x-auto">
              <table className="w-full min-w-[720px] border-collapse text-left text-sm">
                <thead>
                  <tr className="border-b border-black">
                    <th className="px-2 py-2 font-semibold">Status</th>
                    <th className="px-2 py-2 font-semibold">Resolved filename</th>
                    <th className="px-2 py-2 font-semibold">Verify</th>
                    <th className="px-2 py-2 font-semibold">Idempotency key</th>
                    <th className="px-2 py-2 font-semibold">Mode</th>
                  </tr>
                </thead>
                <tbody>
                  {ledger.map((row) => (
                    <tr key={row.id} className="border-b border-neutral-200 align-top">
                      <td className="px-2 py-3">
                        {row.status}
                        {row.blockReason ? <p className="mt-1 text-xs text-neutral-600">{row.blockReason}</p> : null}
                      </td>
                      <td className="px-2 py-3">{row.resolvedFilename || "—"}</td>
                      <td className="px-2 py-3">{row.verifiedMatch ? "SHA-256 verified" : "Not verified"}</td>
                      <td className="px-2 py-3 break-all">{row.idempotencyKey}</td>
                      <td className="whitespace-nowrap px-2 py-3">
                        <span className="rounded-full border border-neutral-300 px-2 py-0.5 text-xs font-semibold">
                          mode: {row.mode}
                        </span>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
      </div>
    </div>
  );
}
