import { connection } from "next/server";
import { clientAddress } from "@/lib/rate-limit";
import { allowScheduleHook, scheduleSecretOk } from "@/lib/platform/automations/schedule-hook";
import { dataStatus } from "@/lib/platform/fields";
import type { ContactJobInput, TenantInput } from "@/lib/platform/contacts/plan";
import { saveHttpResult } from "@/lib/platform/contacts/upsert";
import { runTenantUpsert } from "@/lib/platform/contacts/upsert-live";

export const maxDuration = 30;

function text(value: unknown, max: number): string {
  return typeof value === "string" ? value.replace(/[\u0000-\u001F]+/g, " ").trim().slice(0, max) : "";
}

function jobFromHook(body: unknown): ContactJobInput | null {
  if (!body || typeof body !== "object") return null;
  const record = body as Record<string, unknown>;
  const status = dataStatus(text(record.status, 80));
  if (status !== "New Work Order") return null;
  const business = record.business === "emporo" ? "emporo" : record.business === "emoro" ? "emoro" : null;
  if (!business) return null;
  const tenants: TenantInput[] = [];
  if (Array.isArray(record.tenants)) {
    for (const item of record.tenants) {
      if (!item || typeof item !== "object") continue;
      const row = item as Record<string, unknown>;
      tenants.push({
        notionId: text(row.id, 80),
        name: text(row.name, 80),
        phone: text(row.phone, 40),
        email: text(row.email, 120),
        role: "tenant",
        googleContactId: "",
      });
    }
  }
  return {
    id: text(record.jobId, 80),
    business,
    title: text(record.title, 200),
    address: text(record.address, 300),
    description: text(record.description, 200),
    status,
    tenants,
  };
}

export async function POST(request: Request): Promise<Response> {
  await connection();
  const key = clientAddress(request.headers) || "anonymous";
  if (!allowScheduleHook(`contacts:${key}`)) return Response.json({ ok: false, message: "Too many contact hooks." }, { status: 429, headers: { "cache-control": "no-store" } });
  const expected = process.env.CONTACTS_STATUS_HOOK_SECRET?.trim() ?? "";
  if (!scheduleSecretOk(request.headers.get("x-oro-contacts-secret") ?? "", expected)) {
    return Response.json({ ok: false, message: "That secret was not accepted." }, { status: 401, headers: { "cache-control": "no-store" } });
  }
  const body = await request.json().catch(() => null);
  const job = jobFromHook(body);
  if (!job?.id) return Response.json({ ok: true, skipped: true }, { status: 200, headers: { "cache-control": "no-store" } });
  try {
    const result = await runTenantUpsert(job, "status-hook");
    const http = saveHttpResult(result);
    return Response.json(http.body, { status: http.status, headers: { "cache-control": "no-store" } });
  } catch {
    return Response.json({ ok: false, message: "Google Contacts could not be updated." }, { status: 502, headers: { "cache-control": "no-store" } });
  }
}
