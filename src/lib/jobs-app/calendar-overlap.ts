export type OverlapEvent = { id: string; start: number; end: number };

export type OverlapPlace = {
  id: string;
  column: number;
  columns: number;
  left: number;
  width: number;
  z: number;
};

/** Side-by-side boxes for events that overlap. Left and width are fractions of the day column. */
export function overlapLayout(events: readonly OverlapEvent[]): OverlapPlace[] {
  const ordered = events.map((event, index) => ({ ...event, index }));
  ordered.sort((left, right) => left.start - right.start || left.index - right.index);
  const placed = new Map<string, { column: number; columns: number; z: number }>();
  let z = 1;
  let cursor = 0;
  while (cursor < ordered.length) {
    const group: typeof ordered = [];
    let groupEnd = Number.NEGATIVE_INFINITY;
    while (cursor < ordered.length && (group.length === 0 || ordered[cursor].start < groupEnd)) {
      const event = ordered[cursor];
      group.push(event);
      groupEnd = Math.max(groupEnd, event.end);
      cursor += 1;
    }
    const columnEnds: number[] = [];
    const assigned: { id: string; column: number }[] = [];
    for (const event of group) {
      let column = columnEnds.findIndex((end) => end <= event.start);
      if (column < 0) {
        column = columnEnds.length;
        columnEnds.push(event.end);
      } else {
        columnEnds[column] = event.end;
      }
      assigned.push({ id: event.id, column });
    }
    const columns = Math.max(1, columnEnds.length);
    for (const item of assigned) {
      placed.set(item.id, { column: item.column, columns, z: z });
      z += 1;
    }
  }
  return ordered.map((event) => {
    const place = placed.get(event.id) ?? { column: 0, columns: 1, z: 1 };
    const box = overlapBox(place.column, place.columns);
    return { id: event.id, column: place.column, columns: place.columns, left: box.left, width: box.width, z: place.z };
  });
}

function overlapBox(column: number, columns: number): { left: number; width: number } {
  if (columns <= 1) return { left: 0, width: 1 };
  const width = Math.min(0.85, 1 / columns + 0.1);
  const step = (1 - width) / (columns - 1);
  return { left: round3(column * step), width: round3(width) };
}

function round3(value: number): number {
  return Math.round(value * 1000) / 1000;
}
