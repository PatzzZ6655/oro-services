import { jobsCookieValue, readJobsSession } from "@/lib/jobs-app/session";

export const staffRateMessage = "Logged-in staff cannot submit a tenant rating.";

/** A Jobs staff session must not submit a tenant rating. Tenants have no cookie. */
export async function staffBlocksRating(request: Request): Promise<boolean> {
  return Boolean(await readJobsSession(jobsCookieValue(request)));
}
