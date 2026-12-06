import { cookies } from "next/headers";
import { connection } from "next/server";
import { NextResponse } from "next/server";
import { cookieOptions, tokensMatch } from "@/lib/auth/session";
import { currentUser } from "@/lib/auth/current";
import { DRIVE_CONNECT_PATH, DRIVE_OAUTH_COOKIE, driveConnectAllowed, driveRedirectUri, exchangeDriveCode, openDriveState } from "@/lib/platform/drive/consent";
import { saveDriveGrant } from "@/lib/platform/drive/token";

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

function finish(origin: string, notice: string): NextResponse {
  const response = NextResponse.redirect(new URL(`${DRIVE_CONNECT_PATH}?drive=${notice}`, origin), 302);
  response.cookies.set(DRIVE_OAUTH_COOKIE, "", cookieOptions(0, DRIVE_CONNECT_PATH));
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
  const url = new URL(request.url);
  if (url.searchParams.get("error")) return finish(origin, "denied");
  const code = url.searchParams.get("code") ?? "";
  const state = url.searchParams.get("state") ?? "";
  if (code.length < 8 || code.length > 2048 || /[\s\u0000-\u001f]/.test(code) || !state) return finish(origin, "state");
  const pending = await openDriveState((await cookies()).get(DRIVE_OAUTH_COOKIE)?.value ?? "");
  if (!pending || !tokensMatch(pending.state, state) || !tokensMatch(pending.email, user.email)) return finish(origin, "state");
  try {
    const refreshToken = await exchangeDriveCode({ code, verifier: pending.verifier, redirectUri: driveRedirectUri(origin) });
    await saveDriveGrant(user.email, refreshToken);
    return finish(origin, "connected");
  } catch {
    return finish(origin, "failed");
  }
}
