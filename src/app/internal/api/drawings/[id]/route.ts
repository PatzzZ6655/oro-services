import { drawingQuery } from "@/lib/draw/db";
import { drawingsJson, requireDrawingUser } from "@/lib/draw/http";
import { emptyDrawing, parseDrawing } from "@/lib/draw/model";
import { duplicateDrawing, isDrawingId, listVersions, readDrawing, restoreVersion, saveDrawing, softDeleteDrawing } from "@/lib/draw/store";

export const maxDuration = 30;

export async function GET(request: Request, context: { params: Promise<{ id: string }> }): Promise<Response> {
  const user = await requireDrawingUser(request);
  if (user instanceof Response) return user;
  const { id } = await context.params;
  const versions = new URL(request.url).searchParams.get("versions") === "1";
  try {
    const query = await drawingQuery();
    if (versions) return drawingsJson({ ok: true, versions: await listVersions(query, user.email, id) });
    const found = await readDrawing(query, user.email, id);
    if (!found) return drawingsJson({ ok: false, message: "That drawing was not found." }, 404);
    return drawingsJson({ ok: true, drawing: found.drawing, updatedAt: found.updatedAt });
  } catch {
    return drawingsJson({ ok: false, message: "Drawings aren't connected." }, 503);
  }
}

export async function PUT(request: Request, context: { params: Promise<{ id: string }> }): Promise<Response> {
  const user = await requireDrawingUser(request);
  if (user instanceof Response) return user;
  const { id } = await context.params;
  const body = await request.json().catch(() => null) as { drawing?: unknown; snapshot?: unknown } | null;
  const drawing = parseDrawing(body?.drawing, emptyDrawing(user.name || user.email, "", id));
  drawing.id = id;
  if (!isDrawingId(id)) return drawingsJson({ ok: false, message: "That drawing id is not valid." }, 400);
  try {
    const query = await drawingQuery();
    const saved = await saveDrawing(query, user.email, drawing, { snapshot: body?.snapshot === true });
    if ("error" in saved) return drawingsJson({ ok: false, message: saved.error }, saved.error.includes("deleted") ? 410 : 400);
    return drawingsJson({ ok: true, updatedAt: saved.updatedAt });
  } catch {
    return drawingsJson({ ok: false, message: "Drawings aren't connected." }, 503);
  }
}

export async function POST(request: Request, context: { params: Promise<{ id: string }> }): Promise<Response> {
  const user = await requireDrawingUser(request);
  if (user instanceof Response) return user;
  const { id } = await context.params;
  const body = await request.json().catch(() => null) as { action?: unknown; versionId?: unknown; newId?: unknown } | null;
  try {
    const query = await drawingQuery();
    if (body?.action === "delete") {
      const removed = await softDeleteDrawing(query, user.email, id);
      return removed ? drawingsJson({ ok: true }) : drawingsJson({ ok: false, message: "That drawing was not found." }, 404);
    }
    if (body?.action === "duplicate") {
      const newId = typeof body.newId === "string" ? body.newId : crypto.randomUUID();
      const copy = await duplicateDrawing(query, user.email, id, newId);
      return copy ? drawingsJson({ ok: true, id: copy.id }) : drawingsJson({ ok: false, message: "That drawing was not found." }, 404);
    }
    if (body?.action === "restore" && typeof body.versionId === "string") {
      const drawing = await restoreVersion(query, user.email, id, body.versionId);
      return drawing ? drawingsJson({ ok: true, drawing }) : drawingsJson({ ok: false, message: "That version was not found." }, 404);
    }
    return drawingsJson({ ok: false, message: "That request was not valid." }, 400);
  } catch {
    return drawingsJson({ ok: false, message: "Drawings aren't connected." }, 503);
  }
}
