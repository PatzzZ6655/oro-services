export const STAGE2CD_DEPLOYMENT_ID_ENV = "STAGE2CD_DEPLOYMENT_ID";

export function productionRuntime(env: Record<string, string | undefined> = process.env): boolean {
  return (env.VERCEL_ENV ?? "").trim() === "production";
}

export function readRuntimeDeploymentId(env: Record<string, string | undefined> = process.env): string {
  const platform = (env.VERCEL_DEPLOYMENT_ID ?? "").trim();
  const operator = (env[STAGE2CD_DEPLOYMENT_ID_ENV] ?? "").trim();
  if (productionRuntime(env)) return platform;
  if (platform && operator && platform !== operator) return "";
  return platform || operator;
}

export function readRuntimeCodeSha(env: Record<string, string | undefined> = process.env): string {
  const platform = (env.VERCEL_GIT_COMMIT_SHA ?? "").trim().toLowerCase();
  const operator = (env.STAGE2CD_CODE_SHA ?? "").trim().toLowerCase();
  if (productionRuntime(env)) return platform;
  if (platform && operator && platform !== operator) return "";
  return platform || operator;
}

export function runtimeIdentityMismatch(env: Record<string, string | undefined> = process.env): string {
  const platformId = (env.VERCEL_DEPLOYMENT_ID ?? "").trim();
  const operatorId = (env[STAGE2CD_DEPLOYMENT_ID_ENV] ?? "").trim();
  const platformSha = (env.VERCEL_GIT_COMMIT_SHA ?? "").trim().toLowerCase();
  const operatorSha = (env.STAGE2CD_CODE_SHA ?? "").trim().toLowerCase();
  if (productionRuntime(env) && operatorId && operatorId !== platformId) return "deployment_id_mismatch";
  if (productionRuntime(env) && operatorSha && operatorSha !== platformSha) return "approval_code_sha_mismatch";
  if (!productionRuntime(env) && platformId && operatorId && platformId !== operatorId) return "deployment_id_mismatch";
  if (!productionRuntime(env) && platformSha && operatorSha && platformSha !== operatorSha) return "approval_code_sha_mismatch";
  return "";
}
