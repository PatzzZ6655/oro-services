import assert from "node:assert/strict";
import test from "node:test";
import { applySlice, etagOf, googleErrorMessage, isEtagMismatch, runContactWrites, shouldRetry, updateUrlWithoutMemberships } from "@/lib/platform/contacts/apply-run";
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

test("updateContact uses the top-level person etag, not the source etag", async () => {
  assert.equal(etagOf({ etag: "person-etag", metadata: { sources: [{ type: "CONTACT", etag: "source-etag" }] } }), "person-etag");
  assert.equal(etagOf({ metadata: { sources: [{ type: "CONTACT", etag: "source-etag" }] } }), "source-etag");
  const sent: string[] = [];
  const fetchImpl: typeof fetch = async (input, init) => {
    const url = String(input);
    if (url.includes("personFields=")) {
      return json(200, { etag: "person-etag", organizations: [{ name: "Tap", metadata: { primary: true } }], metadata: { sources: [{ type: "CONTACT", etag: "source-etag" }] }, memberships: [{ contactGroupMembership: { contactGroupResourceName: "contactGroups/tenants" } }] });
    }
    sent.push(typeof init?.body === "string" ? init.body : "");
    return json(200, {});
  };
  const result = await runContactWrites({ writes: [update], groups: { "ORO Tenants": "contactGroups/tenants" }, gapMs: 0, token: "token", fetchImpl });
  assert.equal(result.results[0]?.ok, true);
  assert.match(sent[0] ?? "", /"etag":"person-etag"/);
  assert.equal((sent[0] ?? "").includes("source-etag"), false);
});

test("an update reads the contact, sends that etag, and adds the label separately", async () => {
  const calls: { url: string; method: string; body: string }[] = [];
  const fetchImpl: typeof fetch = async (input, init) => {
    const url = String(input);
    calls.push({ url, method: init?.method ?? "GET", body: typeof init?.body === "string" ? init.body : "" });
    if (url.includes("personFields=")) return json(200, { resourceName: "people/elizabeth", etag: "etag-1", memberships: [], organizations: [{ name: "Tap", metadata: { primary: true } }], metadata: { sources: [{ type: "CONTACT", etag: "etag-1" }] } });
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
  assert.match(calls[0]?.url ?? "", /sources=READ_SOURCE_TYPE_CONTACT/);
  const patch = calls.find((call) => call.url.includes(":updateContact"));
  assert.match(patch?.body ?? "", /"primary":true/);
  assert.match(calls[0]?.url ?? "", /personFields=names,organizations,phoneNumbers,emailAddresses,biographies,memberships,metadata/);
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
      return json(200, { etag: reads === 1 ? "old" : "new", organizations: [{ name: "", metadata: { primary: false } }, { name: "Tap", title: "Owner", metadata: { primary: true } }], memberships: [{ contactGroupMembership: { contactGroupResourceName: "contactGroups/tenants" } }], metadata: { sources: [{ type: "CONTACT", etag: reads === 1 ? "old" : "new" }] } });
    }
    const body = JSON.parse(String(init?.body)) as { etag: string };
    etags.push(body.etag);
    if (body.etag === "old") return json(400, { error: { message: "Request person.etag is different than the current person.etag." } });
    return json(200, {});
  };
  const result = await runContactWrites({ writes: [update], groups: { "ORO Tenants": "contactGroups/tenants" }, gapMs: 0, token: "token", fetchImpl });
  assert.equal(result.results[0]?.ok, true);
  assert.equal(reads, 3);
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

test("one duplicate is deleted only after its data is on the kept contact", async () => {
  const calls: string[] = [];
  const merge: CleanupWrite = {
    ...update,
    action: "merge",
    extraResourceNames: ["people/osama-1"],
    deleteResourceName: "people/osama-1",
    url: "https://people.googleapis.com/v1/people/osama-2:updateContact?updatePersonFields=names,organizations",
    body: { names: [{ givenName: "Osama", familyName: "Izzeldin" }], organizations: [{ name: "Leak" }] },
  };
  const person = (resource: string, phone: string) => ({
    resourceName: resource,
    etag: "e",
    organizations: [{ name: "Leak", metadata: { primary: true } }],
    phoneNumbers: [{ value: phone }],
    emailAddresses: [{ value: "osama@example.com" }],
    biographies: [{ value: "Note" }],
    memberships: [],
    metadata: { sources: [{ type: "CONTACT", etag: "e" }] },
  });
  const fetchImpl: typeof fetch = async (input, init) => {
    const url = String(input);
    calls.push(`${init?.method ?? "GET"} ${url}`);
    if (url.includes("people/osama-1?")) return json(200, person("people/osama-1", "+61400111000"));
    if (url.includes("personFields=")) return json(200, person("people/osama-2", "+61400111000"));
    if (url.includes(":updateContact")) return json(200, {});
    if (url.includes(":deleteContact")) return json(200, {});
    return json(404, { error: { message: "missing" } });
  };
  const result = await runContactWrites({ writes: [merge], gapMs: 0, token: "token", fetchImpl });
  assert.equal(result.results[0]?.ok, true);
  assert.match(result.results[0]?.message ?? "", /Deleted people\/osama-1/);
  assert.equal(calls.some((call) => call.startsWith("DELETE ") && call.includes("people/osama-1:deleteContact")), true);
  const many: CleanupWrite = { ...merge, extraResourceNames: ["people/a", "people/b"], deleteResourceName: "" };
  const skipped = await runContactWrites({
    writes: [many],
    gapMs: 0,
    token: "token",
    fetchImpl: async (input) => {
      const url = String(input);
      if (url.includes(":deleteContact")) throw new Error("must not delete");
      if (url.includes("personFields=")) return json(200, person("people/osama-2", "+61400111000"));
      return json(200, {});
    },
  });
  assert.equal(skipped.results[0]?.ok, true);
  assert.match(skipped.results[0]?.message ?? "", /more than one duplicate/);
});

test("a saved organization is checked against the primary name and title", async () => {
  const fetchImpl: typeof fetch = async (input) => {
    const url = String(input);
    if (url.includes("personFields=")) {
      return json(200, { etag: "e", organizations: [{ name: "Old", metadata: { primary: true } }], metadata: { sources: [{ type: "CONTACT", etag: "e" }] } });
    }
    return json(200, {});
  };
  const result = await runContactWrites({ writes: [update], groups: { "ORO Tenants": "contactGroups/tenants" }, gapMs: 0, token: "token", fetchImpl });
  assert.equal(result.results[0]?.ok, false);
  assert.equal(result.results[0]?.status, 200);
  assert.equal(result.results[0]?.message, "The organization did not stick.");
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
