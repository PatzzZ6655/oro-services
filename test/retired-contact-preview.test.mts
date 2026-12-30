import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { JOBS_COOKIE, signJobsSession } from "@/lib/jobs-app/session";

test("retired contact preview rejects authenticated GET and POST without provider calls, even with legacy live flags", async t => {
  const keys = ["JOBS_ALLOWED_EMAILS", "JOBS_SESSION_SECRET", "CONTACTS_SYNC_LIVE", "CONTACTS_AUTOSAVE_LIVE", "NOTION_TOKEN", "PLATFORM_NEON_ONLY"];
  const prior = Object.fromEntries(keys.map(k => [k, process.env[k]]));
  const oldFetch = globalThis.fetch;
  let calls = 0;
  globalThis.fetch = async () => { calls++; throw Error("provider must not be called"); };
  try {
    Object.assign(process.env, { JOBS_ALLOWED_EMAILS: "test@example.test", JOBS_SESSION_SECRET: "synthetic-fixture-secret-at-least-32", CONTACTS_SYNC_LIVE: "1", CONTACTS_AUTOSAVE_LIVE: "1", NOTION_TOKEN: "synthetic", PLATFORM_NEON_ONLY: "1" });
    t.mock.module("next/server.js", { namedExports: { connection: async () => {} } });
    const { GET, POST } = await import("@/app/jobs/api/contacts-preview/route");
    const cookie = `${JOBS_COOKIE}=${encodeURIComponent(await signJobsSession("test@example.test"))}`;
    const url = "http://localhost:3000/jobs/api/contacts-preview";
    assert.equal((await GET(new Request(url))).status, 401);
    assert.equal((await GET(new Request(url, { headers: { cookie, origin: "https://elsewhere.example" } }))).status, 403);
    const get = await GET(new Request(url, { headers: { cookie } }));
    assert.equal(get.status, 410);
    assert.match(get.headers.get("cache-control") ?? "", /no-store/);
    const post = await POST(new Request(url, { method: "POST", headers: { cookie }, body: JSON.stringify({ confirm: true, notionId: "a".repeat(32) }) }));
    assert.equal(post.status, 410);
    assert.equal((await post.json()).ok, false);
    assert.equal(calls, 0);
  } finally {
    globalThis.fetch = oldFetch;
    for (const k of keys) { if (prior[k] === undefined) delete process.env[k]; else process.env[k] = prior[k]; }
  }
});

test("Neon-only legacy staff save is blocked before any body, database or directory access", async t => {
  const prior = process.env.PLATFORM_NEON_ONLY;
  process.env.PLATFORM_NEON_ONLY = "1";
  let calls = 0;
  const oldFetch = globalThis.fetch;
  globalThis.fetch = async () => { calls++; throw Error("provider must not be called"); };
  try {
    t.mock.module("next/server.js", { namedExports: { connection: async () => {} } });
    t.mock.module(new URL("../src/lib/auth/current.ts", import.meta.url).href, { namedExports: { currentUser: async () => ({ email: "fixture@example.test" }) } });
    const { POST } = await import("@/app/internal/platform/contacts/save/route");
    const result = await POST(new Request("http://localhost:3000/internal/platform/contacts/save", { method: "POST", body: "not json" }));
    assert.equal(result.status, 410);
    assert.equal(calls, 0);
  } finally {
    globalThis.fetch = oldFetch;
    if (prior === undefined) delete process.env.PLATFORM_NEON_ONLY; else process.env.PLATFORM_NEON_ONLY = prior;
  }
});

test("old bookmark redirects and directory-only mode keeps lookup, not manual save or Notion preview", () => {
  const page = readFileSync(new URL("../src/app/jobs/contacts/page.tsx", import.meta.url), "utf8");
  const nav = readFileSync(new URL("../src/components/jobs/desk-nav.tsx", import.meta.url), "utf8");
  const directory = readFileSync(new URL("../src/app/internal/(portal)/platform/contacts/page.tsx", import.meta.url), "utf8");
  const screen = readFileSync(new URL("../src/components/platform/contacts.tsx", import.meta.url), "utf8");
  assert.ok(page.includes('redirect("/jobs/list")'));
  assert.doesNotMatch(nav, /\/jobs\/contacts/);
  assert.match(directory, /directoryOnly = neonOnlyOn\(\)/);
  assert.match(directory, /directoryOnly[\s\S]+?jobs: \[\][\s\S]+?: await loadContactPreview\(\)/);
  assert.match(screen, /<PhoneFind \/>/);
  assert.match(screen, /directoryOnly \? <p[\s\S]+?: <>/);
});
