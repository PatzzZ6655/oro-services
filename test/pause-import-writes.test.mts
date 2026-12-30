import assert from "node:assert/strict";
import test, { mock } from "node:test";
import { testBranchId } from "@/lib/platform/automations/types";
import { importUneditedJobs } from "@/lib/platform/jobs/shadow-record";
import type { SampleJob } from "@/lib/platform-jobs/sample";
import type { Query } from "@/lib/jobs/queries";

const sqlCalls: string[] = [];
const fakeDatabaseUrl = "postgres://example.invalid/platform-shadow";
const fakeCronSecret = "test-cron-secret-value";

function fakeJob(): SampleJob {
  return {
    id: "job-fixture-1",
    business: "emoro",
    address: "1 Example Street",
    tenantName: "Fixture Tenant",
    tenantPhone: "0400000000",
    tenantEmail: "tenant@example.invalid",
    notionStatus: "Contacting Tenant 1",
    scan: "contacting_tenant",
    scheduledOn: "2026-12-22",
    scheduledStart: "2026-12-22T01:00:00.000Z",
    scheduledEnd: "2026-12-22T02:00:00.000Z",
    calendarEventId: "",
    emailThreadId: "",
    propertyId: "property-fixture-1",
    pmName: "Fixture Agency",
    pmEmail: "pm@example.invalid",
    amountIncGst: null,
    contactState: "has_contact",
    priority: "Low",
    rework: false,
    title: "Fixture job",
    description: "Fixture",
    completedOn: "",
    departedOn: "",
    keyPickupOn: "",
    keysReturned: false,
    keysReturnedOn: "",
    keyEmailStatus: "",
    neighbourName: "",
    neighbourContacted: "",
    neighbourContactedOn: "",
    quote: null,
    invoice: null,
    warranty: null,
  };
}

function importWrite(sql: string): boolean {
  return (
    sql.includes("edited_at IS NULL")
    || sql.includes("SET status_main")
    || sql.includes("INSERT INTO platform.properties")
    || (sql.includes("INSERT INTO platform.jobs") && sql.includes("ON CONFLICT (notion_id) DO UPDATE SET") && sql.includes("title = EXCLUDED.title"))
    || (sql.includes("DELETE FROM platform.job_tenants") && sql.includes("edited_at IS NOT NULL"))
    || (sql.includes("INSERT INTO platform.job_tenants") && sql.includes("edited_at IS NOT NULL"))
  );
}

mock.module("@neondatabase/serverless", {
  namedExports: {
    neon: () => ({
      query: async (text: string) => {
        sqlCalls.push(text);
        // This fixture models the pre-N2 schema. A missing/invalid result is
        // intentionally a runtime hold, not evidence of a legacy database.
        if(text.includes("to_regclass('platform.job_source_authority')"))return [{authority:false,aliases:false,audit:false,historical:false,ledger:true,holds:false,db:"neondb",host:"192.0.2.1",branch:testBranchId,project:"holy-heart-67062063",endpoint:"ep-floral-hill-a7fyjkwf"}];
        if (text.includes("neon.branch_id")) return [{ branch: testBranchId }];
        if(text.includes("n2_authority_registry[.]sql"))return [{n:0}];
        return [];
      },
    }),
  },
});

mock.module("next/server.js", {
  namedExports: {
    connection: async () => {},
  },
});

mock.module(new URL("../src/lib/platform-jobs/read.ts", import.meta.url).href, {
  namedExports: {
    readNotionBoard: async () => ({
      status: "ready",
      read: { jobs: [fakeJob()] },
      unreadable: [],
    }),
  },
});

mock.module(new URL("../src/lib/platform/invoices/recent-live.ts", import.meta.url).href, {
  namedExports: {
    recentInvoiceNote: async () => ({ headline: "fixture invoices unread", lines: [] }),
  },
});

