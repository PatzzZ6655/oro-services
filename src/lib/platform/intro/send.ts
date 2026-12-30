import {openN2AutomationGuard,type N2AutomationGuard} from "@/lib/platform/cutover/n2-automation";
import { introBody, introSubject } from "@/lib/jobs-app/intro-email";
import type { IntroEmailOutcome } from "@/lib/jobs-app/webhooks";
import type { Business, JobsResult } from "@/lib/jobs-app/types";
import { sendIntroFromCompany } from "@/lib/gmail";
import { notionId } from "@/lib/platform/fields";
import { openBillingQuery } from "@/lib/platform/billing/quote-store";
import { productionBranchId, testBranchId } from "@/lib/platform/automations/types";
import { realSwitchOn } from "@/lib/platform/real-switch";
import { isTestJob } from "@/lib/platform/test-job";
import type { Query } from "@/lib/jobs/queries";
import {
  chosenIntroEmails,
  introFrom,
  introHoldForMake,
  introHtml,
  introInWindow,
  introMail,
  introNoEmailFlag,
  introNotionPayload,
  introNotionProperties,
  introOutcomeMessage,
  introTestInbox,
  melbourneIntroStamp,
  nativeIntroAllowed,
  payloadSender,
} from "@/lib/platform/intro/plan";
import { ensureIntroSchema, sqlIntroStore, type IntroRecord, type IntroStore } from "@/lib/platform/intro/store";

const notionVersion = "2025-09-03";

type FetchLike = typeof fetch;

export type IntroPage = { status: string; payload: string; threadId?: string; messageId?: string };

export type IntroNotion = {
  read(jobId: string): Promise<IntroPage | null>;
  write(jobId: string, properties: Record<string, unknown>): Promise<boolean>;
};

export type IntroMail = {
  to: string;
  subject: string;
  text: string;
  html: string;
  fromName: string;
  alias: string;
};

export type IntroDeps = {
  env?: object;
  now?: Date;
  open?: () => Promise<{ query: Query; branch: string } | null>;
  store?: IntroStore;
  notion?: IntroNotion;
  fetchImpl?: FetchLike;
  mail?: (message: IntroMail) => Promise<{ sent: boolean; messageId: string }>;
};

function fail(status: number, message: string): JobsResult<IntroEmailOutcome> {
  return { status, body: { ok: false, error: status === 404 ? "jobNotFound" : status === 400 ? "bad_request" : "upstream", message } };
}

function done(status: string, to = "", sendAt = ""): JobsResult<IntroEmailOutcome> {
  return {
    status: 200,
    body: { ok: true, mode: "sendIntroEmail", status, message: introOutcomeMessage(status), sendAt, to, error: "" },
  };
}

function plain(value: unknown): string {
  if (!value || typeof value !== "object") return "";
  const text = (value as { rich_text?: { plain_text?: string }[] }).rich_text;
  if (!Array.isArray(text)) return "";
  return text.map((part) => part.plain_text ?? "").join("");
}

function selectName(value: unknown): string {
  if (!value || typeof value !== "object") return "";
  const select = (value as { select?: { name?: unknown } }).select;
  return typeof select?.name === "string" ? select.name : "";
}

async function readOwnedIntro(jobId: string): Promise<{ status: string; payload: string; threadId: string; messageId: string } | null> {
  const { neonOwnsJobId } = await import("@/lib/platform/cutover/owned-check");
  if (!(await neonOwnsJobId(jobId))) return null;
  const opened = await openBillingQuery().catch(() => null);
  if (!opened) return { status: "", payload: "", threadId: "", messageId: "" };
  const rows = await opened.query<{ intro_email_status: string | null; email_thread_id: string | null; email_msg_id: string | null }>(
    `SELECT intro_email_status, email_thread_id, email_msg_id FROM platform.jobs WHERE notion_id = $1 OR replace(notion_id, '-', '') = replace($1, '-', '') LIMIT 1`,
    [jobId],
  ).catch(() => []);
  const queued = await opened.query<{ status: string | null; payload: string | null; message_id: string | null }>(
    `SELECT status, payload, message_id FROM platform.intro_emails WHERE replace(job_id, '-', '') = replace($1, '-', '') LIMIT 1`,
    [jobId],
  ).catch(() => []);
  const row = rows[0];
  const intro = queued[0];
  if (!row && !intro) return { status: "", payload: "", threadId: "", messageId: "" };
  return {
    status: (intro?.status || row?.intro_email_status || "").trim(),
    payload: intro?.payload ?? "",
    threadId: row?.email_thread_id ?? "",
    messageId: intro?.message_id || row?.email_msg_id || "",
  };
}

