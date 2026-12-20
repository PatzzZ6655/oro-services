import assert from "node:assert/strict";
import test from "node:test";

import { createNativeJob } from "@/lib/platform/native-job/create";
import {
  customerTitle,
  jobDescriptionText,
  makeJobTitle,
  matchScannedCustomer,
  nativeNewJobAllowed,
  nativeNewJobEnabled,
  phoneLookupValues,
  storedWorkOrder,
  type CustomerRecord,
} from "@/lib/platform/native-job/plan";
import { productionBranchId, testBranchId } from "@/lib/platform/automations/types";
import type { Query } from "@/lib/jobs/queries";

const testPhone = "0430016655";

function form(extra: Record<string, string> = {}): FormData {
  const data = new FormData();
  data.set("business", "emoro");
  data.set("address", "Unit 9/99 Native Test St, Testville VIC 3108");
  data.set("description", "Leaking tap under the kitchen sink");
  data.set("tenants", JSON.stringify([{ name: "Test Tenant", phone: testPhone, email: "zhuyubskl@gmail.com" }]));
  data.set("pmName", "Pat Test");
  data.set("pmAgency", "Native Test Agency");
  data.set("pmEmail", "zhuyubskl@gmail.com");
  for (const [key, value] of Object.entries(extra)) data.set(key, value);
  return data;
}

test("native new job stays off until the flag is exactly 1, and only for the test phone", () => {
  assert.equal(nativeNewJobEnabled({}), false);
  assert.equal(nativeNewJobEnabled({ PLATFORM_NATIVE_NEW_JOB: "true" }), false);
  assert.equal(nativeNewJobAllowed(form(), {}), false);
  assert.equal(nativeNewJobAllowed(form(), { PLATFORM_NATIVE_NEW_JOB: "1" }), true);
  const real = form();
  real.set("tenants", JSON.stringify([{ name: "Ada", phone: "0400000000", email: "ada@example.com" }]));
  assert.equal(nativeNewJobAllowed(real, { PLATFORM_NATIVE_NEW_JOB: "1" }), false);
});

test("the Notion title, description, and work order match what Make writes", () => {
  assert.equal(makeJobTitle("Test Tenant", "Unit 9/99 Native Test St, Testville", "Leaking tap under the kitchen sink"), "Test_ Unit 9/99 Native Test St, Testville _Leaking tap under the kitchen sink");
  assert.equal(customerTitle("Native Test Agency", "Pat Test"), "Native Test Agency - Pat Test");
  assert.equal(customerTitle("Native Test Agency", ""), "Native Test Agency");
  assert.equal(customerTitle("TEST Backup Customer", "TEST Backup Customer"), "TEST Backup Customer");
  assert.equal(customerTitle("test backup customer", "TEST Backup Customer"), "test backup customer");
  const described = jobDescriptionText({
    description: "Leaking tap",
    notes: "Dog in the yard",
    hasImages: true,
    voucherCode: "EMB-TEST01",
    voucherStatus: "error",
  });
  assert.match(described, /Leaking tap/);
  assert.equal(described.includes("Created by ORO Jobs"), false);
  assert.equal(jobDescriptionText({
    description: "quote for failed items Created by ORO Jobs from a screenshot - please verify",
    notes: "",
    hasImages: true,
    voucherCode: "",
    voucherStatus: "none",
  }), "quote for failed items");
  assert.match(described, /Voucher EMB-TEST01 entered but NOT applied \(error\)/);
  assert.match(described, /Notes: Dog in the yard/);
  assert.equal(storedWorkOrder("EMB-TEST01", "EMB-TEST01"), "");
  assert.equal(storedWorkOrder("WO-100", ""), "WO-100");
  assert.ok(phoneLookupValues("0430 016 655").includes("+61430016655"));
});

