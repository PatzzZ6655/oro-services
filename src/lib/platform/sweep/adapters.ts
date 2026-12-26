import { createHash } from "node:crypto";
import tls from "node:tls";
import { gmailCredentials } from "@/lib/gmail";
import { sha256Hex } from "@/lib/platform/quotes/online/hash";
import { sampleSweepItems } from "@/lib/platform/sweep/sample";
import {
  googlePhotosUnattendedCode,
  googlePhotosUnattendedMessage,
  type SweepAdapterStatus,
  type SweepSourceItem,
} from "@/lib/platform/sweep/types";

export type SweepReadAdapter = {
  source: "gmail_work" | "gmail_personal" | "google_drive";
  configured: boolean;
  listItems(): Promise<SweepSourceItem[]>;
};

export type SweepAdapterResult = {
  source: SweepReadAdapter["source"];
  status: SweepAdapterStatus;
  items: SweepSourceItem[];
  error: string;
  writesExternal: false;
};

const writeMethodNames = ["move", "upload", "delete", "overwrite", "copy", "trash", "insert", "update", "patch"] as const;

export class GooglePhotosUnattendedError extends Error {
  readonly code = googlePhotosUnattendedCode;

  constructor() {
    super(googlePhotosUnattendedMessage);
    this.name = "GooglePhotosUnattendedError";
  }
}

export function rejectUnattendedGooglePhotosSweep(source: string): void {
  const normalized = source.trim().toLowerCase().replace(/[\s-]+/g, "_");
  if (
    normalized === "google_photos"
    || normalized === "google_photos_unattended"
    || normalized === "photos"
    || normalized.includes("google_photos")
  ) {
    throw new GooglePhotosUnattendedError();
  }
}

export function assertReadOnlyAdapter(adapter: SweepReadAdapter): void {
  const record = adapter as unknown as Record<string, unknown>;
  for (const name of writeMethodNames) {
    if (typeof record[name] === "function") {
      throw new Error(`Sweep adapter ${adapter.source} must stay read-only and cannot expose ${name}().`);
    }
  }
}

function sha256Bytes(bytes: Buffer): string {
  return createHash("sha256").update(bytes).digest("hex");
}

function envValue(env: NodeJS.ProcessEnv, key: string): string {
  return env[key]?.trim() ?? "";
}

function gmailAuth(env: NodeJS.ProcessEnv, account: "work" | "personal"): { user: string; pass: string } | undefined {
  if (account === "work") {
    if (env === process.env) return gmailCredentials();
    const user = envValue(env, "GMAIL_USER");
    const pass = env.GMAIL_APP_PASSWORD?.replace(/\s+/g, "") ?? "";
    if (!user.includes("@") || pass.length < 16) return undefined;
    return { user, pass };
  }
  const user = envValue(env, "GMAIL_PERSONAL_USER");
  const pass = env.GMAIL_PERSONAL_APP_PASSWORD?.replace(/\s+/g, "") ?? "";
  if (!user.includes("@") || pass.length < 16) return undefined;
  return { user, pass };
}