export function notionIntro(fetchImpl: FetchLike = fetch): IntroNotion {
  const secret = process.env.NOTION_TOKEN?.trim() ?? "";
  const headers = { authorization: `Bearer ${secret}`, "content-type": "application/json", "notion-version": notionVersion };
  return {
    async read(jobId) {
      const owned = await readOwnedIntro(jobId);
      if (owned) return owned;
      if (!secret) return null;
      const response = await fetchImpl(`https://api.notion.com/v1/pages/${jobId}`, { method: "GET", headers, cache: "no-store", signal: AbortSignal.timeout(20_000) });
      if (!response.ok) return null;
      const json = (await response.json().catch(() => null)) as { properties?: Record<string, unknown> } | null;
      const properties = json?.properties;
      if (!properties) return null;
      return {
        status: selectName(properties["Intro Email status"]),
        payload: plain(properties["Intro Email payload"]),
        threadId: plain(properties["Email Thread ID"]),
        messageId: plain(properties["Email Msg ID"]),
      };
    },
    async write(jobId, properties) {
      const { neonOwnsJobId, writeOwnedJobPatch } = await import("@/lib/platform/cutover/owned");
      if (await neonOwnsJobId(jobId)) {
        return writeOwnedJobPatch({
          jobId,
          properties,
          notionPatch: async () => false,
        });
      }
      if (!secret) return false;
      const response = await fetchImpl(`https://api.notion.com/v1/pages/${jobId}`, {
        method: "PATCH",
        headers,
        body: JSON.stringify({ properties }),
        cache: "no-store",
        signal: AbortSignal.timeout(20_000),
      });
      return response.ok;
    },
  };
}

function letter(input: { business: Business; jobId: string; address: string; pmAgency: string; desc: string; subject: string; body: string; name: string; stamp: string; toAddress?: string; testMode?: boolean }): Pick<IntroRecord, "subject" | "body" | "html" | "payload" | "toAddress"> {
  const toAddress = input.toAddress || introTestInbox;
  return {
    subject: input.subject,
    body: input.body,
    html: introHtml(input.body, input.business),
    payload: introNotionPayload({ ...input, toAddress, testMode: input.testMode }),
    toAddress,
  };
}

export async function sendNativeIntro(
  input: {
    phones: readonly string[];
    action: "send" | "skip";
    business: Business;
    jobId: string;
    address: string;
    pmAgency: string;
    desc: string;
    subject: string;
    body: string;
    tenants: { name: string; email: string }[];
    resend?: boolean;
  },
  deps: IntroDeps = {},
): Promise<JobsResult<IntroEmailOutcome>> {
  if (!nativeIntroAllowed(input.phones, deps.env ?? process.env)) {
    return fail(403, "Native intro email is only for a TEST job, and only when it is switched on.");
  }
  const jobId = notionId(input.jobId);
  if (!jobId) return fail(400, "That job was not found.");
  const opened = await (deps.open ?? openBillingQuery)();
  const realIntro = realSwitchOn(deps.env ?? process.env, "intro");
  if (!opened || opened.branch === productionBranchId || opened.branch.includes(productionBranchId) || (!realIntro && opened.branch !== testBranchId)) {
    return fail(503, "Refusing to write this database. Nothing was sent.");
  }
  const authorityGuard=await openN2AutomationGuard(opened.query,deps.env);
  if(await authorityGuard?.(jobId))return fail(409,"This historical job requires review before any introduction email action.");
  if (!deps.store) await ensureIntroSchema(opened.query);
  const store = deps.store ?? sqlIntroStore(opened.query);
  const notion = deps.notion ?? notionIntro(deps.fetchImpl);
  const now = deps.now ?? new Date();
  const stamp = melbourneIntroStamp(now);
  const page = await notion.read(jobId);
  if (!page) return fail(404, "That job was not found.");
  const bounced = input.resend === true;
  if (!bounced && (page.status === "sent" || page.threadId?.trim() || page.messageId?.trim())) return done("alreadySent");
  if (!bounced && page.status === "queued" && payloadSender(page.payload) !== "platform") return done("queued");

  const { loadContactMutes } = await import("@/lib/platform/contacts/mute-store");
  const { skipMutedTenants } = await import("@/lib/platform/contacts/mute");
  const mutes = await loadContactMutes(jobId).catch(() => []);
  const tenants = skipMutedTenants(input.tenants, mutes);
  const name = tenants.find((tenant) => tenant.name.trim())?.name ?? "";
  const from = introFrom(input.business);
  const mail = introMail({ testJob: isTestJob(input.phones), real: realIntro, emails: chosenIntroEmails(tenants) });
  const body = mail.testMode || (bounced && input.body.trim())
    ? input.body
    : introBody({ business: input.business, brand: from.brand, address: input.address, pmAgency: input.pmAgency, desc: input.desc, tenants }, name);
  const subject = mail.testMode ? input.subject : introSubject(input.address, from.brand);
  const draft = letter({ ...input, subject, body, jobId, name, stamp, toAddress: mail.toAddress, testMode: mail.testMode });

  if (input.action === "skip") {
    const wrote = await notion.write(jobId, introNotionProperties({ status: "skipped", payload: draft.payload, stamp, clearFlag: true }));
    if (!wrote) return fail(502, "The intro was not skipped.");
    await store.insert({ jobId, business: input.business, status: "skipped", messageId: "", ...draft });
    return done("skipped", "", stamp);
  }

  if (chosenIntroEmails(tenants).length === 0) {
    const wrote = await notion.write(jobId, introNotionProperties({ status: "skipped", payload: draft.payload, stamp, emailFlag: introNoEmailFlag }));
    if (!wrote) return fail(502, "The intro was not skipped.");
    await store.insert({ jobId, business: input.business, status: "skipped", messageId: "", ...draft });
    return done("skipped", "", stamp);
  }
  if (!input.subject.trim() || !input.body.trim()) return fail(400, "Enter the email.");

  if (!introInWindow(now)) {
    const existing = await store.read(jobId);
    if (!bounced && existing?.status === "sent") return done("alreadySent");
    if (existing?.status === "sending") return done("queued", draft.toAddress, stamp);
    if (!existing) await store.insert({ jobId, business: input.business, status: "queued", messageId: "", ...draft });
    else await store.update(jobId, { status: "queued", subject: draft.subject, body: draft.body, html: draft.html, payload: draft.payload });
    const wrote = await notion.write(jobId, introNotionProperties({ status: "queued", payload: introHoldForMake(draft.payload), stamp }));
    if (!wrote) return fail(502, "The intro was not queued.");
    return done("queued", draft.toAddress, stamp);
  }

  if (bounced) {
    const existing = await store.read(jobId);
    if (existing) await store.update(jobId, { status: "queued", subject: draft.subject, body: draft.body, html: draft.html, payload: draft.payload });
  }
  const delivered = await deliverClaimed({ jobId, business: input.business, draft, stamp, store, notion, mail: deps.mail ?? sendIntroFromCompany, resend: bounced,authorityGuard });
  if (bounced && delivered.body.ok && delivered.body.status === "sent") {
    const { clearIntroBounce } = await import("@/lib/platform/intro/bounce-store");
    await clearIntroBounce(jobId).catch(() => undefined);
  }
  return delivered;
}

