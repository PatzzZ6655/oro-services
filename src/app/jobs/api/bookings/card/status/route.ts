import { jobsJson, requireJobsUser } from "@/lib/jobs-app/guard";
import { handleStaffBookingCardStatus } from "@/lib/platform/bookings/card/handle";

export async function GET(request: Request) {
  const denied = await requireJobsUser(request);
  if (denied) return denied;
  const response = await handleStaffBookingCardStatus(request);
  const body = await response.json();
  return jobsJson(body, response.status);
}
