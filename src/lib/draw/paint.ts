import { closestOnSegment, distance, lengthMm, type Pt } from "@/lib/draw/geometry";
import type { DimensionItem, NoteItem, PlacedSymbol, Run, Sheet, SuggestedRoute } from "@/lib/draw/model";
import { defaultGrade, fixtureUnitRatings, gradeText, isFixtureKind, serviceColour, sizeLabel, type Service } from "@/lib/draw/standards";

export type View = { x: number; y: number; z: number };

const existingColour = "#94a3b8";

function mixTowardBlack(hex: string, amount: number): string {
  const value = hex.replace("#", "");
  const channels = [0, 2, 4].map((index) => Number.parseInt(value.slice(index, index + 2), 16));
  const mixed = channels.map((channel) => Math.round(channel * (1 - amount)));
  return `#${mixed.map((channel) => channel.toString(16).padStart(2, "0")).join("")}`;
}

export function pipeColour(service: Service, sizeMm: number, status: "existing" | "new"): string {
  if (status === "existing") return existingColour;
  const depth = Math.min(0.45, Math.max(0, (sizeMm - 15) / 300));
  return mixTowardBlack(serviceColour[service], depth);
}

export function pipeWidth(sizeMm: number): number {
  return 1.4 + sizeMm / 45;
}

function dashFor(route: Run["segments"][number]["route"], vertical: Run["segments"][number]["vertical"]): number[] {
  if (vertical === "rise" || vertical === "drop") return [4, 3];
  if (route === "wall") return [10, 7];
  if (route === "ceiling") return [14, 4, 2, 4];
  if (route === "above") return [2, 5];
  return [];
}

