/**
 * Deterministic Stage 2C+D execution runner. Default-OFF.
 * Owner session cookie is read only from STAGE2CD_OWNER_SESSION_COOKIE.
 * `--cookie` and other argv secrets are rejected. Cookie values are never printed.
 * Live execution remains HOLD / UNAPPROVED.
 */
import { argvContainsSecret, runDeterministicStage2cdSession, STAGE2CD_BASE_URL_ENV, STAGE2CD_OWNER_SESSION_COOKIE_ENV } from "@/lib/platform/gmail-production/deterministic-runner";
import { SESSION_COOKIE } from "@/lib/auth/session";
import { runScopedSessionFixtureIdentity } from "@/lib/platform/invoices/synthetic-isolation";
import { cliRequestOrigin } from "@/lib/platform/gmail-production/cli-origin";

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

const allowedArgs = new Set(["--run", "--authorize-stage2cd-deterministic-runner", "--session-id", "--run-id", "--brands"]);
for (let i = 2; i < process.argv.length; i += 1) {
  const token = process.argv[i]!;
  if (token.startsWith("--") && !allowedArgs.has(token)) refuse("argv_not_allowlisted");
}
const sessionId = arg("--session-id");
const runId = arg("--run-id");
const brands = (arg("--brands") || "emoro,emporo").split(",").map((value) => value.trim()).filter(Boolean);
if (new Set(brands).size !== brands.length) refuse("brand_duplicate");
if (!sessionId || !runId) refuse("session_required");
try {
  const parsed = new URL(baseUrl);
  if (parsed.protocol !== "https:" && parsed.hostname !== "localhost" && parsed.hostname !== "127.0.0.1") refuse("https_required");
  if (parsed.hostname !== "localhost" && parsed.hostname !== "127.0.0.1" && parsed.hostname !== "www.orosvc.com" && parsed.hostname !== "orosvc.com") {
    refuse("host_not_allowlisted");
  }
} catch {
  refuse("base_url_invalid");
}

const plans = brands.map((business) => {
  if (business !== "emoro" && business !== "emporo") refuse("brand_mismatch");
  const pin = runScopedSessionFixtureIdentity(runId, business);
  return {
    business: business as "emoro" | "emporo",
    jobId: pin.jobId,
    invoiceNumber: pin.invoiceNumber,
    orgId: "oro",
    sessionId,
  };
});

const inFlight = new AbortController();

async function fetchJsonWithTimeout(
  path: string,
  init: RequestInit,
  options: { cancelOnInterrupt?: boolean } = {},
): Promise<{ status: number; body: Record<string, unknown> }> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 30_000);
  const cancelOnInterrupt = options.cancelOnInterrupt !== false;
  const onParentAbort = () => controller.abort();
  if (cancelOnInterrupt && inFlight.signal.aborted) {
    clearTimeout(timer);
    throw new Error("process_interrupted");
  }
  if (cancelOnInterrupt) inFlight.signal.addEventListener("abort", onParentAbort);
  try {
    const response = await fetch(`${baseUrl}${path}`, {
      ...init,
      redirect: "error",
      signal: controller.signal,
    });
    const body = await response.json().catch(() => ({})) as Record<string, unknown>;
    return { status: response.status, body };
  } catch (error) {
    if (error instanceof Error && error.name === "AbortError") {
      throw new Error(cancelOnInterrupt && inFlight.signal.aborted ? "process_interrupted" : "fetch_timeout");
    }
    throw error instanceof Error ? error : new Error("network_error");
  } finally {
    clearTimeout(timer);
    if (cancelOnInterrupt) inFlight.signal.removeEventListener("abort", onParentAbort);
  }
}

let shutdownPromise: Promise<{ status: number; body: Record<string, unknown> }> | null = null;
let closeOnlyCalls = 0;

async function postBackupCloseOnly(): Promise<{ status: number; body: Record<string, unknown> }> {
  if (!shutdownPromise) {
    closeOnlyCalls += 1;
    shutdownPromise = (async () => {
      try {
        return await fetchJsonWithTimeout(`/internal/api/platform/invoice-gmail/watchdog?backupCloseOnly=true&sessionId=${encodeURIComponent(sessionId)}`, {
          method: "POST",
          headers: { cookie: `${SESSION_COOKIE}=${cookie}` },
        }, { cancelOnInterrupt: false });
      } catch (error) {
        console.error(JSON.stringify({ ok: false, reason: "backup_close_only_failed", error: error instanceof Error ? error.message : "fetch_failed" }));
        return { status: 409, body: { ok: false, reason: "backup_close_only_failed" } };
      }
    })();
  }
  return shutdownPromise;
}

async function backupCloseOnlyVerifiedCli(): Promise<boolean> {
  const response = await postBackupCloseOnly();
  const body = response.body;
  const gates = Array.isArray(body.gates) ? body.gates as Array<Record<string, unknown>> : [];
  const brands = gates.map((row) => String(row.business ?? ""));
  const verified = response.status === 200
    && body.ok === true
    && Number(body.locked) >= 2
    && body.fatalLockbackFailed !== true
    && body.sessionTerminal === true
    && gates.length === 2
    && brands.filter((brand) => brand === "emoro").length === 1
    && brands.filter((brand) => brand === "emporo").length === 1
    && gates.every((row) => row.sendEnabled === false && row.revoked === true);
  if (!verified) {
    console.error(JSON.stringify({ ok: false, reason: "backup_close_only_failed", status: response.status, locked: body.locked ?? null }));
  }
  return verified;
}

let interrupted = false;
async function onInterrupt(signal: string): Promise<void> {
  if (interrupted) {
    await backupCloseOnlyVerifiedCli();
    return;
  }
  interrupted = true;
  inFlight.abort();
  console.error(JSON.stringify({ ok: false, reason: "process_interrupted", signal }));
  const verified = await backupCloseOnlyVerifiedCli();
  process.exit(verified ? 1 : 2);
}
process.once("SIGINT", () => { void onInterrupt("SIGINT"); });
process.once("SIGTERM", () => { void onInterrupt("SIGTERM"); });
process.once("unhandledRejection", () => { void onInterrupt("unhandledRejection"); });

const receipt = await runDeterministicStage2cdSession({
  env: process.env,
  argv: process.argv,
  brands: plans,
  deps: {
    now: () => Date.now(),
    sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
    log: (line) => console.error(line),
    fetchJson: async ({ method, path, body, cookie: ownerCookie }) => {
      if (inFlight.signal.aborted && !path.includes("backupCloseOnly=true")) {
        throw new Error("process_interrupted");
      }
      if (path.includes("backupCloseOnly=true")) {
        return postBackupCloseOnly();
      }
      return fetchJsonWithTimeout(path, {
        method,
        headers: {
          "content-type": "application/json",
          cookie: `${SESSION_COOKIE}=${ownerCookie}`,
          ...(path === "/internal/api/platform/stage2cd" && body?.mode === "session_plan"
            ? { origin: cliRequestOrigin(baseUrl) }
            : {}),
        },
        body: body ? JSON.stringify(body) : undefined,
      });
    },
  },
});

if (interrupted) {
  const verified = await backupCloseOnlyVerifiedCli();
  process.exit(verified ? 1 : 2);
}
console.log(JSON.stringify({ ...receipt, closeOnlyCalls }, null, 2));
process.exit(receipt.ok ? 0 : 1);
void STAGE2CD_OWNER_SESSION_COOKIE_ENV;
