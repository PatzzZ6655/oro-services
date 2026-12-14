import { isBusiness, type Business } from "@/lib/jobs-app/types";

export const maxPhotoAngles = 4;

export const photoLevels = ["Ground Floor", "First Floor (Upstairs)", "Second Floor", "Basement", "Exterior/Outside"] as const;

/** Wet rooms first, then the rest of the house. */
export const interiorAreas = [
  "Bathroom",
  "Ensuite",
  "Toilet",
  "Laundry",
  "Kitchen",
  "Master Bedroom",
  "Other Bedrooms",
  "Living Room",
  "Dining",
  "Study",
  "Hallway",
  "Entry/Foyer",
  "Stairs",
  "Walk-in Robe",
  "Garage",
] as const;

export const exteriorAreas = [
  "Porch/Verandah",
  "Front Yard",
  "Backyard",
  "Side of House",
  "Driveway",
  "Balcony/Deck",
  "Patio",
  "Carport",
  "Fence",
  "Roof",
  "Garden",
] as const;

export const photoAreaPresets = [...interiorAreas, ...exteriorAreas, "Other"] as const;

const detailPresets = new Set<string>(["Other Bedrooms", "Other"]);

export type PhotoAngle = {
  id: string;
  beforeId: string;
  afterId: string;
};

export type PhotoIssue = {
  id: string;
  level: string;
  area: string;
  note: string;
  angles: PhotoAngle[];
  collageId: string;
};

export type PhotoBook = {
  version: 1;
  business: Business;
  jobId: string;
  title: string;
  issues: PhotoIssue[];
};

const idPattern = /^[A-Za-z0-9-]{8,80}$/;

export function savedPhotoCount(book: Pick<PhotoBook, "issues">): number {
  return book.issues.reduce((count, issue) => {
    const shots = issue.angles.filter((angle) => angle.beforeId || angle.afterId).length;
    return count + shots + (issue.collageId ? 1 : 0);
  }, 0);
}

export function photoFolderName(title: string): string {
  const cleaned = title
    .replace(/[\u0000-\u001f\\/:*?"<>|]+/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 80)
    .trim()
    .replace(/[. ]+$/g, "");
  return cleaned || "Job";
}

export function isPhotoLevel(value: string): boolean {
  return (photoLevels as readonly string[]).includes(value);
}

export function areaNeedsDetail(area: string): boolean {
  return detailPresets.has(area);
}

export function rememberChoice(recent: readonly string[], value: string): string[] {
  const next = [value, ...recent.filter((item) => item !== value)];
  return next.slice(0, 4);
}

export function recentCustomAreas(recent: readonly string[]): string[] {
  const known = new Set<string>(photoAreaPresets);
  return recent.filter((area) => area && !known.has(area) && area !== "All areas");
}

/** Exterior level puts the outdoor list first. Other stays off both lists. */
export function areaGroups(level: string): { title: "Interior" | "Exterior"; areas: readonly string[] }[] {
  const interior = { title: "Interior" as const, areas: interiorAreas };
  const exterior = { title: "Exterior" as const, areas: exteriorAreas };
  if (level === "Exterior/Outside") return [exterior, interior];
  return [interior, exterior];
}

export function resolveArea(preset: string, detail: string): string | { error: string } {
  if (preset === "Other Bedrooms") {
    const label = detail.replace(/\s+/g, " ").trim().slice(0, 40);
    if (!label) return { error: "Name this bedroom, for example Bedroom 2." };
    return label;
  }
  if (preset === "Other") {
    const label = detail.replace(/\s+/g, " ").trim().slice(0, 40);
    if (!label) return { error: "Name this area." };
    return label;
  }
  if (!(photoAreaPresets as readonly string[]).includes(preset) || detailPresets.has(preset)) return { error: "Choose an area." };
  return preset;
}

export function issuePlace(issue: Pick<PhotoIssue, "level" | "area">): string {
  return `${issue.level} · ${issue.area}`;
}

export function photoFileName(level: string, area: string, side: "before" | "after" | "collage", index: number, taken = ""): string {
  const place = photoFolderName(`${level} ${area}`).slice(0, 50);
  const when = /^\d{4}-\d{2}-\d{2}-\d{4}$/.test(taken) ? ` ${taken}` : "";
  if (side === "collage") return `${place} collage${when}.jpg`;
  return `${place} ${side} ${index + 1}${when}.jpg`;
}

export function initialAreaSection(level: string): "Interior" | "Exterior" | "" {
  return level === "Exterior/Outside" ? "Exterior" : "";
}

/** Prefer the camera's EXIF date, then the file's last modified time. */
export function photoTakenStamp(bytes: Uint8Array, lastModified = 0): string {
  const exif = exifDate(bytes);
  const date = exif ?? (lastModified > 0 ? new Date(lastModified) : null);
  if (!date || Number.isNaN(date.getTime())) return "";
  const part = (value: number) => String(value).padStart(2, "0");
  return `${date.getFullYear()}-${part(date.getMonth() + 1)}-${part(date.getDate())}-${part(date.getHours())}${part(date.getMinutes())}`;
}

function exifDate(bytes: Uint8Array): Date | null {
  const label = [0x45, 0x78, 0x69, 0x66, 0, 0];
  let start = -1;
  for (let index = 0; index < bytes.length - 16; index += 1) {
    if (label.every((byte, offset) => bytes[index + offset] === byte)) {
      start = index + label.length;
      break;
    }
  }
  if (start < 0 || start + 8 > bytes.length) return null;
  const little = bytes[start] === 0x49 && bytes[start + 1] === 0x49;
  const big = bytes[start] === 0x4d && bytes[start + 1] === 0x4d;
  if (!little && !big) return null;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const u16 = (offset: number) => view.getUint16(start + offset, little);
  const u32 = (offset: number) => view.getUint32(start + offset, little);
  if (u16(2) !== 42) return null;
  const readText = (offset: number, length: number) => {
    let text = "";
    for (let index = 0; index < length; index += 1) text += String.fromCharCode(bytes[start + offset + index] ?? 0);
    return text;
  };
  const readIfd = (offset: number): string => {
    if (offset < 8 || start + offset + 2 > bytes.length) return "";
    const count = u16(offset);
    for (let index = 0; index < count; index += 1) {
      const entry = offset + 2 + index * 12;
      if (start + entry + 12 > bytes.length) break;
      const tag = u16(entry);
      const type = u16(entry + 2);
      const size = u32(entry + 4);
      const pointer = u32(entry + 8);
      if (tag === 0x8769 && type === 4) {
        const nested = readIfd(pointer);
        if (nested) return nested;
      }
      if ((tag === 0x9003 || tag === 0x0132) && type === 2 && size >= 19) {
        const valueAt = size > 4 ? pointer : entry + 8;
        return readText(valueAt, 19);
      }
    }
    return "";
  };
  const text = readIfd(u32(4));
  const match = /^(\d{4}):(\d{2}):(\d{2}) (\d{2}):(\d{2}):(\d{2})/.exec(text);
  if (!match) return null;
  return new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3]), Number(match[4]), Number(match[5]), Number(match[6]));
}

