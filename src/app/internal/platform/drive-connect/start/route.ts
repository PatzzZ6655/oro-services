import { connection } from "next/server";
import { NextResponse } from "next/server";
import { cookieOptions } from "@/lib/auth/session";
import { currentUser } from "@/lib/auth/current";
import { DRIVE_CONNECT_PATH, DRIVE_OAUTH_COOKIE, DRIVE_OAUTH_MAX_AGE, driveAuthUrl, driveConnectAllowed, driveFullClient, driveTokenSecret } from "@/lib/platform/drive/consent";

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

function back(origin: string, notice: string): NextResponse {
  const response = NextResponse.redirect(new URL(`${DRIVE_CONNECT_PATH}?drive=${notice}`, origin), 302);
  response.headers.set("Cache-Control", "private, no-store");
  response.headers.set("Referrer-Policy", "no-referrer");
  return response;
}

export async function GET(request: Request) {
  await connection();
  const origin = originOf(request);
  const user = await currentUser();
  if (!user) return NextResponse.redirect(new URL("/internal/login", origin), 302);
  if (!driveConnectAllowed(user.email)) return new Response("Only the owner can connect Drive.", { status: 403, headers: { "cache-control": "no-store" } });
  if (!driveFullClient().clientId || !driveFullClient().clientSecret || !driveTokenSecret()) return back(origin, "setup");
  try {
    const auth = await driveAuthUrl({ origin, email: user.email });
    const response = NextResponse.redirect(auth.url, 302);
    response.cookies.set(DRIVE_OAUTH_COOKIE, auth.cookie, cookieOptions(DRIVE_OAUTH_MAX_AGE, DRIVE_CONNECT_PATH));
    response.headers.set("Cache-Control", "private, no-store");
    response.headers.set("Referrer-Policy", "no-referrer");
    return response;
  } catch {
    return back(origin, "failed");
  }
}
