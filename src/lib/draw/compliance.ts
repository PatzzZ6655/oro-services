import { distance, lengthMm, type Pt } from "@/lib/draw/geometry";
import type { CheckState, Drawing, PlacedSymbol, Run } from "@/lib/draw/model";
import {
  drainCapacityAtMinGrade,
  fixtureUnitRatings,
  ioNearWcMetres,
  ioSpacingMetres,
  isFixtureKind,
  otherPipeCoverMm,
  suggestedDrainSize,
  unventedToDrainMetres,
  vehicleCoverMm,
} from "@/lib/draw/standards";

export type CheckItem = {
  id: string;
  group: string;
  title: string;
  detail: string;
  unverified: boolean;
  at: Pt | null;
};

function metres(points: readonly Pt[], mmPerPx: number | null): number | null {
  if (!(mmPerPx && mmPerPx > 0)) return null;
  return lengthMm(points, mmPerPx) / 1000;
}

function runMetres(run: Run, mmPerPx: number | null): number | null {
  return metres(run.points, mmPerPx);
}

function near(symbols: readonly PlacedSymbol[], point: Pt, kinds: readonly string[], pixels: number): boolean {
  return symbols.some((symbol) => kinds.includes(symbol.kind) && distance(symbol, point) <= pixels);
}

function depthMm(value: string): number | null {
  const match = /(\d+(?:\.\d+)?)\s*(mm|m)?/i.exec(value.trim());
  if (!match) return null;
  const amount = Number(match[1]);
  if (!Number.isFinite(amount)) return null;
  return match[2]?.toLowerCase() === "m" ? amount * 1000 : amount;
}

