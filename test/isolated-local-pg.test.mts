import test from "node:test";
import assert from "node:assert/strict";
import { admitIsolatedLocalPg, isolatedLocalRuntimeBlocked, isolatedLocalUrlShape } from "@/lib/platform/isolated-local-pg";
import { isolatedWorkflowWriterUrl, workflowWriterUrl } from "@/lib/platform/workflow/runtime";
import { openBillingQuery } from "@/lib/platform/billing/quote-store";
import { testBranchId } from "@/lib/platform/automations/types";

const db = "a2_" + "a".repeat(32);
const good = `postgres://oro_workflow_writer:fixture@127.0.0.1:55432/${db}`;

test("isolated local URL shape accepts only loopback literals and exact a2 names", () => {
  assert.equal(isolatedLocalUrlShape(good).ok, true);
  assert.equal(isolatedLocalUrlShape(`postgres://oro_test:oro_test@[::1]:55432/${db}`).ok, true);
  for (const bad of [
    `postgres://oro_test:oro_test@localhost:55432/${db}`,
    `postgres://oro_test:oro_test@127.0.0.1:55432/oro_a2_test`,
    `postgres://oro_test:oro_test@127.0.0.1:55432/a2_${"a".repeat(31)}`,
    `postgres://oro_test:oro_test@127.0.0.1:55432/a2_${"a".repeat(32)}x`,
    `postgres://oro_test:oro_test@10.0.0.8:55432/${db}`,
    `postgres://oro_test:oro_test@ep-floral-hill-a7fyjkwf.ap-southeast-2.aws.neon.tech/${db}`,
    `postgres://oro_test:oro_test@localhost.neon.tech:55432/${db}`,
    `postgres://oro_test:oro_test@127.0.0.1:55432/${db}?branch=${testBranchId}`,
    `postgres://oro_test:oro_test@127.0.0.1:55432/neondb`,
  ]) assert.equal(isolatedLocalUrlShape(bad).ok, false, bad);
});

test("production and Vercel environments hard-block the isolated facility", async () => {
  assert.equal(isolatedLocalRuntimeBlocked({ NODE_ENV: "production" }), true);
  assert.equal(isolatedLocalRuntimeBlocked({ VERCEL: "1" }), true);
  assert.equal(isolatedLocalRuntimeBlocked({ VERCEL_ENV: "preview" }), true);
  assert.equal(isolatedLocalRuntimeBlocked({ NODE_ENV: "development" }), false);
  const query = async () => { throw new Error("query should not run"); };
  assert.equal(await admitIsolatedLocalPg(good, query as never, { NODE_ENV: "production" }), false);
  assert.equal(await admitIsolatedLocalPg(good, query as never, { VERCEL_ENV: "production" }), false);
  assert.equal(isolatedWorkflowWriterUrl({
    NODE_ENV: "production",
    PLATFORM_WORKFLOW_RUNTIME_ENABLED: "1",
    PLATFORM_WORKFLOW_LEGACY_FENCE_REQUIRED: "1",
    WORKFLOW_DATABASE_URL: good,
  }), null);
});

test("forged branch strings and neon hosts never become an isolated writer URL", () => {
  const env = { PLATFORM_WORKFLOW_RUNTIME_ENABLED: "1", PLATFORM_WORKFLOW_LEGACY_FENCE_REQUIRED: "1", NODE_ENV: "test" };
  assert.equal(isolatedWorkflowWriterUrl({ ...env, WORKFLOW_DATABASE_URL: good }), good);
  for (const bad of [
    good.replace("127.0.0.1", "localhost"),
    good.replace(db, "local-isolated"),
    good.replace("oro_workflow_writer", "oro_test"),
    `postgres://oro_workflow_writer:fixture@ep-floral-hill-a7fyjkwf.ap-southeast-2.aws.neon.tech/${db}`,
  ]) {
    assert.equal(isolatedWorkflowWriterUrl({ ...env, WORKFLOW_DATABASE_URL: bad }), null, bad);
    assert.equal(workflowWriterUrl({ ...env, WORKFLOW_DATABASE_URL: bad }), null, bad);
  }
  assert.equal(workflowWriterUrl({ ...env, WORKFLOW_DATABASE_URL: `${good}?sslmode=verify-full` }), null);
});

test("openBillingQuery refuses production isolated URLs and forged local names without connecting as the test branch", async () => {
  const previous = { url: process.env.PLATFORM_DATABASE_URL, node: process.env.NODE_ENV, vercel: process.env.VERCEL_ENV };
  try {
    process.env.PLATFORM_DATABASE_URL = good;
    Object.assign(process.env, { NODE_ENV: "production" });
    assert.equal(await openBillingQuery(), null);
    Object.assign(process.env, { NODE_ENV: "test" });
    process.env.VERCEL_ENV = "preview";
    assert.equal(await openBillingQuery(), null);
    delete process.env.VERCEL_ENV;
    process.env.PLATFORM_DATABASE_URL = `postgres://oro_test:oro_test@127.0.0.1:55432/local-isolated-x`;
    const opened = await openBillingQuery();
    assert.notEqual(opened?.branch, testBranchId);
  } finally {
    if (previous.url === undefined) delete process.env.PLATFORM_DATABASE_URL; else process.env.PLATFORM_DATABASE_URL = previous.url;
    if (previous.node === undefined) delete (process.env as { NODE_ENV?: string }).NODE_ENV; else Object.assign(process.env, { NODE_ENV: previous.node });
    if (previous.vercel === undefined) delete process.env.VERCEL_ENV; else process.env.VERCEL_ENV = previous.vercel;
  }
});
