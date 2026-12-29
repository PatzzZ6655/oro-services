import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { newDb } from "./pg-mem-db";
import type { Query } from "@/lib/jobs/queries";
import { platformSources } from "@/lib/platform/catalog";
import { copyPlatform } from "@/lib/platform/copy";
import { aftercareDates, dataStatus, jobContactState, placeholderKind } from "@/lib/platform/fields";
import { assertCopyTarget } from "@/lib/platform/guard";
import { readOnlyNotionFetch, type FetchLike } from "@/lib/platform/notion";
import { attachPgMemInvoiceRuntime } from "./invoice-query-runtime";

const migration = readFileSync(new URL("../db/migrations/004_platform.sql", import.meta.url), "utf8");

function memoryQuery(): Query {
  const db = newDb({ noAstCoverageCheck: true });
  const { Pool } = db.adapters.createPg();
  const pool = new Pool();
  const query: Query = async (text, params = []) => {
    if (/^\s*create\s+/i.test(text)) {
      db.public.none(text.replace(/CHECK\s*\((?:[^)(]|\([^)]*\))*\)/g, "").replace(/,\s*\)/g, ")"));
      return [];
    }
    const result = await pool.query(text, params);
    return result.rows as never[];
  };
  return attachPgMemInvoiceRuntime(db, pool, query);
}

function title(text: string) {
  return { type: "title", title: [{ plain_text: text }] };
}
function rich(text: string) {
  return { type: "rich_text", rich_text: [{ plain_text: text }] };
}
function select(name: string) {
  return { type: "select", select: { name } };
}
function date(start: string) {
  return { type: "date", date: { start } };
}
function relation(id: string) {
  return { type: "relation", relation: [{ id }] };
}
function checkbox(value: boolean) {
  return { type: "checkbox", checkbox: value };
}
function page(id: string, properties: Record<string, unknown>) {
  return { id, created_time: "2026-01-02T00:00:00.000Z", properties };
}

const propertyId = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
const customerId = "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";
const tenantId = "cccccccccccccccccccccccccccccccc";
const unknownId = "dddddddddddddddddddddddddddddddd";
const vacantId = "eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee";
const readyJob = "11111111111111111111111111111111";
const pendingJob = "22222222222222222222222222222222";
const vacantJob = "33333333333333333333333333333333";
const quoteId = "44444444444444444444444444444444";
const invoiceId = "55555555555555555555555555555555";
const warrantyId = "66666666666666666666666666666666";

function fixtureFetch(): FetchLike {
  const sources = platformSources.emoro;
  const tables: Record<string, unknown[]> = {
    [sources.properties]: [page(propertyId, { Address: title("1 Test Street"), "➡️ Create Job": { type: "button", button: {} }, Contacts: relation(tenantId) })],
    [sources.customers]: [page(customerId, { Customer: title("Pat Manager"), Email: { type: "email", email: "pm@example.com" }, Phone: { type: "phone_number", phone_number: "0400000000" } })],
    [sources.contacts]: [
      page(tenantId, { Name: title("Ada Tenant"), Email: { type: "email", email: "ada@example.com" }, Phone: { type: "phone_number", phone_number: "0400111222" }, Select: select("Tenant"), Jobs: relation(readyJob), Property: relation(propertyId) }),
      page(unknownId, { Name: title("Unknown person"), Email: { type: "email", email: "unknown@gmail.com" }, Select: select("Tenant"), Jobs: relation(pendingJob) }),
      page(vacantId, { Name: title("Vacant house"), Email: { type: "email", email: "vacant@example.com" }, Select: select("Tenant"), Jobs: relation(vacantJob) }),
    ],
    [sources.jobs]: [
      page(readyJob, {
        Job: title("Leaking tap"),
        "Job Description": rich("Kitchen tap"),
        Status: select("In Progress"),
        "Vacant Collect Keys": checkbox(false),
        Customer: relation(customerId),
        Property: relation(propertyId),
        "Property Address (rollup)": title("1 Test Street"),
        Contacts: relation(tenantId),
        "Intro Email status": select("queued"),
        "➡️ Create Quote ": { type: "button", button: {} },
      }),
      page(pendingJob, { Job: title("No contact yet"), Status: select("New Work Order"), Contacts: relation(unknownId), "Vacant Collect Keys": checkbox(false) }),
      page(vacantJob, { Job: title("Empty house"), Status: select("Quoting (Collect Key)"), Contacts: relation(vacantId), "Vacant Collect Keys": checkbox(true) }),
    ],
    [sources.quotes]: [page(quoteId, {
      "Quote ID": title("EMB_Q_0001"),
      Status: select("Quote Sent_Webhook"),
      "Issue Date": date("2026-03-01"),
      "Quoted Amount": { type: "number", number: 1200 },
      Job: relation(readyJob),
      "Property ": relation(propertyId),
      Customer: relation(customerId),
      "Google Doc ID": rich("doc-1"),
      "URL (Quote)": { type: "url", url: "https://docs.example/quote" },
      "Quote (One Price)": { type: "button", button: {} },
    })],
    [sources.invoices]: [page(invoiceId, {
      "Invoice ID": title("EMB_I_0001"),
      Status: select("Paid (Final)"),
      "Invoice Type": select("Final"),
      "Issue Date": date("2026-04-01"),
      "Invoice Amount (Exc.GST)": { type: "number", number: 1200 },
      Job: relation(readyJob),
      Address: relation(propertyId),
      "Customer (PM)": relation(customerId),
      "reminder send": checkbox(true),
      "PM Email": { type: "rollup", rollup: { type: "array", array: [{ type: "email", email: "pm@example.com" }] } },
      "Doc ID (Final Invoice)": rich("inv-doc"),
    })],
    [sources.warranties]: [page(warrantyId, {
      "Warranty ID": title("EMB_W_0001"),
      "Warrenty Status": select("Active"),
      "Aftercare Status": select("Contacting Tenant_Webhook"),
      "Start Date": date("2024-03-01"),
      "Next Aftercare Due (sync)": date("2026-04-01"),
      Job: relation(readyJob),
      "➡️ Create Aftercare Ticket": { type: "button", button: {} },
    })],
  };
  return async (input) => {
    const id = /data_sources\/([0-9a-f-]+)\/query/.exec(input)?.[1] ?? "";
    return new Response(JSON.stringify({ results: tables[id] ?? [], has_more: false }), { status: 200 });
  };
}