export function complianceItems(drawing: Drawing): CheckItem[] {
  const sheet = drawing.floors[drawing.active];
  const items: CheckItem[] = [];
  const scale = drawing.mmPerPx;
  const fixtures = sheet.symbols.filter((symbol) => isFixtureKind(symbol.kind));
  const vents = sheet.symbols.filter((symbol) => symbol.kind === "vent");
  const openings = sheet.symbols.filter((symbol) => symbol.kind === "io");
  const drainage = sheet.runs.filter((run) => run.service === "drainage");
  const fixtureUnits = fixtures.reduce((sum, symbol) => sum + (isFixtureKind(symbol.kind) ? fixtureUnitRatings[symbol.kind].units : 0), 0);

  if (fixtures.length > 0 && vents.length === 0) {
    items.push({
      id: "vents-missing",
      group: "Vents",
      title: "No vent is drawn",
      detail: "A drain is vented at its upstream end. The summary of AS/NZS 3500.2:2025 clause 3.9.1 asks for at least DN 50 on a main drain. This check only looks for a VP symbol.",
      unverified: true,
      at: fixtures[0] ?? null,
    });
  }
  for (const fixture of fixtures) {
    if (!isFixtureKind(fixture.kind)) continue;
    const limit = unventedToDrainMetres[fixture.kind];
    const connected = drainage.find((run) => run.points.some((point) => distance(point, fixture) < 24));
    const length = connected ? runMetres(connected, scale) : null;
    if (limit == null) continue;
    if (length != null && length > limit && !near(sheet.symbols, fixture, ["vent"], 80)) {
      items.push({
        id: `vent-${fixture.id}`,
        group: "Vents",
        title: `${fixture.kind} may need a vent`,
        detail: `The public summary allows ${limit} m unvented to a vented drain (Appendix B). The connected line is about ${length.toFixed(1)} m and no VP symbol is close.`,
        unverified: true,
        at: fixture,
      });
    }
  }

  const sizes = drainage.flatMap((run) => run.segments.map((segment) => segment.sizeMm));
  const smallest = sizes.length ? Math.min(...sizes) : null;
  if (fixtureUnits > 0 && smallest != null) {
    const needed = suggestedDrainSize(fixtureUnits);
    const capacity = drainCapacityAtMinGrade.find((row) => row.sizeMm === smallest);
    if (smallest < needed) {
      items.push({
        id: "fu-size",
        group: "Fixture units",
        title: `DN ${smallest} looks small for ${fixtureUnits} FU`,
        detail: `The unverified capacity table gives DN ${needed} for this load${capacity ? ` (DN ${smallest} carries ${capacity.fixtureUnits} FU at its least grade)` : ""}. Fixture units for basin, shower, sink and WC are from the ABCB report. The others are unverified.`,
        unverified: true,
        at: drainage[0]?.points[0] ?? fixtures[0] ?? null,
      });
    }
  }

  for (const run of drainage) {
    run.segments.forEach((segment, index) => {
      const grade = segment.gradeOneIn;
      const minimum = segment.sizeMm <= 65 ? 40 : segment.sizeMm <= 100 ? 60 : segment.sizeMm <= 125 ? 80 : 100;
      if (grade && grade > minimum) {
        const start = run.points[index];
        items.push({
          id: `fall-${run.id}-${index}`,
          group: "Depth and fall",
          title: `DN ${segment.sizeMm} is flatter than 1:${minimum}`,
          detail: "The public summary of Table 3.4.1 gives 2.5% up to DN 65 and 1.65% at DN 80 and DN 100. A larger 1:n is a flatter fall. Unverified.",
          unverified: true,
          at: start ?? null,
        });
      }
      const cover = depthMm(segment.invert);
      if (segment.route === "underground" && cover != null && cover < otherPipeCoverMm) {
        items.push({
          id: `cover-${run.id}-${index}`,
          group: "Depth and fall",
          title: `Cover ${cover} mm is under ${otherPipeCoverMm} mm`,
          detail: `The public summary of Table 3.7.2 asks for ${otherPipeCoverMm} mm of cover on pipe that is not cast or ductile iron, and ${vehicleCoverMm} mm where vehicles drive. Unverified.`,
          unverified: true,
          at: run.points[index] ?? null,
        });
      }
    });
  }

  for (const fixture of fixtures) {
    if (fixture.fixtureRoute !== "slab" && fixture.fixtureRoute !== "mixed") continue;
    items.push({
      id: `slab-${fixture.id}`,
      group: "Slab",
      title: "Confirm the slab penetration and set-down",
      detail: "The public summary of clause 3.7.3 allows less cover under a building where 25 mm of overlay separates the pipe from a reinforced slab. The drawing cannot see the slab. Mark this fixed once the set-down is noted.",
      unverified: true,
      at: fixture,
    });
  }

  const water = sheet.runs.some((run) => run.service === "water");
  const gas = sheet.runs.some((run) => run.service === "gas");
  if (water && !sheet.symbols.some((symbol) => symbol.kind === "water-meter" || symbol.kind === "stop-valve" || symbol.kind === "gate-valve" || symbol.kind === "ball-valve")) {
    items.push({
      id: "water-meter",
      group: "Meters and valves",
      title: "Water is drawn without a meter or valve",
      detail: "Place the water meter and a stop, gate or ball valve. This is a drawing check, not a clause read from AS/NZS 3500.1.",
      unverified: true,
      at: sheet.runs.find((run) => run.service === "water")?.points[0] ?? null,
    });
  }
  if (gas && !sheet.symbols.some((symbol) => symbol.kind === "gas-meter" || symbol.kind === "regulator")) {
    items.push({
      id: "gas-meter",
      group: "Meters and valves",
      title: "Gas is drawn without a meter or regulator",
      detail: "Place the gas meter and regulator. This is a drawing check, not a clause read from AS/NZS 5601.",
      unverified: true,
      at: sheet.runs.find((run) => run.service === "gas")?.points[0] ?? null,
    });
  }

  const heaters = sheet.symbols.filter((symbol) => symbol.kind === "hws");
  const hasHeater = heaters.length > 0;
  if (hasHeater) {
    const hasPtr = sheet.symbols.some((symbol) => symbol.kind === "ptr");
    const hasTmv = sheet.symbols.some((symbol) => symbol.kind === "tmv");
    if (!hasPtr || !hasTmv) {
      items.push({
        id: "hws-valves",
        group: "HWS",
        title: "HWS is missing a separate PTR or TMV",
        detail: "The combined HWS symbol stands in for the unit. Add a PTR symbol and a TMV symbol beside it. The temperature and relief rules are in AS/NZS 3500.4, which was not read. Unverified.",
        unverified: true,
        at: heaters[0] ?? null,
      });
    }
  }

  const pans = fixtures.filter((symbol) => symbol.kind === "wc");
  for (const pan of pans) {
    const opening = openings.reduce<{ symbol: PlacedSymbol; gap: number } | null>((best, symbol) => {
      const gap = scale && scale > 0 ? (distance(pan, symbol) * scale) / 1000 : distance(pan, symbol);
      if (!best || gap < best.gap) return { symbol, gap };
      return best;
    }, null);
    if (!opening) {
      items.push({
        id: `io-${pan.id}`,
        group: "IO clearance",
        title: "WC has no inspection opening",
        detail: "The public summary of clause 4.7.1 asks for an inspection opening within 2.5 m outside the building on each branch drain with a WC. Unverified.",
        unverified: true,
        at: pan,
      });
    } else if (scale && scale > 0 && opening.gap > ioNearWcMetres) {
      items.push({
        id: `io-${pan.id}`,
        group: "IO clearance",
        title: `IO is ${opening.gap.toFixed(1)} m from the WC`,
        detail: `Clause 4.7.1 in the public summary is about 2.5 m outside the building, not 2.5 m from the pan. The wall is not on this drawing, so the distance is measured from the WC. Unverified.`,
        unverified: true,
        at: opening.symbol,
      });
    }
  }
  if (scale && scale > 0 && openings.length >= 1) {
    const longest = Math.max(0, ...drainage.map((run) => runMetres(run, scale) ?? 0));
    if (openings.length < 2 && longest > ioSpacingMetres) {
      items.push({
        id: "io-spacing",
        group: "IO clearance",
        title: "Drain is longer than 30 m with one IO",
        detail: "The public summary of clause 4.7.1 asks for inspection openings no more than 30 m apart on a main drain. Unverified.",
        unverified: true,
        at: openings[0] ?? null,
      });
    }
  }

  return items;
}

export function visibleChecks(items: readonly CheckItem[], marks: Readonly<Record<string, CheckState>>): (CheckItem & { state: CheckState })[] {
  return items.map((item) => ({ ...item, state: marks[item.id] ?? "open" }));
}
