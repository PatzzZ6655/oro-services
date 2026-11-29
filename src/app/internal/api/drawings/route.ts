import { drawingQuery } from "@/lib/draw/db";
import { drawingsJson, requireDrawingUser } from "@/lib/draw/http";
import { emptyDrawing, parseDrawing } from "@/lib/draw/model";
import { drawingStorageBytes, drawingStorageLimitBytes, isDrawingId, listDrawings, saveDrawing, storageLabel } from "@/lib/draw/store";

export const maxDuration = 30;

export async function GET(request: Request): Promise<Response> {
  const user = await requireDrawingUser(request);
  if (user instanceof Response) return user;
  try {
    const query = await drawingQuery();
    const [drawings, usedBytes] = await Promise.all([listDrawings(query, user.email), drawingStorageBytes(query)]);
    return drawingsJson({ ok: true, drawings, storage: { usedBytes, limitBytes: drawingStorageLimitBytes, label: storageLabel(usedBytes) } });
  } catch {
    return drawingsJson({ ok: false, message: "Drawings aren't connected." }, 503);
  }
}

export async function POST(request: Request): Promise<Response> {
  const user = await requireDrawingUser(request);
  if (user instanceof Response) return user;
  const body = await request.json().catch(() => null) as { drawing?: unknown } | null;
  const fallback = emptyDrawing(user.name || user.email, "", typeof body?.drawing === "object" && body.drawing && "id" in body.drawing ? String((body.drawing as { id?: unknown }).id ?? "") : "");
  const drawing = parseDrawing(body?.drawing, fallback);
  if (!isDrawingId(drawing.id)) return drawingsJson({ ok: false, message: "That drawing id is not valid." }, 400);
  try {
    const query = await drawingQuery();
    const saved = await saveDrawing(query, user.email, drawing);
    if ("error" in saved) return drawingsJson({ ok: false, message: saved.error }, 400);
    return drawingsJson({ ok: true, id: drawing.id, updatedAt: saved.updatedAt });
  } catch {
    return drawingsJson({ ok: false, message: "Drawings aren't connected." }, 503);
  }
}
