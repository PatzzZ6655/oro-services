import tls from "node:tls";
import type { Business } from "@/lib/jobs-app/types";
import { gmailCredentials } from "@/lib/gmail";
import { sha256Hex } from "@/lib/platform/quotes/online/hash";
import {
  emptyConnectorResult,
  type ConnectorFetchResult,
  type ConnectorWindow,
  type EvidenceConnectorAdapter,
  type WorkbenchEvidenceInput,
} from "@/lib/platform/workbench/connectors/types";

export type GmailRawMessage = {
  id: string;
  threadId: string;
  from: string;
  to: string;
  subject: string;
  snippet: string;
  body: string;
  occurredAt: string;
};

export type GmailHistoryResult =
  | { ok: true; historyId: string; messages: GmailRawMessage[] }
  | { ok: false; status: number; error: string };

export type GmailReadClient = {
  configured: boolean;
  listWindow(input: { windowStart: string; windowEnd: string }): Promise<GmailRawMessage[]>;
  /** Optional historyId upgrade. A 404 means the history token expired. */
  listHistory?(historyId: string): Promise<GmailHistoryResult>;
};

const workOrderPattern = /\b((?:EMB|EMP)[-_ ]?[A-Z]?[-_ ]?\d{3,}[A-Z0-9-]*)\b/i;
const namedWorkOrderPattern = /\b(?:work\s*order|w\/o|wo)[:\s#-]*([A-Z0-9][A-Z0-9-]{3,})\b/i;
const bookedPattern = /\b(booked|booking confirmed|visit (?:is )?confirmed|scheduled for)\b/i;
const addressPattern = /\b(\d+[A-Za-z]?\s+[A-Za-z0-9.'-]+(?:\s+[A-Za-z0-9.'-]+){0,4}\s+(?:St|Street|Rd|Road|Ave|Avenue|Cres|Crescent|Ct|Court|Dr|Drive|Pde|Parade|Hwy|Highway|Blvd|Boulevard|Tce|Terrace|Pl|Place|Cl|Close|Sq|Square|Ln|Lane)\b(?:,?\s+[A-Za-z][A-Za-z\s]+)?(?:,?\s+VIC)?(?:\s+\d{4})?)/i;

export function extractWorkOrderNumber(text: string): string {
  const named = namedWorkOrderPattern.exec(text);
  if (named?.[1]) return named[1].toUpperCase();
  const coded = workOrderPattern.exec(text);
  return coded?.[1] ? coded[1].replace(/\s+/g, "").toUpperCase() : "";
}

export function extractAddressHint(text: string): string {
  const match = addressPattern.exec(text);
  return match?.[1]?.replace(/\s+/g, " ").trim() ?? "";
}

export function classifyGmailBusiness(message: Pick<GmailRawMessage, "from" | "to" | "subject" | "snippet" | "body">, fallback: Business): Business | null {
  const haystack = `${message.from} ${message.to} ${message.subject} ${message.snippet} ${message.body}`.toLowerCase();
  const emporo = /\bemporo\b|info\.emporo@|\bemp[-_ ]?\d/.test(haystack);
  const emoro = /\bemoro\b|info\.emoro@|\bemb[-_ ]?\d/.test(haystack);
  if (emporo && !emoro) return "emporo";
  if (emoro && !emporo) return "emoro";
  return null;
}

export function gmailPayloadHash(message: GmailRawMessage): string {
  return sha256Hex(JSON.stringify({
    id: message.id,
    threadId: message.threadId,
    from: message.from,
    to: message.to,
    subject: message.subject,
    snippet: message.snippet,
    body: message.body,
    occurredAt: message.occurredAt,
  }));
}

export function normalizeGmailMessage(
  message: GmailRawMessage,
  business: Business,
): WorkbenchEvidenceInput & { payloadHash: string; direction: "inbound" | "outbound" } {
  const mailbox = (process.env.GMAIL_USER ?? "").trim().toLowerCase();
  const from = message.from.toLowerCase();
  const direction: "inbound" | "outbound" = [mailbox,"pat.z@orosvc.com","info.emoro@orosvc.com","info.emporo@orosvc.com","info@orosvc.com"].filter(Boolean).some(v=>from.includes(v)) ? "outbound" : "inbound";
  const text = `${message.subject}\n${message.snippet}\n${message.body}`;
  const workOrderNumber = extractWorkOrderNumber(text);
  const address = extractAddressHint(text);
  const summary = [direction === "outbound" ? "Outbound" : "Inbound", message.subject || message.snippet || "Gmail message"]
    .filter(Boolean)
    .join(": ");
  return {
    source: "gmail",
    externalId: message.id,
    threadId: message.threadId,
    business,
    workOrderNumber: workOrderNumber || undefined,
    address: address || undefined,
    summary,
    body: message.body || message.snippet,
    occurredAt: message.occurredAt,
    claimsBooked: bookedPattern.test(text),
    payloadHash: gmailPayloadHash(message),
    direction,
  };
}

