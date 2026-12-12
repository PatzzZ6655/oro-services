export type Situation = "tenant" | "vacant" | "landlord";

export type SituationPlan = {
  situation: Situation;
  contactParty: "tenant" | "landlord";
  notionParty: "Tenant" | "Landlord";
  emergency: boolean;
  vacant: boolean;
  /** Exact Notion status to write. Empty means leave the status Make just created. */
  status: string;
  skipIntro: boolean;
  chase: "none" | "emergency" | "tenant";
  next: "intro" | "sms" | "schedule";
};

export function parseSituation(value: unknown): Situation {
  return value === "vacant" || value === "landlord" ? value : "tenant";
}

/**
 * Vacant uses Job Key Appointing. There is no landlord status: who we call is the contact party.
 * Collect Key options belong to quoting and in progress, not a brand new job.
 */
export function situationPlan(situation: Situation, emergency: boolean, hasEmail: boolean): SituationPlan {
  const vacant = situation === "vacant";
  const contactParty = situation === "landlord" ? "landlord" : "tenant";
  const skipIntro = vacant || emergency || !hasEmail;
  const chase = vacant ? "none" : emergency ? "emergency" : "tenant";
  const next = skipIntro ? (vacant ? "schedule" : "sms") : "intro";
  return {
    situation,
    contactParty,
    notionParty: contactParty === "landlord" ? "Landlord" : "Tenant",
    emergency,
    vacant,
    status: vacant ? "Job Key Appointing" : "",
    skipIntro,
    chase,
    next,
  };
}

export function situationNotionProperties(plan: SituationPlan): Record<string, unknown> {
  const properties: Record<string, unknown> = {
    "Contact Party": { select: { name: plan.notionParty } },
    Emergency: { checkbox: plan.emergency },
  };
  if (plan.vacant) properties["Vacant Collect Keys"] = { checkbox: true };
  if (plan.status) properties.Status = { select: { name: plan.status } };
  return properties;
}
