import assert from "node:assert/strict";
import test from "node:test";

import { createNativeJob } from "@/lib/platform/native-job/create";
import {
  customerTitle,
  jobDescriptionText,
  makeJobTitle,
  nativeNewJobAllowed,
  nativeNewJobEnabled,
  phoneLookupValues,
  storedWorkOrder,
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
  const described = jobDescriptionText({
    description: "Leaking tap",
    notes: "Dog in the yard",
    hasImages: true,
    voucherCode: "EMB-TEST01",
    voucherStatus: "error",
  });
  assert.match(described, /Leaking tap/);
  assert.equal(described.includes("Created by ORO Jobs"), false);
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
  assert.ok(queued.length >= 4);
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
    if (text.includes("role = 'customer'")) return [{ notion_id: "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb", name: "Native Test Agency - Pat Test", email: "zhuyubskl@gmail.com" }] as never[];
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