function driveConfigured(env: NodeJS.ProcessEnv): boolean {
  const client = envValue(env, "GOOGLE_CLIENT_ID") || envValue(env, "DRIVE_FULL_CLIENT_ID");
  const secret = envValue(env, "GOOGLE_CLIENT_SECRET") || envValue(env, "DRIVE_FULL_CLIENT_SECRET");
  const refresh = envValue(env, "GOOGLE_DRIVE_FULL_REFRESH_TOKEN") || envValue(env, "GOOGLE_DRIVE_REFRESH_TOKEN");
  return client.length > 0 && secret.length > 0 && refresh.length > 20;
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

function attachmentsFromRaw(raw: string, account: string, fallbackId: string): SweepSourceItem[] {
  const split = raw.split(/\r?\n\r?\n/);
  const headers = split[0] ?? "";
  const messageId = (headerValue(headers, "Message-ID") || headerValue(headers, "Message-Id") || fallbackId).replace(/[<>]/g, "").trim();
  const subject = headerValue(headers, "Subject");
  const from = headerValue(headers, "From");
  const items: SweepSourceItem[] = [];
  const filenamePattern = /filename\*?=(?:UTF-8''|"?)([^";\r\n]+)"?/gi;
  let match: RegExpExecArray | null;
  let index = 0;
  while ((match = filenamePattern.exec(raw))) {
    const filename = decodeURIComponent(match[1] ?? "").replace(/["']/g, "").trim();
    if (!filename) continue;
    index += 1;
    const slice = raw.slice(Math.max(0, match.index - 80), match.index + 400);
    items.push({
      sourceType: "gmail_attachment",
      sourceAccount: account,
      externalId: `${messageId}/att-${index}`,
      filename,
      mimeType: /Content-Type:\s*([^;\r\n]+)/i.exec(slice)?.[1]?.trim() ?? "application/octet-stream",
      sizeBytes: Buffer.byteLength(slice),
      contentSha256: sha256Hex(`${messageId}:${filename}:${slice.length}`),
      subject,
      snippet: raw.slice(0, 240).replace(/\s+/g, " "),
      from,
    });
  }
  return items;
}

async function listGmailAttachments(auth: { user: string; pass: string }): Promise<SweepSourceItem[]> {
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
    const searched = await command(socket, "A3", "SEARCH ALL");
    const ids = searchIds(searched).slice(-40);
    if (ids.length === 0) {
      await command(socket, "A5", "LOGOUT").catch(() => "");
      return [];
    }
    const fetched = await command(socket, "A4", `FETCH ${ids.join(",")} (BODY.PEEK[])`);
    await command(socket, "A5", "LOGOUT").catch(() => "");
    return bodiesFromFetch(fetched).flatMap((raw, index) => attachmentsFromRaw(raw, auth.user, ids[index] ?? `imap-${index}`));
  } finally {
    socket.destroy();
  }
}

async function driveAccessToken(env: NodeJS.ProcessEnv): Promise<string> {
  const body = new URLSearchParams({
    client_id: envValue(env, "DRIVE_FULL_CLIENT_ID") || envValue(env, "GOOGLE_CLIENT_ID"),
    client_secret: envValue(env, "DRIVE_FULL_CLIENT_SECRET") || envValue(env, "GOOGLE_CLIENT_SECRET"),
    refresh_token: envValue(env, "GOOGLE_DRIVE_FULL_REFRESH_TOKEN") || envValue(env, "GOOGLE_DRIVE_REFRESH_TOKEN"),
    grant_type: "refresh_token",
  });
  const response = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded", Accept: "application/json" },
    body,
    cache: "no-store",
  });
  if (!response.ok) throw new Error("Google Drive isn't connected.");
  const json = (await response.json()) as { access_token?: unknown };
  if (typeof json.access_token !== "string") throw new Error("Google Drive isn't connected.");
  return json.access_token;
}

