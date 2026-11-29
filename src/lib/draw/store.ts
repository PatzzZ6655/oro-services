import type { Query } from "@/lib/jobs/queries";
import { drawingTitle, emptyDrawing, parseDrawing, type Drawing } from "@/lib/draw/model";

export const versionsToKeep = 20;
export const maxPayloadChars = 1_800_000;

const drawingId = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function isDrawingId(value: string): boolean {
  return drawingId.test(value);
}

export type DrawingSummary = { id: string; title: string; updatedAt: string };
export type DrawingVersion = { id: string; savedAt: string };

type DrawingRow = { id: string; title: string; owner_email: string; updated_at: Date | string; deleted_at: Date | string | null };
type VersionRow = { id: string; saved_at: Date | string; payload?: string };

function stamp(value: Date | string): string {
  return value instanceof Date ? value.toISOString() : new Date(value).toISOString();
}

export async function listDrawings(query: Query, ownerEmail: string): Promise<DrawingSummary[]> {
  const rows = await query<DrawingRow>(
    `SELECT id, title, owner_email, updated_at, deleted_at FROM staff_drawings WHERE owner_email = $1 AND deleted_at IS NULL ORDER BY updated_at DESC`,
    [ownerEmail],
  );
  return rows.map((row) => ({ id: row.id, title: row.title, updatedAt: stamp(row.updated_at) }));
}

export async function readDrawing(query: Query, ownerEmail: string, id: string): Promise<{ drawing: Drawing; updatedAt: string } | null> {
  if (!isDrawingId(id)) return null;
  const owned = await query<DrawingRow>(`SELECT id, title, owner_email, updated_at, deleted_at FROM staff_drawings WHERE id = $1 AND owner_email = $2`, [id, ownerEmail]);
  const row = owned[0];
  if (!row || row.deleted_at) return null;
  const versions = await query<VersionRow>(
    `SELECT id, saved_at, payload FROM staff_drawing_versions WHERE drawing_id = $1 ORDER BY saved_at DESC LIMIT 1`,
    [id],
  );
  const payload = versions[0]?.payload;
  if (!payload) return null;
  const drawing = parseDrawing(JSON.parse(payload), emptyDrawing("", "", id));
  drawing.id = id;
  return { drawing, updatedAt: stamp(row.updated_at) };
}

export async function saveDrawing(query: Query, ownerEmail: string, drawing: Drawing): Promise<{ updatedAt: string } | { error: string }> {
  if (!isDrawingId(drawing.id)) return { error: "That drawing id is not valid." };
  const payload = JSON.stringify({ ...drawing, id: drawing.id });
  if (payload.length > maxPayloadChars) return { error: "That plan image is still too large to store." };
  const title = drawingTitle(drawing.address);
  const existing = await query<DrawingRow>(`SELECT id, title, owner_email, updated_at, deleted_at FROM staff_drawings WHERE id = $1`, [drawing.id]);
  const row = existing[0];
  if (row?.deleted_at) return { error: "That drawing was deleted." };
  if (row && row.owner_email !== ownerEmail) return { error: "That drawing was not found." };
  if (row) await query(`UPDATE staff_drawings SET title = $2, updated_at = now() WHERE id = $1`, [drawing.id, title]);
  else await query(`INSERT INTO staff_drawings (id, title, owner_email) VALUES ($1, $2, $3)`, [drawing.id, title, ownerEmail]);
  await query(`INSERT INTO staff_drawing_versions (id, drawing_id, payload) VALUES ($1, $2, $3)`, [crypto.randomUUID(), drawing.id, payload]);
  const versions = await query<{ id: string }>(`SELECT id FROM staff_drawing_versions WHERE drawing_id = $1 ORDER BY saved_at DESC`, [drawing.id]);
  for (const extra of versions.slice(versionsToKeep)) {
    await query(`DELETE FROM staff_drawing_versions WHERE id = $1 AND drawing_id = $2`, [extra.id, drawing.id]);
  }
  const saved = await query<DrawingRow>(`SELECT id, title, owner_email, updated_at, deleted_at FROM staff_drawings WHERE id = $1`, [drawing.id]);
  return { updatedAt: stamp(saved[0]?.updated_at ?? new Date()) };
}

export async function duplicateDrawing(query: Query, ownerEmail: string, id: string, newId: string): Promise<{ id: string } | null> {
  const current = await readDrawing(query, ownerEmail, id);
  if (!current || !isDrawingId(newId)) return null;
  const copy: Drawing = { ...current.drawing, id: newId, address: `Copy of ${drawingTitle(current.drawing.address)}`.slice(0, 160) };
  const saved = await saveDrawing(query, ownerEmail, copy);
  if ("error" in saved) return null;
  return { id: newId };
}

export async function softDeleteDrawing(query: Query, ownerEmail: string, id: string): Promise<boolean> {
  if (!isDrawingId(id)) return false;
  const rows = await query<{ id: string }>(
    `UPDATE staff_drawings SET deleted_at = now() WHERE id = $1 AND owner_email = $2 AND deleted_at IS NULL RETURNING id`,
    [id, ownerEmail],
  );
  return rows.length > 0;
}

export async function listVersions(query: Query, ownerEmail: string, id: string): Promise<DrawingVersion[]> {
  const current = await readDrawing(query, ownerEmail, id);
  if (!current) return [];
  const rows = await query<VersionRow>(`SELECT id, saved_at FROM staff_drawing_versions WHERE drawing_id = $1 ORDER BY saved_at DESC LIMIT $2`, [id, versionsToKeep]);
  return rows.map((row) => ({ id: row.id, savedAt: stamp(row.saved_at) }));
}

export async function restoreVersion(query: Query, ownerEmail: string, drawingId: string, versionId: string): Promise<Drawing | null> {
  if (!isDrawingId(drawingId) || !isDrawingId(versionId)) return null;
  const owned = await readDrawing(query, ownerEmail, drawingId);
  if (!owned) return null;
  const rows = await query<VersionRow>(`SELECT id, saved_at, payload FROM staff_drawing_versions WHERE id = $1 AND drawing_id = $2`, [versionId, drawingId]);
  const payload = rows[0]?.payload;
  if (!payload) return null;
  const drawing = parseDrawing(JSON.parse(payload), owned.drawing);
  drawing.id = drawingId;
  const saved = await saveDrawing(query, ownerEmail, drawing);
  if ("error" in saved) return null;
  return drawing;
}
