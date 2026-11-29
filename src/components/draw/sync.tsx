"use client";

import { useEffect, useRef, useState } from "react";
import { compressDrawing } from "@/lib/draw/compress";
import { drawingTitle, nextSaveDelay, parseDrawing, type Drawing } from "@/lib/draw/model";

export type SaveStatus = "Saved" | "Saving" | "Offline — saved on this computer";

type LocalCopy = { updatedAt: string; dirty: boolean; drawing: Drawing };
type VersionRow = { id: string; savedAt: string };

function localKey(id: string): string {
  return `oro-drawing:${id}`;
}

export function readLocalDrawing(id: string, fallback: Drawing): LocalCopy | null {
  try {
    const raw = localStorage.getItem(localKey(id));
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<LocalCopy>;
    if (!parsed.drawing) return null;
    return {
      updatedAt: typeof parsed.updatedAt === "string" ? parsed.updatedAt : "",
      dirty: parsed.dirty === true,
      drawing: parseDrawing(parsed.drawing, fallback),
    };
  } catch {
    return null;
  }
}

export function writeLocalDrawing(id: string, copy: LocalCopy): void {
  const title = drawingTitle(copy.drawing.address);
  localStorage.setItem(localKey(id), JSON.stringify(copy));
  const index = readIndex().filter((row) => row.id !== id);
  index.unshift({ id, title, updatedAt: copy.updatedAt, dirty: copy.dirty });
  localStorage.setItem("oro-drawing-index", JSON.stringify(index.slice(0, 100)));
}

export function readIndex(): { id: string; title: string; updatedAt: string; dirty: boolean }[] {
  try {
    const raw = localStorage.getItem("oro-drawing-index");
    const parsed = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

export function useDrawingSync(id: string, doc: Drawing, replace: (drawing: Drawing) => void) {
  const [status, setStatus] = useState<SaveStatus>("Saved");
  const [versions, setVersions] = useState<VersionRow[]>([]);
  const [ready, setReady] = useState(false);
  const docRef = useRef(doc);
  const dirty = useRef(false);
  const ignore = useRef(true);
  const lastSaved = useRef(Date.now());
  docRef.current = doc;

  async function loadVersions() {
    try {
      const response = await fetch(`/internal/api/drawings/${id}?versions=1`);
      if (!response.ok) return;
      const body = (await response.json()) as { versions?: VersionRow[] };
      setVersions(body.versions ?? []);
    } catch {
      setVersions([]);
    }
  }

  async function flush(close = false) {
    if (!dirty.current) return;
    const snapshot = docRef.current;
    const storedAt = new Date().toISOString();
    try {
      writeLocalDrawing(id, { drawing: snapshot, dirty: true, updatedAt: storedAt });
    } catch {
      setStatus("Offline — saved on this computer");
    }
    if (typeof navigator !== "undefined" && navigator.onLine === false) {
      setStatus("Offline — saved on this computer");
      return;
    }
    setStatus("Saving");
    try {
      const packed = await compressDrawing(snapshot);
      const response = await fetch(`/internal/api/drawings/${id}`, {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ drawing: packed, snapshot: close }),
        keepalive: true,
      });
      if (!response.ok) throw new Error("save");
      const body = (await response.json()) as { updatedAt?: string };
      dirty.current = false;
      const updatedAt = body.updatedAt || new Date().toISOString();
      lastSaved.current = Date.parse(updatedAt) || Date.now();
      writeLocalDrawing(id, { drawing: packed, dirty: false, updatedAt });
      setStatus("Saved");
      void loadVersions();
    } catch {
      setStatus("Offline — saved on this computer");
    }
  }

  useEffect(() => {
    const fallback = docRef.current;
    const local = readLocalDrawing(id, fallback);
    if (local) {
      ignore.current = true;
      replace({ ...local.drawing, id });
      dirty.current = local.dirty;
    }
    setReady(true);
    if (local?.dirty) {
      setStatus(typeof navigator !== "undefined" && navigator.onLine === false ? "Offline — saved on this computer" : "Saving");
      void flush();
    }
    let cancelled = false;
    void (async () => {
      try {
        const response = await fetch(`/internal/api/drawings/${id}`);
        if (!response.ok || cancelled || dirty.current) return;
        const body = (await response.json()) as { drawing?: unknown; updatedAt?: string };
        const serverTime = Date.parse(body.updatedAt ?? "");
        const localTime = Date.parse(local?.updatedAt ?? "");
        if (local && localTime > serverTime) return;
        ignore.current = true;
        replace({ ...parseDrawing(body.drawing, fallback), id });
        setStatus("Saved");
        void loadVersions();
      } catch {
        if (!cancelled && !dirty.current) setStatus("Offline — saved on this computer");
      }
    })();
    const onOnline = () => { void flush(); };
    window.addEventListener("online", onOnline);
    return () => {
      cancelled = true;
      window.removeEventListener("online", onOnline);
    };
  }, [id]);

  useEffect(() => {
    if (!ready) return;
    if (ignore.current) {
      ignore.current = false;
      return;
    }
    dirty.current = true;
    setStatus(typeof navigator !== "undefined" && navigator.onLine === false ? "Offline — saved on this computer" : "Saving");
    try {
      writeLocalDrawing(id, { drawing: doc, dirty: true, updatedAt: new Date().toISOString() });
    } catch {
      setStatus("Offline — saved on this computer");
    }
    const delay = nextSaveDelay(Date.now() - lastSaved.current);
    const timer = window.setTimeout(() => { void flush(); }, delay);
    const flushNow = () => { void flush(false); };
    const flushClose = () => { void flush(true); };
    window.addEventListener("blur", flushNow);
    window.addEventListener("pagehide", flushClose);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener("blur", flushNow);
      window.removeEventListener("pagehide", flushClose);
    };
  }, [doc, ready]);

  async function restore(versionId: string) {
    const response = await fetch(`/internal/api/drawings/${id}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ action: "restore", versionId }),
    });
    if (!response.ok) return;
    const body = (await response.json()) as { drawing?: unknown };
    const drawing = parseDrawing(body.drawing, docRef.current);
    ignore.current = true;
    dirty.current = false;
    replace({ ...drawing, id });
    setStatus("Saved");
    void loadVersions();
  }

  return { status, versions, restore };
}
