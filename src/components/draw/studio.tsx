"use client";

import { useEffect, useMemo, useReducer, useRef, useState } from "react";
import { snapAngle, type Pt } from "@/lib/draw/geometry";
import { materialList } from "@/lib/draw/materials";
import {
  companyName,
  emptyDrawing,
  fittingRuns,
  floorLabel,
  makeRun,
  measuredSegments,
  parseDrawing,
  symbolCatalogue,
  type FixtureRoute,
  type CompanyId,
  type Drawing,
  type FloorId,
  type Purpose,
  type Run,
  type SegmentProps,
  type Status,
} from "@/lib/draw/model";
import { drawPlan, findSegment, findSuggestion, findSymbol, type View } from "@/lib/draw/paint";
import { buildDrawingPdf } from "@/lib/draw/pdf";
import { rasterizePdfFirstPage } from "@/lib/draw/raster";
import { bendLabel, type BendKind } from "@/lib/draw/fittings";
import { compressDataUrl } from "@/lib/draw/compress";
import { useDrawingSync } from "@/components/draw/sync";
import { complianceItems, visibleChecks } from "@/lib/draw/compliance";
import { fixtureRouteLabel, keptPolylines, refreshSuggestions } from "@/lib/draw/route";
import { splitRunAt, splitRunAtSymbols } from "@/lib/draw/split";
import { defaultGrade, fixtureUnitRatings, gradeText, isFixtureKind, pipeMaterials, pipeSizes, routeLabel, routes, serviceColour, serviceLabel, services, sizeLabel, type Route, type Service } from "@/lib/draw/standards";

type SegmentPick = { runId: string; index: number };
type Selection =
  | { kind: "segment"; items: SegmentPick[] }
  | { kind: "symbol"; id: string }
  | { kind: "suggestion"; id: string; index: number }
  | null;

type History = { doc: Drawing; past: Drawing[]; future: Drawing[] };

type HistoryAction =
  | { type: "commit"; doc: Drawing }
  | { type: "preview"; doc: Drawing }
  | { type: "settle"; before: Drawing }
  | { type: "undo" }
  | { type: "redo" }
  | { type: "replace"; drawing: Drawing };

function historyReducer(state: History, action: HistoryAction): History {
  if (action.type === "replace") return { doc: action.drawing, past: [], future: [] };
  if (action.type === "preview") return { ...state, doc: action.doc };
  if (action.type === "settle") {
    if (action.before === state.doc) return state;
    return { doc: state.doc, past: [...state.past, action.before].slice(-40), future: [] };
  }
  if (action.type === "commit") return { doc: action.doc, past: [...state.past, state.doc].slice(-40), future: [] };
  if (action.type === "undo") {
    const previous = state.past.at(-1);
    if (!previous) return state;
    return { doc: previous, past: state.past.slice(0, -1), future: [state.doc, ...state.future] };
  }
  const next = state.future[0];
  if (!next) return state;
  return { doc: next, past: [...state.past, state.doc], future: state.future.slice(1) };
}

function melbourneToday(): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Australia/Melbourne", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
}

function uid(): string {
  return crypto.randomUUID();
}

function download(bytes: BlobPart | Uint8Array, name: string, type: string) {
  const body = bytes instanceof Uint8Array ? (bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer) : bytes;
  const url = URL.createObjectURL(new Blob([body], { type }));
  const link = document.createElement("a");
  link.href = url;
  link.download = name;
  link.click();
  URL.revokeObjectURL(url);
}

