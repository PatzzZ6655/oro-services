import assert from "node:assert/strict";
import test from "node:test";
import { loadPhotoBook, photoJobId } from "@/lib/jobs-app/photo-drive";
import { JOBS_COOKIE, signJobsSession } from "@/lib/jobs-app/session";

const plain = "42691037f9ca81088198eee20eec5c6a";
const hyphenated = "42691037-f9ca-8108-8198-eee20eec5c6a";

const book = {
  version: 1,
  business: "emoro",
  jobId: plain,
  title: "Vanity",
  issues: [
    {
      id: "issue-ensuite",
      level: "Ground Floor",
      area: "Ensuite",
      note: "vanity tap cartridge",
      angles: [{ id: "angle-ensuite", beforeId: "beforefile1", afterId: "afterfile1" }],
      collageId: "",
    },
  ],
};

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

test("a hyphenated job id and a plain job id find the same photo folder", async () => {
  const previous = {
    id: process.env.GOOGLE_CLIENT_ID,
    secret: process.env.GOOGLE_CLIENT_SECRET,
    refresh: process.env.GOOGLE_DRIVE_REFRESH_TOKEN,
  };
  process.env.GOOGLE_CLIENT_ID = "client";
  process.env.GOOGLE_CLIENT_SECRET = "secret";
  process.env.GOOGLE_DRIVE_REFRESH_TOKEN = "refresh-token-value-long";
  const queries: string[] = [];
  const created: string[] = [];
  const original = globalThis.fetch;
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    if (url.includes("oauth2.googleapis.com")) return json({ access_token: "token" });
    if (init?.method === "POST") {
      created.push(String(init.body));
      return json({ id: "new-folder" });
    }
    const query = new URL(url).searchParams.get("q") ?? "";
    queries.push(query);
    if (query.includes(`oroJobId' and value='${plain}'`)) return json({ files: [{ id: "folder-1" }] });
    if (query.includes("before-after.json")) return json({ files: [{ id: "book-1" }] });
    if (url.includes("/files/book-1")) return json(book);
    return json({ files: [] });
  }) as typeof fetch;
  try {
    assert.equal(photoJobId(hyphenated), plain);
    assert.equal(photoJobId(plain), plain);
    const fromHyphen = await loadPhotoBook("emoro", hyphenated, "Vanity");
    const fromPlain = await loadPhotoBook("emoro", plain, "Vanity");
    assert.equal(fromHyphen.issues[0]?.note, "vanity tap cartridge");
    assert.equal(fromPlain.issues[0]?.note, "vanity tap cartridge");
    const lookups = queries.filter((query) => query.includes("oroJobId"));
    assert.equal(lookups.length, 2);
    assert.equal(lookups.every((query) => query.includes(plain) && !query.includes(hyphenated)), true);
    assert.equal(created.some((body) => body.includes(hyphenated)), false);
  } finally {
    globalThis.fetch = original;
    for (const [key, value] of Object.entries({
      GOOGLE_CLIENT_ID: previous.id,
      GOOGLE_CLIENT_SECRET: previous.secret,
      GOOGLE_DRIVE_REFRESH_TOKEN: previous.refresh,
    })) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
});

test("invoice context returns photo notes for a hyphenated job id", async () => {
  const previous = {
    allowed: process.env.JOBS_ALLOWED_EMAILS,
    session: process.env.JOBS_SESSION_SECRET,
    make: process.env.MAKE_NEWJOB_URL,
    today: process.env.MAKE_JOBS_TODAY_URL,
    depart: process.env.MAKE_DEPART_URL,
    leave: process.env.MAKE_LEAVE_URL,
    secret: process.env.MAKE_SHORTCUTS_SECRET,
    id: process.env.GOOGLE_CLIENT_ID,
    googleSecret: process.env.GOOGLE_CLIENT_SECRET,
    refresh: process.env.GOOGLE_DRIVE_REFRESH_TOKEN,
  };
  process.env.JOBS_ALLOWED_EMAILS = "pat.z@orosvc.com";
  process.env.JOBS_SESSION_SECRET = "test-session-secret-value";
  process.env.MAKE_NEWJOB_URL = "http://127.0.0.1:9/new";
  process.env.MAKE_JOBS_TODAY_URL = "http://127.0.0.1:9/today";
  process.env.MAKE_DEPART_URL = "http://127.0.0.1:9/depart";
  process.env.MAKE_LEAVE_URL = "http://127.0.0.1:9/leave";
  process.env.MAKE_SHORTCUTS_SECRET = "test-make-secret";
  process.env.GOOGLE_CLIENT_ID = "client";
  process.env.GOOGLE_CLIENT_SECRET = "secret";
  process.env.GOOGLE_DRIVE_REFRESH_TOKEN = "refresh-token-value-long";
  const original = globalThis.fetch;
  const driveQueries: string[] = [];
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    if (url.includes("oauth2.googleapis.com")) return json({ access_token: "token" });
    if (url.includes("googleapis.com/drive")) {
      const query = new URL(url).searchParams.get("q") ?? "";
      driveQueries.push(query);
      if (query.includes(`oroJobId' and value='${plain}'`)) return json({ files: [{ id: "folder-1" }] });
      if (query.includes("before-after.json")) return json({ files: [{ id: "book-1" }] });
      if (url.includes("/files/book-1")) return json(book);
      return json({ files: [] });
    }
    const body = JSON.parse(String(init?.body)) as { mode?: string };
    assert.equal(body.mode, "invoiceContext");
    return json({
      ok: true,
      brand: "Emoro Building",
      jobId: hyphenated,
      jobTitle: "Vanity",
      customer: { id: "c1", name: "Sam Lee" },
      property: { id: "p1", name: "12 Smith Street" },
      suggestedNumber: "INV-1042",
    });
  }) as typeof fetch;
  try {
    const { POST } = await import("@/app/jobs/api/invoice/route");
    const cookie = `${JOBS_COOKIE}=${encodeURIComponent(await signJobsSession("pat.z@orosvc.com"))}`;
    const response = await POST(
      new Request("http://localhost:3000/jobs/api/invoice", {
        method: "POST",
        headers: { origin: "http://localhost:3000", cookie, "content-type": "application/json" },
        body: JSON.stringify({ mode: "invoiceContext", business: "emoro", type: "general", jobId: hyphenated }),
      }),
    );
    const payload = (await response.json()) as { photoNotes?: string };
    assert.equal(response.status, 200);
    assert.match(payload.photoNotes ?? "", /Ground Floor · Ensuite/);
    assert.match(payload.photoNotes ?? "", /vanity tap cartridge/);
    assert.match(payload.photoNotes ?? "", /After: photo on file/);
    assert.equal(driveQueries.some((query) => query.includes(plain)), true);
    assert.equal(driveQueries.some((query) => query.includes(hyphenated)), false);
  } finally {
    globalThis.fetch = original;
    for (const [key, value] of Object.entries({
      JOBS_ALLOWED_EMAILS: previous.allowed,
      JOBS_SESSION_SECRET: previous.session,
      MAKE_NEWJOB_URL: previous.make,
      MAKE_JOBS_TODAY_URL: previous.today,
      MAKE_DEPART_URL: previous.depart,
      MAKE_LEAVE_URL: previous.leave,
      MAKE_SHORTCUTS_SECRET: previous.secret,
      GOOGLE_CLIENT_ID: previous.id,
      GOOGLE_CLIENT_SECRET: previous.googleSecret,
      GOOGLE_DRIVE_REFRESH_TOKEN: previous.refresh,
    })) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
});
