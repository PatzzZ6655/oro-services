/** True when an ISO timestamp already carries Z or a numeric UTC offset. */
export function notionDateHasOffset(value: string): boolean {
  return /T/.test(value) && /(?:Z|[+-]\d{2}:?\d{2})$/i.test(value.trim());
}

type NotionDateBody = {
  start?: unknown;
  end?: unknown;
  time_zone?: unknown;
};

function asDateBody(value: unknown): NotionDateBody | null {
  if (!value || typeof value !== "object") return null;
  return value as NotionDateBody;
}

/**
 * Notion rejects a date when start/end already include an offset and time_zone is also set.
 * Keep the offset form and drop time_zone. Naive local times may keep time_zone.
 */
export function notionDateProperty(input: {
  start: string;
  end?: string | null;
  timeZone?: string | null;
}): { date: { start: string; end?: string; time_zone?: string } } {
  const start = input.start;
  const end = typeof input.end === "string" ? input.end.trim() : "";
  const date: { start: string; end?: string; time_zone?: string } = { start };
  if (end) date.end = end;
  const hasOffset = notionDateHasOffset(start) || (end ? notionDateHasOffset(end) : false);
  const timeZone = typeof input.timeZone === "string" ? input.timeZone.trim() : "";
  if (!hasOffset && timeZone && start.includes("T")) date.time_zone = timeZone;
  return { date };
}

function sanitizeDateBody(body: NotionDateBody): NotionDateBody {
  const start = typeof body.start === "string" ? body.start : "";
  const end = typeof body.end === "string" ? body.end : "";
  const timeZone = typeof body.time_zone === "string" ? body.time_zone : "";
  if (!start) {
    const next: NotionDateBody = { ...body };
    if (timeZone && ((start && notionDateHasOffset(start)) || (end && notionDateHasOffset(end)))) delete next.time_zone;
    return next;
  }
  const built = notionDateProperty({ start, end: end || null, timeZone: timeZone || null });
  const next: NotionDateBody = { ...body, start: built.date.start };
  if (built.date.end) next.end = built.date.end;
  else if ("end" in body) next.end = body.end ?? null;
  if (built.date.time_zone) next.time_zone = built.date.time_zone;
  else delete next.time_zone;
  return next;
}

/** Walk a Notion properties object and drop illegal date time_zone values. */
export function sanitizeNotionDateProperties(properties: Record<string, unknown>): Record<string, unknown> {
  const next: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(properties)) {
    if (!value || typeof value !== "object") {
      next[key] = value;
      continue;
    }
    const row = value as { date?: unknown };
    if (!("date" in row) || row.date == null || typeof row.date !== "object") {
      next[key] = value;
      continue;
    }
    next[key] = { ...row, date: sanitizeDateBody(asDateBody(row.date) ?? {}) };
  }
  return next;
}

/** True when a stored payload still has the offset + time_zone combination Notion rejects. */
export function notionPayloadHasIllegalDate(payload: Record<string, unknown>): boolean {
  const bags: unknown[] = [payload.properties];
  const create = payload.create;
  if (create && typeof create === "object") bags.push((create as { properties?: unknown }).properties);
  for (const bag of bags) {
    if (!bag || typeof bag !== "object") continue;
    for (const value of Object.values(bag as Record<string, unknown>)) {
      if (!value || typeof value !== "object") continue;
      const date = asDateBody((value as { date?: unknown }).date);
      if (!date || typeof date.time_zone !== "string" || !date.time_zone.trim()) continue;
      const start = typeof date.start === "string" ? date.start : "";
      const end = typeof date.end === "string" ? date.end : "";
      if ((start && notionDateHasOffset(start)) || (end && notionDateHasOffset(end))) return true;
    }
  }
  return false;
}
