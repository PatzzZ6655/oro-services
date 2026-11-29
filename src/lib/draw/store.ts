import { createHash } from "node:crypto";
import type { Query } from "@/lib/jobs/queries";
import { drawingTitle, emptyDrawing, parseDrawing, type Drawing, type FloorId } from "@/lib/draw/model";

export const versionsToKeep = 20;
export const maxPayloadChars = 1_800_000;
export const versionWindowMs = 120_000;
export const purgeAfterMs = 30 * 24 * 60 * 60 * 1000;
export const drawingStorageLimitBytes = 1024 * 1024 * 1024;

/** Neon table size for the drawing tables only. */
export const drawingStorageSql = `SELECT (
  pg_total_relation_size('staff_drawings')
  + pg_total_relation_size('staff_drawing_versions')
  + pg_total_relation_size('staff_drawing_images')
)::bigint AS bytes`;

const drawingId = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function isDrawingId(value: string): boolean {
  return drawingId.test(value);
}

export type DrawingSummary = { id: string; title: string; updatedAt: string };
export type DrawingVersion = { id: string; savedAt: string };
export type SaveOptions = { snapshot?: boolean; now?: Date };

type DrawingRow = {
  id: string;
  title: string;
  owner_email: string;
  updated_at: Date | string;
  deleted_at: Date | string | null;
  body: string | null;
  image_gf: string | null;
  image_ff: string | null;
  geometry_hash: string | null;
  version_at: Date | string | null;
};

type VersionRow = {
  id: string;
  saved_at: Date | string;
  payload?: string | null;
  body: string | null;
  image_gf: string | null;
  image_ff: string | null;
  geometry_hash: string | null;
};

type Packed = { body: string; hash: string; imageGf: string | null; imageFf: string | null; images: { hash: string; content: string }[] };

function stamp(value: Date | string): string {
  return value instanceof Date ? value.toISOString() : new Date(value).toISOString();
}

export function storageLabel(bytes: number): string {
  const mb = Math.max(0, bytes) / (1024 * 1024);
  const shown = mb < 10 ? mb.toFixed(1) : String(Math.round(mb));
  return `${shown} MB of 1 GB`;
}

export function shouldSnapshot(changedSinceVersion: boolean, msSinceVersion: number | null, close: boolean, windowMs = versionWindowMs): boolean {
  if (!changedSinceVersion) return false;
  if (close || msSinceVersion == null) return true;
  return msSinceVersion >= windowMs;
}

function imageHash(content: string): string {
  return createHash("sha256").update(content).digest("hex");
}

export function packDrawing(drawing: Drawing): Packed {
  const floors = {
    gf: { ...drawing.floors.gf, background: "" },
    ff: { ...drawing.floors.ff, background: "" },
  };
  const images: { hash: string; content: string }[] = [];
  const hashes: Record<FloorId, string | null> = { gf: null, ff: null };
  for (const floor of ["gf", "ff"] as const) {
    const background = drawing.floors[floor].background;
    if (!background.startsWith("data:image/")) continue;
    const hash = imageHash(background);
    hashes[floor] = hash;
    images.push({ hash, content: background });
  }
  const body = JSON.stringify({ ...drawing, id: drawing.id, floors });
  const hash = createHash("sha256").update(body).update(hashes.gf ?? "").update(hashes.ff ?? "").digest("hex");
  return { body, hash, imageGf: hashes.gf, imageFf: hashes.ff, images };
}

async function rememberImages(query: Query, images: { hash: string; content: string }[]): Promise<{ error: string } | null> {
  for (const image of images) {
    if (image.content.length > maxPayloadChars) return { error: "That plan image is still too large to store." };
    const existing = await query<{ hash: string }>(`SELECT hash FROM staff_drawing_images WHERE hash = $1`, [image.hash]);
    if (existing[0]) continue;
    await query(`INSERT INTO staff_drawing_images (hash, content, byte_size) VALUES ($1, $2, $3)`, [image.hash, image.content, image.content.length]);
  }
  return null;
}

async function imageContent(query: Query, hash: string | null): Promise<string> {
  if (!hash) return "";
  const rows = await query<{ content: string }>(`SELECT content FROM staff_drawing_images WHERE hash = $1`, [hash]);
  return rows[0]?.content ?? "";
}

async function hydrate(query: Query, raw: string, id: string, imageGf: string | null, imageFf: string | null): Promise<Drawing> {
  const drawing = parseDrawing(JSON.parse(raw), emptyDrawing("", "", id));
  drawing.id = id;
  if (!drawing.floors.gf.background) drawing.floors.gf.background = await imageContent(query, imageGf);
  if (!drawing.floors.ff.background) drawing.floors.ff.background = await imageContent(query, imageFf);
  return drawing;
}