export function dedupeGmailMessages(
  messages: readonly GmailRawMessage[],
  seenIds: readonly string[] = [],
): GmailRawMessage[] {
  const seen = new Set(seenIds.map((id) => id.trim()).filter(Boolean));
  const out: GmailRawMessage[] = [];
  for (const message of messages) {
    const id = message.id.trim();
    if (!id || seen.has(id)) continue;
    seen.add(id);
    out.push(message);
  }
  return out;
}

function imapDate(iso: string): string {
  const ms = Date.parse(iso);
  const date = Number.isFinite(ms) ? new Date(ms) : new Date();
  const months = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  return `${String(date.getUTCDate()).padStart(2, "0")}-${months[date.getUTCMonth()]}-${date.getUTCFullYear()}`;
}

function readUntil(socket: tls.TLSSocket, done: (chunk: string) => boolean, timeoutMs = 20_000): Promise<string> {
  return new Promise((resolve, reject) => {
    let buffer = "";
    const timer = setTimeout(() => {
      cleanup();
      reject(new Error("imap timeout"));
    }, timeoutMs);
    const onData = (chunk: Buffer) => {
      buffer += chunk.toString("utf8");
      if (done(buffer)) {
        cleanup();
        resolve(buffer);
      }
    };
    const onError = (error: Error) => {
      cleanup();
      reject(error);
    };
    const cleanup = () => {
      clearTimeout(timer);
      socket.off("data", onData);
      socket.off("error", onError);
    };
    socket.on("data", onData);
    socket.on("error", onError);
  });
}

async function command(socket: tls.TLSSocket, tag: string, line: string): Promise<string> {
  socket.write(`${tag} ${line}\r\n`);
  return readUntil(socket, (chunk) => chunk.includes(`\r\n${tag} `) || chunk.startsWith(`${tag} `));
}

function searchIds(reply: string): string[] {
  const line = reply.split(/\r?\n/).find((item) => item.startsWith("* SEARCH")) ?? "";
  return line.replace("* SEARCH", "").trim().split(/\s+/).filter((id) => /^\d+$/.test(id));
}

function headerValue(raw: string, name: string): string {
  const match = new RegExp(`^${name}:\\s*(.+)$`, "im").exec(raw);
  return match?.[1]?.replace(/\s+/g, " ").trim() ?? "";
}

function bodiesFromFetch(reply: string): string[] {
  const bodies: string[] = [];
  const pattern = /BODY\[\] \{(\d+)\}\r\n/g;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(reply))) {
    const size = Number(match[1]);
    const start = match.index + match[0].length;
    bodies.push(reply.slice(start, start + size));
  }
  return bodies;
}

function parseRawMessage(raw: string, fallbackId: string): GmailRawMessage {
  const split = raw.split(/\r?\n\r?\n/);
  const headers = split[0] ?? "";
  const body = split.slice(1).join("\n\n").slice(0, 4000);
  const messageId = headerValue(headers, "Message-ID") || headerValue(headers, "Message-Id") || fallbackId;
  const date = headerValue(headers, "Date");
  const occurred = Date.parse(date);
  return {
    id: messageId.replace(/[<>]/g, "").trim() || fallbackId,
    threadId: headerValue(headers, "X-GM-THRID") || headerValue(headers, "In-Reply-To").replace(/[<>]/g, "") || messageId,
    from: headerValue(headers, "From"),
    to: headerValue(headers, "To"),
    subject: headerValue(headers, "Subject"),
    snippet: body.replace(/\s+/g, " ").trim().slice(0, 240),
    body,
    occurredAt: Number.isFinite(occurred) ? new Date(occurred).toISOString() : new Date().toISOString(),
  };
}

function gmailAuthFromEnv(env: NodeJS.ProcessEnv): { user: string; pass: string } | undefined {
  if (env === process.env) return gmailCredentials();
  const user = env.GMAIL_USER?.trim() ?? "";
  const pass = env.GMAIL_APP_PASSWORD?.replace(/\s+/g, "") ?? "";
  if (!user.includes("@") || pass.length < 16) return undefined;
  return { user, pass };
}

