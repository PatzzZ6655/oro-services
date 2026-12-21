import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";

import {
  applyScreenshotRead,
  cleanScreenshotText,
  nativeScreenshotReadEnabled,
  parseGeminiWorkOrder,
  readScreenshotsNative,
  screenshotFallbackModel,
  screenshotGeminiUrl,
  screenshotModel,
  screenshotPrompt,
  screenshotSchema,
  type GeminiWorkOrder,
} from "@/lib/jobs-app/screenshot-read";
import { screenshotReadFallback } from "@/lib/jobs-app/new-job-text";
import { jobPropertyAddress } from "@/lib/jobs-app/property-address";

const env = { PLATFORM_NATIVE_NEW_JOB: "1", PLATFORM_REAL_NEW_JOB: "1", GEMINI_SMS_API_KEY: "test-gemini-key" };

function shot(): File {
  return new File([Uint8Array.from([1, 2, 3, 4])], "order.png", { type: "image/png" });
}

function gemini(read: Partial<GeminiWorkOrder> & { tenants?: GeminiWorkOrder["tenants"] }): string {
  return JSON.stringify({
    tenants: read.tenants ?? [],
    property_address: read.property_address ?? "",
    pm_name: read.pm_name ?? "",
    pm_agency: read.pm_agency ?? "",
    pm_email: read.pm_email ?? "",
    pm_phone: read.pm_phone ?? "",
    work_order_number: read.work_order_number ?? "",
    job_description: read.job_description ?? "",
    business_guess: read.business_guess ?? "unclear",
  });
}

test("native screenshot reading is on only when both new-job switches are on", () => {
  assert.equal(nativeScreenshotReadEnabled({}), false);
  assert.equal(nativeScreenshotReadEnabled({ PLATFORM_NATIVE_NEW_JOB: "1" }), false);
  assert.equal(nativeScreenshotReadEnabled({ PLATFORM_REAL_NEW_JOB: "1" }), false);
  assert.equal(nativeScreenshotReadEnabled(env), true);
  const route = readFileSync(new URL("../src/app/jobs/api/new/read/route.ts", import.meta.url), "utf8");
  assert.match(route, /nativeScreenshotReadEnabled\(\) \? await readScreenshotsNative\(form\) : await readScreenshots\(form\)/);
});

test("gemini text is cleaned and a voucher code is not kept as a work order", () => {
  assert.equal(cleanScreenshotText('a"b\tc\rd\ne\\f'), "a\u201db cd e/f");
  const form = new FormData();
  form.set("business", "emoro");
  form.set("voucher", "");
  const body = applyScreenshotRead({
    form,
    read: parseGeminiWorkOrder(gemini({
      property_address: "1 Test St",
      work_order_number: "emb-abc123",
      job_description: "Leaking tap",
      business_guess: "emporo",
      tenants: [{ name: "Ada", phone: "0400", email: "" }],
    }))!,
  });
  assert.equal(body.voucher, "EMB-ABC123");
  assert.equal(body.workOrderNumber, "");
  assert.equal(body.business, "emoro");
  assert.equal(body.businessGuess, "emporo");
  assert.equal(body.tenantName, "Ada");
});

test("typed fields win, and tenants three to eight come from Gemini", () => {
  const form = new FormData();
  form.set("tenantName", "Pat Typed");
  form.set("phone", "0430016655");
  form.set("address", "9 Typed St");
  form.set("description", "Typed leak");
  form.set("workOrderNumber", "WO-44");
  const tenants = Array.from({ length: 9 }, (_, index) => ({ name: `G${index + 1}`, phone: "", email: "" }));
  const body = applyScreenshotRead({
    form,
    read: {
      tenants,
      property_address: "Gemini St",
      pm_name: "Agent",
      pm_agency: "Agency",
      pm_email: "a@b.c",
      pm_phone: "0400",
      work_order_number: "GEM-1",
      job_description: "Gemini leak",
      business_guess: "unclear",
    },
  });
  assert.equal(body.tenantName, "Pat Typed");
  assert.equal(body.phone, "0430016655");
  assert.equal(body.tenant2Name, "G2");
  assert.deepEqual(body.tenants.map((row) => row.name), ["Pat Typed", "G2", "G3", "G4", "G5", "G6", "G7", "G8"]);
  assert.equal(body.address.includes("Typed"), true);
  assert.equal(body.description, "Typed leak");
  assert.equal(body.workOrderNumber, "WO-44");
  assert.equal(body.mode, "readScreenshots");
});