export async function deliverClaimed(input: {
  jobId: string;
  business: Business;
  draft: Pick<IntroRecord, "subject" | "body" | "html" | "payload" | "toAddress">;
  stamp: string;
  store: IntroStore;
  notion: IntroNotion;
  mail: (message: IntroMail) => Promise<{ sent: boolean; messageId: string }>;
  resend?: boolean;
  authorityGuard?: N2AutomationGuard|null;
}): Promise<JobsResult<IntroEmailOutcome>> {
  if(await input.authorityGuard?.(input.jobId))return fail(409,"This historical job requires review before email delivery.");
  const existing = await input.store.read(input.jobId);
  if (!input.resend && existing?.status === "sent") return done("alreadySent");
  if (existing?.status === "sending") return done("queued");
  if (!existing) {
    const inserted = await input.store.insert({ jobId: input.jobId, business: input.business, status: "queued", messageId: "", ...input.draft });
    if (!inserted) {
      const again = await input.store.read(input.jobId);
      if (!input.resend && again?.status === "sent") return done("alreadySent");
      if (again?.status === "sending") return done("queued");
    }
  } else if (existing.status !== "queued") {
    await input.store.update(input.jobId, { status: "queued", subject: input.draft.subject, body: input.draft.body, html: input.draft.html, payload: input.draft.payload });
  }
  const claimed = await input.store.claim(input.jobId);
  if (!claimed) return done("queued");
  const from = introFrom(input.business);
  const mailed = await input.mail({
    to: input.draft.toAddress || introTestInbox,
    subject: input.draft.subject,
    text: input.draft.body,
    html: input.draft.html,
    fromName: from.fromName,
    alias: from.alias,
  });
  if (!mailed.sent) {
    await input.store.update(input.jobId, { status: "failed" });
    await input.notion.write(input.jobId, introNotionProperties({ status: "failed", payload: input.draft.payload, stamp: input.stamp }));
    return fail(502, "The intro email was not sent.");
  }
  await input.store.update(input.jobId, { status: "sent", messageId: mailed.messageId });
  const wrote = await input.notion.write(input.jobId, introNotionProperties({
    status: "sent",
    payload: input.draft.payload,
    stamp: input.stamp,
    clearFlag: true,
    messageId: mailed.messageId,
  }));
  if (!wrote) return fail(502, "The intro was sent, but the job was not marked sent.");
  return done("sent", input.draft.toAddress || introTestInbox, input.stamp);
}
