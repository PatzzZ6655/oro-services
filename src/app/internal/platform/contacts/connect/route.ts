import { connection } from "next/server";
import { NextResponse } from "next/server";
import { cookieOptions } from "@/lib/auth/session";
import { currentUser } from "@/lib/auth/current";
import { CONTACTS_CONNECT_PATH, CONTACTS_OAUTH_COOKIE, CONTACTS_OAUTH_MAX_AGE, contactsAuthUrl, contactsSetupMissing } from "@/lib/platform/contacts/google-auth";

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
  const response = NextResponse.redirect(new URL(`/internal/platform/contacts?contacts=${notice}`, origin), 302);
  response.headers.set("Cache-Control", "private, no-store");
  response.headers.set("Referrer-Policy", "no-referrer");
  return response;
}

export async function GET(request: Request) {
  await connection();
  const origin = originOf(request);
  const user = await currentUser();
  if (!user) {
    const response = NextResponse.redirect(new URL("/internal/login", origin), 302);
    response.headers.set("Cache-Control", "private, no-store");
    response.headers.set("Referrer-Policy", "no-referrer");
    return response;
  }
  if (contactsSetupMissing().length > 0) return back(origin, "setup");
  try {
    const auth = await contactsAuthUrl({ origin, email: user.email });
    const response = NextResponse.redirect(auth.url, 302);
    response.cookies.set(CONTACTS_OAUTH_COOKIE, auth.cookie, cookieOptions(CONTACTS_OAUTH_MAX_AGE, CONTACTS_CONNECT_PATH));
    response.headers.set("Cache-Control", "private, no-store");
    response.headers.set("Referrer-Policy", "no-referrer");
    return response;
  } catch {
    return back(origin, "failed");
  }
}