test("a TEST job is written to the copy database and queued for Notion, and Make is not called", async () => {
  const calls: { url: string; body: Record<string, unknown> | null }[] = [];
  const sql: { text: string; params: unknown[] }[] = [];
  const fetchImpl: typeof fetch = async (input, init) => {
    const url = String(input);
    const body = typeof init?.body === "string" ? JSON.parse(init.body) as Record<string, unknown> : null;
    calls.push({ url, body });
    const properties = (body?.properties ?? {}) as Record<string, unknown>;
    if (url.includes("/query")) {
      return Response.json({ results: [] });
    }
    if (url.endsWith("/pages") && init?.method === "POST") {
      const kind = properties.Job ? "job" : properties.Address ? "property" : properties.Customer ? "customer" : properties.Name ? "contact" : "job";
      return Response.json({
        id: `11111111-1111-1111-1111-11111111111${kind === "property" ? "1" : kind === "customer" ? "2" : kind === "contact" ? "3" : "4"}`,
        url: `https://www.notion.so/${kind}`,
        created_time: kind === "job" ? "2026-12-10T01:11:09.704Z" : "2026-12-01T00:00:00.000Z",
        properties,
      });
    }
    return Response.json({ ok: true });
  };
  const query: Query = async (text, params = []) => {
    sql.push({ text, params });
    if (text.includes("role = 'customer'")) {
      return [{ notion_id: "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb", name: "Native Test Agency - Pat Test", phone: "", email: "zhuyubskl@gmail.com", company: "Native Test Agency" }] as never[];
    }
    return [];
  };
  process.env.NOTION_TOKEN = "test-notion-token";
  const result = await createNativeJob(form({ notes: "Dog in the yard", voucher: "EMB-TEST01" }), {
    env: { PLATFORM_NATIVE_NEW_JOB: "1" },
    fetchImpl,
    open: async () => ({ query, branch: testBranchId }),
  });
  assert.equal(result.status, 200);
  assert.equal(result.body.ok, true);
  if (!result.body.ok) return;
  assert.equal(result.body.jobTitle.startsWith("Test_ "), true);
  assert.equal(result.body.email1, "zhuyubskl@gmail.com");
  assert.equal(result.body.voucherStatus, "error");
  assert.equal(calls.some((call) => /make\.com/i.test(call.url)), false);
  assert.equal(calls.some((call) => call.url.includes("api.notion.com")), false);
  const queued = sql.filter((row) => row.text.includes("INSERT INTO platform.notion_backup_outbox"));
  assert.ok(queued.length >= 3);
  assert.equal(result.body.customerCreated, false);
  assert.equal(result.body.jobUrl.startsWith("/jobs/job/"), true);
  const contactPayload = queued.map((row) => String(row.params[4] ?? "")).find((payload) => payload.includes("\"Name\""));
  assert.ok(contactPayload);
  assert.equal(contactPayload?.includes("\"Property\""), false);
  assert.match(contactPayload ?? "", /zhuyubskl@gmail.com/);
  assert.match(contactPayload ?? "", /Tenant/);
  const jobPayload = queued.map((row) => String(row.params[4] ?? "")).find((payload) => payload.includes("\"Job\""));
  assert.match(jobPayload ?? "", /New Work Order/);
  const quoted = await createNativeJob(form({ jobType: "quote", access: "vacant" }), {
    env: { PLATFORM_NATIVE_NEW_JOB: "1" },
    fetchImpl,
    open: async () => ({ query, branch: testBranchId }),
  });
  assert.equal(quoted.status, 200);
  assert.equal(sql.some((row) => row.params.includes("Quoting (Collect Key)")), true);
  assert.match(jobPayload ?? "", /Property/);
  assert.match(jobPayload ?? "", /Contacts/);
  assert.match(jobPayload ?? "", /Customer/);
  assert.match(sql.map((row) => row.text).join("\n"), /INSERT INTO platform\.jobs/);
  assert.match(sql.map((row) => row.text).join("\n"), /INSERT INTO platform\.job_contacts/);
  assert.match(sql.map((row) => row.text).join("\n"), /native_source = 'native'/);
});