test("a native read calls Gemini and never Make, and a failure keeps the typed fallback", async () => {
  const calls: { url: string; header: string; body: string }[] = [];
  const fetchImpl = (async (url: RequestInfo | URL, init?: RequestInit) => {
    calls.push({ url: String(url), header: new Headers(init?.headers).get("x-goog-api-key") ?? "", body: String(init?.body ?? "") });
    return Response.json({
      candidates: [{ content: { parts: [{ text: gemini({ property_address: "1 Pipe St", job_description: "Hot water", business_guess: "emporo", pm_name: "Sam" }) }] } }],
    });
  }) as typeof fetch;
  const form = new FormData();
  form.set("business", "emporo");
  form.append("images", shot());
  const result = await readScreenshotsNative(form, fetchImpl, env);
  assert.equal(result.status, 200);
  assert.equal(result.body.ok, true);
  if (result.body.ok) {
    assert.equal(result.body.address.includes("Pipe"), true);
    assert.equal(result.body.description, "Hot water");
    assert.equal(result.body.pmName, "Sam");
  }
  assert.equal(calls.length, 1);
  assert.equal(calls[0]?.url, screenshotGeminiUrl);
  assert.match(calls[0]?.url ?? "", /gemini-3\.1-flash-lite:generateContent$/);
  assert.equal(calls[0]?.header, "test-gemini-key");
  assert.equal(calls[0]?.url.includes("make.com"), false);
  const sent = JSON.parse(calls[0]?.body ?? "{}") as { contents: { parts: { text?: string; inline_data?: { mime_type: string } }[] }[]; generationConfig: { temperature: number; responseMimeType: string; responseSchema: unknown }; systemInstruction?: unknown };
  assert.equal(sent.systemInstruction, undefined);
  assert.equal(sent.contents[0]?.parts[0]?.text, screenshotPrompt);
  assert.equal(sent.contents[0]?.parts[1]?.inline_data?.mime_type, "image/png");
  assert.equal(sent.generationConfig.temperature, 0);
  assert.equal(sent.generationConfig.responseMimeType, "application/json");
  assert.deepEqual(sent.generationConfig.responseSchema, screenshotSchema);
  const empty = new FormData();
  let called = false;
  const skipped = await readScreenshotsNative(empty, (async () => {
    called = true;
    return new Response(null, { status: 500 });
  }) as typeof fetch, env);
  assert.equal(called, false);
  assert.equal(skipped.body.ok && skipped.body.businessGuess, "unclear");
  const failed = await readScreenshotsNative(form, (async () => new Response("no", { status: 500 })) as typeof fetch, env, 0);
  assert.equal(failed.status, 502);
  assert.equal(failed.body.ok, false);
  if (!failed.body.ok) assert.equal(failed.body.message, screenshotReadFallback);
});

