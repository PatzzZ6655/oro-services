/**
 * Reproducible browser check for the Stage 2C+D runner.
 * Not part of npm test. Requires Google Chrome and network for npx esbuild if esbuild is absent.
 */
import { spawn } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { join } from "node:path";

const outDir = "/tmp/stage2cd-browser-check";
mkdirSync(outDir, { recursive: true });

await new Promise<void>((resolve, reject) => {
  const child = spawn("npx", ["--yes", "esbuild", "src/lib/platform/gmail-production/deterministic-runner.ts", "--bundle", "--format=iife", "--global-name=Stage2cdRunner", "--platform=browser", `--outfile=${join(outDir, "runner.js")}`], { stdio: "inherit" });
  child.on("exit", (code) => code === 0 ? resolve() : reject(new Error("esbuild_failed")));
});

writeFileSync(join(outDir, "index.html"), `<!doctype html>
<html><body><pre id="out">pending</pre>
<script src="/runner.js"></script>
<script>
const sessionId = "11111111-1111-4111-8111-111111111111";
const emporo = { business: "emporo", jobId: "stage2cd-browser-emporo", invoiceNumber: "TEST_INV_R1000000002", orgId: "oro", sessionId };
const emoro = { business: "emoro", jobId: "stage2cd-browser-emoro", invoiceNumber: "TEST_INV_R1000000001", orgId: "oro", sessionId };
async function run(plan, authorized) {
  const calls = [];
  const receipt = await Stage2cdRunner.runDeterministicStage2cdSession({
    env: { STAGE2CD_BROWSER_SESSION: "1", STAGE2CD_DEPLOYMENT_ID: "dpl_test_ready" },
    argv: ["--run"],
    brands: plan,
    deps: {
      now: () => Date.now(),
      sleep: async () => undefined,
      log: () => undefined,
      fetchJson: async ({ path, body }) => {
        calls.push({ path, mode: body && body.mode });
        if (body && body.mode === "session_plan") return { status: 200, body: { ok: true, sendMode: "emporo_only", brands: authorized } };
        if (path.includes("backupCloseOnly=true")) return { status: 200, body: { ok: true, locked: 2, fatalLockbackFailed: false, sessionTerminal: true, gates: [{ business: "emoro", sendEnabled: false, revoked: true }, { business: "emporo", sendEnabled: false, revoked: true }] } };
        return { status: 409, body: { ok: false, reason: "stopped_before_send" } };
      },
    },
  });
  return { reason: receipt.reason, sends: calls.filter((call) => call.mode === "send").length, calls: calls.map((call) => call.mode || call.path) };
}
(async () => {
  try {
    const match = await run([emporo], [emporo]);
    const mismatch = await run([emporo], [emoro, emporo]);
    document.getElementById("out").textContent = JSON.stringify({ match, mismatch });
  } catch (error) {
    document.getElementById("out").textContent = JSON.stringify({ error: String(error && error.stack || error) });
  }
})();
</script></body></html>`);

const server = createServer(async (req, res) => {
  const file = req.url === "/runner.js" ? "runner.js" : "index.html";
  res.writeHead(200, { "content-type": file.endsWith(".js") ? "text/javascript" : "text/html" });
  res.end(await readFile(join(outDir, file)));
});
await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
const address = server.address();
const port = typeof address === "object" && address ? address.port : 0;
const chrome = spawn("timeout", ["20", "google-chrome", "--headless=new", "--disable-gpu", "--no-sandbox", "--user-data-dir=/tmp/chrome-stage2cd-runner", "--virtual-time-budget=8000", "--dump-dom", `http://127.0.0.1:${port}/index.html`]);
let dom = "";
let chromeErr = "";
chrome.stdout.on("data", (chunk) => { dom += String(chunk); });
chrome.stderr.on("data", (chunk) => { chromeErr += String(chunk); });
await new Promise<number>((resolve) => chrome.on("exit", (code) => resolve(code ?? 1)));
server.close();
const match = dom.match(/<pre id="out">([^<]*)<\/pre>/);
if (!match) {
  console.error(JSON.stringify({ chromeStatus, dom, chromeErr: chromeErr.slice(-500) }));
  process.exit(1);
}
const result = JSON.parse(match[1]!) as { error?: string; match?: { reason?: string; sends?: number }; mismatch?: { reason?: string; sends?: number } };
console.log(JSON.stringify(result));
if (result.error || result.match?.reason !== "stopped_before_send" || result.match.sends !== 0 || result.mismatch?.reason !== "session_plan_mismatch" || result.mismatch.sends !== 0) {
  process.exit(1);
}
