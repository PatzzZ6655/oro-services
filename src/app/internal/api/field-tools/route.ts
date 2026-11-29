import { connection } from "next/server";
import { publicOrigin } from "@/lib/auth/google";
import { currentUser } from "@/lib/auth/current";
import { isSafeEzi } from "@/lib/field-tools/address-query";
import { lookupAddress, lookupCouncil, lookupEzi, lookupSuggest } from "@/lib/field-tools/lookup";
import type { AddressHit, LookupBody } from "@/lib/field-tools/result";

export const maxDuration = 60;

function json(body: LookupBody | { ok: true; suggestions: AddressHit[] }, status = 200): Response {
  return Response.json(body, {
    status,
    headers: {
      "cache-control": "private, no-store",
      "x-robots-tag": "noindex, nofollow",
    },
  });
}

function text(value: unknown, max: number): string {
  if (typeof value !== "string") return "";
  return value.trim().slice(0, max);
}

export async function POST(request: Request): Promise<Response> {
  await connection();
  const origin = publicOrigin(request);
  const requestOrigin = request.headers.get("origin");
  if (requestOrigin && requestOrigin !== origin) {
    return json({ ok: false, message: "That request came from the wrong site." }, 403);
  }
  const user = await currentUser();
  if (!user) return json({ ok: false, message: "Sign in again." }, 401);

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return json({ ok: false, message: "That request was not valid." }, 400);
  }
  if (!body || typeof body !== "object") return json({ ok: false, message: "That request was not valid." }, 400);
  const record = body as { query?: unknown; eziAddress?: unknown; lgaCode?: unknown; locality?: unknown; suggest?: unknown };
  const modes = [typeof record.query === "string", typeof record.eziAddress === "string", typeof record.lgaCode === "string", typeof record.suggest === "string"].filter(Boolean);
  if (modes.length !== 1) return json({ ok: false, message: "That request was not valid." }, 400);

  if (typeof record.suggest === "string") {
    return json({ ok: true, suggestions: await lookupSuggest(text(record.suggest, 120)) });
  }

  if (typeof record.eziAddress === "string") {
    const eziAddress = text(record.eziAddress, 80).toUpperCase();
    if (!isSafeEzi(eziAddress)) {
      return json({ ok: false, message: "No Vicmap address matched. Check the street and suburb, or pick the council below." }, 400);
    }
    return json(await lookupEzi(eziAddress));
  }
  if (typeof record.lgaCode === "string") {
    const lgaCode = text(record.lgaCode, 4);
    if (!/^\d{3}$/.test(lgaCode)) return json({ ok: false, message: "That council isn't in the metropolitan list." }, 400);
    return json(await lookupCouncil(lgaCode, text(record.locality, 40)));
  }
  return json(await lookupAddress(text(record.query, 120)));
}
