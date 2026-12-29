import { createHash } from "node:crypto";

export type DeploymentControlPlaneRecord = {
  id: string;
  readyState: string;
  sha: string;
  projectId: string;
  teamId: string;
  target: string;
};

export type DeploymentControlPlaneClient = {
  readonly kind: "vercel-api" | "test";
  getDeployment(id: string): Promise<DeploymentControlPlaneRecord>;
};

export const STAGE2CD_VERCEL_PROJECT_ID = "prj_2j3xNSrNK9Mn8zMAeLfrBV7otVHy";
export const STAGE2CD_VERCEL_TEAM_ID = "team_K0UAP7cqzW0oMKFbvmWH97JI";
export const STAGE2CD_PRODUCTION_ALIAS_HOST = "oro-services.vercel.app";

export function requestHost(request: Request): string {
  const forwarded = request.headers.get("x-forwarded-host")?.split(",")[0]?.trim() ?? "";
  const host = forwarded || request.headers.get("host") || new URL(request.url).host;
  return host.trim().toLowerCase().replace(/:\d+$/, "");
}

export function assertServingDeploymentEvidence(input: {
  env: Record<string, string | undefined>;
  host: string;
  deploymentId: string;
  previousDeploymentId: string;
  codeSha: string;
}): { ok: true; digest: string } | { ok: false; reason: string } {
  if ((input.env.VERCEL_ENV ?? "").trim() !== "production") return { ok: false, reason: "serving_deployment_required" };
  const runtimeId = (input.env.VERCEL_DEPLOYMENT_ID ?? "").trim();
  const runtimeSha = (input.env.VERCEL_GIT_COMMIT_SHA ?? "").trim().toLowerCase();
  const projectId = (input.env.VERCEL_PROJECT_ID ?? "").trim();
  if (!runtimeId || runtimeId !== input.deploymentId.trim()) return { ok: false, reason: "deployment_id_mismatch" };
  if (runtimeId === input.previousDeploymentId.trim()) return { ok: false, reason: "stale_deployment_id_rejected" };
  if (!runtimeSha || runtimeSha !== input.codeSha.trim().toLowerCase()) return { ok: false, reason: "deployment_sha_mismatch" };
  if (projectId && projectId !== STAGE2CD_VERCEL_PROJECT_ID) return { ok: false, reason: "deployment_project_mismatch" };
  const host = input.host.trim().toLowerCase().replace(/:\d+$/, "");
  const productionUrl = (input.env.VERCEL_PROJECT_PRODUCTION_URL ?? "").trim().toLowerCase().replace(/^https?:\/\//, "").replace(/\/$/, "");
  if (host !== STAGE2CD_PRODUCTION_ALIAS_HOST && (!productionUrl || host !== productionUrl)) {
    return { ok: false, reason: "production_alias_required" };
  }
  return {
    ok: true,
    digest: digestDeploymentEvidence([{
      id: runtimeId,
      readyState: "READY",
      sha: runtimeSha,
      projectId: projectId || STAGE2CD_VERCEL_PROJECT_ID,
      teamId: STAGE2CD_VERCEL_TEAM_ID,
      target: "production",
    }]),
  };
}

export function parseVercelDeploymentResponse(body: unknown): DeploymentControlPlaneRecord {
  const row = body && typeof body === "object" ? body as {
    id?: unknown;
    readyState?: unknown;
    projectId?: unknown;
    ownerId?: unknown;
    target?: unknown;
    meta?: { githubCommitSha?: unknown };
  } : {};
  return {
    id: String(row.id ?? "").trim(),
    readyState: String(row.readyState ?? "").trim(),
    sha: String(row.meta?.githubCommitSha ?? "").trim().toLowerCase(),
    projectId: String(row.projectId ?? "").trim(),
    teamId: String(row.ownerId ?? "").trim(),
    target: String(row.target ?? "").trim(),
  };
}

export function digestDeploymentEvidence(records: readonly DeploymentControlPlaneRecord[]): string {
  const canonical = records.map((row) => ({
    id: row.id.trim(),
    readyState: row.readyState.trim(),
    sha: row.sha.trim().toLowerCase(),
    projectId: row.projectId.trim(),
    teamId: row.teamId.trim(),
    target: row.target.trim(),
  }));
  return createHash("sha256").update(JSON.stringify(canonical)).digest("hex");
}

export function createVercelDeploymentClient(env: Record<string, string | undefined> = process.env): DeploymentControlPlaneClient {
  return {
    kind: "vercel-api",
    async getDeployment(id: string) {
      const token = (env.VERCEL_TOKEN ?? env.STAGE2CD_VERCEL_TOKEN ?? "").trim();
      if (!token) throw new Error("vercel_token_required");
      const url = new URL(`https://api.vercel.com/v13/deployments/${encodeURIComponent(id)}`);
      url.searchParams.set("teamId", STAGE2CD_VERCEL_TEAM_ID);
      const response = await fetch(url, { headers: { authorization: `Bearer ${token}` } });
      if (!response.ok) throw new Error("vercel_deployment_unavailable");
      return parseVercelDeploymentResponse(await response.json());
    },
  };
}

export async function assertIndependentDeploymentEvidence(input: {
  client: DeploymentControlPlaneClient;
  mode: "production" | "isolated";
  deploymentId: string;
  previousDeploymentId: string;
  codeSha: string;
  projectId: string;
  teamId: string;
}): Promise<{ ok: true; digest: string } | { ok: false; reason: string }> {
  if (input.mode === "production" && input.client.kind !== "vercel-api") {
    return { ok: false, reason: "fake_control_plane_rejected" };
  }
  if (input.mode !== "production" && input.client.kind !== "test" && input.client.kind !== "vercel-api") {
    return { ok: false, reason: "deployment_evidence_required" };
  }
  let current: DeploymentControlPlaneRecord;
  let previous: DeploymentControlPlaneRecord;
  try {
    current = await input.client.getDeployment(input.deploymentId);
    previous = await input.client.getDeployment(input.previousDeploymentId);
  } catch (error) {
    return { ok: false, reason: error instanceof Error ? error.message : "deployment_evidence_unavailable" };
  }
  for (const row of [current, previous]) {
    if (row.readyState !== "READY") return { ok: false, reason: "deployment_not_ready" };
    if (row.sha !== input.codeSha) return { ok: false, reason: "deployment_sha_mismatch" };
    if (row.projectId !== input.projectId || row.teamId !== input.teamId) {
      return { ok: false, reason: "deployment_project_mismatch" };
    }
    if (row.target !== "production") return { ok: false, reason: "deployment_target_mismatch" };
  }
  if (current.id !== input.deploymentId || previous.id !== input.previousDeploymentId) {
    return { ok: false, reason: "deployment_id_mismatch" };
  }
  if (current.id === previous.id) return { ok: false, reason: "stale_deployment_id_rejected" };
  return { ok: true, digest: digestDeploymentEvidence([previous, current]) };
}

export function createTestDeploymentClient(records: Record<string, DeploymentControlPlaneRecord>): DeploymentControlPlaneClient {
  return {
    kind: "test",
    async getDeployment(id: string) {
      const row = records[id];
      if (!row) throw new Error("deployment_evidence_unavailable");
      return row;
    },
  };
}
