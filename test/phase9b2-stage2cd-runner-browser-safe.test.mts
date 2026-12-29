import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { POST as stagePost } from "@/app/internal/api/platform/stage2cd/route";
import { SESSION_COOKIE, signSession } from "@/lib/auth/session";
import { cliRequestOrigin } from "@/lib/platform/gmail-production/cli-origin";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");

function walk(entry: string, seen = new Set<string>()): string[] {
  if (seen.has(entry)) return [];
  seen.add(entry);
  const source = readFileSync(entry, "utf8");
  const files = [entry];
  for (const match of source.matchAll(/from\s+["']([^"']+)["']/g)) {
    const spec = match[1]!;
    if (spec.startsWith("node:") || spec === "crypto" || spec === "pg" || spec === "server-only") {
      files.push(spec);
      continue;
    }
    if (!spec.startsWith("@/")) continue;
    const resolved = join(root, "src", spec.slice(2));
    const candidates = [`${resolved}.ts`, `${resolved}.tsx`, join(resolved, "index.ts")];
    const found = candidates.find((candidate) => {
      try { readFileSync(candidate); return true; } catch { return false; }
    });
    if (found) files.push(...walk(found, seen));
  }
  return files;
}

test("bundled runner import graph has no server or node modules", () => {
  const files = walk(join(root, "src/lib/platform/gmail-production/deterministic-runner.ts"));
  assert.equal(files.some((file) => file.startsWith("node:") || file === "crypto" || file === "pg" || file === "server-only"), false, files.join("\n"));
  assert.equal(files.some((file) => file.endsWith("emporo-only.ts") || file.endsWith("synthetic-isolation.ts")), false, files.join("\n"));
});

test("session_plan rejects a missing Origin and accepts the CLI origin", async () => {
  process.env.STAGE2CD_ROUTE_TEST_HOOKS = "1";
  process.env.INTERNAL_SESSION_SECRET = "stage2cd-route-test-secret";
  process.env.INTERNAL_ALLOWED_EMAILS = "pat.z@orosvc.com";
  process.env.GOOGLE_CLIENT_ID = "stage2cd-route-test-client";
  process.env.GOOGLE_CLIENT_SECRET = "stage2cd-route-test-google";
  const cookie = await signSession("pat.z@orosvc.com", "Pat");
  const missing = await stagePost(new Request("http://localhost/internal/api/platform/stage2cd", {
    method: "POST",
    headers: {
      cookie: `${SESSION_COOKIE}=${cookie}`,
      "content-type": "application/json",
    },
    body: JSON.stringify({ mode: "session_plan", sessionId: "11111111-1111-4111-8111-111111111111" }),
  }));
  assert.equal(missing.status, 403);
  assert.equal((await missing.json() as { reason?: string }).reason, "origin_required");

  const origin = cliRequestOrigin("http://127.0.0.1:3000");
  assert.equal(origin, "http://127.0.0.1:3000");
  const accepted = await stagePost(new Request("http://localhost/internal/api/platform/stage2cd", {
    method: "POST",
    headers: {
      cookie: `${SESSION_COOKIE}=${cookie}`,
      origin,
      "content-type": "application/json",
    },
    body: JSON.stringify({ mode: "session_plan", sessionId: "11111111-1111-4111-8111-111111111111" }),
  }));
  const acceptedBody = await accepted.json() as { reason?: string };
  assert.notEqual(acceptedBody.reason, "origin_required", JSON.stringify({ status: accepted.status, acceptedBody }));
});
