import { jobsEmailAllowed } from "@/lib/jobs-app/allowlist";

/** Keep both authentication realms intact. Only route an already authenticated
 * legacy staff member to the Jobs landing page if the independent Jobs
 * allowlist and login configuration admit that email. Never create a session. */
export function staffPortalLanding(input: {
  email: string;
  jobsConfigured: boolean;
  legacy?: string | string[];
  jobsAllowlist?: string;
}): "/jobs" | null {
  if (input.legacy === "1" || !input.jobsConfigured) return null;
  return jobsEmailAllowed(input.email, input.jobsAllowlist) ? "/jobs" : null;
}
