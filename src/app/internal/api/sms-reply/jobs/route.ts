import { SESSION_COOKIE, readSession } from "@/lib/auth/session";
import { isBusiness } from "@/lib/jobs-app/types";
import { publicOrigin } from "@/lib/jobs-app/origin";
import { allowSmsReply, extractSmsAddress, parseSmsImage } from "@/lib/sms-reply";
import { normalizePhone } from "@/lib/jobs-app/phones";
import { findSmsPhones, listSmsJobs, matchActiveSmsJobs, matchJobsByPhone, saveTenantPhone, smsJobContacts } from "@/lib/sms-reply-jobs";
import { cleanJobDetails, type JobDetails } from "@/lib/jobs-app/job-details";
import { openBillingQuery } from "@/lib/platform/billing/quote-store";
import { testBranchId } from "@/lib/platform/automations/types";

export const maxDuration = 30;

function json(body: unknown, status = 200): Response {
  return Response.json(body, {
    status,
    headers: { "cache-control": "private, no-store" },
  });
}

function sessionCookie(request: Request): string {
  const header = request.headers.get("cookie") ?? "";
  for (const part of header.split(";")) {
    const trimmed = part.trim();
    const eq = trimmed.indexOf("=");
    if (eq === -1 || trimmed.slice(0, eq) !== SESSION_COOKIE) continue;
    try {
      return decodeURIComponent(trimmed.slice(eq + 1));
    } catch {
      return "";
    }
  }
  return "";
}

export async function POST(request: Request): Promise<Response> {
  const origin = request.headers.get("origin");
  if (origin && origin !== publicOrigin(request)) {
    return json({ ok: false, message: "That request came from the wrong site." }, 403);
  }
  const session = await readSession(sessionCookie(request));
  if (!session) return json({ ok: false, message: "Sign in again." }, 401);
  let body: unknown = {};
  const text = await request.text();
  if (text.trim()) {
    try {
      body = JSON.parse(text) as unknown;
    } catch {
      return json({ ok: false, message: "That request was not valid." }, 400);
    }
  }
  const row = body && typeof body === "object" ? (body as Record<string, unknown>) : {};
  const jobId = typeof row.jobId === "string" ? row.jobId : "";
  if (row.save === true) {
    if (!isBusiness(row.business)) return json({ ok: false, message: "That job was not recognised." }, 400);
    const phone = normalizePhone(typeof row.phone === "string" ? row.phone : "");
    if (!phone) return json({ ok: false, message: "That number could not be saved." }, 400);
    const name = typeof row.name === "string" ? row.name : "";
    const saved = await saveTenantPhone(row.business, jobId, phone, name);
    if (!saved.body.ok) return json({ ok: false, message: saved.body.message }, saved.status);
    return json({ ok: true, action: saved.body.action, phone: saved.body.phone });
  }
  if (!jobId && row.image) {
    const image = parseSmsImage(row.image);
    if (image === "bad" || !image) return json({ ok: false, message: "That screenshot could not be read. Try another photo." }, 400);
    if (!allowSmsReply(session.email)) {
      return json({ ok: false, message: "Too many replies just now. Wait a few minutes and try again." }, 429);
    }
    const listed = await listSmsJobs();
    if (!listed.body.ok) return json({ ok: false, message: listed.body.message }, listed.status);
    const found = await extractSmsAddress(image);
    if (!found.ok) return json({ ok: false, message: found.message }, found.status);
    const facts = found.facts;
    let matches = facts.address ? matchActiveSmsJobs(facts.address, listed.body.jobs) : [];
    let matchedBy: "address" | "phone" | "" = matches.length > 0 ? "address" : "";
    if (!facts.address && facts.phone && !facts.name) {
      const links = await findSmsPhones(facts.phone);
      matches = matchJobsByPhone(facts.phone, listed.body.jobs, links);
      matchedBy = matches.length > 0 ? "phone" : "";
    }
    return json({ ok: true, address: facts.address, phone: facts.phone, name: facts.name, matchedBy, matches, jobs: listed.body.jobs });
  }
  if (!jobId) {
    const listed = await listSmsJobs(undefined, true);
    if (!listed.body.ok) return json({ ok: false, message: listed.body.message }, listed.status);
    return json({ ok: true, jobs: listed.body.jobs });
  }
  if (!isBusiness(row.business)) return json({ ok: false, message: "That job was not recognised." }, 400);
  const contacts = await smsJobContacts(row.business, jobId, undefined, true);
  if (!contacts.body.ok) return json({ ok: false, message: contacts.body.message }, contacts.status);
  const loaded = contacts.body;
  const listed = await listSmsJobs(undefined, true);
  const job = listed.body.ok ? listed.body.jobs.find((item) => item.business === row.business && item.jobId === loaded.jobId) : undefined;
  const details = await introDetails(loaded.jobId);
  return json({
    ok: true,
    business: loaded.business,
    jobId: loaded.jobId,
    contacts: loaded.contacts,
    description: job?.description ?? "",
    area: details.area,
    time: details.time,
    visits: details.visits,
  });
}

/** The intro chips saved on the copy branch. A missing row or another database leaves them blank. */
async function introDetails(jobId: string): Promise<{ area: string; time: string; visits: string }> {
  const empty = { area: "", time: "", visits: "" };
  try {
    const opened = await openBillingQuery();
    if (!opened || opened.branch !== testBranchId) return empty;
    const rows = await opened.query<{ detail_area: string | null; detail_time: string | null; detail_visits: string | null }>(
      `SELECT detail_area, detail_time, detail_visits FROM platform.jobs WHERE replace(notion_id, '-', '') = replace($1, '-', '') LIMIT 1`,
      [jobId],
    );
    const row = rows[0];
    return cleanJobDetails({
      area: (row?.detail_area ?? "") as JobDetails["area"],
      time: (row?.detail_time ?? "") as JobDetails["time"],
      visits: (row?.detail_visits ?? "") as JobDetails["visits"],
    });
  } catch {
    return empty;
  }
}
