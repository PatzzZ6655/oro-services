import assert from "node:assert/strict";
import test from "node:test";
import { applySlice, googleErrorMessage, isEtagMismatch, runContactWrites, shouldRetry, updateUrlWithoutMemberships } from "@/lib/platform/contacts/apply-run";
import type { CleanupWrite } from "@/lib/platform/contacts/cleanup";

const update: CleanupWrite = {
  method: "PATCH",
  action: "reformat",
  displayName: "Elizabeth Lowther",
  url: "https://people.googleapis.com/v1/people/elizabeth:updateContact?updatePersonFields=names,organizations,memberships",
  body: {
    names: [{ givenName: "Elizabeth", familyName: "Lowther" }],
    organizations: [{ name: "Tap" }],
    memberships: [{ contactGroupMembership: { contactGroupResourceName: "contactGroups/pending/ORO%20Tenants" } }],
  },
};

function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

test("an update reads the contact, sends that etag, and adds the label separately", async () => {
  const calls: { url: string; method: string; body: string }[] = [];
  const fetchImpl: typeof fetch = async (input, init) => {
    const url = String(input);
    calls.push({ url, method: init?.method ?? "GET", body: typeof init?.body === "string" ? init.body : "" });
    if (url.includes("personFields=")) return json(200, { resourceName: "people/elizabeth", etag: "etag-1", memberships: [] });
    if (url.includes(":updateContact")) return json(200, { etag: "etag-2" });
    if (url.includes("members:modify")) return json(200, {});
    return json(404, { error: { message: "missing" } });
  };
  const result = await runContactWrites({
    writes: [update],
    groups: { "ORO Tenants": "contactGroups/tenants" },
    gapMs: 0,
    token: "token",
    fetchImpl,
  });
  assert.equal(result.written, 1);
  assert.equal(result.failed, 0);
  assert.match(calls[0]?.url ?? "", /people\/elizabeth\?personFields=names,organizations,phoneNumbers,emailAddresses,biographies,memberships,metadata/);
  const patch = calls.find((call) => call.url.includes(":updateContact"));
  assert.equal(updateUrlWithoutMemberships(update.url).includes("memberships"), false);
  assert.equal(patch?.url.includes("memberships"), false);
  assert.match(patch?.body ?? "", /"etag":"etag-1"/);
  assert.equal((patch?.body ?? "").includes("memberships"), false);
  const label = calls.find((call) => call.url.includes("members:modify"));
  assert.equal(label?.url, "https://people.googleapis.com/v1/contactGroups/tenants/members:modify");
  assert.match(label?.body ?? "", /people\/elizabeth/);
});

test("an etag mismatch is fetched once more and not treated as a validation retry loop", async () => {
  let reads = 0;
  const etags: string[] = [];
  const fetchImpl: typeof fetch = async (input, init) => {
    const url = String(input);
    if (url.includes("personFields=")) {
      reads += 1;
      return json(200, { etag: reads === 1 ? "old" : "new", memberships: [{ contactGroupMembership: { contactGroupResourceName: "contactGroups/tenants" } }] });
    }
    const body = JSON.parse(String(init?.body)) as { etag: string };
    etags.push(body.etag);
    if (body.etag === "old") return json(400, { error: { message: "Request person.etag is different than the current person.etag." } });
    return json(200, {});
  };
  const result = await runContactWrites({ writes: [update], groups: { "ORO Tenants": "contactGroups/tenants" }, gapMs: 0, token: "token", fetchImpl });
  assert.equal(result.results[0]?.ok, true);
  assert.equal(reads, 2);
  assert.deepEqual(etags, ["old", "new"]);
  assert.equal(result.results[0]?.attempts && result.results[0].attempts >= 2, true);
  assert.equal(isEtagMismatch(400, "Request person.etag is different than the current person.etag."), true);
  assert.equal(shouldRetry(400, 1), false);
});

test("rate limits are retried and validation errors are not", async () => {
  const create: CleanupWrite = { method: "POST", action: "backfill", displayName: "Michael Dhason", url: "https://people.googleapis.com/v1/people:createContact", body: { names: [{ givenName: "Michael", familyName: "Dhason" }] } };
  let creates = 0;
  const delays: number[] = [];
  const fetchImpl: typeof fetch = async (input) => {
    if (String(input).includes("createContact")) {
      creates += 1;
      if (creates < 3) return json(429, { error: { message: "Quota exceeded." } });
      return json(200, { resourceName: "people/new" });
    }
    return json(500, { error: { message: "backend" } });
  };
  const ok = await runContactWrites({
    writes: [create],
    gapMs: 0,
    token: "token",
    fetchImpl,
    sleep: async (ms) => { delays.push(ms); },
  });
  assert.equal(ok.results[0]?.ok, true);
  assert.equal(ok.results[0]?.attempts, 3);
  assert.deepEqual(delays, [400, 800]);
  assert.equal(ok.results[0]?.message, "");

  let invalid = 0;
  const rejected = await runContactWrites({
    writes: [create],
    gapMs: 0,
    token: "token",
    fetchImpl: async () => {
      invalid += 1;
      return json(400, { error: { message: "Invalid person data." } });
    },
    sleep: async () => { throw new Error("validation errors are not retried"); },
  });
  assert.equal(invalid, 1);
  assert.equal(rejected.results[0]?.ok, false);
  assert.equal(rejected.results[0]?.status, 400);
  assert.equal(rejected.results[0]?.message, "Invalid person data.");
  assert.equal(rejected.failed, 1);
  assert.equal(googleErrorMessage({ error: { message: "Quota exceeded." } }, 429), "Quota exceeded.");
  assert.equal(shouldRetry(429, 1), true);
  assert.equal(shouldRetry(503, 2), true);
  assert.equal(shouldRetry(503, 3), false);
  assert.equal(shouldRetry(400, 1), false);
});

test("a call writes one page and reports how many remain", () => {
  const window = applySlice(124, 0, undefined);
  assert.equal(window.end - window.start, 12);
  assert.equal(window.remaining, 112);
  const next = applySlice(124, 12, 20);
  assert.equal(next.end - next.start, 20);
  assert.equal(next.remaining, 92);
  const capped = applySlice(124, 0, 100);
  assert.equal(capped.end - capped.start, 20);
});
