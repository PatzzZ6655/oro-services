import {runtimeSchemaVerified} from "@/lib/platform/parallel/schema-ready";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { sqlStatements, type Query } from "@/lib/jobs/queries";
import { openBillingQuery } from "@/lib/platform/billing/quote-store";
import { productionBranchId, testBranchId } from "@/lib/platform/automations/types";
import {
  applyMutes,
  muteJobKey,
  muteValue,
  type ContactMute,
  type MuteKind,
  type MuteableContact,
} from "@/lib/platform/contacts/mute";

export async function ensureMuteSchema(query: Query): Promise<void> {
  if(await runtimeSchemaVerified(query,"mute"))return;
  const source = readFileSync(join(process.cwd(), "db/migrations/043_tenant_mute_and_bounce.sql"), "utf8");
  for (const statement of sqlStatements(source)) {
    if (statement.trim()) await query(statement);
  }
}

async function openMuteQuery(): Promise<Query | null> {
  const opened = await openBillingQuery().catch(() => null);
  if (!opened) return null;
  if (opened.branch === productionBranchId || opened.branch.includes(productionBranchId)) return null;
  if (opened.branch && opened.branch !== testBranchId && !opened.branch.includes(testBranchId)) return null;
  await ensureMuteSchema(opened.query);
  return opened.query;
}

export async function loadContactMutes(jobId: string, query?: Query): Promise<ContactMute[]> {
  const key = muteJobKey(jobId);
  if (!key) return [];
  const db = query ?? await openMuteQuery();
  if (!db) return [];
  const rows = await db<{ kind: string; value: string }>(
    `SELECT kind, value FROM platform.contact_mutes WHERE job_id = $1`,
    [key],
  ).catch(() => []);
  return rows.flatMap((row) => {
    if (row.kind !== "phone" && row.kind !== "email") return [];
    const value = muteValue(row.kind, row.value);
    return value ? [{ kind: row.kind, value }] : [];
  });
}

export async function loadContactMutesForJobs(jobIds: readonly string[], query?: Query): Promise<Map<string, ContactMute[]>> {
  const keys = [...new Set(jobIds.map(muteJobKey).filter(Boolean))];
  const found = new Map<string, ContactMute[]>();
  if (keys.length === 0) return found;
  const db = query ?? await openMuteQuery();
  if (!db) return found;
  const rows = await db<{ job_id: string; kind: string; value: string }>(
    `SELECT job_id, kind, value FROM platform.contact_mutes WHERE job_id = ANY($1::text[])`,
    [keys],
  ).catch(() => []);
  for (const row of rows) {
    if (row.kind !== "phone" && row.kind !== "email") continue;
    const value = muteValue(row.kind, row.value);
    if (!value) continue;
    const list = found.get(row.job_id) ?? [];
    list.push({ kind: row.kind, value });
    found.set(row.job_id, list);
  }
  return found;
}

export async function setContactMute(input: {
  jobId: string;
  kind: MuteKind;
  value: string;
  muted: boolean;
  query?: Query;
}): Promise<{ ok: true } | { ok: false; message: string }> {
  const key = muteJobKey(input.jobId);
  const value = muteValue(input.kind, input.value);
  if (!key || !value) return { ok: false, message: input.kind === "phone" ? "That phone was not recognised." : "That email was not recognised." };
  const db = input.query ?? await openMuteQuery();
  if (!db) return { ok: false, message: "The mute could not be saved." };
  if (input.muted) {
    await db(
      `INSERT INTO platform.contact_mutes (job_id, kind, value, muted_at) VALUES ($1, $2, $3, now())
       ON CONFLICT (job_id, kind, value) DO UPDATE SET muted_at = now()`,
      [key, input.kind, value],
    );
  } else {
    await db(`DELETE FROM platform.contact_mutes WHERE job_id = $1 AND kind = $2 AND value = $3`, [key, input.kind, value]);
  }
  return { ok: true };
}

export async function withJobMutes<T extends MuteableContact>(jobId: string, contacts: readonly T[], query?: Query): Promise<Array<T & { phoneMuted: boolean; emailMuted: boolean }>> {
  const mutes = await loadContactMutes(jobId, query);
  return applyMutes(contacts, mutes);
}

/** SMS and Depart skip a muted phone. The original number stays on the job. */
export async function withoutMutedSmsContacts<T extends { phone: string }>(jobId: string, contacts: readonly T[], query?: Query): Promise<T[]> {
  const mutes = await loadContactMutes(jobId, query);
  const { skipMutedPhones } = await import("@/lib/platform/contacts/mute");
  return contacts.filter((contact) => skipMutedPhones([contact.phone], mutes).length > 0);
}
