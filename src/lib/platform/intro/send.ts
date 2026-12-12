import { introBody, introSubject } from "@/lib/jobs-app/intro-email";
import type { IntroEmailOutcome } from "@/lib/jobs-app/webhooks";
import type { Business, JobsResult } from "@/lib/jobs-app/types";
import { sendIntroFromCompany } from "@/lib/gmail";
import { ensureGmailIdColumns, gmailApiId, lookupGmailByRfc822, smtpReplyHeader, type GmailIds } from "@/lib/platform/gmail-ids";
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
  mail?: (message: IntroMail) => Promise<{ sent: boolean; messageId: string; gmailId?: string; gmailThreadId?: string }>;
  lookupGmail?: (rfc: string) => Promise<GmailIds | null>;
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

export function notionIntro(fetchImpl: FetchLike = fetch): IntroNotion {
  const secret = process.env.NOTION_TOKEN?.trim() ?? "";
  const headers = { authorization: `Bearer ${secret}`, "content-type": "application/json", "notion-version": notionVersion };
  return {
    async read(jobId) {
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
  if (!deps.store) await ensureIntroSchema(opened.query);
  const store = deps.store ?? sqlIntroStore(opened.query);
  const notion = deps.notion ?? notionIntro(deps.fetchImpl);
  const now = deps.now ?? new Date();
  const stamp = melbourneIntroStamp(now);
  const page = await notion.read(jobId);
  if (!page) return fail(404, "That job was not found.");
  if (page.status === "sent" || page.threadId?.trim() || page.messageId?.trim()) return done("alreadySent");
  if (page.status === "queued" && payloadSender(page.payload) !== "platform") return done("queued");

  const name = input.tenants.find((tenant) => tenant.name.trim())?.name ?? "";
  const from = introFrom(input.business);
  const mail = introMail({ testJob: isTestJob(input.phones), real: realIntro, emails: chosenIntroEmails(input.tenants) });
  const body = mail.testMode
    ? input.body
    : introBody({ business: input.business, brand: from.brand, address: input.address, pmAgency: input.pmAgency, desc: input.desc, tenants: input.tenants }, name);
  const subject = mail.testMode ? input.subject : introSubject(input.address, from.brand);
  const draft = letter({ ...input, subject, body, jobId, name, stamp, toAddress: mail.toAddress, testMode: mail.testMode });

  if (input.action === "skip") {
    const wrote = await notion.write(jobId, introNotionProperties({ status: "skipped", payload: draft.payload, stamp, clearFlag: true }));
    if (!wrote) return fail(502, "The intro was not skipped.");
    await store.insert({ jobId, business: input.business, status: "skipped", messageId: "", ...draft });
    return done("skipped", "", stamp);
  }

  if (chosenIntroEmails(input.tenants).length === 0) {
    const wrote = await notion.write(jobId, introNotionProperties({ status: "skipped", payload: draft.payload, stamp, emailFlag: introNoEmailFlag }));
    if (!wrote) return fail(502, "The intro was not skipped.");
    await store.insert({ jobId, business: input.business, status: "skipped", messageId: "", ...draft });
    return done("skipped", "", stamp);
  }
  if (!input.subject.trim() || !input.body.trim()) return fail(400, "Enter the email.");

  if (!introInWindow(now)) {
    const existing = await store.read(jobId);
    if (existing?.status === "sent") return done("alreadySent");
    if (existing?.status === "sending") return done("queued", draft.toAddress, stamp);
    if (!existing) await store.insert({ jobId, business: input.business, status: "queued", messageId: "", ...draft });
    else await store.update(jobId, { status: "queued", subject: draft.subject, body: draft.body, html: draft.html, payload: draft.payload });
    const wrote = await notion.write(jobId, introNotionProperties({ status: "queued", payload: introHoldForMake(draft.payload), stamp }));
    if (!wrote) return fail(502, "The intro was not queued.");
    return done("queued", draft.toAddress, stamp);
  }

  return deliverClaimed({
    jobId,
    business: input.business,
    draft,
    stamp,
    store,
    notion,
    query: opened.query,
    mail: deps.mail ?? sendIntroFromCompany,
    lookupGmail: deps.lookupGmail ?? ((rfc) => lookupGmailByRfc822(rfc, { env: deps.env ?? process.env, fetchImpl: deps.fetchImpl })),
  });
}

export async function deliverClaimed(input: {
  jobId: string;
  business: Business;
  draft: Pick<IntroRecord, "subject" | "body" | "html" | "payload" | "toAddress">;
  stamp: string;
  store: IntroStore;
  notion: IntroNotion;
  query?: Query;
  mail: (message: IntroMail) => Promise<{ sent: boolean; messageId: string; gmailId?: string; gmailThreadId?: string }>;
  lookupGmail?: (rfc: string) => Promise<GmailIds | null>;
}): Promise<JobsResult<IntroEmailOutcome>> {
  const existing = await input.store.read(input.jobId);
  if (existing?.status === "sent") return done("alreadySent");
  if (existing?.status === "sending") return done("queued");
  if (!existing) {
    const inserted = await input.store.insert({ jobId: input.jobId, business: input.business, status: "queued", messageId: "", ...input.draft });
    if (!inserted) {
      const again = await input.store.read(input.jobId);
      if (again?.status === "sent") return done("alreadySent");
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
  const rfc = smtpReplyHeader(mailed.messageId);
  let gmailMessageId = gmailApiId(mailed.gmailId ?? "");
  let gmailThreadId = gmailApiId(mailed.gmailThreadId ?? "");
  if ((!gmailMessageId || !gmailThreadId) && rfc) {
    const found = await (input.lookupGmail ?? lookupGmailByRfc822)(rfc).catch(() => null);
    if (found) {
      gmailMessageId = gmailMessageId || gmailApiId(found.id);
      gmailThreadId = gmailThreadId || gmailApiId(found.threadId);
    }
  }
  await input.store.update(input.jobId, { status: "sent", messageId: rfc || mailed.messageId, gmailMessageId, gmailThreadId });
  if (input.query) {
    await ensureGmailIdColumns(input.query).catch(() => undefined);
    await input.query(
      `UPDATE platform.jobs SET
         email_msg_id = CASE WHEN $2 <> '' THEN $2 ELSE email_msg_id END,
         email_thread_id = CASE WHEN $3 <> '' THEN $3 ELSE email_thread_id END,
         rfc_message_id = CASE WHEN $4 <> '' THEN $4 ELSE rfc_message_id END
       WHERE notion_id = $1`,
      [input.jobId, gmailMessageId, gmailThreadId, rfc],
    ).catch(() => undefined);
  }
  if (!gmailMessageId || !gmailThreadId) {
    console.info(`intro sent for ${input.jobId} without both Gmail ids`);
  }
  const wrote = await input.notion.write(input.jobId, introNotionProperties({
    status: "sent",
    payload: input.draft.payload,
    stamp: input.stamp,
    clearFlag: true,
    gmailMessageId,
    gmailThreadId,
  }));
  if (!wrote) return fail(502, "The intro was sent, but the job was not marked sent.");
  return done("sent", input.draft.toAddress || introTestInbox, input.stamp);
}
