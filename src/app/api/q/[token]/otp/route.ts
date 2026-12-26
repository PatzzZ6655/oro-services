import { handlePublicQuoteOtp } from "@/lib/platform/quotes/online/handle";

export async function POST(request: Request, context: { params: Promise<{ token: string }> }) {
  const { token } = await context.params;
  return handlePublicQuoteOtp(request, decodeURIComponent(token));
}