export function drawSymbol(ctx: CanvasRenderingContext2D, symbol: PlacedSymbol): void {
  const { x, y } = symbol;
  ctx.save();
  ctx.translate(x, y);
  ctx.lineWidth = 1.4;
  ctx.strokeStyle = "#0f172a";
  ctx.fillStyle = "#ffffff";
  ctx.font = "11px sans-serif";
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  const circle = (radius: number) => {
    ctx.beginPath();
    ctx.arc(0, 0, radius, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();
  };
  const caption = (text: string) => ctx.fillText(text, 0, 22);
  if (symbol.suggested) ctx.setLineDash([4, 3]);
  if (symbol.kind === "io" || symbol.kind === "org" || symbol.kind === "fwg" || symbol.kind === "vent" || symbol.kind === "ptr" || symbol.kind === "tmv") {
    circle(12);
    ctx.fillStyle = "#0f172a";
    const text = symbol.kind === "vent" ? "VP" : symbol.kind.toUpperCase();
    ctx.fillText(text, 0, 0);
  } else if (symbol.kind === "sewer") {
    ctx.strokeRect(-12, -12, 24, 24);
    ctx.fillStyle = "#0f172a";
    ctx.fillText("SC", 0, 0);
  } else if (symbol.kind === "rise" || symbol.kind === "drop") {
    ctx.beginPath();
    ctx.moveTo(0, symbol.kind === "rise" ? 12 : -12);
    ctx.lineTo(0, symbol.kind === "rise" ? -10 : 10);
    ctx.stroke();
    ctx.beginPath();
    if (symbol.kind === "rise") {
      ctx.moveTo(-6, -4);
      ctx.lineTo(0, -12);
      ctx.lineTo(6, -4);
    } else {
      ctx.moveTo(-6, 4);
      ctx.lineTo(0, 12);
      ctx.lineTo(6, 4);
    }
    ctx.stroke();
    caption(symbol.kind === "rise" ? "up" : "down");
  } else if (symbol.kind === "wc") {
    ctx.beginPath();
    ctx.ellipse(0, 2, 8, 11, 0, 0, Math.PI * 2);
    ctx.stroke();
    ctx.strokeRect(-8, -14, 16, 8);
  } else if (symbol.kind === "basin" || symbol.kind === "sink" || symbol.kind === "trough") {
    ctx.strokeRect(-14, -10, 28, 20);
    circle(3);
    caption(symbol.kind === "basin" ? "B" : symbol.kind === "sink" ? "S" : "LT");
  } else if (symbol.kind === "shower") {
    circle(12);
    ctx.beginPath();
    ctx.moveTo(-6, -2);
    ctx.lineTo(6, -2);
    ctx.moveTo(0, -8);
    ctx.lineTo(0, 4);
    ctx.stroke();
  } else if (symbol.kind === "bath") {
    ctx.strokeRect(-18, -8, 36, 16);
    ctx.beginPath();
    ctx.arc(12, 0, 4, 0, Math.PI * 2);
    ctx.stroke();
  } else if (symbol.kind === "dishwasher" || symbol.kind === "washing-machine") {
    ctx.strokeRect(-12, -12, 24, 24);
    circle(6);
    caption(symbol.kind === "dishwasher" ? "DW" : "WM");
  } else if (symbol.kind === "hws") {
    ctx.beginPath();
    ctx.ellipse(0, 0, 10, 16, 0, 0, Math.PI * 2);
    ctx.stroke();
    ctx.fillStyle = "#0f172a";
    ctx.fillText("HWS", 0, 0);
  } else if (symbol.kind === "gas-meter" || symbol.kind === "water-meter" || symbol.kind === "regulator") {
    ctx.strokeRect(-14, -10, 28, 20);
    ctx.fillStyle = "#0f172a";
    ctx.fillText(symbol.kind === "gas-meter" ? "GM" : symbol.kind === "water-meter" ? "WM" : "REG", 0, 0);
  } else if (symbol.kind === "stop-valve" || symbol.kind === "gate-valve" || symbol.kind === "ball-valve" || symbol.kind === "check-valve" || symbol.kind === "backflow") {
    ctx.beginPath();
    ctx.moveTo(-10, -8);
    ctx.lineTo(10, 8);
    ctx.lineTo(10, -8);
    ctx.lineTo(-10, 8);
    ctx.closePath();
    ctx.stroke();
    const name = symbol.kind === "stop-valve" ? "SV" : symbol.kind === "gate-valve" ? "GV" : symbol.kind === "ball-valve" ? "BV" : symbol.kind === "check-valve" ? "CV" : "BF";
    caption(name);
  } else if (isFixtureKind(symbol.kind)) {
    ctx.strokeRect(-14, -10, 28, 20);
    ctx.fillStyle = "#0f172a";
    ctx.fillText(symbol.kind.slice(0, 3).toUpperCase(), 0, 0);
    caption(`${fixtureUnitRatings[symbol.kind].units} FU${fixtureUnitRatings[symbol.kind].unverified ? "*" : ""}`);
  } else {
    ctx.strokeRect(-16, -10, 32, 20);
    ctx.fillStyle = "#0f172a";
    ctx.fillText((symbol.label || "Other").slice(0, 10), 0, 0);
  }
  if (isFixtureKind(symbol.kind)) {
    ctx.fillStyle = "#0f172a";
    ctx.font = "10px sans-serif";
    ctx.fillText(`${fixtureUnitRatings[symbol.kind].units} FU${fixtureUnitRatings[symbol.kind].unverified ? "*" : ""}`, 0, 34);
  }
  ctx.restore();
}

export function drawPlan(
  ctx: CanvasRenderingContext2D,
  input: {
    width: number;
    height: number;
    view: View;
    image: HTMLImageElement | null;
    sheet: Sheet;
    purpose: "design" | "as-laid";
    mmPerPx: number | null;
    draft: readonly Pt[];
    hover: Pt | null;
    selected: readonly { runId: string; index: number }[];
    northDeg: number;
  },
): void {
  const { width, height, view } = input;
  ctx.clearRect(0, 0, width, height);
  ctx.fillStyle = "#f8fafc";
  ctx.fillRect(0, 0, width, height);
  ctx.save();
  ctx.setTransform(view.z, 0, 0, view.z, view.x, view.y);
  if (input.image) ctx.drawImage(input.image, 0, 0);
  for (const run of input.sheet.runs) {
    run.segments.forEach((segment, index) => {
      const start = run.points[index];
      const end = run.points[index + 1];
      if (!start || !end) return;
      const selected = input.selected.some((item) => item.runId === run.id && item.index === index);
      ctx.save();
      ctx.lineCap = "round";
      ctx.setLineDash(dashFor(segment.route, segment.vertical ?? "flat"));
      ctx.lineWidth = pipeWidth(segment.sizeMm) / view.z;
      if (input.purpose === "as-laid" && run.status === "existing") ctx.globalAlpha = 0.45;
      if (input.purpose === "as-laid" && run.status === "new") {
        ctx.strokeStyle = "#ffffff";
        ctx.lineWidth = (pipeWidth(segment.sizeMm) + 3) / view.z;
        ctx.beginPath();
        ctx.moveTo(start.x, start.y);
        ctx.lineTo(end.x, end.y);
        ctx.stroke();
        ctx.lineWidth = pipeWidth(segment.sizeMm) / view.z;
      }
      ctx.strokeStyle = selected ? "#ea580c" : pipeColour(run.service, segment.sizeMm, run.status);
      ctx.beginPath();
      ctx.moveTo(start.x, start.y);
      ctx.lineTo(end.x, end.y);
      ctx.stroke();
      ctx.restore();
      const midX = (start.x + end.x) / 2;
      const midY = (start.y + end.y) / 2;
      ctx.save();
      ctx.fillStyle = "#0f172a";
      ctx.font = `${11 / view.z}px sans-serif`;
      ctx.fillText(sizeLabel(segment.sizeMm), midX, midY - 18 / view.z);
      if (segment.vertical === "rise" || segment.vertical === "drop") ctx.fillText(segment.vertical === "rise" ? "rises" : "drops", midX, midY + 22 / view.z);
      ctx.restore();
      if (run.service === "drainage" && input.mmPerPx) {
        const assumed = segment.gradeAssumed;
        const grade = assumed
          ? defaultGrade(segment.sizeMm)
          : segment.gradeOneIn
            ? { oneIn: segment.gradeOneIn, percent: Math.round((100 / segment.gradeOneIn) * 100) / 100 }
            : null;
        if (grade) {
          ctx.save();
          ctx.fillStyle = "#0f172a";
          ctx.font = `${11 / view.z}px sans-serif`;
          ctx.fillText(gradeText(grade.oneIn, grade.percent, assumed), (start.x + end.x) / 2, (start.y + end.y) / 2 - 8 / view.z);
          ctx.restore();
        }
      }
      if (segment.invert) {
        ctx.save();
        ctx.fillStyle = "#334155";
        ctx.font = `${10 / view.z}px sans-serif`;
        ctx.fillText(segment.invert, (start.x + end.x) / 2, (start.y + end.y) / 2 + 12 / view.z);
        ctx.restore();
      }
    });
  }
  for (const suggestion of input.sheet.suggestions ?? []) drawSuggestion(ctx, suggestion, view.z);
  if (input.draft.length > 0) {
    ctx.save();
    ctx.strokeStyle = "#0f172a";
    ctx.lineWidth = 1.5 / view.z;
    ctx.beginPath();
    input.draft.forEach((point, index) => (index === 0 ? ctx.moveTo(point.x, point.y) : ctx.lineTo(point.x, point.y)));
    if (input.hover) ctx.lineTo(input.hover.x, input.hover.y);
    ctx.stroke();
    ctx.restore();
  }
  for (const symbol of input.sheet.symbols) drawSymbol(ctx, symbol);
  for (const note of input.sheet.notes) drawNote(ctx, note, view.z);
  for (const dimension of input.sheet.dimensions) drawDimension(ctx, dimension, view.z, input.mmPerPx);
  ctx.restore();
  drawNorth(ctx, width, input.northDeg);
  drawScaleBar(ctx, height, view.z, input.mmPerPx);
}

function drawSuggestion(ctx: CanvasRenderingContext2D, suggestion: SuggestedRoute, zoom: number): void {
  suggestion.points.slice(1).forEach((point, index) => {
    const start = suggestion.points[index];
    if (!start) return;
    ctx.save();
    ctx.setLineDash(suggestion.kept[index] ? [] : [8, 6]);
    ctx.strokeStyle = suggestion.kept[index] ? "#c2410c" : "#64748b";
    ctx.lineWidth = (suggestion.kept[index] ? 2.4 : 1.4) / zoom;
    ctx.beginPath();
    ctx.moveTo(start.x, start.y);
    ctx.lineTo(point.x, point.y);
    ctx.stroke();
    ctx.restore();
  });
}

function drawNote(ctx: CanvasRenderingContext2D, note: NoteItem, zoom: number): void {
  ctx.save();
  ctx.fillStyle = "#0f172a";
  ctx.font = `${13 / zoom}px sans-serif`;
  ctx.fillText(note.text, note.x, note.y);
  ctx.restore();
}

function drawDimension(ctx: CanvasRenderingContext2D, dimension: DimensionItem, zoom: number, mmPerPx: number | null): void {
  ctx.save();
  ctx.strokeStyle = "#0f172a";
  ctx.fillStyle = "#0f172a";
  ctx.lineWidth = 1 / zoom;
  ctx.beginPath();
  ctx.moveTo(dimension.a.x, dimension.a.y);
  ctx.lineTo(dimension.b.x, dimension.b.y);
  ctx.stroke();
  const label = mmPerPx ? `${(lengthMm([dimension.a, dimension.b], mmPerPx) / 1000).toFixed(2)} m` : "set scale";
  ctx.font = `${12 / zoom}px sans-serif`;
  ctx.fillText(label, (dimension.a.x + dimension.b.x) / 2, (dimension.a.y + dimension.b.y) / 2 - 6 / zoom);
  ctx.restore();
}

function drawNorth(ctx: CanvasRenderingContext2D, width: number, degrees: number): void {
  ctx.save();
  ctx.translate(width - 48, 48);
  ctx.rotate((degrees * Math.PI) / 180);
  ctx.fillStyle = "#0f172a";
  ctx.beginPath();
  ctx.moveTo(0, -18);
  ctx.lineTo(7, 14);
  ctx.lineTo(0, 8);
  ctx.lineTo(-7, 14);
  ctx.closePath();
  ctx.fill();
  ctx.rotate((-degrees * Math.PI) / 180);
  ctx.font = "12px sans-serif";
  ctx.textAlign = "center";
  ctx.fillText("N", 0, -24);
  ctx.restore();
}

function drawScaleBar(ctx: CanvasRenderingContext2D, height: number, zoom: number, mmPerPx: number | null): void {
  ctx.save();
  ctx.translate(24, height - 36);
  ctx.fillStyle = "#0f172a";
  ctx.font = "12px sans-serif";
  if (!mmPerPx) {
    ctx.fillText("Scale not set", 0, 0);
    ctx.restore();
    return;
  }
  const pixels = (1000 / mmPerPx) * zoom;
  const shown = Math.min(180, Math.max(40, pixels));
  const metres = (shown / zoom) * mmPerPx / 1000;
  ctx.strokeStyle = "#0f172a";
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.moveTo(0, 0);
  ctx.lineTo(shown, 0);
  ctx.moveTo(0, -6);
  ctx.lineTo(0, 6);
  ctx.moveTo(shown, -6);
  ctx.lineTo(shown, 6);
  ctx.stroke();
  ctx.fillText(`${metres.toFixed(2)} m`, 0, 18);
  ctx.restore();
}

export function findSegment(runs: readonly Run[], point: Pt, tolerance: number): { runId: string; index: number } | null {
  const best: { runId: string; index: number; distance: number } = { runId: "", index: -1, distance: Number.POSITIVE_INFINITY };
  for (const run of runs) {
    for (let index = 0; index < run.segments.length; index += 1) {
      const start = run.points[index];
      const end = run.points[index + 1];
      if (!start || !end) continue;
      const gap = closestOnSegment(point, start, end).distance;
      if (gap > tolerance || gap >= best.distance) continue;
      best.runId = run.id;
      best.index = index;
      best.distance = gap;
    }
  }
  return best.index >= 0 ? { runId: best.runId, index: best.index } : null;
}

export function findSuggestion(suggestions: readonly SuggestedRoute[], point: Pt, tolerance: number): { id: string; index: number } | null {
  let best: { id: string; index: number; distance: number } | null = null;
  for (const suggestion of suggestions) {
    for (let index = 0; index < suggestion.points.length - 1; index += 1) {
      const start = suggestion.points[index];
      const end = suggestion.points[index + 1];
      if (!start || !end) continue;
      const hit = closestOnSegment(point, start, end);
      if (hit.distance > tolerance) continue;
      if (!best || hit.distance < best.distance) best = { id: suggestion.id, index, distance: hit.distance };
    }
  }
  return best ? { id: best.id, index: best.index } : null;
}

export function findSymbol(symbols: readonly PlacedSymbol[], point: Pt, tolerance: number): string | null {
  let best: { id: string; distance: number } | null = null;
  for (const symbol of symbols) {
    const gap = distance(point, symbol);
    if (gap > tolerance) continue;
    if (!best || gap < best.distance) best = { id: symbol.id, distance: gap };
  }
  return best?.id ?? null;
}
