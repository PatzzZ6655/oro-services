import { drawingsJson, requireDrawingUser } from "@/lib/draw/http";
import { staffRole } from "@/lib/auth/session";
import { runA10OwnerPreflight } from "@/lib/platform/invoices/a10-owner-preflight";

export const maxDuration = 60;

/** Owner-only, fixed-candidate, metadata-only preflight. No activation endpoint. */
export async function GET(request: Request): Promise<Response> {
  const user = await requireDrawingUser(request);
  if (user instanceof Response) return user;
  if (staffRole(user.email) !== "owner") return drawingsJson({ ok: false, wrote: false, reason: "owner_required" }, 403);
  const result = await runA10OwnerPreflight();
  return drawingsJson(result, result.ok ? 200 : 409);
}
