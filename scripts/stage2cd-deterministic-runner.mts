/**
 * Deterministic Stage 2C+D execution runner. Default-OFF.
 * Owner session cookie is read only from STAGE2CD_OWNER_SESSION_COOKIE.
 * `--cookie` and other argv secrets are rejected. Cookie values are never printed.
 * Live execution remains HOLD / UNAPPROVED.
 */
import { argvContainsSecret, runDeterministicStage2cdSession, STAGE2CD_BASE_URL_ENV, STAGE2CD_OWNER_SESSION_COOKIE_ENV } from "@/lib/platform/gmail-production/deterministic-runner";
import { SESSION_COOKIE } from "@/lib/auth/session";

function arg(name: string): string {
  const index = process.argv.indexOf(name);
  if (index < 0) return "";
  return String(process.argv[index + 1] ?? "").trim();
}

function refuse(reason: string): never {
  console.error(JSON.stringify({ ok: false, reason, note: "UNAPPROVED — offline ready only" }));
  process.exit(2);
}

if (!process.argv.includes("--run")) {
  console.log(JSON.stringify({
    ok: true,
    skipped: true,
    reason: "default_off",
    note: "UNAPPROVED — offline ready only. Deterministic runner does nothing unless --run is passed.",
  }, null, 2));
  process.exit(0);
}

if (argvContainsSecret(process.argv) || process.argv.includes("--cookie")) refuse("argv_secret_rejected");
if (!process.argv.includes("--authorize-stage2cd-deterministic-runner")) refuse("cli_authorization_required");

const baseUrl = (process.env[STAGE2CD_BASE_URL_ENV] ?? "").trim().replace(/\/$/, "");
if (!baseUrl) refuse("base_url_required");
const cookie = (process.env[STAGE2CD_OWNER_SESSION_COOKIE_ENV] ?? "").trim();
if (!cookie) refuse("owner_cookie_env_required");

const sessionId = arg("--session-id");
const sessionDeadline = arg("--session-deadline");
const brands = (arg("--brands") || "emoro,emporo").split(",").map((value) => value.trim()).filter(Boolean);
if (!sessionId || !sessionDeadline) refuse("session_required");

const plans = brands.map((business) => {
  if (business === "emoro") {
    return {
      business: "emoro" as const,
      jobId: "stage2cd-session-emoro",
      invoiceNumber: "TEST_INV_S921",
      orgId: "oro",
      sessionId,
      sessionDeadline,
    };
  }
  if (business === "emporo") {
    return {
      business: "emporo" as const,
      jobId: "stage2cd-session-emporo",
      invoiceNumber: "TEST_INV_S922",
      orgId: "oro",
      sessionId,
      sessionDeadline,
    };
  }
  refuse("brand_mismatch");
});

const receipt = await runDeterministicStage2cdSession({
  env: process.env,
  argv: process.argv,
  brands: plans,
  deps: {
    now: () => Date.now(),
    sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
    log: (line) => console.log(line),
    fetchJson: async ({ method, path, body, cookie: ownerCookie }) => {
      const response = await fetch(`${baseUrl}${path}`, {
        method,
        headers: {
          "content-type": "application/json",
          cookie: `${SESSION_COOKIE}=${ownerCookie}`,
        },
        body: body ? JSON.stringify(body) : undefined,
      });
      const json = await response.json().catch(() => ({})) as Record<string, unknown>;
      return { status: response.status, body: json };
    },
  },
});

console.log(JSON.stringify(receipt, null, 2));
process.exit(receipt.ok ? 0 : 1);
void STAGE2CD_OWNER_SESSION_COOKIE_ENV;
