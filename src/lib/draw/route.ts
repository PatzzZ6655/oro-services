import { distance, type Pt } from "@/lib/draw/geometry";
import type { FixtureRoute, PlacedSymbol, SuggestedRoute } from "@/lib/draw/model";
import { isFixtureKind } from "@/lib/draw/standards";

export const fixtureRouteLabel: Record<FixtureRoute, string> = {
  wall: "Through wall / outside",
  slab: "Under slab",
  mixed: "Mixed",
};

export function suggestIoPoint(fixture: Pt, mmPerPx: number | null): Pt {
  const px = mmPerPx && mmPerPx > 0 ? 2500 / mmPerPx : 120;
  return { x: fixture.x + px, y: fixture.y };
}

/** Dashed path from a fixture to an inspection opening. */
export function suggestPath(fixture: Pt, target: Pt, choice: FixtureRoute): Pt[] {
  if (distance(fixture, target) < 1) return [fixture, { x: target.x + 1, y: target.y }];
  if (choice === "slab") return [fixture, target];
  if (choice === "wall") return [fixture, { x: target.x, y: fixture.y }, target];
  const stub = Math.min(48, distance(fixture, target) * 0.3);
  const angle = Math.atan2(target.y - fixture.y, target.x - fixture.x);
  const bend = { x: fixture.x + Math.cos(angle) * stub, y: fixture.y };
  return [fixture, bend, target];
}

export function nearestIo(fixture: Pt, symbols: readonly PlacedSymbol[]): PlacedSymbol | null {
  const openings = symbols.filter((symbol) => symbol.kind === "io");
  let best: PlacedSymbol | null = null;
  let bestDistance = Infinity;
  for (const opening of openings) {
    const gap = distance(fixture, opening);
    if (gap < bestDistance) {
      best = opening;
      bestDistance = gap;
    }
  }
  return best;
}

export function suggestionId(fixtureId: string): string {
  return `route-${fixtureId}`;
}

export function refreshSuggestions(symbols: readonly PlacedSymbol[], previous: readonly SuggestedRoute[], mmPerPx: number | null): { symbols: PlacedSymbol[]; suggestions: SuggestedRoute[] } {
  const fixtures = symbols.filter((symbol) => isFixtureKind(symbol.kind) && symbol.fixtureRoute);
  const keptByFixture = new Map(previous.map((item) => [item.fixtureId, item.kept]));
  let nextSymbols = symbols.filter((symbol) => !(symbol.suggested && symbol.kind === "io" && !fixtures.length));
  if (fixtures.length > 0 && !nextSymbols.some((symbol) => symbol.kind === "io")) {
    const anchor = fixtures[0];
    if (anchor) {
      const point = suggestIoPoint(anchor, mmPerPx);
      nextSymbols = [...nextSymbols, { id: "suggested-io", kind: "io", x: point.x, y: point.y, label: "", suggested: true }];
    }
  }
  const suggestions: SuggestedRoute[] = [];
  for (const fixture of fixtures) {
    const choice = fixture.fixtureRoute;
    if (!choice) continue;
    const opening = nearestIo(fixture, nextSymbols);
    if (!opening) continue;
    const points = suggestPath(fixture, opening, choice);
    const previousKept = keptByFixture.get(fixture.id) ?? [];
    suggestions.push({
      id: suggestionId(fixture.id),
      fixtureId: fixture.id,
      choice,
      points,
      kept: points.slice(1).map((_, index) => previousKept[index] === true),
    });
  }
  return { symbols: nextSymbols, suggestions };
}

export function keptPolylines(suggestion: SuggestedRoute): Pt[][] {
  const runs: Pt[][] = [];
  let current: Pt[] = [];
  suggestion.points.slice(1).forEach((point, index) => {
    const start = suggestion.points[index];
    if (!start) return;
    if (!suggestion.kept[index]) {
      if (current.length >= 2) runs.push(current);
      current = [];
      return;
    }
    if (current.length === 0) current.push(start);
    current.push(point);
  });
  if (current.length >= 2) runs.push(current);
  return runs;
}
