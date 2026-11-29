import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { beginGoogleSignIn, finishGoogleSignIn } from "@/lib/auth/google";
import {
  DRIVE_CONSENT_COOKIE,
  DRIVE_CONSENT_EMAIL,
  DRIVE_CONSENT_REDIRECT,
  DRIVE_CONSENT_SCOPE,
  DOCUMENTS_SCOPE,
  DRIVE_FILE_SCOPE,
  NEXT_REFRESH_ENV,
  beginDriveConsent,
  finishDriveConsent,
  readDriveConsentState,
  saveNextRefreshToken,
} from "@/lib/auth/drive-consent";
import { SESSION_COOKIE, signSession } from "@/lib/auth/session";

const previous = {
  id: process.env.GOOGLE_CLIENT_ID,
  secret: process.env.GOOGLE_CLIENT_SECRET,
  session: process.env.INTERNAL_SESSION_SECRET,
  allow: process.env.INTERNAL_ALLOWED_EMAILS,
  enabled: process.env.DRIVE_CONSENT_ENABLED,
  vercel: process.env.VERCEL_API_TOKEN,
  project: process.env.VERCEL_PROJECT_ID,
  team: process.env.VERCEL_ORG_ID,
};

function useEnv() {
  process.env.GOOGLE_CLIENT_ID = "test-client";
  process.env.GOOGLE_CLIENT_SECRET = "test-secret-value";
  process.env.INTERNAL_SESSION_SECRET = "test-session-secret";
  process.env.INTERNAL_ALLOWED_EMAILS = "pat.z@orosvc.com, worker@orosvc.com";
  process.env.DRIVE_CONSENT_ENABLED = "1";
  process.env.VERCEL_API_TOKEN = "vercel-token";
  process.env.VERCEL_PROJECT_ID = "prj_test";
  process.env.VERCEL_ORG_ID = "team_test";
}

function restoreEnv() {
  for (const [key, value] of Object.entries({
    GOOGLE_CLIENT_ID: previous.id,
    GOOGLE_CLIENT_SECRET: previous.secret,
    INTERNAL_SESSION_SECRET: previous.session,
    INTERNAL_ALLOWED_EMAILS: previous.allow,
    DRIVE_CONSENT_ENABLED: previous.enabled,
    VERCEL_API_TOKEN: previous.vercel,
    VERCEL_PROJECT_ID: previous.project,
    VERCEL_ORG_ID: previous.team,
  })) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
}

test("staff Google sign-in stays openid email and does not mint a Drive token", async () => {
  useEnv();
  try {
    const started = await beginGoogleSignIn(new Request("https://www.orosvc.com/internal/auth/google"));
    const location = new URL(started.headers.get("location") ?? "");
    assert.equal(location.searchParams.get("scope"), "openid email");
    assert.equal(location.searchParams.get("prompt"), "select_account");
    assert.equal(location.searchParams.get("redirect_uri"), "https://www.orosvc.com/internal/auth/google/callback");
    assert.equal(location.searchParams.get("access_type"), null);
    assert.equal(location.searchParams.get("login_hint"), null);
    assert.equal((location.searchParams.get("scope") ?? "").includes("drive.file"), false);

    const driveState = (await beginDriveConsent(await patRequest("https://www.orosvc.com/internal/drive-consent"))).headers.get("location");
    const state = new URL(driveState ?? "").searchParams.get("state") ?? "";
    const login = await finishGoogleSignIn(new Request(`https://www.orosvc.com/internal/auth/google/callback?code=valid-code&state=${encodeURIComponent(state)}`));
    assert.equal(login.status, 302);
    assert.match(login.headers.get("location") ?? "", /\/internal\/login\?error=state/);
    assert.equal((login.headers.get("location") ?? "").includes("OK"), false);
  } finally {
    restoreEnv();
  }
});

