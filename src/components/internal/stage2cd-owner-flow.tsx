"use client";

import { useEffect, useRef, useState } from "react";
import { runDeterministicStage2cdSession, type RunnerBrandPlan } from "@/lib/platform/gmail-production/deterministic-runner";

type ManifestSlot = "void" | "seed" | "bind" | "send";

async function sha256Hex(text: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

async function postJson(path: string, body: Record<string, unknown>): Promise<{ status: number; body: Record<string, unknown> }> {
  const response = await fetch(path, {
    method: "POST",
    credentials: "same-origin",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  const parsed = await response.json().catch(() => ({})) as Record<string, unknown>;
  return { status: response.status, body: parsed };
}

export function Stage2cdOwnerFlow() {
  const [preflight, setPreflight] = useState<Record<string, unknown> | null>(null);
  const [manifests, setManifests] = useState<Record<ManifestSlot, string>>({ void: "", seed: "", bind: "", send: "" });
  const [hashes, setHashes] = useState<Record<ManifestSlot, string>>({ void: "", seed: "", bind: "", send: "" });
  const [sessionId, setSessionId] = useState("");
  const [runId, setRunId] = useState("");
  const [brands, setBrands] = useState<RunnerBrandPlan[]>([]);
  const [deploymentId, setDeploymentId] = useState("");
  const [log, setLog] = useState<string[]>([]);
  const [started, setStarted] = useState(false);
  const [sessionStatus, setSessionStatus] = useState("");
  const closePromise = useRef<Promise<void> | null>(null);
  const sessionRef = useRef("");
  const wakeLock = useRef<{ release: () => Promise<void> } | null>(null);

  function append(entry: Record<string, unknown>) {
    setLog((current) => [...current, JSON.stringify(entry)]);
  }

  async function loadPreflight() {
    const response = await fetch("/internal/api/platform/stage2cd", { credentials: "same-origin" });
    const body = await response.json().catch(() => ({})) as Record<string, unknown>;
    setPreflight(body);
    if (typeof body.deploymentId === "string") setDeploymentId(body.deploymentId);
    const session = body.session && typeof body.session === "object" ? body.session as Record<string, unknown> : null;
    if (session && typeof session.sessionId === "string") {
      setSessionId(session.sessionId);
      sessionRef.current = session.sessionId;
      if (typeof session.runId === "string") setRunId(session.runId);
      if (typeof session.status === "string") setSessionStatus(session.status);
      if (Array.isArray(session.brands)) setBrands(session.brands as RunnerBrandPlan[]);
      if (session.status === "open") setStarted(true);
    }
    append({ step: "preflight", status: response.status, body });
  }

  async function loadCombined(file: File | null, pasted: string) {
    const raw = file ? await file.text() : pasted;
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    for (const slot of ["void", "seed", "bind", "send"] as const) {
      const value = parsed[slot];
      const text = typeof value === "string" ? value : value ? JSON.stringify(value) : "";
      if (text) await readManifest(slot, null, text);
    }
  }

  async function readManifest(slot: ManifestSlot, file: File | null, pasted: string) {
    const raw = file ? await file.text() : pasted;
    const hash = raw ? await sha256Hex(raw) : "";
    setManifests((current) => ({ ...current, [slot]: raw }));
    setHashes((current) => ({ ...current, [slot]: hash }));
  }

  async function closeOnlyOnce() {
    if (!closePromise.current) {
      closePromise.current = (async () => {
        const id = sessionRef.current;
        const response = await postJson(`/internal/api/platform/invoice-gmail/watchdog?backupCloseOnly=true&sessionId=${encodeURIComponent(id)}`, {});
        append({ step: "close_only", status: response.status, body: response.body });
      })();
    }
    await closePromise.current;
  }

  useEffect(() => {
    void loadPreflight();
    const onUnload = (event: BeforeUnloadEvent) => {
      if (!sessionRef.current) return;
      event.preventDefault();
      event.returnValue = "A Stage 2C+D session is still open. Use Abort close-only before leaving.";
    };
    window.addEventListener("beforeunload", onUnload);
    return () => window.removeEventListener("beforeunload", onUnload);
  }, []);

  async function runVoid() {
    const manifest = JSON.parse(manifests.void || "{}") as Record<string, unknown>;
    const response = await postJson("/internal/api/platform/invoice-gmail", {
      mode: "void_legacy_queued",
      authorized: true,
      approvalManifest: manifests.void,
      approvalSha256: hashes.void,
      outboxId: manifest.outbox_id,
      invoiceNumber: manifest.invoice_number,
      jobId: manifest.job_id,
    });
    append({ step: "void", status: response.status, body: response.body });
  }

  async function runSeed() {
    const response = await postJson("/internal/api/platform/stage2cd", {
      mode: "seed_session",
      approvalManifest: manifests.seed,
      approvalSha256: hashes.seed,
    });
    append({ step: "seed", status: response.status, body: response.body });
    if (response.body.ok === true && typeof response.body.sessionId === "string") {
      setSessionId(response.body.sessionId);
      sessionRef.current = response.body.sessionId;
      if (typeof response.body.runId === "string") setRunId(response.body.runId);
      if (Array.isArray(response.body.brands)) setBrands(response.body.brands as RunnerBrandPlan[]);
    }
  }

  async function runBind() {
    const response = await postJson("/internal/api/platform/stage2cd", {
      mode: "bind_deployment",
      sessionId,
      approvalManifest: manifests.bind,
      approvalSha256: hashes.bind,
    });
    append({ step: "bind", status: response.status, body: response.body });
    if (typeof response.body.deploymentId === "string") setDeploymentId(response.body.deploymentId);
  }

  async function runAuthorize() {
    const response = await postJson("/internal/api/platform/stage2cd", {
      mode: "authorize_controlled_send",
      sessionId,
      approvalManifest: manifests.send,
      approvalSha256: hashes.send,
    });
    append({ step: "authorize", status: response.status, body: response.body });
  }

  async function startRunner() {
    if (started || sessionStatus === "open" || !sessionId || !runId) return;
    if (!window.confirm("Start the controlled send to zhuyubskl@gmail.com? This cannot be resent.")) return;
    setStarted(true);
    const nav = navigator as Navigator & { wakeLock?: { request: (type: "screen") => Promise<{ release: () => Promise<void> }> } };
    if (nav.wakeLock) wakeLock.current = await nav.wakeLock.request("screen").catch(() => null);
    const claim = await postJson("/internal/api/platform/stage2cd", { mode: "runner_start", sessionId });
    append({ step: "runner_start", status: claim.status, body: claim.body });
    if (claim.body.ok !== true) return;
    const receipt = await runDeterministicStage2cdSession({
      env: { STAGE2CD_BROWSER_SESSION: "1", STAGE2CD_DEPLOYMENT_ID: deploymentId },
      argv: ["--run"],
      brands,
      deps: {
        now: () => Date.now(),
        sleep: (ms) => new Promise((resolve) => {
          const timer = window.setTimeout(resolve, ms);
          const onVisible = () => {
            if (document.visibilityState !== "visible") return;
            window.clearTimeout(timer);
            document.removeEventListener("visibilitychange", onVisible);
            resolve();
          };
          document.addEventListener("visibilitychange", onVisible);
        }),
        log: (line) => append({ step: "runner", line }),
        fetchJson: async ({ method, path, body }) => {
          const response = await fetch(path, {
            method,
            credentials: "same-origin",
            headers: { "content-type": "application/json" },
            body: body ? JSON.stringify(body) : undefined,
          });
          const parsed = await response.json().catch(() => ({})) as Record<string, unknown>;
          return { status: response.status, body: parsed };
        },
      },
    });
    append({ step: "runner_receipt", receipt });
    await wakeLock.current?.release().catch(() => undefined);
  }

  return (
    <div className="mt-6 space-y-4 text-sm">
      <button type="button" className="rounded bg-brand-navy px-3 py-2 text-white" onClick={() => void loadPreflight()}>Refresh preflight</button>
      <label className="block">
        <span className="font-medium">combined JSON</span>
        <input className="mt-1 block" type="file" onChange={(event) => void loadCombined(event.target.files?.[0] ?? null, "")} />
        <textarea className="mt-1 w-full rounded border p-2" rows={3} onBlur={(event) => void loadCombined(null, event.target.value)} />
      </label>
      <pre className="overflow-auto rounded bg-white p-3 text-xs">{JSON.stringify(preflight, null, 2)}</pre>
      {(["void", "seed", "bind", "send"] as const).map((slot) => (
        <label key={slot} className="block">
          <span className="font-medium">{slot} manifest</span>
          <input className="mt-1 block" type="file" onChange={(event) => void readManifest(slot, event.target.files?.[0] ?? null, "")} />
          <textarea className="mt-1 w-full rounded border p-2" rows={3} onBlur={(event) => void readManifest(slot, null, event.target.value)} />
          <span className="block text-xs text-slate-500">SHA-256 {hashes[slot] || "—"}</span>
        </label>
      ))}
      <p>Session {sessionId || "—"} · deployment {deploymentId || "—"}</p>
      <div className="flex flex-wrap gap-2">
        <button type="button" className="rounded border px-3 py-2" onClick={() => void runVoid()}>B void</button>
        <button type="button" className="rounded border px-3 py-2" onClick={() => void runSeed()}>C seed</button>
        <button type="button" className="rounded border px-3 py-2" onClick={() => void runBind()}>D2 bind</button>
        <button type="button" className="rounded border px-3 py-2" onClick={() => void runAuthorize()}>D3 authorize</button>
        <button type="button" className="rounded bg-brand-navy px-3 py-2 text-white" disabled={started || sessionStatus === "open"} onClick={() => void startRunner()}>Start send</button>
        <button type="button" className="rounded border px-3 py-2" onClick={() => void closeOnlyOnce()}>Abort close-only</button>
      </div>
      <button type="button" className="rounded border px-3 py-2" onClick={() => void navigator.clipboard.writeText(log.join("\n"))}>Copy JSON log</button>
      <pre className="max-h-80 overflow-auto rounded bg-white p-3 text-xs">{log.join("\n")}</pre>
    </div>
  );
}
