import { neonOnlyOn } from "@/lib/platform/cutover/flags";
import { connection } from "next/server";
import { isSmsChooserUrl } from "@/lib/sms-chooser";
import { smsLinkResponse } from "@/lib/sms-link";

export async function GET(request: Request): Promise<Response> {
  await connection();
  const url = new URL(request.url);
  if (isSmsChooserUrl(url)) {
    const next = new URL("/sms/choose", url.origin);
    for (const [key, value] of url.searchParams) {
      if (key === "body") continue;
      if (neonOnlyOn() && url.searchParams.get("job")?.trim() && !["job","business","area","time","visits"].includes(key)) continue;
      next.searchParams.append(key, value);
    }
    return new Response(null, { status: 302, headers: { location: next.toString(), "cache-control": "private, no-store", "referrer-policy": "no-referrer" } });
  }
  return smsLinkResponse(request.url);
}
