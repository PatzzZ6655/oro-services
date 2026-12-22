import type { Business } from "@/lib/jobs-app/types";
import { platformSources } from "@/lib/platform/catalog";
import { mapContact, mapCustomer, mapInvoice, mapJob, mapProperty, mapQuote, mapWarranty } from "@/lib/platform/map";
import { queryDataSource, type FetchLike } from "@/lib/platform/notion";
import { presentBoard, type BoardRead } from "@/lib/platform-jobs/present";

const businesses: Business[] = ["emoro", "emporo"];
const sourceNames = ["properties", "customers", "contacts", "jobs", "quotes", "invoices", "warranties"] as const;

export type BoardLoad =
  | { status: "unconfigured" }
  | { status: "error" }
  | { status: "ready"; read: BoardRead; unreadable: string[] };

/**
 * Read the job workflow from Notion. Query only. Nothing is written.
 * The token is the existing NOTION_TOKEN. Callers pass it in.
 */
export async function readNotionBoard(token: string, today: string, fetchImpl: FetchLike = fetch): Promise<BoardLoad> {
  const secret = token.trim();
  if (!secret) return { status: "unconfigured" };
  try {
    const read = await loadSources(secret, fetchImpl);
    const { neonPrimaryOn } = await import("@/lib/platform/cutover/flags");
    if (neonPrimaryOn()) {
      const { listNeonDeskJobs } = await import("@/lib/platform/cutover/neon-jobs");
      const { neonOwnsJob } = await import("@/lib/platform/cutover/source");
      const copied = (await Promise.all((["emoro", "emporo"] as const).map((business) => listNeonDeskJobs(business).catch(() => [])))).flat();
      const owned = new Map<string, (typeof copied)[number]>();
      for (const job of copied.filter((row) => row.native === true || neonOwnsJob(row.createdAt || ""))) {
        const keys = [job.jobId, job.notionPageId ?? ""].map((id) => id.replace(/-/g, "").toLowerCase()).filter(Boolean);
        for (const key of keys) {
          const existing = owned.get(key);
          if (existing?.native === true && job.native !== true) continue;
          owned.set(key, job);
        }
      }
      read.source.jobs = read.source.jobs.flatMap((job) => {
        const own = owned.get(job.notionId.replace(/-/g, "").toLowerCase());
        if (!own) return [job];
        if (own.native === true && own.jobId.replace(/-/g, "").toLowerCase() !== job.notionId.replace(/-/g, "").toLowerCase()) return [];
        return [{ ...job, title: own.title || job.title, address: own.address || job.address, status: own.status || job.status, description: own.description || job.description, scheduledAt: own.scheduled || job.scheduledAt }];
      });
      const appended = new Set<string>();
      for (const job of owned.values()) {
        const localId = job.jobId.replace(/-/g, "").toLowerCase();
        if (!localId || appended.has(localId)) continue;
        appended.add(localId);
        if (read.source.jobs.some((item) => item.notionId.replace(/-/g, "").toLowerCase() === localId)) continue;
        read.source.jobs.push({
          notionId: job.jobId,
          business: job.business,
          title: job.title,
          description: job.description ?? "",
          status: job.status,
          priority: "",
          contactState: job.vacant ? "vacant_key_pickup" : "has_contact",
          propertyId: "",
          customerId: "",
          scheduledAt: job.scheduled,
          scheduledEnd: "",
          googleCalendarEventId: "",
          scheduledEmailSent: false,
          emailThreadId: "",
          scheduleContactName: job.tenant ?? "",
          scheduleContactPhone: job.tenantPhone ?? "",
          scheduleRecipient: job.pmEmail ?? "",
          completedAt: job.completedAt ?? "",
          departedAt: job.departedAt ?? "",
          keyPickupOn: job.keyPickupOn ?? "",
          keysReturned: job.keysReturned === true,
          keysReturnedAt: "",
          keyEmailStatus: job.keyEmailStatus ?? "",
          neighbourContacted: "",
          neighbourContactedAt: "",
          rework: false,
          introEmailStatus: job.introEmailStatus ?? "",
          addressUrl: "",
          totalCostIncGst: "",
          createdAt: job.createdAt ?? "",
          contactIds: [],
          address: job.address,
          contactParty: "tenant",
          emergency: job.emergency === true,
        });
      }
    }
    return { status: "ready", read: presentBoard(read.source, today), unreadable: read.unreadable };
  } catch {
    console.error("jobs board notion read failed");
    return { status: "error" };
  }
}

async function pooled<T, R>(items: readonly T[], limit: number, run: (item: T) => Promise<R>): Promise<R[]> {
  const results = new Array<R>(items.length);
  let next = 0;
  async function worker() {
    while (next < items.length) {
      const index = next;
      next += 1;
      results[index] = await run(items[index] as T);
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, () => worker()));
  return results;
}

async function loadSources(token: string, fetchImpl: FetchLike): Promise<{ source: Parameters<typeof presentBoard>[0]; unreadable: string[] }> {
  const source = {
    jobs: [] as ReturnType<typeof mapJob>[],
    contacts: [] as ReturnType<typeof mapContact>[],
    customers: [] as ReturnType<typeof mapCustomer>[],
    properties: [] as ReturnType<typeof mapProperty>[],
    quotes: [] as ReturnType<typeof mapQuote>[],
    invoices: [] as ReturnType<typeof mapInvoice>[],
    warranties: [] as ReturnType<typeof mapWarranty>[],
  };
  const tasks = businesses.flatMap((business) => {
    const ids = platformSources[business];
    return sourceNames.map((name) => ({ business, name, id: ids[name] }));
  });
  const loaded = await pooled(tasks, 4, (task) => queryDataSource(task.id, `${task.business} ${task.name}`, token, fetchImpl));
  const unreadable: string[] = [];
  for (const business of businesses) {
    const pages = new Map<(typeof sourceNames)[number], (typeof loaded)[number]>();
    tasks.forEach((task, index) => {
      if (task.business !== business) return;
      pages.set(task.name, loaded[index] as (typeof loaded)[number]);
      if (loaded[index]?.unreadable) unreadable.push(`${business} ${task.name}`);
    });
    const contacts = (pages.get("contacts")?.pages ?? []).map((page) => mapContact(business, page));
    const customers = (pages.get("customers")?.pages ?? []).map((page) => mapCustomer(business, page));
    source.properties.push(...(pages.get("properties")?.pages ?? []).map((page) => mapProperty(business, page)));
    source.customers.push(...customers);
    source.contacts.push(...contacts);
    source.jobs.push(...(pages.get("jobs")?.pages ?? []).map((page) => mapJob(business, page, contacts)));
    source.quotes.push(...(pages.get("quotes")?.pages ?? []).map((page) => mapQuote(business, page)));
    source.invoices.push(...(pages.get("invoices")?.pages ?? []).map((page) => mapInvoice(business, page)));
    source.warranties.push(...(pages.get("warranties")?.pages ?? []).map((page) => mapWarranty(business, page)));
  }
  return { source, unreadable };
}
