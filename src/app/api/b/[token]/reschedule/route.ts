import { handlePublicBookingReschedule } from "@/lib/platform/bookings/card/handle";

export async function POST(request: Request, context: { params: Promise<{ token: string }> }) {
  const { token } = await context.params;
  return handlePublicBookingReschedule(request, token);
}
