import { jobsJson, requireJobsUser } from "@/lib/jobs-app/guard";
import { handlePlumbingReportPdfPost } from "@/lib/platform/reports/plumbing/handle";

export const maxDuration = 30;

export async function POST(request: Request) {
  const denied = await requireJobsUser(request);
  if (denied) return denied;
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return jobsJson({ ok: false, error: "bad_request", message: "That request was not valid." }, 400);
  }
  const result = await handlePlumbingReportPdfPost(body);
  if (result.kind === "pdf") {
    return new Response(Buffer.from(result.bytes), {
      status: 200,
      headers: {
        "content-type": "application/pdf",
        "content-disposition": `attachment; filename="${result.filename}"`,
        "cache-control": "no-store, private",
      },
    });
  }
  return jobsJson(result.body, result.status);
}
