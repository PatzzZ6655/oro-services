import { handlePublicBookingGet } from "@/lib/platform/bookings/card/handle";

export async function GET(_request: Request, context: { params: Promise<{ token: string }> }) {
  const { token } = await context.params;
  return handlePublicBookingGet(token);
}
