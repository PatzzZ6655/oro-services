import { connection } from "next/server";
import { jobsJson, requireJobsUser } from "@/lib/jobs-app/guard";

// Legacy manual Google Contacts preview/save is retired. Old tabs and clients
// receive an explicit response, without parsing data or calling either provider.
async function retired(request: Request) {
  await connection();
  const denied = await requireJobsUser(request);
  if (denied) return denied;
  return jobsJson({ ok: false, message: "Contact preview has been retired. Use the job's contact details instead. Nothing was changed." }, 410);
}

export const GET = retired;
export const POST = retired;