test("contact state replaces vacant and unknown placeholders, and aftercare dates are computed", () => {
  assert.equal(placeholderKind("Unknown Tenant", ""), "unknown");
  assert.equal(placeholderKind("Vacant", "person@example.com"), "vacant");
  assert.equal(placeholderKind("Ada", "unknown@gmail.com"), "unknown");
  assert.equal(jobContactState(false, [{ name: "Ada", email: "ada@example.com" }]), "has_contact");
  assert.equal(jobContactState(false, [{ name: "Unknown", email: "" }]), "contact_pending");
  assert.equal(jobContactState(true, [{ name: "Ada", email: "ada@example.com" }]), "vacant_key_pickup");
  assert.equal(dataStatus("Quote Sent_Webhook"), "Quote Sent");
  assert.equal(dataStatus("Approved (Webook)"), "Approved");
  assert.deepEqual(aftercareDates("2024-03-01"), { reminder: "2026-02-15", due: "2026-03-01", end: "2030-03-01" });
  const warrantyTable = migration.split("CREATE TABLE IF NOT EXISTS platform.warranties")[1]?.split("CREATE INDEX")[0] ?? "";
  const contactTable = migration.split("CREATE TABLE IF NOT EXISTS platform.contacts")[1]?.split("CREATE INDEX")[0] ?? "";
  assert.equal(warrantyTable.includes("reminder"), false);
  assert.equal(warrantyTable.includes("end_date"), false);
  assert.equal(contactTable.includes("property_id"), false);
  assert.equal(migration.includes("DROP"), false);
  assert.equal(/ALTER TABLE jobs\b/.test(migration), false);
});

test("the copy is read-only, idempotent, and reconciles the test branch shape", async () => {
  await assert.rejects(() => readOnlyNotionFetch(async () => new Response("no"))("https://api.notion.com/v1/pages", { method: "PATCH" }), /not allowed/);
  assert.throws(() => assertCopyTarget("postgres://user:secret@ep-prod.ap-southeast-2.aws.neon.tech/neondb", "postgres://user:secret@ep-prod-pooler.ap-southeast-2.aws.neon.tech/neondb"), /production/);
  assert.doesNotThrow(() => assertCopyTarget("postgres://user:secret@ep-test.ap-southeast-2.aws.neon.tech/neondb", "postgres://user:secret@ep-prod.ap-southeast-2.aws.neon.tech/neondb"));

  const query = memoryQuery();
  const first = await copyPlatform({ query, token: "test-token", fetchImpl: fixtureFetch(), businesses: ["emoro"], sql: migration });
  assert.equal(first.report.mismatchCount, 0);
  const drift = first.report.syncDrift.find((item) => item.id === warrantyId);
  assert.equal(drift?.computed, "2026-03-01");
  assert.equal(drift?.notionSync, "2026-04-01");
  assert.equal(first.report.unmapped.some((field) => field.reason === "button"), true);

  const contacts = await query<{ name: string; role: string }>(`SELECT name, role FROM platform.contacts ORDER BY name`);
  assert.deepEqual(contacts.map((row) => row.name), ["Ada Tenant", "Pat Manager"]);
  const states = await query<{ title: string; contact_state: string }>(`SELECT title, contact_state FROM platform.jobs ORDER BY title`);
  assert.deepEqual(states, [
    { title: "Empty house", contact_state: "vacant_key_pickup" },
    { title: "Leaking tap", contact_state: "has_contact" },
    { title: "No contact yet", contact_state: "contact_pending" },
  ]);
  const quote = await query<{ status: string }>(`SELECT status FROM platform.quotes`);
  assert.equal(quote[0]?.status, "Quote Sent");
  const stage = await query<{ aftercare_stage: string; start_date: string }>(`SELECT aftercare_stage, start_date FROM platform.warranties`);
  assert.equal(stage[0]?.aftercare_stage, "Contacting Tenant");
  assert.equal(stage[0]?.start_date, "2024-03-01");
  const copiedJob = await query<{ intro_email_status: string }>(`SELECT intro_email_status FROM platform.jobs WHERE notion_id = $1`, [readyJob]);
  assert.equal(copiedJob[0]?.intro_email_status, "queued");
  const copiedInvoice = await query<{ reminder_send: boolean; pm_email: string }>(`SELECT reminder_send, pm_email FROM platform.invoices`);
  assert.equal(copiedInvoice[0]?.reminder_send, true);
  assert.equal(copiedInvoice[0]?.pm_email, "pm@example.com");
  const documents = await query<{ label: string }>(`SELECT label FROM platform.documents ORDER BY label`);
  assert.deepEqual(documents.map((row) => row.label), ["final_doc", "quote_doc", "quote_url"]);
  const links = await query<{ role: string }>(`SELECT role FROM platform.job_contacts WHERE job_id = $1 ORDER BY role`, [readyJob]);
  assert.deepEqual(links.map((row) => row.role), ["customer", "tenant"]);

  const second = await copyPlatform({ query, token: "test-token", fetchImpl: fixtureFetch(), businesses: ["emoro"], sql: migration });
  assert.equal(second.report.mismatchCount, 0);
  const linkCount = await query<{ count: string }>(`SELECT count(*)::text AS count FROM platform.job_contacts`);
  assert.equal(linkCount[0]?.count, "2");
  const columns = await query<{ column_name: string }>(
    `SELECT column_name FROM information_schema.columns WHERE table_schema = 'platform' AND table_name = 'warranties'`,
  );
  assert.equal(columns.some((column) => column.column_name.includes("reminder")), false);
});