export function DrawStudio({ drawingId, drawnBy }: { drawingId: string; drawnBy: string }) {
  const [history, dispatch] = useReducer(historyReducer, null, () => ({ doc: emptyDrawing(drawnBy, melbourneToday(), drawingId), past: [], future: [] }));
  const doc = history.doc;
  const [tool, setTool] = useState<"select" | "pan" | "line" | "symbol" | "note" | "dimension" | "measure" | "scale">("line");
  const [service, setService] = useState<Service>("drainage");
  const [status, setStatus] = useState<Status>("new");
  const [symbolKind, setSymbolKind] = useState<string>("io");
  const [otherLabel, setOtherLabel] = useState("Other");
  const [noteText, setNoteText] = useState("");
  const [draft, setDraft] = useState<Pt[]>([]);
  const draftRef = useRef<Pt[]>([]);
  const [anchor, setAnchor] = useState<Pt | null>(null);
  const [hover, setHover] = useState<Pt | null>(null);
  const [selection, setSelection] = useState<Selection>(null);
  const [view, setView] = useState<View>({ x: 40, y: 40, z: 1 });
  const [storageNote, setStorageNote] = useState("");
  const [scaleText, setScaleText] = useState("1000");
  const [scaleUnit, setScaleUnit] = useState<"mm" | "m">("mm");
  const sync = useDrawingSync(drawingId, doc, (drawing) => dispatch({ type: "replace", drawing: { ...drawing, id: drawingId } }));
  const [measureLabel, setMeasureLabel] = useState("");
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const imageRef = useRef<HTMLImageElement | null>(null);
  const viewRef = useRef(view);
  const dragBefore = useRef<Drawing | null>(null);
  const panStart = useRef<{ x: number; y: number; view: View } | null>(null);
  const pressTimer = useRef<number | null>(null);
  const [checksOpen, setChecksOpen] = useState(false);
  const [canvasSize, setCanvasSize] = useState({ w: 0, h: 0 });
  viewRef.current = view;
  const sheet = doc.floors[doc.active];

  useEffect(() => {
    const url = sheet.background;
    if (!url) {
      imageRef.current = null;
      return;
    }
    const image = new Image();
    image.onload = () => {
      imageRef.current = image;
      setCanvasSize((size) => ({ ...size }));
    };
    image.src = url;
  }, [sheet.background]);

  function paint() {
    const canvas = canvasRef.current;
    const context = canvas?.getContext("2d");
    if (!canvas || !context) return;
    drawPlan(context, {
      width: canvas.width,
      height: canvas.height,
      view: viewRef.current,
      image: imageRef.current,
      sheet,
      purpose: doc.purpose,
      mmPerPx: doc.mmPerPx,
      draft,
      hover: tool === "line" ? hover : null,
      selected: selection?.kind === "segment" ? selection.items : [],
      northDeg: doc.northDeg,
    });
  }

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || canvasSize.w === 0) return;
    canvas.width = canvasSize.w;
    canvas.height = canvasSize.h;
    paint();
  });

  useEffect(() => {
    const parent = canvasRef.current?.parentElement;
    if (!parent) return;
    const observer = new ResizeObserver(() => setCanvasSize({ w: parent.clientWidth, h: parent.clientHeight }));
    observer.observe(parent);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const onWheel = (event: WheelEvent) => {
      event.preventDefault();
      const rect = canvas.getBoundingClientRect();
      const sx = event.clientX - rect.left;
      const sy = event.clientY - rect.top;
      const current = viewRef.current;
      const factor = event.deltaY < 0 ? 1.1 : 0.9;
      const nextZoom = Math.min(8, Math.max(0.2, current.z * factor));
      const worldX = (sx - current.x) / current.z;
      const worldY = (sy - current.y) / current.z;
      setView({ z: nextZoom, x: sx - worldX * nextZoom, y: sy - worldY * nextZoom });
    };
    canvas.addEventListener("wheel", onWheel, { passive: false });
    return () => canvas.removeEventListener("wheel", onWheel);
  }, []);

  function worldPoint(event: React.PointerEvent<HTMLCanvasElement>): Pt {
    const rect = event.currentTarget.getBoundingClientRect();
    const current = viewRef.current;
    return { x: (event.clientX - rect.left - current.x) / current.z, y: (event.clientY - rect.top - current.y) / current.z };
  }

  function snapped(point: Pt, shift: boolean): Pt {
    const from = draftRef.current.at(-1);
    return from ? snapAngle(from, point, shift) : point;
  }

  function updateSheet(recipe: (current: Drawing["floors"][FloorId]) => Drawing["floors"][FloorId]) {
    dispatch({
      type: "commit",
      doc: { ...doc, floors: { ...doc.floors, [doc.active]: recipe(sheet) } },
    });
  }

  function patchDoc(patch: Partial<Drawing>) {
    dispatch({ type: "commit", doc: { ...doc, ...patch } });
  }

  function onPointerDown(event: React.PointerEvent<HTMLCanvasElement>) {
    const point = worldPoint(event);
    if (tool === "pan" || event.button === 1) {
      event.currentTarget.setPointerCapture(event.pointerId);
      panStart.current = { x: event.clientX, y: event.clientY, view: viewRef.current };
      return;
    }
    if (tool === "line") {
      if (event.detail >= 2) {
        const points = draftRef.current.length >= 2 ? draftRef.current : [];
        draftRef.current = [];
        setDraft([]);
        setHover(null);
        if (points.length >= 2) {
          const run = splitRunAtSymbols(makeRun(uid(), service, status, points), sheet.symbols, 14);
          updateSheet((current) => ({ ...current, runs: [...current.runs, run] }));
        }
        return;
      }
      const next = snapped(point, event.shiftKey);
      draftRef.current = [...draftRef.current, next];
      setDraft(draftRef.current);
      return;
    }
    if (tool === "symbol") {
      const placed = { id: uid(), kind: symbolKind, x: point.x, y: point.y, label: symbolKind === "other" ? otherLabel : "" };
      updateSheet((current) => {
        const runs = current.runs.map((run) => splitRunAtSymbols(run, [placed], 14));
        const refreshed = refreshSuggestions([...current.symbols, placed], current.suggestions, doc.mmPerPx);
        return { ...current, runs, symbols: refreshed.symbols, suggestions: refreshed.suggestions };
      });
      return;
    }
    if (tool === "note" && noteText.trim()) {
      updateSheet((current) => ({ ...current, notes: [...current.notes, { id: uid(), x: point.x, y: point.y, text: noteText.trim() }] }));
      return;
    }
    if (tool === "dimension" || tool === "measure" || tool === "scale") {
      const next = anchor ? snapped(point, event.shiftKey) : point;
      if (!anchor) {
        setAnchor(next);
        return;
      }
      if (tool === "dimension") {
        updateSheet((current) => ({ ...current, dimensions: [...current.dimensions, { id: uid(), a: anchor, b: next }] }));
      }
      if (tool === "measure") {
        const { lengthMm } = requireLength(anchor, next, doc.mmPerPx);
        setMeasureLabel(lengthMm == null ? "Set the scale first." : `${(lengthMm / 1000).toFixed(3)} m`);
      }
      if (tool === "scale") {
        const typed = Number(scaleText);
        const realMm = scaleUnit === "m" ? typed * 1000 : typed;
        const { mmPerPixel } = awaitScale(anchor, next, realMm);
        if (mmPerPixel) patchDoc({ mmPerPx: mmPerPixel });
        else setMeasureLabel("Those two points are the same.");
      }
      setAnchor(null);
      return;
    }
    const symbolId = findSymbol(sheet.symbols, point, 16);
    if (symbolId) {
      setSelection({ kind: "symbol", id: symbolId });
      dragBefore.current = doc;
      setAnchor(point);
      event.currentTarget.setPointerCapture(event.pointerId);
      return;
    }
    const suggested = findSuggestion(sheet.suggestions, point, 10);
    if (suggested) {
      setSelection({ kind: "suggestion", ...suggested });
      updateSheet((current) => ({
        ...current,
        suggestions: current.suggestions.map((item) =>
          item.id === suggested.id ? { ...item, kept: item.kept.map((kept, index) => (index === suggested.index ? !kept : kept)) } : item,
        ),
      }));
      return;
    }
    const segment = findSegment(sheet.runs, point, 10);
    if (!segment) {
      setSelection(null);
      return;
    }
    if (pressTimer.current) window.clearTimeout(pressTimer.current);
    pressTimer.current = window.setTimeout(() => {
      updateSheet((current) => ({
        ...current,
        runs: current.runs.map((run) => (run.id === segment.runId ? splitRunAt(run, segment.index, point) : run)),
      }));
      pressTimer.current = null;
    }, 550);
    setSelection((current) => {
      const pick = { runId: segment.runId, index: segment.index };
      if (event.shiftKey && current?.kind === "segment") {
        const exists = current.items.some((item) => item.runId === pick.runId && item.index === pick.index);
        const items = exists ? current.items.filter((item) => item.runId !== pick.runId || item.index !== pick.index) : [...current.items, pick];
        return items.length ? { kind: "segment", items } : null;
      }
      return { kind: "segment", items: [pick] };
    });
  }

  function onPointerMove(event: React.PointerEvent<HTMLCanvasElement>) {
    const point = worldPoint(event);
    if (panStart.current && event.currentTarget.hasPointerCapture(event.pointerId)) {
      const start = panStart.current;
      setView({ ...start.view, x: start.view.x + event.clientX - start.x, y: start.view.y + event.clientY - start.y });
      return;
    }
    if (tool === "line") setHover(snapped(point, event.shiftKey));
    if (selection?.kind === "symbol" && anchor && event.currentTarget.hasPointerCapture(event.pointerId)) {
      const dx = point.x - anchor.x;
      const dy = point.y - anchor.y;
      setAnchor(point);
      dispatch({
        type: "preview",
        doc: {
          ...doc,
          floors: {
            ...doc.floors,
            [doc.active]: {
              ...sheet,
              symbols: sheet.symbols.map((symbol) => (symbol.id === selection.id ? { ...symbol, x: symbol.x + dx, y: symbol.y + dy } : symbol)),
            },
          },
        },
      });
    }
  }

  function onPointerUp() {
    if (pressTimer.current) window.clearTimeout(pressTimer.current);
    pressTimer.current = null;
    panStart.current = null;
    if (dragBefore.current) {
      const moved = doc;
      dispatch({ type: "settle", before: dragBefore.current });
      dragBefore.current = null;
      const symbols = moved.floors[moved.active].symbols;
      if (symbols.some((symbol) => symbol.kind === "io" || isFixtureKind(symbol.kind))) {
        const refreshed = refreshSuggestions(symbols, moved.floors[moved.active].suggestions, moved.mmPerPx);
        dispatch({
          type: "preview",
          doc: { ...moved, floors: { ...moved.floors, [moved.active]: { ...moved.floors[moved.active], symbols: refreshed.symbols, suggestions: refreshed.suggestions } } },
        });
      }
    }
  }

  function selectedItems(): SegmentPick[] {
    return selection?.kind === "segment" ? selection.items : [];
  }

  function patchSegment(patch: Partial<SegmentProps>) {
    const picks = selectedItems();
    if (picks.length === 0) return;
    updateSheet((current) => ({
      ...current,
      runs: current.runs.map((run) => ({
        ...run,
        segments: run.segments.map((segment, index) => (picks.some((pick) => pick.runId === run.id && pick.index === index) ? { ...segment, ...patch } : segment)),
      })),
    }));
  }

  function removeSelection() {
    if (selection?.kind === "symbol") {
      updateSheet((current) => {
        const symbols = current.symbols.filter((symbol) => symbol.id !== selection.id);
        const refreshed = refreshSuggestions(symbols, current.suggestions, doc.mmPerPx);
        return { ...current, symbols: refreshed.symbols, suggestions: refreshed.suggestions };
      });
      setSelection(null);
    }
    if (selection?.kind === "segment") {
      const runIds = new Set(selection.items.map((item) => item.runId));
      updateSheet((current) => ({ ...current, runs: current.runs.filter((run) => !runIds.has(run.id)) }));
      setSelection(null);
    }
  }

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      if (target && (target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.tagName === "SELECT")) return;
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "z") {
        event.preventDefault();
        dispatch({ type: event.shiftKey ? "redo" : "undo" });
      }
      if (event.key === "Escape") {
        draftRef.current = [];
        setDraft([]);
        setAnchor(null);
      }
      if (event.key === "Delete" || event.key === "Backspace") removeSelection();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  const list = useMemo(
    () => materialList(measuredSegments(sheet.runs), fittingRuns(sheet.runs), sheet.symbols, doc.mmPerPx ?? 0, 12),
    [sheet, doc.mmPerPx],
  );
  const picks = selectedItems();
  const firstPick = picks[0];
  const pickedRun = firstPick ? sheet.runs.find((run) => run.id === firstPick.runId) : undefined;
  const segment = pickedRun && firstPick ? pickedRun.segments[firstPick.index] : undefined;
  const selectedSymbol = selection?.kind === "symbol" ? sheet.symbols.find((item) => item.id === selection.id) : undefined;
  const checks = visibleChecks(complianceItems(doc), doc.checks ?? {});

  async function onPlan(file: File) {
    const raw = file.type === "application/pdf" ? await rasterizePdfFirstPage(await file.arrayBuffer()) : await fileToDataUrl(file);
    const url = await compressDataUrl(raw);
    updateSheet((current) => ({ ...current, background: url }));
  }

  async function exportPdf() {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/png"));
    if (!blob) return;
    const bytes = await buildDrawingPdf({
      png: new Uint8Array(await blob.arrayBuffer()),
      company: companyName[doc.company],
      purpose: doc.purpose === "as-laid" ? "As-laid" : "Design",
      address: doc.address,
      job: doc.job,
      drawnBy: doc.drawnBy,
      date: doc.date,
      floor: doc.active === "gf" ? "GF" : "FF",
      northDeg: doc.northDeg,
      scaleLabel: doc.mmPerPx ? `${Math.round(1000 / doc.mmPerPx)} px = 1 m` : "not set",
      rows: list.rows,
      glue: list.glue,
    });
    download(bytes, `${doc.job || "drawing"}.pdf`, "application/pdf");
  }

  function exportCsv() {
    const header = "service,size_mm,material,metres,lengths_6m";
    const lines = list.rows.map((row) => [row.serviceLabel, row.sizeMm, row.material, row.metres.toFixed(3), row.lengths].join(","));
    const parts = list.segments.map((row, index) => `segment ${index + 1},${row.serviceLabel},${row.sizeMm},${row.material},${row.metres.toFixed(3)}`);
    const glue = list.glue.map((row) => `${row.serviceLabel} solvent tins,${row.tins}`);
    download([header, ...lines, "per segment", ...parts, `bedding sand m3,${list.sand.cubicMetres}`, ...glue].join("\n"), `${doc.job || "materials"}.csv`, "text/csv");
  }

  function setFixtureRoute(id: string, choice: FixtureRoute | "") {
    updateSheet((current) => {
      const symbols = current.symbols.map((symbol) => (symbol.id === id ? { ...symbol, fixtureRoute: choice || undefined } : symbol));
      return { ...current, ...refreshSuggestions(symbols, current.suggestions, doc.mmPerPx) };
    });
  }

  function acceptSuggestion(id: string, partial: boolean) {
    updateSheet((current) => {
      const suggestion = current.suggestions.find((item) => item.id === id);
      if (!suggestion) return current;
      const paths = partial ? keptPolylines(suggestion) : [suggestion.points];
      const runs = paths.filter((points) => points.length >= 2).map((points) => makeRun(uid(), "drainage", "new", points));
      return {
        ...current,
        runs: [...current.runs, ...runs],
        symbols: current.symbols.map((symbol) => (symbol.suggested && symbol.kind === "io" ? { ...symbol, suggested: false } : symbol)),
        suggestions: current.suggestions.filter((item) => item.id !== id),
      };
    });
  }

  function jumpTo(at: { x: number; y: number }) {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const zoom = 1.6;
    setView({ z: zoom, x: canvas.clientWidth / 2 - at.x * zoom, y: canvas.clientHeight / 2 - at.y * zoom });
  }

  return (
    <>
      <p className="p-8 text-base text-slate-700 min-[1100px]:hidden">Open drawings on a desktop screen.</p>
      <div className="hidden h-screen min-h-0 grid-rows-[auto_minmax(0,1fr)] bg-slate-100 text-slate-800 min-[1100px]:grid">
        <header className="flex flex-wrap items-center gap-3 border-b border-slate-300 bg-white px-4 py-2">
          <a href="/internal/draw" className="text-sm font-semibold text-brand-navy underline">My drawings</a>
          <h1 className="text-base font-semibold text-brand-navy">Drawing</h1>
          <p className="text-sm font-semibold text-brand-navy">{sync.status}</p>
          <FloorButton active={doc.active === "gf"} onClick={() => patchDoc({ active: "gf" })}>GF</FloorButton>
          <FloorButton active={doc.active === "ff"} onClick={() => patchDoc({ active: "ff" })}>FF</FloorButton>
          <select value={doc.purpose} onChange={(event) => patchDoc({ purpose: event.target.value as Purpose })} className="h-9 rounded-md border border-slate-300 px-2 text-sm">
            <option value="design">Design</option>
            <option value="as-laid">As-laid</option>
          </select>
          <select value={doc.company} onChange={(event) => patchDoc({ company: event.target.value as CompanyId })} className="h-9 rounded-md border border-slate-300 px-2 text-sm">
            <option value="emoro">Emoro Building</option>
            <option value="emporo">Emporo Plumbing</option>
          </select>
          <button type="button" className="h-9 rounded-md border border-slate-300 px-3 text-sm" onClick={() => dispatch({ type: "undo" })}>Undo</button>
          <button type="button" className="h-9 rounded-md border border-slate-300 px-3 text-sm" onClick={() => dispatch({ type: "redo" })}>Redo</button>
          <button type="button" className="h-9 rounded-md border border-slate-300 px-3 text-sm" onClick={() => download(JSON.stringify(doc, null, 2), `${doc.job || "drawing"}.json`, "application/json")}>Save JSON</button>
          <label className="h-9 cursor-pointer rounded-md border border-slate-300 px-3 text-sm leading-9">
            Load JSON
            <input type="file" accept="application/json" className="hidden" onChange={(event) => void loadJson(event.target.files?.[0], (next) => dispatch({ type: "replace", drawing: { ...next, id: drawingId } }))} />
          </label>
          <button type="button" className="h-9 rounded-md bg-brand-navy px-3 text-sm font-semibold text-white" onClick={() => void exportPdf()}>Export PDF</button>
          <button type="button" className="h-9 rounded-md border border-slate-300 px-3 text-sm" onClick={exportCsv}>Export CSV</button>
          <button type="button" className="h-9 rounded-md border border-slate-300 px-3 text-sm" onClick={() => setChecksOpen(true)}>Check</button>
        </header>
        <div className="grid min-h-0 grid-cols-[200px_minmax(0,1fr)_320px]">
          <aside className="overflow-auto border-r border-slate-300 bg-white p-3">
            <p className="text-xs font-semibold text-slate-500">{floorLabel[doc.active]}</p>
            <div className="mt-3 flex flex-col gap-1">
              {(["select", "pan", "line", "symbol", "note", "dimension", "measure", "scale"] as const).map((item) => (
                <button key={item} type="button" onClick={() => { setTool(item); setDraft([]); setAnchor(null); }} className={`h-9 rounded-md px-2 text-left text-sm ${tool === item ? "bg-brand-navy text-white" : "border border-slate-200"}`}>
                  {item === "line" ? "Draw line" : item === "scale" ? "Set scale" : item[0]?.toUpperCase() + item.slice(1)}
                </button>
              ))}
            </div>
            <p className="mt-4 text-xs font-semibold text-slate-500">Service</p>
            <div className="mt-1 flex flex-col gap-1">
              {services.map((item) => (
                <button key={item} type="button" onClick={() => setService(item)} className="h-8 rounded-md border border-slate-200 px-2 text-left text-sm" style={{ boxShadow: service === item ? `inset 4px 0 0 ${serviceColour[item]}` : undefined }}>
                  {serviceLabel[item]}
                </button>
              ))}
            </div>
            <div className="mt-3 flex gap-1">
              <button type="button" onClick={() => setStatus("new")} className={`h-8 flex-1 rounded-md text-sm ${status === "new" ? "bg-brand-navy text-white" : "border border-slate-200"}`}>New</button>
              <button type="button" onClick={() => setStatus("existing")} className={`h-8 flex-1 rounded-md text-sm ${status === "existing" ? "bg-slate-500 text-white" : "border border-slate-200"}`}>Existing</button>
            </div>
            <p className="mt-4 text-xs text-slate-500">Shift locks 45°. Double-click ends a line. Shift-click adds segments. Hold a line to split it. Scroll to zoom.</p>
          </aside>
          <div className="relative min-h-0">
            <canvas ref={canvasRef} className="h-full w-full touch-none" onPointerDown={onPointerDown} onPointerMove={onPointerMove} onPointerUp={onPointerUp} />
            {measureLabel ? <p className="absolute bottom-3 left-3 rounded-md bg-white px-2 py-1 text-sm shadow">{measureLabel}</p> : null}
            {checksOpen ? (
              <div className="absolute inset-x-8 top-8 z-10 max-h-[70%] overflow-auto rounded-md border border-slate-300 bg-white p-4 shadow-lg">
                <div className="flex items-center justify-between gap-3">
                  <h2 className="text-base font-semibold text-brand-navy">Compliance</h2>
                  <button type="button" className="h-8 rounded-md border border-slate-300 px-2 text-sm" onClick={() => setChecksOpen(false)}>Close</button>
                </div>
                <ul className="mt-3 space-y-3">
                  {checks.length === 0 ? <li className="text-sm">Nothing to flag on this floor.</li> : null}
                  {checks.map((item) => (
                    <li key={item.id} className="rounded-md border border-slate-200 p-2">
                      <button type="button" className="text-left text-sm font-semibold" onClick={() => item.at && jumpTo(item.at)}>{item.group}: {item.title}</button>
                      <p className="mt-1 text-xs text-slate-600">{item.detail}</p>
                      <p className="mt-1 text-xs">{item.unverified ? "Unverified figure." : "Figure from the named source."} {item.state === "open" ? "" : item.state === "fixed" ? "Marked fixed." : "Marked intentional."}</p>
                      <div className="mt-2 flex gap-2">
                        <button type="button" className="h-8 rounded-md border border-slate-300 px-2 text-xs" onClick={() => patchDoc({ checks: { ...doc.checks, [item.id]: "fixed" } })}>Fixed</button>
                        <button type="button" className="h-8 rounded-md border border-slate-300 px-2 text-xs" onClick={() => patchDoc({ checks: { ...doc.checks, [item.id]: "intentional" } })}>Intentional</button>
                      </div>
                    </li>
                  ))}
                </ul>
              </div>
            ) : null}
          </div>
          <aside className="overflow-auto border-l border-slate-300 bg-white p-3 text-sm">
            <label className="flex flex-col gap-1">
              Plan background
              <input type="file" accept="application/pdf,image/png,image/jpeg,image/webp" onChange={(event) => { const file = event.target.files?.[0]; if (file) void onPlan(file); }} />
            </label>
            <div className="mt-3 grid grid-cols-[auto_1fr] items-center gap-2">
              <span>Real distance</span>
              <span className="flex gap-1">
                <input value={scaleText} onChange={(event) => setScaleText(event.target.value)} className="h-8 w-24 rounded-md border border-slate-300 px-2" />
                <select value={scaleUnit} onChange={(event) => setScaleUnit(event.target.value as "mm" | "m")} className="h-8 rounded-md border border-slate-300 px-1">
                  <option value="mm">mm</option>
                  <option value="m">m</option>
                </select>
              </span>
              <span>North</span>
              <input type="range" min={0} max={359} value={doc.northDeg} onChange={(event) => dispatch({ type: "commit", doc: { ...doc, northDeg: Number(event.target.value) } })} />
            </div>
            <p className="mt-2 text-xs text-slate-500">{doc.mmPerPx ? "Scale is set." : "Set scale: choose Set scale, click two points, then the distance is applied."}</p>
            {selectedSymbol && isFixtureKind(selectedSymbol.kind) ? (
              <fieldset className="mt-4 space-y-2 rounded-md border border-slate-200 p-2">
                <legend className="px-1 text-xs font-semibold">Fixture {fixtureUnitRatings[selectedSymbol.kind].units} FU{fixtureUnitRatings[selectedSymbol.kind].unverified ? " unverified" : ""}</legend>
                <label className="flex flex-col">Drainage route
                  <select value={selectedSymbol.fixtureRoute ?? ""} onChange={(event) => setFixtureRoute(selectedSymbol.id, event.target.value as FixtureRoute | "")} className="h-8 rounded-md border border-slate-300 px-1">
                    <option value="">Not set</option>
                    {(Object.keys(fixtureRouteLabel) as FixtureRoute[]).map((choice) => <option key={choice} value={choice}>{fixtureRouteLabel[choice]}</option>)}
                  </select>
                </label>
                <p className="text-xs text-slate-500">A dashed line is the suggested route. Click a part to keep it. Drag a dashed IO.</p>
              </fieldset>
            ) : null}
            {sheet.suggestions.length > 0 ? (
              <div className="mt-3 space-y-2">
                {sheet.suggestions.map((suggestion) => (
                  <div key={suggestion.id} className="rounded-md border border-dashed border-slate-400 p-2">
                    <p className="text-xs font-semibold">Suggested {fixtureRouteLabel[suggestion.choice]}</p>
                    <div className="mt-2 flex flex-wrap gap-1">
                      <button type="button" className="h-8 rounded-md bg-brand-navy px-2 text-xs text-white" onClick={() => acceptSuggestion(suggestion.id, false)}>Accept</button>
                      <button type="button" className="h-8 rounded-md border border-slate-300 px-2 text-xs" onClick={() => acceptSuggestion(suggestion.id, true)}>Keep parts</button>
                      <button type="button" className="h-8 rounded-md border border-slate-300 px-2 text-xs" onClick={() => updateSheet((current) => ({ ...current, suggestions: current.suggestions.filter((item) => item.id !== suggestion.id) }))}>Redraw</button>
                    </div>
                  </div>
                ))}
              </div>
            ) : null}
            {segment && pickedRun ? (
              <fieldset className="mt-4 space-y-2 rounded-md border border-slate-200 p-2">
                <legend className="px-1 text-xs font-semibold">{picks.length > 1 ? `${picks.length} segments` : "Segment"} {sizeLabel(segment.sizeMm)}</legend>
                <label className="flex flex-col">Size
                  <select value={segment.sizeMm} onChange={(event) => patchSegment({ sizeMm: Number(event.target.value) })} className="h-8 rounded-md border border-slate-300 px-1">
                    {pipeSizes[pickedRun.service].map((size) => <option key={size} value={size}>{sizeLabel(size)}</option>)}
                  </select>
                </label>
                <label className="flex flex-col">Material
                  <select value={segment.material} onChange={(event) => patchSegment({ material: event.target.value })} className="h-8 rounded-md border border-slate-300 px-1">
                    {pipeMaterials[pickedRun.service].map((material) => <option key={material}>{material}</option>)}
                  </select>
                </label>
                <label className="flex flex-col">Route
                  <select value={segment.route} onChange={(event) => patchSegment({ route: event.target.value as Route })} className="h-8 rounded-md border border-slate-300 px-1">
                    {routes.map((route) => <option key={route} value={route}>{routeLabel[route]}</option>)}
                  </select>
                </label>
                <label className="flex flex-col">Line
                  <select value={segment.vertical ?? "flat"} onChange={(event) => patchSegment({ vertical: event.target.value as SegmentProps["vertical"] })} className="h-8 rounded-md border border-slate-300 px-1">
                    <option value="flat">Along the plan</option>
                    <option value="rise">Rises</option>
                    <option value="drop">Drops</option>
                  </select>
                </label>
                {pickedRun.service === "drainage" ? (
                  <label className="flex flex-col">Grade 1:n
                    <input
                      value={segment.gradeAssumed ? (defaultGrade(segment.sizeMm)?.oneIn ?? "") : (segment.gradeOneIn ?? "")}
                      onChange={(event) => {
                        const oneIn = Number(event.target.value);
                        patchSegment({ gradeOneIn: oneIn > 0 ? oneIn : null, gradeAssumed: false });
                      }}
                      className="h-8 rounded-md border border-slate-300 px-2"
                    />
                  </label>
                ) : null}
                <p className="text-xs text-slate-500">
                  {pickedRun.service === "drainage" && segment.gradeAssumed ? gradeText(defaultGrade(segment.sizeMm)?.oneIn ?? 60, defaultGrade(segment.sizeMm)?.percent ?? 1.65, true) : "Edited grade"}
                </p>
                <label className="flex flex-col">Invert / depth
                  <input value={segment.invert} onChange={(event) => patchSegment({ invert: event.target.value })} className="h-8 rounded-md border border-slate-300 px-2" />
                </label>
                <button type="button" className="h-8 rounded-md border border-slate-300 px-2" onClick={removeSelection}>Delete line</button>
              </fieldset>
            ) : null}
            <p className="mt-4 text-xs font-semibold text-slate-500">Symbols</p>
            <div className="mt-1 grid grid-cols-2 gap-1">
              {symbolCatalogue.map((item) => (
                <button key={item.kind} type="button" onClick={() => { setSymbolKind(item.kind); setTool("symbol"); }} className={`h-8 rounded-md border px-1 text-left text-xs ${symbolKind === item.kind && tool === "symbol" ? "border-brand-navy bg-slate-100" : "border-slate-200"}`}>
                  {item.label}
                </button>
              ))}
            </div>
            {symbolKind === "other" ? <input value={otherLabel} onChange={(event) => setOtherLabel(event.target.value)} className="mt-2 h-8 w-full rounded-md border border-slate-300 px-2" placeholder="Label" /> : null}
            <label className="mt-3 flex flex-col">Note
              <input value={noteText} onChange={(event) => setNoteText(event.target.value)} className="h-8 rounded-md border border-slate-300 px-2" />
            </label>
            <h2 className="mt-4 text-sm font-semibold">Material list</h2>
            <table className="mt-1 w-full text-left text-xs">
              <thead><tr><th>Service</th><th>Size</th><th>m</th><th>6 m</th></tr></thead>
              <tbody>
                {list.rows.map((row) => (
                  <tr key={`${row.service}-${row.sizeMm}-${row.material}`}><td>{row.serviceLabel}</td><td>{row.sizeMm}</td><td>{row.metres.toFixed(2)}</td><td>{row.lengths}</td></tr>
                ))}
              </tbody>
            </table>
            <p className="mt-2 text-xs font-semibold">Per segment</p>
            <ul className="text-xs">
              {list.segments.map((row) => <li key={row.key}>{row.serviceLabel} {sizeLabel(row.sizeMm)} {row.material}: {row.metres.toFixed(2)} m</li>)}
            </ul>
            <p className="mt-1 text-xs">Bedding sand {list.sand.cubicMetres.toFixed(3)} m³. {list.sand.note}</p>
            {list.glue.map((row) => <p key={row.service} className="mt-1 text-xs">{row.serviceLabel}: {row.tins} × {row.label}</p>)}
            <p className="mt-1 text-xs text-slate-500">
              Bends {list.fittings.bends["bend-22"] + list.fittings.bends["bend-45"] + list.fittings.bends["bend-90"]}, junctions {list.fittings.junctions}. {(Object.entries(list.fittings.bends) as [BendKind, number][]).filter(([, count]) => count > 0).map(([kind, count]) => `${count} ${bendLabel(kind)}`).join(", ")}
            </p>
            <h2 className="mt-4 text-sm font-semibold">Title block</h2>
            <label className="mt-1 flex flex-col">Address<input value={doc.address} onChange={(event) => dispatch({ type: "commit", doc: { ...doc, address: event.target.value } })} className="h-8 rounded-md border border-slate-300 px-2" /></label>
            <label className="mt-1 flex flex-col">Job<input value={doc.job} onChange={(event) => dispatch({ type: "commit", doc: { ...doc, job: event.target.value } })} className="h-8 rounded-md border border-slate-300 px-2" /></label>
            <label className="mt-1 flex flex-col">Drawn by<input value={doc.drawnBy} onChange={(event) => dispatch({ type: "commit", doc: { ...doc, drawnBy: event.target.value } })} className="h-8 rounded-md border border-slate-300 px-2" /></label>
            <label className="mt-1 flex flex-col">Date<input value={doc.date} onChange={(event) => dispatch({ type: "commit", doc: { ...doc, date: event.target.value } })} className="h-8 rounded-md border border-slate-300 px-2" /></label>
            {storageNote ? <p className="mt-2 text-xs text-slate-600">{storageNote}</p> : null}
            {sync.versions.length > 1 ? (
              <div className="mt-3">
                <p className="text-xs font-semibold text-slate-500">Earlier versions</p>
                <ul className="mt-1 space-y-1">
                  {sync.versions.slice(0, 20).map((version) => (
                    <li key={version.id}>
                      <button type="button" className="text-left text-xs underline" onClick={() => void sync.restore(version.id)}>
                        Restore {new Date(version.savedAt).toLocaleString("en-AU", { timeZone: "Australia/Melbourne" })}
                      </button>
                    </li>
                  ))}
                </ul>
              </div>
            ) : null}
          </aside>
        </div>
      </div>
    </>
  );
}

function FloorButton({ active, onClick, children }: { active: boolean; onClick: () => void; children: string }) {
  return <button type="button" onClick={onClick} className={`h-9 rounded-md px-3 text-sm ${active ? "bg-brand-navy text-white" : "border border-slate-300"}`}>{children}</button>;
}

function requireLength(a: Pt, b: Pt, mmPerPx: number | null): { lengthMm: number | null } {
  if (!mmPerPx) return { lengthMm: null };
  return { lengthMm: Math.hypot(b.x - a.x, b.y - a.y) * mmPerPx };
}

function awaitScale(a: Pt, b: Pt, realMm: number): { mmPerPixel: number | null } {
  const pixels = Math.hypot(b.x - a.x, b.y - a.y);
  if (pixels <= 0 || !(realMm > 0)) return { mmPerPixel: null };
  return { mmPerPixel: realMm / pixels };
}

function fileToDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(new Error("The plan could not be read."));
    reader.readAsDataURL(file);
  });
}

async function loadJson(file: File | undefined, replace: (doc: Drawing) => void) {
  if (!file) return;
  const parsed = parseDrawing(JSON.parse(await file.text()), emptyDrawing("", melbourneToday()));
  replace(parsed);
}