test("drive consent uses the existing callback, both scopes, and stores only the next env var", async () => {
  useEnv();
  const logs: string[] = [];
  const original = console.error;
  console.error = (...args: unknown[]) => {
    logs.push(args.map((item) => String(item)).join(" "));
  };
  try {
    process.env.DRIVE_CONSENT_ENABLED = "0";
    const hidden = await beginDriveConsent(await patRequest("https://www.orosvc.com/internal/drive-consent"));
    assert.equal(hidden.status, 404);
    process.env.DRIVE_CONSENT_ENABLED = "1";

    const started = await beginDriveConsent(await patRequest("https://preview.example/internal/drive-consent"));
    const location = new URL(started.headers.get("location") ?? "");
    assert.equal(location.searchParams.get("redirect_uri"), DRIVE_CONSENT_REDIRECT);
    assert.equal(location.searchParams.get("scope"), DRIVE_CONSENT_SCOPE);
    assert.match(DRIVE_CONSENT_SCOPE, /auth\/drive\.file/);
    assert.match(DRIVE_CONSENT_SCOPE, /auth\/documents/);
    assert.equal(location.searchParams.get("access_type"), "offline");
    assert.equal(location.searchParams.get("prompt"), "consent");
    assert.equal(location.searchParams.get("login_hint"), DRIVE_CONSENT_EMAIL);
    const state = location.searchParams.get("state") ?? "";
    const opened = await readDriveConsentState(state);
    assert.equal(opened !== null, true);
    const consentCookie = started.headers.getSetCookie().find((cookie) => cookie.startsWith(`${DRIVE_CONSENT_COOKIE}=`)) ?? "";
    assert.match(consentCookie, /HttpOnly/i);
    const session = await signSession(DRIVE_CONSENT_EMAIL);
    const cookie = `${SESSION_COOKIE}=${encodeURIComponent(session)}; ${DRIVE_CONSENT_COOKIE}=${opened?.id}`;

    const calls: { url: string; method: string; body: string }[] = [];
    const fetchImpl: typeof fetch = async (input, init) => {
      const url = String(input);
      const raw = init?.body;
      const body = typeof raw === "string" ? raw : raw instanceof URLSearchParams ? raw.toString() : "";
      calls.push({ url, method: init?.method ?? "GET", body });
      if (url.includes("oauth2.googleapis.com/token")) {
        return new Response(JSON.stringify({
          refresh_token: "REFRESH-SECRET-VALUE",
          id_token: "not-a-real-id-token",
          scope: `${DRIVE_FILE_SCOPE} ${DOCUMENTS_SCOPE} openid email`,
        }), { status: 200 });
      }
      const parsed = JSON.parse(body) as { key?: string; value?: string; type?: string };
      assert.equal(parsed.key, NEXT_REFRESH_ENV);
      assert.notEqual(parsed.key, "GOOGLE_DRIVE_REFRESH_TOKEN");
      assert.equal(parsed.type, "sensitive");
      return new Response("{}", { status: 201 });
    };

    const done = await finishDriveConsent(
      new Request(`https://www.orosvc.com/internal/auth/google/callback?code=AUTH-CODE-SECRET&state=${encodeURIComponent(state)}`, { headers: { cookie } }),
      { fetch: fetchImpl, verify: async () => ({ ok: true, email: DRIVE_CONSENT_EMAIL, name: "Pat" }) },
    );
    const page = await done.text();
    assert.equal(done.status, 200);
    assert.match(page, /^OK\ndrive\.file\ndocuments/);
    assert.equal(page.includes("REFRESH-SECRET-VALUE"), false);
    assert.equal(page.includes("AUTH-CODE-SECRET"), false);
    assert.equal(done.headers.getSetCookie().some((item) => item.startsWith(`${SESSION_COOKIE}=`) && item.includes("Max-Age=1209600")), false);
    assert.equal(calls.some((call) => call.url.includes("oauth2.googleapis.com/token") && call.body.includes(`redirect_uri=${encodeURIComponent(DRIVE_CONSENT_REDIRECT)}`)), true);
    assert.equal(calls.some((call) => call.method === "POST" && call.url.includes("/env?") && call.body.includes(NEXT_REFRESH_ENV)), true);
    assert.equal(logs.join("\n").includes("REFRESH-SECRET-VALUE"), false);

    const again = await finishDriveConsent(
      new Request(`https://www.orosvc.com/internal/auth/google/callback?code=AUTH-CODE-SECRET&state=${encodeURIComponent(state)}`, { headers: { cookie } }),
      { fetch: fetchImpl, verify: async () => ({ ok: true, email: DRIVE_CONSENT_EMAIL, name: "Pat" }) },
    );
    assert.equal(again.status, 400);
    assert.equal((await again.text()).includes("REFRESH-SECRET-VALUE"), false);

    const second = await consentRequest();
    const wrongAccount = await finishDriveConsent(second.request, {
      fetch: fetchImpl,
      verify: async () => ({ ok: true, email: "worker@orosvc.com", name: "Worker" }),
    });
    assert.equal(wrongAccount.status, 403);
    assert.equal((await wrongAccount.text()).includes("REFRESH-SECRET-VALUE"), false);
  } finally {
    console.error = original;
    restoreEnv();
  }
});

