import { connection } from "next/server";
import { NextResponse } from "next/server";
import { currentUser } from "@/lib/auth/current";
import { staffRole } from "@/lib/auth/session";
import { CALENDAR_OAUTH_COOKIE, CALENDAR_OAUTH_PATH, calendarRedirect, exchangeCalendarCode, openCalendarState, tokenPage } from "@/lib/platform/calendar/consent";

function originOf(request: Request): string {
  const url = new URL(request.url);
  const forwardedHost = request.headers.get("x-forwarded-host")?.split(",")[0]?.trim() ?? "";
  const forwardedProto = request.headers.get("x-forwarded-proto")?.split(",")[0]?.trim() ?? "";
  if (/^[a-z0-9.-]+(?::\d+)?$/i.test(forwardedHost)) {
    const proto = forwardedProto === "http" || forwardedProto === "https" ? forwardedProto : url.protocol.replace(":", "");
    return `${proto}://${forwardedHost}`;
  }
  return url.origin;
}

function cookieValue(request: Request, name: string): string {
  const header = request.headers.get("cookie") ?? "";
  for (const part of header.split(";")) {
    const trimmed = part.trim();
    const eq = trimmed.indexOf("=");
    if (eq === -1 || trimmed.slice(0, eq) !== name) continue;
    try {
      return decodeURIComponent(trimmed.slice(eq + 1));
    } catch {
      return "";
    }
  }
  return "";
}

export async function GET(request: Request) {
  await connection();
  const origin = originOf(request);
  const user = await currentUser();
  if (!user) return NextResponse.redirect(new URL("/internal/login", origin), 302);
  if (staffRole(user.email) !== "owner") return new Response("Only the owner can connect Calendar.", { status: 403 });
  const url = new URL(request.url);
  const saved = await openCalendarState(cookieValue(request, CALENDAR_OAUTH_COOKIE));
  const code = url.searchParams.get("code") ?? "";
  const state = url.searchParams.get("state") ?? "";
  const fail = new Response("Google did not connect.", { status: 400, headers: { "cache-control": "no-store", "referrer-policy": "no-referrer" } });
  if (!saved || saved.state !== state || saved.email !== user.email || !code) return fail;
  try {
    const refreshToken = await exchangeCalendarCode({ code, verifier: saved.verifier, redirectUri: calendarRedirect(origin) });
    const response = new Response(tokenPage(refreshToken), { status: 200, headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store", "referrer-policy": "no-referrer" } });
    response.headers.append("set-cookie", `${CALENDAR_OAUTH_COOKIE}=; Path=${CALENDAR_OAUTH_PATH}; Max-Age=0; HttpOnly; SameSite=Lax`);
    return response;
  } catch {
    return fail;
  }
}