async function listDriveFiles(env: NodeJS.ProcessEnv): Promise<SweepSourceItem[]> {
  const token = await driveAccessToken(env);
  const url = new URL("https://www.googleapis.com/drive/v3/files");
  url.searchParams.set("pageSize", "40");
  url.searchParams.set("q", "trashed = false and mimeType != 'application/vnd.google-apps.folder'");
  url.searchParams.set("fields", "files(id,name,mimeType,size,md5Checksum,parents)");
  const response = await fetch(url, {
    method: "GET",
    headers: { Authorization: `Bearer ${token}`, Accept: "application/json" },
    cache: "no-store",
  });
  if (!response.ok) throw new Error("Google Drive files could not be listed read-only.");
  const json = (await response.json()) as {
    files?: Array<{ id?: string; name?: string; mimeType?: string; size?: string; md5Checksum?: string }>;
  };
  const account = envValue(env, "GMAIL_USER") || "google-drive";
  const items: SweepSourceItem[] = [];
  for (const file of json.files ?? []) {
    const id = file.id?.trim() ?? "";
    if (!id) continue;
    let contentSha256 = sha256Hex(`drive:${id}:${file.md5Checksum ?? ""}:${file.size ?? ""}`);
    const sizeBytes = Number(file.size ?? 0) || 0;
    if (sizeBytes > 0 && sizeBytes <= 1_000_000) {
      const media = await fetch(`https://www.googleapis.com/drive/v3/files/${encodeURIComponent(id)}?alt=media`, {
        method: "GET",
        headers: { Authorization: `Bearer ${token}` },
        cache: "no-store",
      });
      if (media.ok) {
        const bytes = Buffer.from(await media.arrayBuffer());
        contentSha256 = sha256Bytes(bytes);
      }
    }
    items.push({
      sourceType: "google_drive_file",
      sourceAccount: account,
      externalId: id,
      filename: file.name?.trim() || id,
      mimeType: file.mimeType?.trim() || "application/octet-stream",
      sizeBytes,
      contentSha256,
      folderPath: "",
      textHint: file.name ?? "",
    });
  }
  return items;
}

export function createGmailSweepAdapter(input: {
  account: "work" | "personal";
  env?: NodeJS.ProcessEnv;
  listItems?: () => Promise<SweepSourceItem[]>;
}): SweepReadAdapter {
  const env = input.env ?? process.env;
  const auth = gmailAuth(env, input.account);
  const adapter: SweepReadAdapter = {
    source: input.account === "personal" ? "gmail_personal" : "gmail_work",
    configured: Boolean(auth) || Boolean(input.listItems),
    async listItems() {
      if (input.listItems) return input.listItems();
      if (!auth) return [];
      return listGmailAttachments(auth);
    },
  };
  assertReadOnlyAdapter(adapter);
  return adapter;
}

export function createDriveSweepAdapter(input: {
  env?: NodeJS.ProcessEnv;
  listItems?: () => Promise<SweepSourceItem[]>;
} = {}): SweepReadAdapter {
  const env = input.env ?? process.env;
  const adapter: SweepReadAdapter = {
    source: "google_drive",
    configured: driveConfigured(env) || Boolean(input.listItems),
    async listItems() {
      if (input.listItems) return input.listItems();
      if (!driveConfigured(env)) return [];
      return listDriveFiles(env);
    },
  };
  assertReadOnlyAdapter(adapter);
  return adapter;
}

export function createSampleSweepAdapter(source: SweepReadAdapter["source"]): SweepReadAdapter {
  const adapter: SweepReadAdapter = {
    source,
    configured: false,
    async listItems() {
      const items = sampleSweepItems();
      if (source === "google_drive") return items.filter((item) => item.sourceType === "google_drive_file");
      if (source === "gmail_personal") {
        return items.filter((item) => item.sourceType === "gmail_attachment" && item.sourceAccount.includes("personal"));
      }
      return items.filter((item) => item.sourceType === "gmail_attachment" && !item.sourceAccount.includes("personal"));
    },
  };
  assertReadOnlyAdapter(adapter);
  return adapter;
}

export async function readSweepAdapter(adapter: SweepReadAdapter, fallback: SweepReadAdapter): Promise<SweepAdapterResult> {
  assertReadOnlyAdapter(adapter);
  if (!adapter.configured) {
    const items = await fallback.listItems();
    return { source: adapter.source, status: "sample", items, error: "", writesExternal: false };
  }
  try {
    const items = await adapter.listItems();
    return { source: adapter.source, status: "live", items, error: "", writesExternal: false };
  } catch (caught) {
    const items = await fallback.listItems();
    return {
      source: adapter.source,
      status: "error",
      items,
      error: caught instanceof Error ? caught.message : "Sweep source read failed.",
      writesExternal: false,
    };
  }
}
