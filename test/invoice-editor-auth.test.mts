import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { requireJobsUser } from "@/lib/jobs-app/guard";
import { GET, POST } from "@/app/jobs/api/invoice-editor/route";
import { POST as polishPost } from "@/app/jobs/api/invoice-editor/polish/route";

test("the invoice editor API refuses a missing staff session", async () => {
  const denied = await requireJobsUser(new Request("https://oro.example/jobs/api/invoice-editor", { method: "POST" }));
  assert.equal(denied?.status, 401);
  const body = await denied?.json() as { ok?: boolean; message?: string };
  assert.equal(body.ok, false);
  assert.equal(body.message, "Sign in again.");
});

test("editor and polish routes fail closed before any draft work", async () => {
  const editor = readFileSync(new URL("../src/app/jobs/api/invoice-editor/route.ts", import.meta.url), "utf8");
  const polish = readFileSync(new URL("../src/app/jobs/api/invoice-editor/polish/route.ts", import.meta.url), "utf8");
  assert.match(editor, /requireJobsUser/);
  assert.match(polish, /requireJobsUser/);
  assert.match(editor, /if \(denied\) return denied;\s*return jobsJson\(\{ok:false,[^}]+\},410\)/);
  assert.match(polish, /if \(denied\) return denied;\s*return jobsJson\(\{ok:false,[^}]+\},410\)/);
  assert.doesNotMatch(editor, /handleInvoiceEditorPost|invoiceEditorBootstrap/);
  assert.doesNotMatch(polish, /handleInvoicePolishPost/);
  assert.equal(editor.includes("deliverInvoiceEmail"), false);
  assert.equal(polish.includes("sendGmail"), false);
  assert.equal(editor.includes("native-doc-v4"), false);

  const unauthGet = await GET(new Request("https://oro.example/jobs/api/invoice-editor"));
  assert.equal(unauthGet.status, 401);
  const unauthPost = await POST(new Request("https://oro.example/jobs/api/invoice-editor", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ action: "preview", draft: {} }),
  }));
  assert.equal(unauthPost.status, 401);
  const unauthPolish = await polishPost(new Request("https://oro.example/jobs/api/invoice-editor/polish", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ instruction: "shorten", workCompleted: "x", recommendation: "y" }),
  }));
  assert.equal(unauthPolish.status, 401);
});

test("a cross-origin editor request is rejected", async () => {
  const denied = await POST(new Request("https://oro.example/jobs/api/invoice-editor", {
    method: "POST",
    headers: { origin: "https://evil.example", "content-type": "application/json" },
    body: JSON.stringify({ action: "preview" }),
  }));
  assert.equal(denied.status, 403);
});

test("retired example editor rejects authenticated requests before pricing, AI or provider access", async () => {
  const keys = ["JOBS_ALLOWED_EMAILS","JOBS_SESSION_SECRET"];
  const prior = Object.fromEntries(keys.map(key => [key,process.env[key]]));
  const original = globalThis.fetch;
  let calls = 0;
  globalThis.fetch = async () => { calls++; throw new Error("Unexpected provider call"); };
  try {
    Object.assign(process.env,{JOBS_ALLOWED_EMAILS:"fixture@example.test",JOBS_SESSION_SECRET:"synthetic-fixture-secret-at-least-32"});
    const { JOBS_COOKIE,signJobsSession } = await import("@/lib/jobs-app/session");
    const cookie = JOBS_COOKIE+"="+encodeURIComponent(await signJobsSession("fixture@example.test"));
    const headers = {cookie,"content-type":"application/json"};
    const endpoint = "https://oro.example/jobs/api/invoice-editor";
    for (const response of [
      await GET(new Request(endpoint,{headers})),
      await POST(new Request(endpoint,{method:"POST",headers,body:"not json"})),
      await polishPost(new Request(endpoint+"/polish",{method:"POST",headers,body:"not json"}))
    ]) {
      assert.equal(response.status,410);
      assert.match(response.headers.get("cache-control")??"",/no-store/);
      assert.equal((await response.json()).ok,false);
    }
    assert.equal(calls,0);
  } finally {
    globalThis.fetch=original;
    for(const key of keys){if(prior[key]===undefined)delete process.env[key];else process.env[key]=prior[key];}
  }
});

test("ordinary invoice navigation points to a work order and old bookmarks show a safe retirement notice", () => {
  const source=(name:string)=>readFileSync(new URL("../src/"+name,import.meta.url),"utf8");
  assert.doesNotMatch(source("components/jobs/desk-nav.tsx"),/\/jobs\/invoices\/editor/);
  assert.doesNotMatch(source("components/jobs/doc-list.tsx"),/\/jobs\/invoices\/editor/);
  const page=source("app/jobs/invoices/editor/page.tsx");
  assert.match(page,/<Authed>/);
  assert.match(page,/Choose work order/);
  assert.doesNotMatch(page,/<InvoiceEditor/);
});
