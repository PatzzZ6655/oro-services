"use client";

import { useEffect, useRef, useState } from "react";
import { runDeterministicStage2cdSession, type RunnerBrandPlan } from "@/lib/platform/gmail-production/deterministic-runner";
import { closeOnlyConfirmed, createCloseOnlyController, ownerPageFetchJson } from "@/lib/platform/gmail-production/owner-page-transport";
import {
  applyManifestHash,
  bytesForHash,
  clearManifestDraft,
  editManifestDraft,
  emptyManifestDraft,
  loadManifestBytes,
  manifestActionReady,
  textareaDisplay,
  type ManifestDraftState,
} from "@/lib/platform/gmail-production/owner-manifest-draft";

type ManifestSlot = "void" | "seed" | "bind" | "send";

async function sha256Hex(text: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

async function postJson(path: string, body: Record<string, unknown>): Promise<{ status: number; body: Record<string, unknown> }> {
  return ownerPageFetchJson(path, body);
}

export function Stage2cdOwnerFlow() {
  const [preflight, setPreflight] = useState<Record<string, unknown> | null>(null);
  const [slots, setSlots] = useState<Record<ManifestSlot, ManifestDraftState>>({
    void: emptyManifestDraft(),
    seed: emptyManifestDraft(),
    bind: emptyManifestDraft(),
    send: emptyManifestDraft(),
  });
  const slotRefs = useRef(slots);
  slotRefs.current = slots;
  const [combinedRaw, setCombinedRaw] = useState("");
  const [sessionId, setSessionId] = useState("");
  const [runId, setRunId] = useState("");
  const [brands, setBrands] = useState<RunnerBrandPlan[]>([]);
  const [deploymentId, setDeploymentId] = useState("");
  const [log, setLog] = useState<string[]>([]);
  const [started, setStarted] = useState(false);
  const [sessionStatus, setSessionStatus] = useState("");
  const closeController = useRef(createCloseOnlyController((path, body) => ownerPageFetchJson(path, body)));
  const sessionRef = useRef("");
  const wakeLock = useRef<{ release: () => Promise<void> } | null>(null);
  const recoverLock = useRef(false);
  const [closeStatus, setCloseStatus] = useState("");
  const [loadMessage, setLoadMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const [voidDone, setVoidDone] = useState(false);
  const [bound, setBound] = useState(false);
  const [authorized, setAuthorized] = useState(false);
  const [recovered, setRecovered] = useState(false);
  const [unknownPresent, setUnknownPresent] = useState(false);

  function append(entry: Record<string, unknown>) {
    setLog((current) => {
      const next = [...current, JSON.stringify(entry)];
      sessionStorage.setItem("stage2cd-owner-log", JSON.stringify(next));
      return next;
    });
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
      if (session.bound === true || (typeof session.deploymentId === "string" && session.deploymentId)) setBound(true);
      if (session.sendAuthorized === true) setAuthorized(true);
    }
    if (body.legacyQueued === false) setVoidDone(true);
    setUnknownPresent(Boolean(body.unknownRecovery));
    if (body.unknownRecoverySent === true) setRecovered(true);
    append({ step: "preflight", status: response.status, body });
  }

  async function loadCombined(file: File | null, pasted: string) {
    const raw = file ? await file.text() : pasted;
    if (!raw.trim()) return;
    let parsed: Record<string, unknown>;
    try {
      parsed = JSON.parse(raw) as Record<string, unknown>;
    } catch {
      setLoadMessage("Combined JSON is invalid.");
      return;
    }
    setCombinedRaw(raw);
    for (const slot of ["void", "seed", "bind", "send"] as const) {
      const value = parsed[slot];
      const text = typeof value === "string" ? value : value ? JSON.stringify(value) : "";
      if (text) await readManifest(slot, null, text);
    }
    setLoadMessage("Combined content loaded.");
  }

  function writeSlot(slot: ManifestSlot, next: ManifestDraftState) {
    slotRefs.current = { ...slotRefs.current, [slot]: next };
    setSlots(slotRefs.current);
  }

  async function commitManifest(slot: ManifestSlot, raw: string, generation: number) {
    try {
      const hash = raw ? await sha256Hex(raw) : "";
      writeSlot(slot, applyManifestHash({ current: slotRefs.current[slot], generation, raw, sha256: hash }));
    } catch {
      const current = slotRefs.current[slot];
      if (current.generation === generation) writeSlot(slot, { ...current, pending: false, sha256: "" });
    }
  }

  async function readManifest(slot: ManifestSlot, file: File | null, pasted: string) {
    const raw = file ? await file.text() : pasted;
    if (!file && !raw.trim()) {
      writeSlot(slot, clearManifestDraft(slotRefs.current[slot]));
      return;
    }
    const generation = slotRefs.current[slot].generation + 1;
    writeSlot(slot, { ...loadManifestBytes(raw, "", generation), pending: true, sha256: "" });
    await commitManifest(slot, raw, generation);
  }

  function editSlot(slot: ManifestSlot, draft: string) {
    const next = editManifestDraft(slotRefs.current[slot], draft);
    writeSlot(slot, next);
    if (next.pending) {
      const raw = bytesForHash(next);
      void commitManifest(slot, raw, next.generation);
    }
  }

  async function closeOnlyOnce() {
    const id = sessionRef.current;
    if (!id) {
      setCloseStatus("No session to close.");
      return;
    }
    const response = await closeController.current.close(id);
    append({ step: "close_only", status: response.status, body: response.body });
    setCloseStatus(closeOnlyConfirmed(response) ? "Session and both gates are closed." : "Close-only did not confirm. Retry Abort close-only.");
  }

  useEffect(() => {
    const saved = sessionStorage.getItem("stage2cd-owner-log");
    if (saved) {
      try { setLog(JSON.parse(saved) as string[]); } catch { /* ignore broken log */ }
    }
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
    if (busy || voidDone || !manifestActionReady(slots.void)) return;
    setBusy(true);
    try {
      const manifest = JSON.parse(slots.void.raw || "{}") as Record<string, unknown>;
      const response = await postJson("/internal/api/platform/invoice-gmail", {
        mode: "void_legacy_queued",
        authorized: true,
        approvalManifest: slots.void.raw,
        approvalSha256: slots.void.sha256,
        outboxId: manifest.outbox_id,
        invoiceNumber: manifest.invoice_number,
        jobId: manifest.job_id,
      });
      append({ step: "void", status: response.status, body: response.body });
      if (response.body.ok === true) setVoidDone(true);
    } finally {
      setBusy(false);
    }
  }

  async function runSeed() {
    if (busy || !voidDone || sessionId || !manifestActionReady(slots.seed)) return;
    setBusy(true);
    try {
      const response = await postJson("/internal/api/platform/stage2cd", {
        mode: "seed_session",
        approvalManifest: slots.seed.raw,
        approvalSha256: slots.seed.sha256,
      });
      append({ step: "seed", status: response.status, body: response.body });
      if (response.body.ok === true && typeof response.body.sessionId === "string") {
        setSessionId(response.body.sessionId);
        sessionRef.current = response.body.sessionId;
        if (typeof response.body.runId === "string") setRunId(response.body.runId);
        if (Array.isArray(response.body.brands)) setBrands(response.body.brands as RunnerBrandPlan[]);
      }
    } finally {
      setBusy(false);
    }
  }

  async function runBind() {
    if (busy || !sessionId || bound || !manifestActionReady(slots.bind)) return;
    setBusy(true);
    try {
      const response = await postJson("/internal/api/platform/stage2cd", {
        mode: "bind_deployment",
        sessionId,
        approvalManifest: slots.bind.raw,
        approvalSha256: slots.bind.sha256,
      });
      append({ step: "bind", status: response.status, body: response.body });
      if (typeof response.body.deploymentId === "string") setDeploymentId(response.body.deploymentId);
      if (response.body.ok === true) setBound(true);
    } finally {
      setBusy(false);
    }
  }

  async function runAuthorize() {
    if (busy || !bound || authorized || !manifestActionReady(slots.send)) return;
    setBusy(true);
    try {
      const response = await postJson("/internal/api/platform/stage2cd", {
        mode: "authorize_controlled_send",
        sessionId,
        approvalManifest: slots.send.raw,
        approvalSha256: slots.send.sha256,
      });
      append({ step: "authorize", status: response.status, body: response.body });
      if (response.body.ok === true) setAuthorized(true);
    } finally {
      setBusy(false);
    }
  }

  async function startRunner() {
    if (busy || !authorized || started || sessionStatus === "open" || !sessionId || !runId) return;
    if (!window.confirm("Start the controlled send to zhuyubskl@gmail.com? This cannot be resent.")) return;
    setBusy(true);
    setStarted(true);
    try {
      const nav = navigator as Navigator & { wakeLock?: { request: (type: "screen") => Promise<{ release: () => Promise<void> }> } };
      if (nav.wakeLock) wakeLock.current = await nav.wakeLock.request("screen").catch(() => null);
      const claim = await postJson("/internal/api/platform/stage2cd", { mode: "runner_start", sessionId });
      append({ step: "runner_start", status: claim.status, body: claim.body });
      if (claim.status !== 200 || claim.body.ok !== true) {
        await closeOnlyOnce();
        return;
      }
      try {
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
            fetchJson: async ({ path, body }) => ownerPageFetchJson(path, body),
          },
        });
        append({ step: "runner_receipt", receipt });
        if (!receipt.ok) await closeOnlyOnce();
      } catch {
        await closeOnlyOnce();
      }
    } finally {
      await wakeLock.current?.release().catch(() => undefined);
      setBusy(false);
    }
  }

  async function runRecover() {
    if (busy || recovered || recoverLock.current || !unknownPresent) return;
    recoverLock.current = true;
    setBusy(true);
    try {
      const response = await postJson("/internal/api/platform/stage2cd", {
        mode: "reconcile_unknown",
        outboxId: "194f1db9-1402-4542-9061-d72a9362f573",
      });
      append({ step: "reconcile_unknown", status: response.status, body: response.body });
      if (response.body.ok === true || response.body.deliveryState === "sent_confirmed" || response.body.status === "sent") {
        setRecovered(true);
        setUnknownPresent(false);
      }
      await loadPreflight();
    } finally {
      recoverLock.current = false;
      setBusy(false);
    }
  }

  return (
    <div className="mt-6 space-y-4 text-sm">
      <button type="button" className="rounded bg-brand-navy px-3 py-2 text-white" onClick={() => void loadPreflight()}>Refresh preflight</button>
      <label className="block">
        <span className="font-medium">combined JSON</span>
        <input className="mt-1 block" type="file" onChange={(event) => void loadCombined(event.target.files?.[0] ?? null, "")} />
        <textarea
          className="mt-1 w-full rounded border p-2"
          rows={3}
          value={textareaDisplay(combinedRaw)}
          onChange={(event) => {
            if (event.target.value === textareaDisplay(combinedRaw)) return;
            setCombinedRaw(event.target.value);
          }}
          onBlur={(event) => {
            if (event.target.value === textareaDisplay(combinedRaw) || (!combinedRaw && !event.target.value.trim())) {
              if (combinedRaw) void loadCombined(null, combinedRaw);
              return;
            }
            void loadCombined(null, event.target.value);
          }}
        />
      </label>
      <pre className="overflow-auto rounded bg-white p-3 text-xs">{JSON.stringify(preflight, null, 2)}</pre>
      <p>Emporo-only retest: put <code>send_mode</code> = <code>emporo_only</code> in the seed, bind, and send manifests. Preflight <code>strictReconcile.ok</code> must be true before start.</p>
      {(["void", "seed", "bind", "send"] as const).map((slot) => (
        <label key={slot} className="block">
          <span className="font-medium">{slot} manifest</span>
          <input className="mt-1 block" type="file" onChange={(event) => void readManifest(slot, event.target.files?.[0] ?? null, "")} />
          <textarea
            className="mt-1 w-full rounded border p-2"
            rows={3}
            value={slots[slot].draft}
            onChange={(event) => editSlot(slot, event.target.value)}
            onBlur={(event) => {
              if (!event.target.value.trim()) {
                writeSlot(slot, clearManifestDraft(slotRefs.current[slot]));
                return;
              }
              if (slots[slot].pending) void commitManifest(slot, bytesForHash(slots[slot]), slots[slot].generation);
            }}
          />
          <span className="block text-xs text-slate-500">SHA-256 {slots[slot].pending ? "pending" : (slots[slot].sha256 || "—")}</span>
        </label>
      ))}
      <p>{loadMessage || "No combined content loaded."}</p>
      <p>Session {sessionId || "—"} · deployment {deploymentId || "—"}</p>
      <div className="flex flex-wrap gap-2">
        <button type="button" className="rounded border px-3 py-2" disabled={busy || voidDone || !manifestActionReady(slots.void)} onClick={() => void runVoid()}>B void</button>
        <button type="button" className="rounded border px-3 py-2" disabled={busy || !voidDone || Boolean(sessionId) || !manifestActionReady(slots.seed)} onClick={() => void runSeed()}>C seed</button>
        <button type="button" className="rounded border px-3 py-2" disabled={busy || !sessionId || bound || !manifestActionReady(slots.bind)} onClick={() => void runBind()}>D2 bind</button>
        <button type="button" className="rounded border px-3 py-2" disabled={busy || !bound || authorized || !manifestActionReady(slots.send)} onClick={() => void runAuthorize()}>D3 authorize</button>
        <button type="button" className="rounded bg-brand-navy px-3 py-2 text-white" disabled={busy || !authorized || started || sessionStatus === "open"} onClick={() => void startRunner()}>Start send</button>
        <button type="button" className="rounded border px-3 py-2" disabled={busy || recovered || !unknownPresent} onClick={() => void runRecover()}>Recover unknown Emoro row</button>
        <button type="button" className="rounded border px-3 py-2" onClick={() => void closeOnlyOnce()}>Abort close-only</button>
      </div>
      <button type="button" className="rounded border px-3 py-2" onClick={() => void navigator.clipboard.writeText(log.join("\n"))}>Copy JSON log</button>
      <p>{closeStatus}</p>
      <pre className="max-h-80 overflow-auto rounded bg-white p-3 text-xs">{log.join("\n")}</pre>
    </div>
  );
}