/** Read-only IMAP window. Uses EXAMINE and BODY.PEEK so flags and mail stay unchanged. */
export function createImapGmailClient(env: NodeJS.ProcessEnv = process.env): GmailReadClient {
  const auth = gmailAuthFromEnv(env);
  return {
    configured: Boolean(auth),
    async listWindow(input) {
      if (!auth) return [];
      const socket = tls.connect({ host: "imap.gmail.com", port: 993, servername: "imap.gmail.com" });
      try {
        await new Promise<void>((resolve, reject) => {
          socket.once("secureConnect", () => resolve());
          socket.once("error", reject);
        });
        await readUntil(socket, (chunk) => chunk.includes("* OK"));
        const login = await command(socket, "A1", `LOGIN ${JSON.stringify(auth.user)} ${JSON.stringify(auth.pass)}`);
        if (!/\bA1 OK\b/.test(login)) throw new Error("Gmail login failed.");
        const examined = await command(socket, "A2", "EXAMINE INBOX");
        if (!/\bA2 OK\b/.test(examined)) throw new Error("Gmail inbox could not be opened read-only.");
        const searched = await command(socket, "A3", `SEARCH SINCE ${imapDate(input.windowStart)}`);
        const ids = searchIds(searched).slice(-80);
        if (ids.length === 0) {
          await command(socket, "A5", "LOGOUT").catch(() => "");
          return [];
        }
        const fetched = await command(socket, "A4", `FETCH ${ids.join(",")} (BODY.PEEK[])`);
        await command(socket, "A5", "LOGOUT").catch(() => "");
        return bodiesFromFetch(fetched).map((raw, index) => parseRawMessage(raw, ids[index] ?? `imap-${index}`));
      } finally {
        socket.destroy();
      }
    },
  };
}

export function createGmailAdapter(input: {
  business: Business | "all";
  client?: GmailReadClient;
  env?: NodeJS.ProcessEnv;
}): EvidenceConnectorAdapter {
  const fallback: Business = input.business === "emporo" ? "emporo" : "emoro";
  return {
    source: "gmail",
    business: input.business,
    async fetchWindow(window: ConnectorWindow): Promise<ConnectorFetchResult> {
      const client = input.client ?? createImapGmailClient(input.env ?? process.env);
      if (!client.configured) {
        return emptyConnectorResult("gmail", input.business, window, {
          status: "unconfigured",
          error: "Gmail read credentials are not configured.",
          dataStale: true,
        });
      }
      try {
        let messages: GmailRawMessage[] = [];
        let nextCursorToken = window.cursorToken;
        let usedHistory = false;
        let historyExpired = false;
        const historyId = window.cursorToken.trim();
        if (historyId && client.listHistory) {
          const history = await client.listHistory(historyId);
          if (history.ok) {
            usedHistory = true;
            messages = history.messages;
            nextCursorToken = history.historyId || historyId;
          } else if (history.status === 404) {
            historyExpired = true;
            messages = await client.listWindow({ windowStart: window.windowStart, windowEnd: window.windowEnd });
            nextCursorToken = "";
          } else {
            return emptyConnectorResult("gmail", input.business, window, {
              status: "error",
              error: history.error || "Gmail history read failed.",
              dataStale: true,
            });
          }
        } else {
          messages = await client.listWindow({ windowStart: window.windowStart, windowEnd: window.windowEnd });
        }
        const fresh = dedupeGmailMessages(messages, window.seenIds ?? []);
        const evidence = fresh.flatMap((message) => {
          const business = classifyGmailBusiness(message, fallback);
          if (!business||input.business !== "all" && business !== input.business) return [];
          return [normalizeGmailMessage(message, business)];
        });
        return {
          ok: true,
          source: "gmail",
          business: input.business,
          status: "live",
          evidence,
          calendarEvents: [],
          seenIds: [...new Set([...(window.seenIds ?? []), ...fresh.map((message) => message.id)])],
          nextCursorToken,
          windowStart: window.windowStart,
          windowEnd: window.windowEnd,
          error: historyExpired ? "Gmail history expired; windowed resync completed." : "",
          dataStale: false,
          historyExpired,
          usedHistory,
          writesExternal: false,
        };
      } catch (caught) {
        const error = caught instanceof Error ? caught.message : "Gmail read failed.";
        return emptyConnectorResult("gmail", input.business, window, {
          status: "error",
          error,
          dataStale: true,
        });
      }
    },
  };
}
