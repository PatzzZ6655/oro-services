import { connection } from "next/server";
import { NextResponse } from "next/server";
import { currentUser } from "@/lib/auth/current";
import { cookieOptions } from "@/lib/auth/session";
import { CALENDAR_OAUTH_COOKIE, CALENDAR_OAUTH_MAX_AGE, CALENDAR_OAUTH_PATH, calendarAuthUrl, calendarConnectAllowed } from "@/lib/platform/calendar/consent";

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

export async function GET(request: Request) {
  await connection();
  const origin = originOf(request);
  const user = await currentUser();
  if (!user) return NextResponse.redirect(new URL("/internal/login", origin), 302);
  if (!calendarConnectAllowed(user.email)) return new Response("Only the owner can connect Calendar.", { status: 403 });
  try {
    const auth = await calendarAuthUrl(origin, user.email);
    const response = NextResponse.redirect(auth.url, 302);
    response.cookies.set(CALENDAR_OAUTH_COOKIE, auth.cookie, cookieOptions(CALENDAR_OAUTH_MAX_AGE, CALENDAR_OAUTH_PATH));
    response.headers.set("Cache-Control", "private, no-store");
    response.headers.set("Referrer-Policy", "no-referrer");
    return response;
  } catch {
    return new Response("Calendar consent is not configured.", { status: 503, headers: { "cache-control": "no-store" } });
  }
}