test("a missing Drive scope is refused and an existing next env var is updated in place", async () => {
  useEnv();
  try {
    const narrowed = await consentRequest();
    const narrow: typeof fetch = async (input) => {
      if (String(input).includes("oauth2.googleapis.com/token")) {
        return new Response(JSON.stringify({ refresh_token: "REFRESH-SECRET-VALUE", id_token: "id-token-value-long-enough", scope: DRIVE_FILE_SCOPE }), { status: 200 });
      }
      throw new Error("vercel should not be called");
    };
    const missing = await finishDriveConsent(narrowed.request, {
      fetch: narrow,
      verify: async () => ({ ok: true, email: DRIVE_CONSENT_EMAIL, name: "Pat" }),
    });
    assert.equal(missing.status, 502);
    assert.match(await missing.text(), /both Drive scopes/);

    const patched: string[] = [];
    const saved = await saveNextRefreshToken("REFRESH-SECRET-VALUE", async (input, init) => {
      const url = String(input);
      if (init?.method === "POST") return new Response("exists", { status: 400 });
      if (init?.method === "PATCH") {
        patched.push(url);
        const body = JSON.parse(String(init.body)) as { key?: string };
        assert.equal(body.key, undefined);
        return new Response("{}", { status: 200 });
      }
      return new Response(JSON.stringify({ envs: [
        { id: "live-id", key: "GOOGLE_DRIVE_REFRESH_TOKEN" },
        { id: "next-id", key: NEXT_REFRESH_ENV },
      ] }), { status: 200 });
    });
    assert.equal(saved.ok, true);
    assert.equal(patched.length, 1);
    assert.match(patched[0] ?? "", /next-id/);
    assert.equal((patched[0] ?? "").includes("live-id"), false);
  } finally {
    restoreEnv();
  }
});

test("the callback follows Drive consent only when that state verifies", async () => {
  useEnv();
  const original = globalThis.fetch;
  globalThis.fetch = (async () => new Response("{}", { status: 500 })) as typeof fetch;
  try {
    const { handleInternalGoogleCallback } = await import("@/app/internal/auth/google/callback/route");
    const started = await beginDriveConsent(await patRequest("https://www.orosvc.com/internal/drive-consent"));
    const state = new URL(started.headers.get("location") ?? "").searchParams.get("state") ?? "";
    const opened = await readDriveConsentState(state);
    const session = await signSession(DRIVE_CONSENT_EMAIL);
    const request = new Request(`https://www.orosvc.com/internal/auth/google/callback?code=AUTH-CODE-SECRET&state=${encodeURIComponent(state)}`, {
      headers: { cookie: `${SESSION_COOKIE}=${encodeURIComponent(session)}; ${DRIVE_CONSENT_COOKIE}=${opened?.id}` },
    });
    process.env.DRIVE_CONSENT_ENABLED = "0";
    const login = await handleInternalGoogleCallback(request);
    assert.match(login.headers.get("location") ?? "", /error=state/);
    process.env.DRIVE_CONSENT_ENABLED = "1";
    const consent = await handleInternalGoogleCallback(request);
    assert.equal(consent.status, 502);
    assert.equal((consent.headers.get("location") ?? "").includes("/internal/login"), false);
    assert.equal((await consent.text()).includes("AUTH-CODE-SECRET"), false);
  } finally {
    globalThis.fetch = original;
    restoreEnv();
  }
});

test("the local consent script requests both scopes and does not print the token", () => {
  const source = readFileSync(new URL("../scripts/google-drive-consent.mjs", import.meta.url), "utf8");
  assert.match(source, /https:\/\/www\.googleapis\.com\/auth\/drive\.file https:\/\/www\.googleapis\.com\/auth\/documents/);
  assert.match(source, /mode: 0o600/);
  assert.match(source, /chmodSync\(file, 0o600\)/);
  assert.equal(source.includes("console.log(json.refresh_token)"), false);
});

async function patRequest(url: string): Promise<Request> {
  const session = await signSession(DRIVE_CONSENT_EMAIL);
  return new Request(url, { headers: { cookie: `${SESSION_COOKIE}=${encodeURIComponent(session)}` } });
}

async function consentRequest(): Promise<{ request: Request }> {
  const started = await beginDriveConsent(await patRequest("https://www.orosvc.com/internal/drive-consent"));
  const state = new URL(started.headers.get("location") ?? "").searchParams.get("state") ?? "";
  const opened = await readDriveConsentState(state);
  const session = await signSession(DRIVE_CONSENT_EMAIL);
  return {
    request: new Request(`https://www.orosvc.com/internal/auth/google/callback?code=AUTH-CODE-SECRET&state=${encodeURIComponent(state)}`, {
      headers: { cookie: `${SESSION_COOKIE}=${encodeURIComponent(session)}; ${DRIVE_CONSENT_COOKIE}=${opened?.id}` },
    }),
  };
}
