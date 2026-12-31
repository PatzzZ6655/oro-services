import {connection} from "next/server";
import {handleScheduledWorkbenchSync} from "@/lib/platform/workbench/a12/scheduled";

export const maxDuration=60;

/** Uses the existing server scheduler and cron secret, not a new service.
 * Only the evidence sync runs; operational reminders are separate. */
export async function POST(request:Request):Promise<Response>{
  await connection();
  return handleScheduledWorkbenchSync(request);
}
