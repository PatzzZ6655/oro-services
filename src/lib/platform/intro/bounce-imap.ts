import tls from "node:tls";

import { gmailCredentials } from "@/lib/gmail";

function imapDate(daysAgo: number, now = new Date()): string {
  const date = new Date(now.getTime() - daysAgo * 24 * 60 * 60 * 1000);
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

/** Recent Gmail bounce messages. Missing credentials return an empty list. */
export async function fetchRecentBounceMail(days = 7): Promise<string[]> {
  const auth = gmailCredentials();
  if (!auth) return [];
  const socket = tls.connect({ host: "imap.gmail.com", port: 993, servername: "imap.gmail.com" });
  try {
    await new Promise<void>((resolve, reject) => {
      socket.once("secureConnect", () => resolve());
      socket.once("error", reject);
    });
    await readUntil(socket, (chunk) => chunk.includes("* OK"));
    const login = await command(socket, "A1", `LOGIN ${JSON.stringify(auth.user)} ${JSON.stringify(auth.pass)}`);
    if (!/\bA1 OK\b/.test(login)) return [];
    const selected = await command(socket, "A2", "SELECT INBOX");
    if (!/\bA2 OK\b/.test(selected)) return [];
    const searched = await command(socket, "A3", `SEARCH FROM "mailer-daemon" SINCE ${imapDate(days)}`);
    const ids = searchIds(searched).slice(-40);
    if (ids.length === 0) {
      await command(socket, "A5", "LOGOUT").catch(() => "");
      return [];
    }
    const fetched = await command(socket, "A4", `FETCH ${ids.join(",")} (BODY.PEEK[])`);
    await command(socket, "A5", "LOGOUT").catch(() => "");
    return bodiesFromFetch(fetched);
  } catch {
    return [];
  } finally {
    socket.destroy();
  }
}
