import { handlePublicQuoteGet } from "@/lib/platform/quotes/online/handle";

export async function GET(_request: Request, context: { params: Promise<{ token: string }> }) {
  const { token } = await context.params;
  return handlePublicQuoteGet(decodeURIComponent(token));
}
