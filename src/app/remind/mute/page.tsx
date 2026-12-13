import type { Metadata } from "next";
import { Suspense } from "react";
import { connection } from "next/server";
import { ActionHint } from "@/components/jobs/action-hint";
import { confirmMute } from "@/app/remind/mute/confirm";
import { reminderDismissed } from "@/lib/platform/aftercare/dismiss";
import { muteKindTitle, readMuteToken } from "@/lib/platform/aftercare/mute";
import { openBillingQuery } from "@/lib/platform/billing/quote-store";
import { assertShadowBranch } from "@/lib/platform/automations/types";

export const metadata: Metadata = { title: "Stop reminder", robots: { index: false, follow: false } };

export default function Page({ searchParams }: { searchParams: Promise<{ t?: string; done?: string; bad?: string }> }) {
  return (
    <Suspense fallback={<main className="mx-auto max-w-lg px-4 py-8 text-base">Opening</main>}>
      <Mute searchParams={searchParams} />
    </Suspense>
  );
}

async function Mute({ searchParams }: { searchParams: Promise<{ t?: string; done?: string; bad?: string }> }) {
  await connection();
  const query = await searchParams;
  const token = query.t ?? "";
  const claim = readMuteToken(token, process.env.TELEGRAM_WEBHOOK_SECRET ?? "");
  if (!claim || query.bad === "1") {
    return <main className="mx-auto max-w-lg px-4 py-8 text-base">This link is not valid, or it has expired.</main>;
  }
  const address = await readAddress(claim.jobId);
  const muted = await readDismissed(claim);
  return (
    <main className="mx-auto flex max-w-lg flex-col gap-4 px-4 py-8 text-base">
      <h1 className="text-xl font-semibold">{muteKindTitle[claim.kind]}</h1>
      {address ? <p>{address}</p> : null}
      {muted ? (
        <>
          <p className="text-lg font-semibold">已不再提醒</p>
          <p>A new visit or a new invoice will remind again.</p>
          <form action={confirmMute}>
            <input type="hidden" name="t" value={token} />
            <input type="hidden" name="do" value="undo" />
            <button type="submit" className="min-h-11 text-base font-semibold underline">撤销</button>
          </form>
        </>
      ) : (
        <>
          <p>This stops this reminder only. The job, the visit, and the invoice stay as they are.</p>
          <form action={confirmMute} className="flex flex-col gap-1">
            <input type="hidden" name="t" value={token} />
            <input type="hidden" name="do" value="confirm" />
            <button type="submit" className="min-h-11 w-fit rounded-full bg-black px-4 font-semibold text-white">不再提醒</button>
            <ActionHint id="muteConfirm" />
          </form>
        </>
      )}
    </main>
  );
}

async function readAddress(jobId: string): Promise<string> {
  const opened = await openBillingQuery().catch(() => null);
  if (!opened) return "";
  try {
    assertShadowBranch(opened.branch);
  } catch {
    return "";
  }
  const rows = await opened.query<{ address?: string }>(
    `SELECT COALESCE(address, '') AS address FROM platform.jobs WHERE replace(notion_id, '-', '') = replace($1, '-', '') LIMIT 1`,
    [jobId],
  ).catch(() => []);
  return (rows[0]?.address ?? "").trim();
}

async function readDismissed(claim: { jobId: string; kind: "booking" | "leave" | "invoice" | "unpaid"; occurrence: string }): Promise<boolean> {
  const opened = await openBillingQuery().catch(() => null);
  if (!opened) return false;
  try {
    assertShadowBranch(opened.branch);
  } catch {
    return false;
  }
  return reminderDismissed(opened.query, claim).catch(() => false);
}
