"use server";

import { connection } from "next/server";
import { redirect } from "next/navigation";
import { dismissReminder, ensureDismissals, restoreReminder } from "@/lib/platform/aftercare/dismiss";
import { readMuteToken } from "@/lib/platform/aftercare/mute";
import { openBillingQuery } from "@/lib/platform/billing/quote-store";
import { assertShadowBranch } from "@/lib/platform/automations/types";

function back(token: string, extra = ""): never {
  redirect(`/remind/mute?t=${encodeURIComponent(token)}${extra}`);
}

/** Writes only after the confirm or undo button. Opening the link does not call this. */
export async function confirmMute(formData: FormData): Promise<void> {
  await connection();
  const token = String(formData.get("t") ?? "");
  const claim = readMuteToken(token, process.env.TELEGRAM_WEBHOOK_SECRET ?? "");
  if (!claim) back(token, "&bad=1");
  const opened = await openBillingQuery();
  if (!opened) back(token, "&bad=1");
  try {
    assertShadowBranch(opened.branch);
  } catch {
    back(token, "&bad=1");
  }
  await ensureDismissals(opened.query);
  if (String(formData.get("do") ?? "") === "undo") {
    await restoreReminder(opened.query, claim);
    back(token);
  }
  await dismissReminder(opened.query, claim);
  back(token, "&done=1");
}
