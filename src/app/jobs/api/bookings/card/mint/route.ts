import { jobsJson, requireJobsUser } from "@/lib/jobs-app/guard";
import { handleStaffMintBookingCard } from "@/lib/platform/bookings/card/handle";

export async function POST(request: Request) {
  const denied = await requireJobsUser(request);
  if (denied) return denied;
  const response = await handleStaffMintBookingCard(request);
  const body = await response.json();
  return jobsJson(body, response.status);
}