test("a failed screenshot read retries once, then one other listed Flash model", async () => {
  const calls: string[] = [];
  const logs: string[] = [];
  const original = console.error;
  const info = console.info;
  console.error = (...args: unknown[]) => {
    logs.push(args.map(String).join(" "));
  };
  console.info = (...args: unknown[]) => {
    logs.push(args.map(String).join(" "));
  };
  const fetchImpl = (async (url: RequestInfo | URL) => {
    const target = String(url);
    calls.push(target);
    if (target.includes("/models?") || target.endsWith("/models")) {
      return Response.json({
        models: [{ name: `models/${screenshotFallbackModel}`, supportedGenerationMethods: ["generateContent"] }],
      });
    }
    if (target.includes(screenshotModel) && calls.filter((item) => item.includes(screenshotModel)).length < 2) {
      return Response.json({ error: { status: "UNAVAILABLE", message: "busy" } }, { status: 503 });
    }
    if (target.includes(screenshotModel)) {
      return Response.json({ candidates: [{ content: { parts: [{ text: "not-json" }] } }] });
    }
    return Response.json({
      candidates: [{ content: { parts: [{ text: gemini({ property_address: "2 Fallback St", job_description: "Door", business_guess: "emoro" }) }] } }],
    });
  }) as typeof fetch;
  try {
    const form = new FormData();
    form.append("images", shot());
    const result = await readScreenshotsNative(form, fetchImpl, env, 0);
    assert.equal(result.status, 200);
    if (result.body.ok) assert.equal(result.body.description, "Door");
    assert.equal(calls.filter((url) => url.includes(`${screenshotModel}:generateContent`)).length, 2);
    assert.equal(calls.filter((url) => url.includes(`${screenshotFallbackModel}:generateContent`)).length, 1);
    assert.equal(logs.some((line) => line.includes(`model=${screenshotModel}`) && line.includes("http=503") && line.includes("gemini=UNAVAILABLE") && line.includes("busy")), true);
    assert.equal(logs.some((line) => line.includes("unparseable JSON")), true);
    assert.equal(logs.some((line) => line.includes(`screenshot read succeeded model=${screenshotFallbackModel}`)), true);
    assert.equal(logs.some((line) => line.includes("test-gemini-key") || line.includes("order.png")), false);
  } finally {
    console.error = original;
    console.info = info;
  }
});

const summit = "Unit 1/57 Summit Dr, Bulleen, VIC, 3105";
const barryAgency = "The Barry Plant Eastern Group";

function emptyForm(): FormData {
  const form = new FormData();
  form.set("business", "emoro");
  return form;
}

function workOrder(partial: Partial<GeminiWorkOrder>): GeminiWorkOrder {
  return {
    tenants: [],
    property_address: "",
    pm_name: "",
    pm_agency: barryAgency,
    pm_email: "",
    pm_phone: "",
    work_order_number: "",
    job_description: "Install a striker plate",
    business_guess: "emoro",
    ...partial,
  };
}

test("a Bricks+Agent street address is kept and the agency office is still dropped", () => {
  assert.match(screenshotPrompt, /property_address = ONLY the job-site street address line/);
  assert.match(screenshotPrompt, /Never include the payer or agency name/);
  const clean = applyScreenshotRead({
    form: emptyForm(),
    read: workOrder({ property_address: summit }),
  });
  assert.equal(clean.address, "Unit 1/57 Summit Dr, Bulleen");
  const mixed = applyScreenshotRead({
    form: emptyForm(),
    read: workOrder({ property_address: `${summit} Payer: ${barryAgency}` }),
  });
  assert.equal(mixed.address, "Unit 1/57 Summit Dr, Bulleen");
  assert.equal(jobPropertyAddress(`${summit} Payer: ${barryAgency}`, { agency: barryAgency }).includes("Summit"), true);
  const office = applyScreenshotRead({
    form: emptyForm(),
    read: workOrder({ property_address: "518 Whitehorse Road, Mitcham VIC, Aus…", pm_agency: "Barry Plant" }),
  });
  assert.equal(office.address, "");
  assert.equal(office.officeHint, "518 Whitehorse Road, Mitcham VIC, Aus…");
});

test("an empty property_address falls back to a street address in the raw model text", () => {
  const logs: string[] = [];
  const info = console.info;
  console.info = (...args: unknown[]) => {
    logs.push(args.map(String).join(" "));
  };
  try {
    const body = applyScreenshotRead({
      form: emptyForm(),
      read: workOrder({ property_address: "" }),
      rawText: JSON.stringify({ property_address: "", note: summit, pm_agency: barryAgency }),
    });
    assert.equal(body.address, "Unit 1/57 Summit Dr, Bulleen");
    assert.equal(logs.some((line) => line === "screenshot read address raw=0 rawLen=0 address=1 addressLen=28 fallback=1"), true);
    assert.equal(logs.some((line) => /Summit|Bulleen|Barry|Payer/i.test(line)), false);
  } finally {
    console.info = info;
  }
});
