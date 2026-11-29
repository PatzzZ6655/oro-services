import { connection } from "next/server";
import { beginDriveConsent } from "@/lib/auth/drive-consent";

export async function GET(request: Request) {
  await connection();
  return beginDriveConsent(request);
}
