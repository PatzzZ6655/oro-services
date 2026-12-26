import { NextResponse } from "next/server";
import type { NextRequest } from "next/server";
import {
  PRICE_LIST_PATH_PREFIX,
  priceListTokenAccepted,
} from "@/lib/platform/service-catalogue/price-list-token";

const priceListPrivacy = {
  "X-Robots-Tag": "noindex, nofollow",
  "Cache-Control": "private, no-store",
  "Referrer-Policy": "no-referrer",
};

const quotePrivacy = {
  "X-Robots-Tag": "noindex, nofollow",
  "Cache-Control": "no-store, private",
  "Referrer-Policy": "no-referrer",
};

function isOnlineQuotePath(pathname: string): boolean {
  return pathname === "/q" || pathname.startsWith("/q/") || pathname.startsWith("/api/q/");
}

function isBookingCardPath(pathname: string): boolean {
  return pathname === "/b" || pathname.startsWith("/b/") || pathname.startsWith("/api/b/");
}

function requestToken(pathname: string): string | null {
  const prefix = `${PRICE_LIST_PATH_PREFIX}/`;
  if (!pathname.startsWith(prefix)) return null;
  const raw = pathname.slice(prefix.length);
  if (!raw || raw.includes("/")) return null;
  try {
    return decodeURIComponent(raw);
  } catch {
    return null;
  }
}

function denied(request: NextRequest): NextResponse {
  const url = request.nextUrl.clone();
  url.pathname = "/price-list-denied";
  url.search = "";
  const response = NextResponse.rewrite(url);
  for (const [key, value] of Object.entries(priceListPrivacy)) {
    response.headers.set(key, value);
  }
  return response;
}

export function proxy(request: NextRequest) {
  if (isOnlineQuotePath(request.nextUrl.pathname) || isBookingCardPath(request.nextUrl.pathname)) {
    const response = NextResponse.next();
    for (const [key, value] of Object.entries(quotePrivacy)) {
      response.headers.set(key, value);
    }
    return response;
  }
  const token = requestToken(request.nextUrl.pathname);
  if (!priceListTokenAccepted(token)) return denied(request);

  const response = NextResponse.next();
  for (const [key, value] of Object.entries(priceListPrivacy)) {
    response.headers.set(key, value);
  }
  return response;
}

export const config = {
  matcher: ["/price-list", "/price-list/:path*", "/q", "/q/:path*", "/api/q/:path*", "/b", "/b/:path*", "/api/b/:path*"],
};
