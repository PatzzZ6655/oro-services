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
  assert.equal(editor.indexOf("requireJobsUser") < editor.indexOf("handleInvoiceEditorPost"), true);
  assert.equal(polish.indexOf("requireJobsUser") < polish.indexOf("handleInvoicePolishPost"), true);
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