export function emptyPhotoBook(business: Business, jobId: string, title: string): PhotoBook {
  return { version: 1, business, jobId, title: title.trim().slice(0, 120), issues: [] };
}

function cleanId(value: unknown): string {
  return typeof value === "string" && idPattern.test(value) ? value : "";
}

function cleanFileId(value: unknown): string {
  return typeof value === "string" && /^[A-Za-z0-9_-]{8,80}$/.test(value) ? value : "";
}

export function parsePhotoBook(raw: unknown, expected: { business: Business; jobId: string }): PhotoBook | null {
  if (!raw || typeof raw !== "object") return null;
  const row = raw as { version?: unknown; business?: unknown; jobId?: unknown; title?: unknown; issues?: unknown };
  if (row.version !== 1 || !isBusiness(row.business) || row.business !== expected.business) return null;
  if (typeof row.jobId !== "string" || row.jobId.replace(/-/g, "") !== expected.jobId.replace(/-/g, "")) return null;
  const title = typeof row.title === "string" ? row.title.trim().slice(0, 120) : "";
  const issues: PhotoIssue[] = [];
  if (Array.isArray(row.issues)) {
    for (const item of row.issues) {
      if (!item || typeof item !== "object") continue;
      const issue = item as { id?: unknown; level?: unknown; area?: unknown; note?: unknown; angles?: unknown; collageId?: unknown };
      const id = cleanId(issue.id);
      const level = typeof issue.level === "string" ? issue.level.replace(/\s+/g, " ").trim().slice(0, 40) : "";
      const area = typeof issue.area === "string" ? issue.area.replace(/\s+/g, " ").trim().slice(0, 40) : "";
      if (!id || !isPhotoLevel(level) || !area || detailPresets.has(area)) continue;
      const angles: PhotoAngle[] = [];
      if (Array.isArray(issue.angles)) {
        for (const angle of issue.angles) {
          if (!angle || typeof angle !== "object") continue;
          const parsed = angle as { id?: unknown; beforeId?: unknown; afterId?: unknown };
          const angleId = cleanId(parsed.id);
          if (!angleId) continue;
          angles.push({ id: angleId, beforeId: cleanFileId(parsed.beforeId), afterId: cleanFileId(parsed.afterId) });
          if (angles.length >= maxPhotoAngles) break;
        }
      }
      issues.push({
        id,
        level,
        area,
        note: typeof issue.note === "string" ? issue.note.replace(/\s+/g, " ").trim().slice(0, 140) : "",
        angles,
        collageId: cleanFileId(issue.collageId),
      });
    }
  }
  return { version: 1, business: expected.business, jobId: expected.jobId.replace(/-/g, ""), title, issues };
}