function notionError(status: number, body: unknown): FetchLike {
  const base = fixtureFetch();
  return async (input, init) => {
    const id = /data_sources\/([0-9a-f-]+)\/query/.exec(input)?.[1] ?? "";
    if (id === platformSources.emoro.warranties && status === 404) return new Response(JSON.stringify(body), { status });
    if (id === platformSources.emoro.invoices && typeof body === "object" && body && "invoices" in body) {
      return new Response(JSON.stringify((body as { invoices: unknown }).invoices), { status: 404 });
    }
    return base(input, init);
  };
}

test("a missing Notion source is skipped and any other error still stops the copy", async () => {
  const logs: string[] = [];
  const original = console.error;
  console.error = (...args: unknown[]) => {
    logs.push(args.map(String).join(" "));
  };
  try {
    const query = memoryQuery();
    const copied = await copyPlatform({
      query,
      token: "test-token",
      businesses: ["emoro"],
      sql: migration,
      fetchImpl: notionError(404, {
        code: "object_not_found",
        message: "Could not find database. Make sure the relevant pages and databases are shared with your integration.",
        invoices: { message: "Database not shared with your integration." },
      }),
    });
    assert.equal(copied.report.mismatchCount, 0);
    assert.deepEqual(
      copied.report.unreadable.map((item) => `${item.business} ${item.source}: ${item.note}`).sort(),
      ["emoro invoices: source not readable", "emoro warranties: source not readable"],
    );
    assert.match(copied.text, /emoro warranties: source not readable/);
    assert.equal(logs.filter((line) => line === "SOURCE_404 warranties").length, 1);
    assert.equal(logs.filter((line) => line === "SOURCE_404 invoices").length, 1);
    const jobs = await query<{ count: string }>(`SELECT count(*)::text AS count FROM platform.jobs`);
    assert.equal(jobs[0]?.count, "3");
    const warranties = await query<{ count: string }>(`SELECT count(*)::text AS count FROM platform.warranties`);
    assert.equal(warranties[0]?.count, "0");
  } finally {
    console.error = original;
  }

  await assert.rejects(
    () => copyPlatform({
      query: memoryQuery(),
      token: "test-token",
      businesses: ["emoro"],
      sql: migration,
      fetchImpl: async (input) => {
        const id = /data_sources\/([0-9a-f-]+)\/query/.exec(input)?.[1] ?? "";
        if (id === platformSources.emoro.quotes) return new Response("no", { status: 500 });
        return fixtureFetch()(input);
      },
    }),
    /Notion query failed \(500\)/,
  );
  await assert.rejects(
    () => copyPlatform({
      query: memoryQuery(),
      token: "test-token",
      businesses: ["emoro"],
      sql: migration,
      fetchImpl: async (input) => {
        const id = /data_sources\/([0-9a-f-]+)\/query/.exec(input)?.[1] ?? "";
        if (id === platformSources.emoro.warranties) return new Response(JSON.stringify({ code: "validation_error", message: "Bad request." }), { status: 404 });
        return fixtureFetch()(input);
      },
    }),
    /Notion query failed \(404\)/,
  );
});
