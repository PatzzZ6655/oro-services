import { handlePublicQuoteAccept } from "@/lib/platform/quotes/online/handle";

export async function POST(request: Request, context: { params: Promise<{ token: string }> }) {
  const { token } = await context.params;
  return handlePublicQuoteAccept(request, decodeURIComponent(token));
}
