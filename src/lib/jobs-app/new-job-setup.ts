export type JobTypeChoice = "quote" | "direct";
export type AccessChoice = "tenant" | "vacant" | "landlord";
export type LinkChoice = "new" | "combine";

export type NewJobSetup = {
  jobType: JobTypeChoice | "";
  link: LinkChoice;
  parentJobId: string;
  /** False keeps the form's own people and address, and only stores the parent link. */
  inheritParent: boolean;
  access: AccessChoice;
  neighbour: boolean;
  sendIntro: boolean;
  sendFirstSms: boolean;
};

export const closedJobStatuses = ["Complete", "Cancelled", "Refund", "Bad Debt", "Combined", "Mark as Job Finish"] as const;

export function emptyNewJobSetup(): NewJobSetup {
  return { jobType: "", link: "new", parentJobId: "", inheritParent: true, access: "tenant", neighbour: false, sendIntro: true, sendFirstSms: true };
}

export function setupFromForm(form: FormData): NewJobSetup {
  const jobType = form.get("jobType") === "quote" ? "quote" : form.get("jobType") === "direct" ? "direct" : "";
  const link = form.get("link") === "combine" ? "combine" : "new";
  const accessRaw = form.get("access");
  const access: AccessChoice = accessRaw === "vacant" || accessRaw === "landlord" ? accessRaw : "tenant";
  const parentJobId = link === "combine" ? String(form.get("parentJobId") ?? "").trim() : "";
  const child = link === "combine" && parentJobId !== "";
  return {
    jobType,
    link,
    parentJobId,
    inheritParent: child && form.get("linkOnly") !== "1",
    access,
    neighbour: form.get("neighbour") === "1",
    sendIntro: child ? form.get("sendIntro") === "1" : true,
    sendFirstSms: child ? form.get("sendFirstSms") === "1" : true,
  };
}

/** Existing Notion labels only. Quote first plus vacant uses Quoting (Collect Key). */
export function startingStatus(setup: Pick<NewJobSetup, "jobType" | "access">): string {
  if (setup.jobType === "quote" && setup.access === "vacant") return "Quoting (Collect Key)";
  if (setup.jobType === "quote") return "Quoting";
  if (setup.access === "vacant") return "Job Key Appointing";
  return "New Work Order";
}

export function setupReady(setup: NewJobSetup): string {
  if (setup.jobType !== "quote" && setup.jobType !== "direct") return "Choose Quote first or Direct.";
  if (setup.link === "combine" && !setup.parentJobId.trim()) return "Choose the job to combine with.";
  return "";
}
