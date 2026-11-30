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
      next.searchParams.append(key, value);
    }
    return Response.redirect(next, 302);
  }
  return smsLinkResponse(request.url);
}
