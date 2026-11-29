import { connection } from "next/server";
import { finishDriveConsent, readDriveConsentState } from "@/lib/auth/drive-consent";
import { finishGoogleSignIn } from "@/lib/auth/google";

export async function handleInternalGoogleCallback(request: Request): Promise<Response> {
  const state = new URL(request.url).searchParams.get("state") ?? "";
  if (await readDriveConsentState(state)) return finishDriveConsent(request);
  return finishGoogleSignIn(request);
}

export async function GET(request: Request) {
  await connection();
  return handleInternalGoogleCallback(request);
}