export async function purgeExpiredDrawings(query: Query, now = new Date()): Promise<void> {
  const cutoff = new Date(now.getTime() - purgeAfterMs).toISOString();
  const doomed = await query<{ id: string }>(`SELECT id FROM staff_drawings WHERE deleted_at IS NOT NULL AND deleted_at < $1`, [cutoff]);
  for (const row of doomed) {
    await query(`DELETE FROM staff_drawing_versions WHERE drawing_id = $1`, [row.id]);
    await query(`DELETE FROM staff_drawings WHERE id = $1`, [row.id]);
  }
  await query(`DELETE FROM staff_drawing_images WHERE hash NOT IN (
    SELECT image_gf FROM staff_drawings WHERE image_gf IS NOT NULL
    UNION SELECT image_ff FROM staff_drawings WHERE image_ff IS NOT NULL
    UNION SELECT image_gf FROM staff_drawing_versions WHERE image_gf IS NOT NULL
    UNION SELECT image_ff FROM staff_drawing_versions WHERE image_ff IS NOT NULL
  )`);
}

export async function drawingStorageBytes(query: Query): Promise<number> {
  try {
    const rows = await query<{ bytes: string | number | null }>(drawingStorageSql);
    return Number(rows[0]?.bytes ?? 0);
  } catch {
    return 0;
  }
}

export async function listDrawings(query: Query, ownerEmail: string, now = new Date()): Promise<DrawingSummary[]> {
  await purgeExpiredDrawings(query, now);
  const rows = await query<DrawingRow>(
    `SELECT id, title, owner_email, updated_at, deleted_at, body, image_gf, image_ff, geometry_hash, version_at FROM staff_drawings WHERE owner_email = $1 AND deleted_at IS NULL ORDER BY updated_at DESC`,
    [ownerEmail],
  );
  return rows.map((row) => ({ id: row.id, title: row.title, updatedAt: stamp(row.updated_at) }));
}

async function ownedRow(query: Query, ownerEmail: string, id: string): Promise<DrawingRow | null> {
  if (!isDrawingId(id)) return null;
  const rows = await query<DrawingRow>(
    `SELECT id, title, owner_email, updated_at, deleted_at, body, image_gf, image_ff, geometry_hash, version_at FROM staff_drawings WHERE id = $1 AND owner_email = $2`,
    [id, ownerEmail],
  );
  const row = rows[0];
  if (!row || row.deleted_at) return null;
  return row;
}

export async function readDrawing(query: Query, ownerEmail: string, id: string): Promise<{ drawing: Drawing; updatedAt: string } | null> {
  const row = await ownedRow(query, ownerEmail, id);
  if (!row) return null;
  if (row.body) return { drawing: await hydrate(query, row.body, id, row.image_gf, row.image_ff), updatedAt: stamp(row.updated_at) };
  const versions = await query<VersionRow>(
    `SELECT id, saved_at, payload, body, image_gf, image_ff, geometry_hash FROM staff_drawing_versions WHERE drawing_id = $1 ORDER BY saved_at DESC LIMIT 1`,
    [id],
  );
  const version = versions[0];
  const raw = version?.body || version?.payload;
  if (!raw) return null;
  return { drawing: await hydrate(query, raw, id, version?.image_gf ?? null, version?.image_ff ?? null), updatedAt: stamp(row.updated_at) };
}

async function trimVersions(query: Query, id: string): Promise<void> {
  const versions = await query<{ id: string }>(`SELECT id FROM staff_drawing_versions WHERE drawing_id = $1 ORDER BY saved_at DESC`, [id]);
  for (const extra of versions.slice(versionsToKeep)) {
    await query(`DELETE FROM staff_drawing_versions WHERE id = $1 AND drawing_id = $2`, [extra.id, id]);
  }
}

