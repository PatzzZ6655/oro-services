export type ContactState = "has_contact" | "contact_pending" | "vacant_key_pickup";

export type NotionPage = {
  id?: unknown;
  created_time?: unknown;
  archived?: unknown;
  in_trash?: unknown;
  properties?: Record<string, unknown>;
};

const placeholderEmail = "unknown@gmail.com";

export function notionId(value: unknown): string {
  if (typeof value !== "string") return "";
  return value.replace(/-/g, "").toLowerCase().slice(0, 32);
}

export function isLivePage(page: NotionPage): boolean {
  return page.archived !== true && page.in_trash !== true && Boolean(notionId(page.id));
}

/** Drop the Make trigger suffix. "Approved (Webook)" is the same status with a typo. */
export function dataStatus(value: string): string {
  return value.replace(/_Webhook$/i, "").replace(/\s*\(Webook\)$/i, "").replace(/\s*\(Webhook\)$/i, "").trim();
}

export function placeholderKind(name: string, email: string): "vacant" | "unknown" | null {
  const person = name.trim().toLowerCase();
  const address = email.trim().toLowerCase();
  if (person.startsWith("vacant")) return "vacant";
  if (person.startsWith("unknown") || address === placeholderEmail) return "unknown";
  return null;
}

export function jobContactState(vacant: boolean, people: readonly { name: string; email: string }[]): ContactState {
  const kinds = people.map((person) => placeholderKind(person.name, person.email));
  if (vacant || kinds.includes("vacant")) return "vacant_key_pickup";
  const real = people.filter((_, index) => kinds[index] === null);
  if (real.length === 0) return "contact_pending";
  return "has_contact";
}

function pad(value: number): string {
  return String(value).padStart(2, "0");
}

function shiftDate(year: number, month: number, day: number, years: number, days: number): string {
  const date = new Date(Date.UTC(year + years, month - 1, day));
  date.setUTCDate(date.getUTCDate() + days);
  return `${date.getUTCFullYear()}-${pad(date.getUTCMonth() + 1)}-${pad(date.getUTCDate())}`;
}

/** Reminder, next visit, and end. These are not stored. */
export function aftercareDates(start: string): { reminder: string; due: string; end: string } | null {
  const day = start.trim().slice(0, 10);
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(day);
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const date = Number(match[3]);
  if (month < 1 || month > 12 || date < 1 || date > 31) return null;
  return {
    reminder: shiftDate(year, month, date, 2, -14),
    due: shiftDate(year, month, date, 2, 0),
    end: shiftDate(year, month, date, 6, 0),
  };
}

function parts(value: unknown, key: "title" | "rich_text"): string {
  if (!value || typeof value !== "object") return "";
  const list = (value as Record<string, unknown>)[key];
  if (!Array.isArray(list)) return "";
  return list
    .map((part) => (part && typeof part === "object" && typeof (part as { plain_text?: unknown }).plain_text === "string" ? (part as { plain_text: string }).plain_text : ""))
    .join("")
    .replace(/\s+/g, " ")
    .trim();
}

export function plain(value: unknown): string {
  return parts(value, "title") || parts(value, "rich_text");
}

export function selectName(value: unknown): string {
  if (!value || typeof value !== "object") return "";
  const select = (value as { select?: unknown }).select;
  if (!select || typeof select !== "object") return "";
  const name = (select as { name?: unknown }).name;
  return typeof name === "string" ? name.trim() : "";
}

export function checked(value: unknown): boolean {
  return Boolean(value && typeof value === "object" && (value as { checkbox?: unknown }).checkbox === true);
}

export function dateStart(value: unknown): string {
  if (!value || typeof value !== "object") return "";
  const date = (value as { date?: unknown }).date;
  if (!date || typeof date !== "object") return "";
  const start = (date as { start?: unknown }).start;
  return typeof start === "string" ? start.trim() : "";
}

