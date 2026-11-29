"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { emptyDrawing } from "@/lib/draw/model";
import { readIndex } from "@/components/draw/sync";

type Row = { id: string; title: string; updatedAt: string; dirty?: boolean };

export function DrawingLibrary({ drawnBy }: { drawnBy: string }) {
  const router = useRouter();
  const [rows, setRows] = useState<Row[]>([]);
  const [storage, setStorage] = useState("");
  const [message, setMessage] = useState("");

  async function reload() {
    const local = readIndex();
    let server: Row[] = [];
    try {
      const response = await fetch("/internal/api/drawings");
      if (response.ok) {
        const body = (await response.json()) as { drawings?: Row[]; storage?: { label?: string } };
        server = body.drawings ?? [];
        setStorage(body.storage?.label ?? "");
      } else setMessage("The drawing list could not be loaded. Drawings on this computer are still here.");
    } catch {
      setMessage("Offline. Drawings saved on this computer are listed.");
    }
    const seen = new Set(server.map((row) => row.id));
    const extra = local.filter((row) => !seen.has(row.id));
    setRows([...extra, ...server]);
  }

  useEffect(() => {
    void reload();
  }, []);

  async function create() {
    const drawing = emptyDrawing(drawnBy, new Date().toISOString().slice(0, 10), crypto.randomUUID());
    try {
      const response = await fetch("/internal/api/drawings", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ drawing }),
      });
      if (!response.ok) throw new Error("create");
    } catch {
      setMessage("Offline. This new drawing is saved on this computer and will sync when you are back online.");
    }
    router.push(`/internal/draw/${drawing.id}`);
  }

  async function duplicate(id: string) {
    const response = await fetch(`/internal/api/drawings/${id}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ action: "duplicate", newId: crypto.randomUUID() }),
    });
    if (!response.ok) {
      setMessage("That drawing could not be duplicated.");
      return;
    }
    await reload();
  }

  async function remove(id: string, title: string) {
    if (!window.confirm(`Delete “${title}”? It will leave your list. The copy on the server is kept as deleted, not destroyed.`)) return;
    const response = await fetch(`/internal/api/drawings/${id}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ action: "delete" }),
    });
    if (!response.ok) {
      setMessage("That drawing could not be deleted.");
      return;
    }
    await reload();
  }

  return (
    <main className="mx-auto max-w-3xl px-4 py-8">
      <div className="flex items-center justify-between gap-3">
        <h1 className="text-2xl font-semibold text-brand-navy">My drawings</h1>
        <button type="button" className="h-11 rounded-xl bg-brand-navy px-4 text-sm font-semibold text-white" onClick={() => void create()}>New drawing</button>
      </div>
      <p className="mt-2 text-sm text-slate-600">Drawings save on the server about every 20 seconds, and on this computer if you are offline.</p>
      {storage ? <p className="mt-1 text-sm text-slate-600">Storage {storage}</p> : null}
      {message ? <p className="mt-3 text-sm text-slate-700">{message}</p> : null}
      <ul className="mt-6 divide-y divide-slate-200 rounded-2xl border border-slate-200 bg-white">
        {rows.length === 0 ? <li className="p-4 text-sm text-slate-600">No drawings yet.</li> : null}
        {rows.map((row) => (
          <li key={row.id} className="flex flex-wrap items-center justify-between gap-3 p-4">
            <div>
              <p className="font-semibold text-slate-900">{row.title}</p>
              <p className="text-xs text-slate-500">{row.dirty ? "Saved on this computer" : row.updatedAt ? new Date(row.updatedAt).toLocaleString("en-AU", { timeZone: "Australia/Melbourne" }) : ""}</p>
            </div>
            <div className="flex gap-2">
              <a href={`/internal/draw/${row.id}`} className="inline-flex h-10 items-center rounded-lg bg-brand-navy px-3 text-sm font-semibold text-white">Open</a>
              <button type="button" className="h-10 rounded-lg border border-slate-300 px-3 text-sm" onClick={() => void duplicate(row.id)}>Duplicate</button>
              <button type="button" className="h-10 rounded-lg border border-slate-300 px-3 text-sm" onClick={() => void remove(row.id, row.title)}>Delete</button>
            </div>
          </li>
        ))}
      </ul>
    </main>
  );
}