export async function saveDrawing(query: Query, ownerEmail: string, drawing: Drawing, options: SaveOptions = {}): Promise<{ updatedAt: string; snapshotted: boolean } | { error: string }> {
  if (!isDrawingId(drawing.id)) return { error: "That drawing id is not valid." };
  if (packDrawing(drawing).body.length > maxPayloadChars) return { error: "That plan image is still too large to store." };
  await purgeExpiredDrawings(query, options.now ?? new Date());
  const packed = packDrawing(drawing);
  const stored = await rememberImages(query, packed.images);
  if (stored) return stored;
  const title = drawingTitle(drawing.address);
  const now = (options.now ?? new Date()).toISOString();
  const existing = await query<DrawingRow>(
    `SELECT id, title, owner_email, updated_at, deleted_at, body, image_gf, image_ff, geometry_hash, version_at FROM staff_drawings WHERE id = $1`,
    [drawing.id],
  );
  const row = existing[0];
  if (row?.deleted_at) return { error: "That drawing was deleted." };
  if (row && row.owner_email !== ownerEmail) return { error: "That drawing was not found." };
  const latest = row
    ? await query<VersionRow>(`SELECT id, saved_at, body, image_gf, image_ff, geometry_hash FROM staff_drawing_versions WHERE drawing_id = $1 ORDER BY saved_at DESC LIMIT 1`, [drawing.id])
    : [];
  const lastVersionHash = latest[0]?.geometry_hash ?? null;
  const changedSinceVersion = lastVersionHash !== packed.hash;
  const msSinceVersion = row?.version_at ? Date.parse(now) - Date.parse(stamp(row.version_at)) : null;
  const snapshotted = shouldSnapshot(changedSinceVersion, msSinceVersion, options.snapshot === true);
  if (!row) {
    await query(
      `INSERT INTO staff_drawings (id, title, owner_email, body, image_gf, image_ff, geometry_hash, updated_at, version_at) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
      [drawing.id, title, ownerEmail, packed.body, packed.imageGf, packed.imageFf, packed.hash, now, snapshotted ? now : null],
    );
  } else {
    await query(
      `UPDATE staff_drawings SET title = $2, body = $3, image_gf = $4, image_ff = $5, geometry_hash = $6, updated_at = $7, version_at = $8 WHERE id = $1`,
      [drawing.id, title, packed.body, packed.imageGf, packed.imageFf, packed.hash, now, snapshotted ? now : row.version_at],
    );
  }
  if (snapshotted) {
    await query(
      `INSERT INTO staff_drawing_versions (id, drawing_id, payload, body, image_gf, image_ff, geometry_hash, saved_at) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
      [crypto.randomUUID(), drawing.id, packed.body, packed.body, packed.imageGf, packed.imageFf, packed.hash, now],
    );
    await trimVersions(query, drawing.id);
    await purgeExpiredDrawings(query, options.now ?? new Date());
  }
  return { updatedAt: now, snapshotted };
}

export async function duplicateDrawing(query: Query, ownerEmail: string, id: string, newId: string, now = new Date()): Promise<{ id: string } | null> {
  const current = await readDrawing(query, ownerEmail, id);
  if (!current || !isDrawingId(newId)) return null;
  const copy: Drawing = { ...current.drawing, id: newId, address: `Copy of ${drawingTitle(current.drawing.address)}`.slice(0, 160) };
  const saved = await saveDrawing(query, ownerEmail, copy, { snapshot: true, now });
  if ("error" in saved) return null;
  return { id: newId };
}

export async function softDeleteDrawing(query: Query, ownerEmail: string, id: string, now = new Date()): Promise<boolean> {
  if (!isDrawingId(id)) return false;
  const rows = await query<{ id: string }>(
    `UPDATE staff_drawings SET deleted_at = $3 WHERE id = $1 AND owner_email = $2 AND deleted_at IS NULL RETURNING id`,
    [id, ownerEmail, now.toISOString()],
  );
  return rows.length > 0;
}

export async function listVersions(query: Query, ownerEmail: string, id: string): Promise<DrawingVersion[]> {
  const current = await ownedRow(query, ownerEmail, id);
  if (!current) return [];
  const rows = await query<VersionRow>(`SELECT id, saved_at, body, image_gf, image_ff, geometry_hash FROM staff_drawing_versions WHERE drawing_id = $1 ORDER BY saved_at DESC LIMIT $2`, [id, versionsToKeep]);
  return rows.map((row) => ({ id: row.id, savedAt: stamp(row.saved_at) }));
}

export async function restoreVersion(query: Query, ownerEmail: string, drawingId: string, versionId: string, now = new Date()): Promise<Drawing | null> {
  if (!isDrawingId(drawingId) || !isDrawingId(versionId)) return null;
  const owned = await ownedRow(query, ownerEmail, drawingId);
  if (!owned) return null;
  const rows = await query<VersionRow>(`SELECT id, saved_at, payload, body, image_gf, image_ff, geometry_hash FROM staff_drawing_versions WHERE id = $1 AND drawing_id = $2`, [versionId, drawingId]);
  const version = rows[0];
  const raw = version?.body || version?.payload;
  if (!raw) return null;
  const drawing = await hydrate(query, raw, drawingId, version?.image_gf ?? null, version?.image_ff ?? null);
  const saved = await saveDrawing(query, ownerEmail, drawing, { snapshot: true, now });
  if ("error" in saved) return null;
  return drawing;
}
