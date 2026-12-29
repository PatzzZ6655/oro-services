import { createTestDeploymentClient, STAGE2CD_VERCEL_PROJECT_ID, STAGE2CD_VERCEL_TEAM_ID } from "@/lib/platform/gmail-production/deployment-evidence";

export function readyControlPlane(codeSha: string, deploymentId = "dpl_test_ready", previousDeploymentId = "dpl_test_oldready") {
  const record = (id: string) => ({
    id,
    readyState: "READY",
    sha: codeSha,
    projectId: STAGE2CD_VERCEL_PROJECT_ID,
    teamId: STAGE2CD_VERCEL_TEAM_ID,
    target: "production",
  });
  return createTestDeploymentClient({
    [deploymentId]: record(deploymentId),
    [previousDeploymentId]: record(previousDeploymentId),
    dpl_test_ready_b: record("dpl_test_ready_b"),
  });
}

export function d3Manifest(input: {
  sessionId: string;
  windowStart: string;
  windowEnd: string;
  codeSha: string;
  deploymentAnchor: string;
  deploymentId?: string;
}) {
  return Buffer.from(JSON.stringify({
    kind: "stage2cd-controlled-send-approval",
    session_id: input.sessionId,
    window_start: input.windowStart,
    window_end: input.windowEnd,
    code_sha: input.codeSha,
    deployment_anchor: input.deploymentAnchor,
    deployment_id: input.deploymentId ?? "dpl_test_ready",
    recipient: "zhuyubskl@gmail.com",
  }));
}