function withEnv(run: () => Promise<void>): Promise<void> {
  const keys = [
    "PLATFORM_DATABASE_URL",
    "CRON_SECRET",
    "NOTION_TOKEN",
    "TELEGRAM_BOT_TOKEN",
    "TELEGRAM_ALERT_CHAT_ID",
    "TELEGRAM_WEBHOOK_SECRET",
    "TELEGRAM_ALERTS_ENABLED",
    "CHASE_REMINDERS_ENABLED",
    "GOOGLE_CLIENT_ID",
    "GOOGLE_CLIENT_SECRET",
    "GOOGLE_DRIVE_REFRESH_TOKEN",
    "PLATFORM_NEON_ONLY",
    "PLATFORM_N2_AUTHORITY_REQUIRED",
    "PLATFORM_AUTOMATION_LIVE",
  ] as const;
  const previous = Object.fromEntries(keys.map((key) => [key, process.env[key]]));
  process.env.PLATFORM_DATABASE_URL = fakeDatabaseUrl;
  process.env.CRON_SECRET = fakeCronSecret;
  process.env.NOTION_TOKEN = "test-notion-token";
  delete process.env.TELEGRAM_BOT_TOKEN;
  delete process.env.TELEGRAM_ALERT_CHAT_ID;
  delete process.env.TELEGRAM_WEBHOOK_SECRET;
  delete process.env.TELEGRAM_ALERTS_ENABLED;
  delete process.env.CHASE_REMINDERS_ENABLED;
  delete process.env.GOOGLE_CLIENT_ID;
  delete process.env.GOOGLE_CLIENT_SECRET;
  delete process.env.GOOGLE_DRIVE_REFRESH_TOKEN;
  delete process.env.PLATFORM_NEON_ONLY;
  delete process.env.PLATFORM_N2_AUTHORITY_REQUIRED;
  delete process.env.PLATFORM_AUTOMATION_LIVE;
  return run().finally(() => {
    for (const key of keys) {
      const value = previous[key];
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });
}

test("paused importUneditedJobs writes nothing and logs a redacted skip", async () => {
  const calls: string[] = [];
  const query: Query = async (text) => {
    calls.push(text);
    return [];
  };
  const lines: string[] = [];
  const original = console.info;
  console.info = (...args: unknown[]) => {
    lines.push(args.map(String).join(" "));
  };
  try {
    const result = await importUneditedJobs([fakeJob()], query, testBranchId);
    assert.equal(result.ok, true);
    assert.equal(calls.length, 0);
    assert.equal(lines.length, 1);
    const logged = JSON.parse(lines[0] ?? "") as Record<string, unknown>;
    assert.deepEqual(logged, {
      event: "importUneditedJobs.skipped",
      paused: true,
      writes: 0,
      jobCount: 1,
    });
    assert.equal(lines[0]?.includes("Example Street"), false);
    assert.equal(lines[0]?.includes("example.invalid"), false);
  } finally {
    console.info = original;
  }
});

test("the Jobs Board entry point performs zero import writes while still reading stored jobs", async () => {
  await withEnv(async () => {
    sqlCalls.length = 0;
    const originalFetch = globalThis.fetch;
    globalThis.fetch = (async () => new Response("{}", { status: 503 })) as typeof fetch;
    try {
      const { prepareJobBoard } = await import("@/lib/platform/jobs/store");
      const board = await prepareJobBoard([fakeJob()]);
      assert.equal(board.jobs[0]?.id, "job-fixture-1");
      assert.match(board.note, /paused/);
      assert.equal(sqlCalls.some(importWrite), false);
      assert.equal(sqlCalls.some((sql) => sql.includes("FROM platform.jobs j") && sql.includes("edited_at IS NOT NULL")), true);
    } finally {
      globalThis.fetch = originalFetch;
    }
  });
});

test("the Parallel Import entry point performs zero import writes while reminders and reporting still run", async (t) => {
  await withEnv(async () => {
    sqlCalls.length = 0;
    t.mock.timers.enable({ apis: ["Date"], now: Date.parse("2026-12-22T07:00:00.000Z") });
    const originalFetch = globalThis.fetch;
    globalThis.fetch = (async () => new Response("{}", { status: 503 })) as typeof fetch;
    try {
      const { GET } = await import("@/app/api/platform/parallel-import/route");
      const response = await GET(new Request("http://localhost/api/platform/parallel-import?report=1", {
        headers: { authorization: `Bearer ${fakeCronSecret}` },
      }));
      const body = await response.json() as { ok?: boolean; summary?: string };
      assert.equal(response.status, 200);
      assert.equal(body.ok, true);
      assert.equal(typeof body.summary, "string");
      assert.equal(sqlCalls.some(importWrite), false);
      assert.equal(sqlCalls.some((sql) => sql.includes("FROM platform.jobs WHERE status = $1 OR status_raw = $1")), true);
      assert.equal(sqlCalls.some((sql) => sql.includes("INSERT INTO platform.parallel_reports")), true);
      assert.equal(sqlCalls.some((sql) => sql.includes("CREATE TABLE") || sql.includes("ALTER TABLE")), true);
    } finally {
      globalThis.fetch = originalFetch;
      t.mock.timers.reset();
    }
  });
});
