import { connection } from "next/server";
import { currentUser } from "@/lib/auth/current";
import { loadContactsRefreshToken } from "@/lib/platform/contacts/connection";
import { findGoogleContactByPhone } from "@/lib/platform/contacts/people-read";
import { normalizePhone } from "@/lib/jobs-app/phones";

export async function POST(request: Request) {
  await connection();
  const user = await currentUser();
  if (!user) return Response.json({ error: "Sign in first." }, { status: 401 });
  let phone = "";
  try {
    const body = (await request.json()) as { phone?: unknown };
    phone = typeof body.phone === "string" ? body.phone : "";
  } catch {
    phone = "";
  }
  if (!normalizePhone(phone)) return Response.json({ error: "That number is not valid." }, { status: 400 });
  const refresh = await loadContactsRefreshToken().catch(() => null);
  if (!refresh) return Response.json({ error: "Google Contacts is not connected." }, { status: 409 });
  try {
    const found = await findGoogleContactByPhone(refresh, phone);
    return Response.json({ ready: found.ready, matches: found.matches, names: found.names });
  } catch {
    return Response.json({ error: "Google Contacts could not be read." }, { status: 502 });
  }
}
