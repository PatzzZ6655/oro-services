import { SESSION_COOKIE, readSession, type StaffSession } from "@/lib/auth/session";
import { publicOrigin } from "@/lib/jobs-app/origin";

export function drawingsJson(body: unknown, status = 200): Response {
  return Response.json(body, { status, headers: { "cache-control": "private, no-store" } });
}

function sessionCookie(request: Request): string {
  const header = request.headers.get("cookie") ?? "";
  for (const part of header.split(";")) {
    const trimmed = part.trim();
    const eq = trimmed.indexOf("=");
    if (eq === -1 || trimmed.slice(0, eq) !== SESSION_COOKIE) continue;
    try {
      return decodeURIComponent(trimmed.slice(eq + 1));
    } catch {
      return "";
    }
  }
  return "";
}

export async function requireDrawingUser(request: Request): Promise<StaffSession | Response> {
  const origin = request.headers.get("origin");
  if (origin && origin !== publicOrigin(request)) return drawingsJson({ ok: false, message: "That request came from the wrong site." }, 403);
  const session = await readSession(sessionCookie(request));
  if (!session) return drawingsJson({ ok: false, message: "Sign in again." }, 401);
  return session;
}