export function dateEnd(value: unknown): string {
  if (!value || typeof value !== "object") return "";
  const date = (value as { date?: unknown }).date;
  if (!date || typeof date !== "object") return "";
  const end = (date as { end?: unknown }).end;
  return typeof end === "string" ? end.trim() : "";
}

/** A formula property comes back already computed. Date formulas use formula.date.start. */
export function formulaDate(value: unknown): string {
  if (!value || typeof value !== "object") return "";
  const formula = (value as { formula?: unknown }).formula;
  if (formula && typeof formula === "object") {
    const fromDate = dateStart(formula);
    if (fromDate) return fromDate;
    const text = (formula as { string?: unknown }).string;
    if (typeof text === "string" && text.trim()) return text.trim();
  }
  return dateStart(value);
}

export function numberText(value: unknown): string {
  if (!value || typeof value !== "object") return "";
  const number = (value as { number?: unknown }).number;
  if (typeof number !== "number" || !Number.isFinite(number)) return "";
  return String(number);
}

export function phoneText(value: unknown): string {
  if (!value || typeof value !== "object") return "";
  const phone = (value as { phone_number?: unknown }).phone_number;
  return typeof phone === "string" ? phone.trim() : "";
}

export function emailText(value: unknown): string {
  if (!value || typeof value !== "object") return "";
  const email = (value as { email?: unknown }).email;
  return typeof email === "string" ? email.trim() : "";
}

function rollupArray(value: unknown): unknown[] {
  if (!value || typeof value !== "object") return [];
  const rollup = (value as { rollup?: unknown }).rollup;
  const array = rollup && typeof rollup === "object" ? (rollup as { array?: unknown }).array : undefined;
  return Array.isArray(array) ? array : [];
}

/** First email on a Notion email property or a rollup of emails. */
export function rollupEmail(value: unknown): string {
  const direct = emailText(value);
  if (direct.includes("@")) return direct;
  if (!value || typeof value !== "object") return "";
  const array = rollupArray(value);
  for (const item of array) {
    const email = emailText(item);
    if (email.includes("@")) return email;
  }
  return "";
}

/** First title, text, phone, or email on a property or its rollup. */
export function rollupText(value: unknown): string {
  const direct = plain(value) || phoneText(value) || emailText(value);
  if (direct) return direct;
  for (const item of rollupArray(value)) {
    const text = plain(item) || phoneText(item) || emailText(item);
    if (text) return text;
  }
  return "";
}

export function urlText(value: unknown): string {
  if (!value || typeof value !== "object") return "";
  const url = (value as { url?: unknown }).url;
  return typeof url === "string" ? url.trim() : "";
}

export function relationIds(value: unknown): string[] {
  if (!value || typeof value !== "object") return [];
  const relation = (value as { relation?: unknown }).relation;
  if (!Array.isArray(relation)) return [];
  const ids: string[] = [];
  for (const item of relation) {
    const id = notionId(item && typeof item === "object" ? (item as { id?: unknown }).id : "");
    if (id && !ids.includes(id)) ids.push(id);
  }
  return ids;
}

export function firstValue(properties: Record<string, unknown>, names: readonly string[]): unknown {
  for (const name of names) {
    if (name in properties) return properties[name];
  }
  return undefined;
}

export function createdAt(page: NotionPage): string {
  return typeof page.created_time === "string" ? page.created_time : "";
}

export function sameText(left: string, right: string): boolean {
  return left.trim() === right.trim();
}

export function sameMoney(left: string, right: string): boolean {
  if (!left.trim() && !right.trim()) return true;
  const a = Number(left);
  const b = Number(right);
  if (Number.isFinite(a) && Number.isFinite(b)) return Math.abs(a - b) < 0.001;
  return left.trim() === right.trim();
}

export function sameDay(left: string, right: string): boolean {
  return left.trim().slice(0, 10) === right.trim().slice(0, 10);
}