export function addPhotoIssue(book: PhotoBook, level: string, area: string, note: string, id: string): PhotoBook | { error: string } {
  if (!isPhotoLevel(level)) return { error: "Choose a level." };
  const place = typeof area === "string" ? area.replace(/\s+/g, " ").trim().slice(0, 40) : "";
  if (!place || detailPresets.has(place)) return { error: "Choose an area." };
  const cleaned = note.replace(/\s+/g, " ").trim().slice(0, 140);
  if (!idPattern.test(id)) return { error: "That issue could not be saved." };
  if (book.issues.some((item) => item.id === id)) return book;
  return { ...book, issues: [...book.issues, { id, level, area: place, note: cleaned, angles: [], collageId: "" }] };
}

export function attachPhotoFile(
  book: PhotoBook,
  input: { issueId: string; angleId: string; side: "before" | "after" | "collage"; fileId: string },
): PhotoBook | { error: string } {
  const fileId = cleanFileId(input.fileId);
  if (!fileId) return { error: "The photo could not be saved." };
  const issue = book.issues.find((item) => item.id === input.issueId);
  if (!issue) return { error: "That issue is not on this job." };
  if (input.side === "collage") {
    return { ...book, issues: book.issues.map((item) => (item.id === issue.id ? { ...item, collageId: fileId } : item)) };
  }
  if (!idPattern.test(input.angleId)) return { error: "The photo could not be saved." };
  const existing = issue.angles.find((angle) => angle.id === input.angleId);
  if (!existing && issue.angles.length >= maxPhotoAngles) return { error: "Four angles is the most for one issue." };
  return {
    ...book,
    issues: book.issues.map((item) => {
      if (item.id !== issue.id) return item;
      if (input.side === "before" && existing) {
        return { ...item, angles: item.angles.map((angle) => (angle.id === input.angleId ? { ...angle, beforeId: fileId } : angle)) };
      }
      if (input.side === "before" && !existing) {
        return { ...item, angles: [...item.angles, { id: input.angleId, beforeId: fileId, afterId: "" }] };
      }
      if (input.side === "after" && !existing) {
        return { ...item, angles: [...item.angles, { id: input.angleId, beforeId: "", afterId: fileId }] };
      }
      return { ...item, angles: item.angles.map((angle) => (angle.id === input.angleId ? { ...angle, afterId: fileId } : angle)) };
    }),
  };
}

export function swapAfterPhotos(book: PhotoBook, issueId: string, leftId: string, rightId: string): PhotoBook | { error: string } {
  const issue = book.issues.find((item) => item.id === issueId);
  if (!issue) return { error: "That issue is not on this job." };
  const left = issue.angles.find((angle) => angle.id === leftId);
  const right = issue.angles.find((angle) => angle.id === rightId);
  if (!left || !right || left.id === right.id) return { error: "Choose two after photos." };
  return {
    ...book,
    issues: book.issues.map((item) => {
      if (item.id !== issueId) return item;
      return {
        ...item,
        angles: item.angles.map((angle) => {
          if (angle.id === leftId) return { ...angle, afterId: right.afterId };
          if (angle.id === rightId) return { ...angle, afterId: left.afterId };
          return angle;
        }),
      };
    }),
  };
}

export function unshotAngles(issue: PhotoIssue): PhotoAngle[] {
  return issue.angles.filter((angle) => angle.beforeId && !angle.afterId);
}

export function completePairs(issue: PhotoIssue): PhotoAngle[] {
  return issue.angles.filter((angle) => angle.beforeId && angle.afterId);
}

export function collageReady(issue: PhotoIssue): boolean {
  return completePairs(issue).length > 0;
}

export type CollageCell = { x: number; y: number; width: number; height: number; label: "BEFORE" | "AFTER" };

/** Side-by-side rows. Labels only. No address, date, or note. */
export function collageLayout(rowCount: number): { width: number; height: number; logo: { x: number; y: number; width: number; height: number }; cells: CollageCell[] } {
  const rows = Math.max(1, Math.min(maxPhotoAngles, rowCount));
  const width = 1080;
  const pad = 28;
  // Half the old 280×84 banner, sitting in the top-left corner above the photos.
  const logo = { x: pad, y: pad, width: 140, height: 42 };
  const labelHeight = 40;
  const cellWidth = (width - pad * 3) / 2;
  const cellHeight = Math.round(cellWidth * 0.75);
  const cells: CollageCell[] = [];
  for (let row = 0; row < rows; row += 1) {
    const y = logo.y + logo.height + pad + row * (labelHeight + cellHeight + pad);
    cells.push(
      { x: pad, y: y + labelHeight, width: cellWidth, height: cellHeight, label: "BEFORE" },
      { x: pad * 2 + cellWidth, y: y + labelHeight, width: cellWidth, height: cellHeight, label: "AFTER" },
    );
  }
  const last = cells[cells.length - 1];
  return { width, height: (last?.y ?? 0) + (last?.height ?? 0) + pad, logo, cells };
}
