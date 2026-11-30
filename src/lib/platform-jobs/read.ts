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
