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

test("a TEST job is written to Notion and the copy database, and Make is not called", async () => {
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
  const created = calls.filter((call) => call.url.endsWith("/v1/pages") && call.body && "parent" in (call.body ?? {}));
  const contact = created.find((call) => {
    const properties = call.body?.properties as Record<string, unknown>;
    return properties?.Name;
  });
  assert.ok(contact);
  const contactProps = contact?.body?.properties as Record<string, unknown>;
  assert.equal("Property" in contactProps, false);
  assert.deepEqual(contactProps.Email, { email: "zhuyubskl@gmail.com" });
  assert.deepEqual(contactProps.Select, { select: { name: "Tenant" } });
  const job = created.find((call) => {
    const properties = call.body?.properties as Record<string, unknown>;
    return properties?.Job;
  });
  const jobProps = job?.body?.properties as Record<string, unknown>;
  assert.deepEqual(jobProps.Status, { select: { name: "New Work Order" } });
  const quoted = await createNativeJob(form({ jobType: "quote", access: "vacant" }), {
    env: { PLATFORM_NATIVE_NEW_JOB: "1" },
    fetchImpl,
    open: async () => ({ query, branch: testBranchId }),
  });
  assert.equal(quoted.status, 200);
  const quotedJob = calls.filter((call) => call.url.endsWith("/v1/pages") && call.body && "parent" in (call.body ?? {})).filter((call) => {
    const properties = call.body?.properties as Record<string, unknown>;
    return properties?.Job;
  }).at(-1);
  assert.deepEqual((quotedJob?.body?.properties as Record<string, unknown> | undefined)?.Status, { select: { name: "Quoting (Collect Key)" } });
  assert.equal(sql.some((row) => row.params.includes("Quoting (Collect Key)")), true);
  assert.ok(jobProps.Property);
  assert.ok(jobProps.Contacts);
  assert.ok(jobProps.Customer);
  assert.match(sql.map((row) => row.text).join("\n"), /INSERT INTO platform\.jobs/);
  assert.match(sql.map((row) => row.text).join("\n"), /INSERT INTO platform\.job_contacts/);
  assert.match(sql.map((row) => row.text).join("\n"), /native_source = 'native'/);
  const jobInsert = sql.find((row) => row.text.includes("INSERT INTO platform.jobs"));
  assert.equal(jobInsert?.params.includes("2026-12-10T01:11:09.704Z"), true);
});

test("an existing property and tenant are reused, and a blank tenant email is filled", async () => {
  const calls: { url: string; method: string; body: Record<string, unknown> | null }[] = [];
  const fetchImpl: typeof fetch = async (input, init) => {
    const url = String(input);
    const body = typeof init?.body === "string" ? JSON.parse(init.body) as Record<string, unknown> : null;
    calls.push({ url, method: init?.method ?? "GET", body });
    if (url.includes("995aadfb-bfee-4b4d-8b92-b39d80304c1a")) {
      return Response.json({ results: [{ id: "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa", properties: { Address: { title: [{ plain_text: "Unit 9/99 Native Test St, Testville" }] } } }] });
    }
    if (url.includes("897728e3-ee66-4be3-89ae-740d896d6b77")) {
      return Response.json({ results: [{ id: "bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb", properties: { Customer: { title: [{ plain_text: "Native Test Agency - Pat Test" }] }, Email: { email: "zhuyubskl@gmail.com" } } }] });
    }
    if (url.includes("8df4fd74-0cdb-426e-8c42-d45038551b7d")) {
      return Response.json({ results: [{ id: "cccccccc-cccc-cccc-cccc-cccccccccccc", properties: { Name: { title: [{ plain_text: "Test Tenant" }] }, Email: { email: null } } }] });
    }
    if (init?.method === "PATCH") return Response.json({ id: "cccccccc-cccc-cccc-cccc-cccccccccccc", properties: { Email: { email: "zhuyubskl@gmail.com" } } });
    return Response.json({ id: "dddddddd-dddd-dddd-dddd-dddddddddddd", url: "https://www.notion.so/job", properties: body?.properties ?? {} });
  };
  const query: Query = async () => [];
  const result = await createNativeJob(form(), {
    env: { PLATFORM_NATIVE_NEW_JOB: "1" },
    fetchImpl,
    open: async () => ({ query, branch: testBranchId }),
  });
  assert.equal(result.status, 200);
  const posts = calls.filter((call) => call.method === "POST" && call.url.endsWith("/pages"));
  assert.equal(posts.length, 1);
  assert.equal(posts[0]?.url.includes("make"), false);
  const patch = calls.find((call) => call.method === "PATCH");
  assert.deepEqual(patch?.body, { properties: { Email: { email: "zhuyubskl@gmail.com" } } });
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