test("an existing property and tenant are reused, and a blank tenant email is filled", async () => {
  const calls: { url: string; method: string }[] = [];
  const sql: { text: string; params: unknown[] }[] = [];
  const fetchImpl: typeof fetch = async (input, init) => {
    calls.push({ url: String(input), method: init?.method ?? "GET" });
    return Response.json({ results: [] });
  };
  const query: Query = async (text, params = []) => {
    sql.push({ text, params });
    if (text.includes("FROM platform.properties")) return [{ notion_id: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa", address: "Unit 9/99 Native Test St, Testville VIC 3108" }] as never[];
    if (text.includes("role = 'customer'")) return [{ notion_id: "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb", name: "Native Test Agency - Pat Test", phone: "", email: "zhuyubskl@gmail.com", company: "Native Test Agency" }] as never[];
    if (text.includes("role = 'tenant'")) return [{ notion_id: "cccccccccccccccccccccccccccccccc", name: "Test Tenant", phone: "0430016655", email: "" }] as never[];
    return [];
  };
  const result = await createNativeJob(form(), {
    env: { PLATFORM_NATIVE_NEW_JOB: "1" },
    fetchImpl,
    open: async () => ({ query, branch: testBranchId }),
  });
  assert.equal(result.status, 200);
  assert.equal(calls.some((call) => call.url.includes("api.notion.com")), false);
  assert.equal(sql.some((row) => row.text.includes("UPDATE platform.contacts SET email")), true);
  assert.equal(result.body.ok && result.body.propertyCreated, false);
  assert.equal(result.body.ok && result.body.contact1Created, false);
  assert.equal(result.body.ok && result.body.customerCreated, false);
  assert.equal(sql.some((row) => row.text.includes("UPDATE platform.contacts SET company")), false);
  const jobInsert = sql.find((row) => row.text.includes("INSERT INTO platform.jobs"));
  assert.equal(jobInsert?.params[8], "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb");
});

const jane: CustomerRecord = {
  id: "36491037f9ca80228ac5ca4ec03811cd",
  name: "Barry Plant - Jane Gao",
  phone: "03 9876 5432",
  email: "jane.gao@barryplant.example",
  company: "Barry Plant",
};

function scan(extra: Partial<{ customerId: string; pmName: string; pmAgency: string; pmEmail: string; pmPhone: string }> = {}) {
  return { customerId: "", pmName: "", pmAgency: "", pmEmail: "", pmPhone: "", ...extra };
}

test("a scanned customer matches the same existing customer by email, phone, name, or agency", () => {
  const rows = [jane, { id: "other", name: "Other Agency - Sam", phone: "0400111222", email: "sam@example.com", company: "Other Agency" }];
  assert.equal(matchScannedCustomer(rows, scan({ pmEmail: "JANE.GAO@BARRYPLANT.EXAMPLE" })).status, "matched");
  assert.equal(matchScannedCustomer(rows, scan({ pmPhone: "0398765432" })).status, "matched");
  assert.equal(matchScannedCustomer(rows, scan({ pmName: "jane gao" })).status, "matched");
  assert.equal(matchScannedCustomer(rows, scan({ pmAgency: "barry  plant" })).status, "matched");
  const email = matchScannedCustomer(rows, scan({ pmEmail: "jane.gao@barryplant.example" }));
  const phone = matchScannedCustomer(rows, scan({ pmPhone: "+61 3 9876 5432" }));
  const name = matchScannedCustomer(rows, scan({ pmName: "Jane Gao" }));
  const agency = matchScannedCustomer(rows, scan({ pmAgency: "Barry Plant" }));
  assert.equal(email.status === "matched" && email.customer.id, jane.id);
  assert.equal(phone.status === "matched" && phone.customer.id, jane.id);
  assert.equal(name.status === "matched" && name.customer.id, jane.id);
  assert.equal(agency.status === "matched" && agency.customer.id, jane.id);
});

test("a shared customer email stays ambiguous unless another detail identifies one customer", () => {
  const rows: CustomerRecord[] = [
    { id: "faney", name: "Optima - Faney", phone: "0400000001", email: "rent.optimarea@email.propertyme.com", company: "Optima" },
    { id: "krystle", name: "Optima - Krystle", phone: "0400000002", email: "rent.optimarea@email.propertyme.com", company: "Optima" },
  ];
  assert.equal(matchScannedCustomer(rows, scan({ pmEmail: "rent.optimarea@email.propertyme.com" })).status, "ambiguous");
  assert.equal(matchScannedCustomer(rows, scan({ pmAgency: "Optima" })).status, "ambiguous");
  const named = matchScannedCustomer(rows, scan({ pmEmail: "rent.optimarea@email.propertyme.com", pmName: "Faney" }));
  assert.equal(named.status === "matched" && named.customer.id, "faney");
});

async function createWithCustomers(fields: Record<string, string>, customers: CustomerRecord[]) {
  const sql: { text: string; params: unknown[] }[] = [];
  const query: Query = async (text, params = []) => {
    sql.push({ text, params });
    if (text.includes("role = 'customer'")) {
      return customers.map((row) => ({ notion_id: row.id, name: row.name, phone: row.phone, email: row.email, company: row.company })) as never[];
    }
    return [];
  };
  const data = form();
  data.set("pmName", "");
  data.set("pmAgency", "");
  data.set("pmEmail", "");
  data.set("pmPhone", "");
  for (const [key, value] of Object.entries(fields)) data.set(key, value);
  const result = await createNativeJob(data, {
    env: { PLATFORM_NATIVE_NEW_JOB: "1" },
    fetchImpl: async () => Response.json({ results: [] }),
    open: async () => ({ query, branch: testBranchId }),
  });
  return { result, sql };
}

test("a photo scan links the existing customer from email, phone, name, or agency alone", async () => {
  const scans: Record<string, string>[] = [
    { pmEmail: "jane.gao@barryplant.example" },
    { pmPhone: "03 9876 5432" },
    { pmName: "Jane Gao" },
    { pmAgency: "Barry Plant" },
  ];
  for (const fields of scans) {
    const { result, sql } = await createWithCustomers(fields, [jane]);
    assert.equal(result.status, 200);
    assert.equal(result.body.ok && result.body.customerCreated, false);
    const jobInsert = sql.find((row) => row.text.includes("INSERT INTO platform.jobs"));
    assert.equal(jobInsert?.params[8], jane.id);
    assert.equal(sql.some((row) => row.text.includes("INSERT INTO platform.contacts") && row.params[0] === jane.id), false);
    assert.equal(sql.some((row) => row.text.includes("UPDATE platform.contacts SET company")), false);
  }
});

test("a shared email does not create a duplicate customer or pick one at random", async () => {
  const { result, sql } = await createWithCustomers(
    { pmEmail: "rent.optimarea@email.propertyme.com", pmAgency: "Optima" },
    [
      { id: "faney", name: "Optima - Faney", phone: "", email: "rent.optimarea@email.propertyme.com", company: "Optima" },
      { id: "krystle", name: "Optima - Krystle", phone: "", email: "rent.optimarea@email.propertyme.com", company: "Optima" },
    ],
  );
  assert.equal(result.status, 400);
  assert.equal(result.body.ok, false);
  assert.match(result.body.ok ? "" : result.body.message, /Choose the customer/);
  assert.equal(sql.some((row) => row.text.includes("INSERT INTO platform.jobs")), false);
  const queued = sql.filter((row) => row.text.includes("INSERT INTO platform.notion_backup_outbox"));
  assert.equal(queued.some((row) => String(row.params[4] ?? "").includes("\"Customer\"")), false);
});

test("a chosen customer id is saved and is not replaced by another match", async () => {
  const { result, sql } = await createWithCustomers(
    { customerId: "krystle", pmEmail: "rent.optimarea@email.propertyme.com", pmName: "Faney", pmAgency: "Optima" },
    [
      { id: "faney", name: "Optima - Faney", phone: "", email: "rent.optimarea@email.propertyme.com", company: "Optima" },
      { id: "krystle", name: "Optima - Krystle", phone: "", email: "rent.optimarea@email.propertyme.com", company: "Optima" },
    ],
  );
  assert.equal(result.status, 200);
  assert.equal(result.body.ok && result.body.customerCreated, false);
  const jobInsert = sql.find((row) => row.text.includes("INSERT INTO platform.jobs"));
  assert.equal(jobInsert?.params[8], "krystle");
  assert.equal(sql.some((row) => row.text.includes("INSERT INTO platform.contacts") && row.params[0] !== "cccccccccccccccccccccccccccccccc" && String(row.params[5] ?? "") === "customer"), false);
});

test("choosing Add new creates and links a new customer", async () => {
  const { result, sql } = await createWithCustomers(
    { addNewCustomer: "1", pmName: "New Manager", pmAgency: "New Agency", pmEmail: "new.manager@example.com", pmPhone: "0390001111" },
    [jane],
  );
  assert.equal(result.status, 200);
  assert.equal(result.body.ok && result.body.customerCreated, true);
  const customerInsert = sql.find((row) => row.text.includes("INSERT INTO platform.contacts") && row.params[5] === "customer");
  assert.ok(customerInsert);
  const jobInsert = sql.find((row) => row.text.includes("INSERT INTO platform.jobs"));
  assert.equal(jobInsert?.params[8], customerInsert?.params[0]);
  assert.notEqual(customerInsert?.params[0], jane.id);
  const queued = sql.filter((row) => row.text.includes("INSERT INTO platform.notion_backup_outbox"));
  assert.equal(queued.some((row) => String(row.params[4] ?? "").includes("New Agency - New Manager")), true);
});

test("Add new creates a customer when the details match several existing customers", async () => {
  const barry = [
    { id: "jane", name: "Barry Plant - Jane Gao", phone: "0398765432", email: "jane.gao@barryplant.example", company: "Barry Plant" },
    { id: "darren", name: "Barry Plant - Darren Wang", phone: "0398765400", email: "darren.wang@barryplant.example", company: "Barry Plant" },
  ];
  const blocked = await createWithCustomers({ pmAgency: "Barry Plant" }, barry);
  assert.equal(blocked.result.status, 400);
  assert.equal(blocked.sql.some((row) => row.text.includes("INSERT INTO platform.contacts") && row.params[5] === "customer"), false);

  const { result, sql } = await createWithCustomers(
    { addNewCustomer: "1", pmAgency: "Barry Plant", pmName: "New Manager" },
    barry,
  );
  assert.equal(result.status, 200);
  assert.equal(result.body.ok && result.body.customerCreated, true);
  const customerInsert = sql.find((row) => row.text.includes("INSERT INTO platform.contacts") && row.params[5] === "customer");
  assert.ok(customerInsert);
  assert.equal(customerInsert?.params[2], "Barry Plant - New Manager");
  const jobInsert = sql.find((row) => row.text.includes("INSERT INTO platform.jobs"));
  assert.equal(jobInsert?.params[8], customerInsert?.params[0]);
  assert.equal(customerInsert?.params[0] === "jane" || customerInsert?.params[0] === "darren", false);
  const queued = sql.filter((row) => row.text.includes("INSERT INTO platform.notion_backup_outbox"));
  assert.equal(queued.some((row) => String(row.params[4] ?? "").includes("Barry Plant - New Manager")), true);
});

test("Add new uses the existing customer when the entered details already match", async () => {
  const { result, sql } = await createWithCustomers(
    { addNewCustomer: "1", pmName: "Jane Gao", pmAgency: "Barry Plant", pmEmail: "jane.gao@barryplant.example", pmPhone: "03 9876 5432" },
    [jane],
  );
  assert.equal(result.status, 200);
  assert.equal(result.body.ok && result.body.customerCreated, false);
  const jobInsert = sql.find((row) => row.text.includes("INSERT INTO platform.jobs"));
  assert.equal(jobInsert?.params[8], jane.id);
  assert.equal(sql.some((row) => row.text.includes("INSERT INTO platform.contacts") && row.params[5] === "customer"), false);
});

test("an unmatched scan does not create a new customer or a job", async () => {
  const { result, sql } = await createWithCustomers(
    { pmName: "Unknown Manager", pmEmail: "unknown.manager@example.com" },
    [jane],
  );
  assert.equal(result.status, 400);
  assert.equal(result.body.ok, false);
  assert.match(result.body.ok ? "" : result.body.message, /Choose the customer/);
  assert.equal(sql.some((row) => row.text.includes("INSERT INTO platform.jobs")), false);
  assert.equal(sql.some((row) => row.text.includes("INSERT INTO platform.contacts")), false);
});

test("a failed own-database write does not queue a Notion backup", async () => {
  const sql: string[] = [];
  const query: Query = async (text) => {
    sql.push(text);
    if (text.includes("role = 'customer'")) {
      return [{ notion_id: "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb", name: "Native Test Agency - Pat Test", phone: "", email: "zhuyubskl@gmail.com", company: "Native Test Agency" }] as never[];
    }
    if (text.includes("INSERT INTO platform.jobs")) throw new Error("job write failed");
    return [];
  };
  const result = await createNativeJob(form(), {
    env: { PLATFORM_NATIVE_NEW_JOB: "1" },
    fetchImpl: async () => Response.json({ results: [] }),
    open: async () => ({ query, branch: testBranchId }),
  });
  assert.equal(result.status, 502);
  assert.equal(sql.some((text) => text.includes("INSERT INTO platform.notion_backup_outbox")), false);
});

test("the production database is refused before Notion is called", async () => {
  let called = false;
  const fetchImpl: typeof fetch = async () => {
    called = true;
    return Response.json({});
  };
  const result = await createNativeJob(form(), {
    env: { PLATFORM_NATIVE_NEW_JOB: "1" },
    fetchImpl,
    open: async () => ({ query: async () => [], branch: productionBranchId }),
  });
  assert.equal(result.status, 503);
  assert.equal(called, false);
});

test("a real job is refused even when the flag is on", async () => {
  const real = form();
  real.set("tenants", JSON.stringify([{ name: "Ada", phone: "0400000000", email: "ada@example.com" }]));
  const result = await createNativeJob(real, {
    env: { PLATFORM_NATIVE_NEW_JOB: "1" },
    open: async () => ({ query: async () => [], branch: testBranchId }),
  });
  assert.equal(result.status, 403);
});
