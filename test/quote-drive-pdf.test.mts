import assert from "node:assert/strict";
import test from "node:test";
import { driveAuthUrl, driveConnectAllowed, driveFullClient, exchangeDriveCode, openDriveState, sealDriveState } from "@/lib/platform/drive/consent";
import { quotePdfAction, recentQuoteFolder, replaceQuotePdf, sameNamePdfIds, sameNamePdfQuery, quotePdfFileName } from "@/lib/platform/drive/quote-pdf";
import { decryptDriveToken, encryptDriveToken } from "@/lib/platform/drive/token";

const pdf = Uint8Array.from([0x25, 0x50, 0x44, 0x46, 0x2d, 0x31, 0x2e, 0x34]);
const secret = "session-secret-16";

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

test("the quote Drive client is separate from login and the jobs client", async () => {
  const previous = {
    full: process.env.DRIVE_FULL_CLIENT_ID,
    secret: process.env.DRIVE_FULL_CLIENT_SECRET,
    session: process.env.INTERNAL_SESSION_SECRET,
    login: process.env.GOOGLE_CLIENT_ID,
    jobs: process.env.JOBS_GOOGLE_CLIENT_ID,
    allow: process.env.INTERNAL_ALLOWED_EMAILS,
  };
  process.env.DRIVE_FULL_CLIENT_ID = "quote-drive-client";
  process.env.DRIVE_FULL_CLIENT_SECRET = "quote-drive-secret";
  process.env.INTERNAL_SESSION_SECRET = secret;
  process.env.GOOGLE_CLIENT_ID = "staff-login-client";
  process.env.JOBS_GOOGLE_CLIENT_ID = "jobs-login-client";
  try {
    assert.deepEqual(driveFullClient(), { clientId: "quote-drive-client", clientSecret: "quote-drive-secret" });
    const auth = await driveAuthUrl({ origin: "https://www.orosvc.com", email: "pat.z@orosvc.com" });
    const url = new URL(auth.url);
    assert.equal(url.searchParams.get("client_id"), "quote-drive-client");
    assert.equal(url.searchParams.get("scope"), "https://www.googleapis.com/auth/drive");
    assert.equal(url.searchParams.get("include_granted_scopes"), "false");
    assert.equal(url.searchParams.get("redirect_uri"), "https://www.orosvc.com/internal/platform/drive-connect/callback");
    assert.equal(url.searchParams.get("access_type"), "offline");
    assert.equal(url.searchParams.get("prompt"), "consent");
    assert.equal(auth.url.includes("staff-login-client"), false);
    assert.equal(auth.url.includes("jobs-login-client"), false);
    assert.equal(auth.url.includes("drive.file"), false);
    const opened = await openDriveState(auth.cookie);
    assert.equal(opened?.email, "pat.z@orosvc.com");
    assert.equal(await openDriveState(`${auth.cookie}x`), null);
    process.env.INTERNAL_ALLOWED_EMAILS = "pat.z@orosvc.com,staff@orosvc.com";
    assert.equal(driveConnectAllowed("pat.z@orosvc.com"), true);
    assert.equal(driveConnectAllowed("staff@orosvc.com"), false);
    assert.equal(quotePdfAction({ testOnly: true, connected: true }), "replace");
    assert.equal(quotePdfAction({ testOnly: true, connected: false }), "not-connected");
    assert.equal(quotePdfAction({ testOnly: false, connected: true }), "test-guard");
    const sealed = await sealDriveState({ state: "state", verifier: "verifier", email: "other@orosvc.com" });
    assert.equal((await openDriveState(sealed))?.email, "other@orosvc.com");
  } finally {
    process.env.DRIVE_FULL_CLIENT_ID = previous.full;
    process.env.DRIVE_FULL_CLIENT_SECRET = previous.secret;
    process.env.INTERNAL_SESSION_SECRET = previous.session;
    process.env.GOOGLE_CLIENT_ID = previous.login;
    process.env.JOBS_GOOGLE_CLIENT_ID = previous.jobs;
    process.env.INTERNAL_ALLOWED_EMAILS = previous.allow;
  }
});

test("a refresh token without the Drive scope is refused, and storage round-trips", async () => {
  const previous = {
    full: process.env.DRIVE_FULL_CLIENT_ID,
    secret: process.env.DRIVE_FULL_CLIENT_SECRET,
    session: process.env.INTERNAL_SESSION_SECRET,
  };
  process.env.DRIVE_FULL_CLIENT_ID = "quote-drive-client";
  process.env.DRIVE_FULL_CLIENT_SECRET = "quote-drive-secret";
  process.env.INTERNAL_SESSION_SECRET = secret;
  const refused = exchangeDriveCode({ code: "code", verifier: "verifier", redirectUri: "https://www.orosvc.com/internal/platform/drive-connect/callback" }, async () => jsonResponse({ refresh_token: "secret-token", scope: "openid email" }));
  await assert.rejects(refused, /did not connect/);
  const stored = await encryptDriveToken("refresh-token", secret);
  assert.equal(stored.startsWith("v1."), true);
  assert.equal(stored.includes("refresh-token"), false);
  assert.equal(await decryptDriveToken(stored, secret), "refresh-token");
  process.env.DRIVE_FULL_CLIENT_ID = previous.full;
  process.env.DRIVE_FULL_CLIENT_SECRET = previous.secret;
  process.env.INTERNAL_SESSION_SECRET = previous.session;
});

test("one new PDF is uploaded before same-name PDFs are trashed, including when none exist", async () => {
  const title = "EMB_Q_0063_Unit 3/62 Rathmullen Qdrt";
  const fileName = quotePdfFileName(title);
  assert.equal(fileName, "EMB_Q_0063_Unit 3 62 Rathmullen Qdrt.pdf");
  assert.equal(sameNamePdfQuery("Pat's quote.pdf", recentQuoteFolder.emoro).includes("Pat\\'s quote.pdf"), true);
  assert.equal(sameNamePdfQuery(fileName, recentQuoteFolder.emoro).includes(recentQuoteFolder.emoro), true);
  assert.deepEqual(sameNamePdfIds([{ id: "old", name: fileName }, { id: "keep", name: "Other.pdf" }, { name: fileName }], fileName), ["old"]);

  const calls: { url: string; method: string; body: string }[] = [];
  let listed: { id: string; name: string }[] = [{ id: "old-a", name: fileName }, { id: "old-b", name: fileName }, { id: "keep", name: "Other.pdf" }];
  const fetchImpl: typeof fetch = async (input, init) => {
    const url = String(input);
    const method = init?.method ?? "GET";
    const body = typeof init?.body === "string" ? init.body : init?.body instanceof Uint8Array ? new TextDecoder().decode(init.body) : "";
    calls.push({ url, method, body });
    if (method === "DELETE") return jsonResponse({ deleted: true }, 500);
    if (url.includes("/export")) return new Response(pdf, { status: 200 });
    if (url.includes("/drive/v3/files?") && method === "GET") return jsonResponse({ files: listed });
    if (method === "PATCH") {
      listed = listed.filter((file) => !url.includes("/" + file.id + "?"));
      return jsonResponse({ id: "trashed" });
    }
    if (url.includes("/upload/")) {
      const id = listed.some(file=>file.id === "new-pdf") ? "new-pdf-next" : "new-pdf";
      listed.push({ id, name: fileName });
      return jsonResponse({ id, webViewLink: `https://drive.google.com/file/d/${id}/view` });
    }
    return jsonResponse({}, 404);
  };

  const first = await replaceQuotePdf({ token: "access", docId: "doc-1", title, business: "emoro", fetchImpl });
  assert.equal(first.fileId, "new-pdf");
  assert.equal(first.trashed, 2);
  assert.equal(first.webViewLink, "https://drive.google.com/file/d/new-pdf/view");
  assert.equal(calls.some((call) => call.method === "DELETE"), false);
  const patches = calls.filter((call) => call.method === "PATCH");
  assert.deepEqual(patches.map((call) => call.body), ['{"trashed":true}', '{"trashed":true}']);
  assert.equal(patches.some((call) => call.url.includes("keep")), false);
  const upload = calls.find((call) => call.url.includes("/upload/"));
  assert.equal(upload?.body.includes(recentQuoteFolder.emoro), true);
  assert.equal(upload?.body.includes(recentQuoteFolder.emporo), false);
  assert.equal(upload?.body.includes(fileName), true);

  calls.length = 0;
  const second = await replaceQuotePdf({ token: "access", docId: "doc-1", title, business: "emoro", fetchImpl });
  assert.equal(second.trashed, 1);
  assert.equal(second.fileId, "new-pdf-next");
  assert.ok(calls.findIndex(call=>call.url.includes("/upload/")) < calls.findIndex(call=>call.method==="PATCH"));
  assert.equal(calls.filter((call) => call.method === "PATCH")[0]?.url.includes("new-pdf"), true);
  assert.equal(calls.some((call) => call.method === "DELETE"), false);

  calls.length = 0;
  listed = [];
  const empty = await replaceQuotePdf({ token: "access", docId: "doc-1", title: "Emporo quote", business: "emporo", fetchImpl });
  assert.equal(empty.trashed, 0);
  assert.equal(empty.fileName, "Emporo quote.pdf");
  assert.equal(calls.some((call) => call.method === "PATCH"), false);
  assert.equal(calls.find((call) => call.url.includes("/upload/"))?.body.includes(recentQuoteFolder.emporo), true);

  await assert.rejects(
    replaceQuotePdf({
      token: "access",
      docId: "doc-1",
      title,
      business: "emoro",
      fetchImpl: async () => jsonResponse({ error: "forbidden" }, 403),
    }),
    /not exported/,
  );
});

test("a failed or uncertain upload never trashes the previous PDF; failed cleanup returns the new file", async () => {
  for(const uploadStatus of [500, 200, 201]){
    const calls:string[]=[];
    const fakeFetch:typeof fetch=async(input,init)=>{
      const url=String(input),method=init?.method??"GET";calls.push(method);
      if(url.includes("/export"))return new Response(pdf,{status:200});
      if(url.includes("/upload/"))return Response.json(uploadStatus===200?{}:uploadStatus===201?{id:"old-pdf"}:{error:"upload failed"},{status:uploadStatus});
      if(method==="PATCH")throw Error("old PDF must survive");
      return Response.json({files:[{id:"old-pdf",name:"Synthetic quote.pdf"}]});
    };
    await assert.rejects(replaceQuotePdf({token:"fixture",docId:"synthetic-doc",title:"Synthetic quote",business:"emoro",fetchImpl:fakeFetch}),/not saved/);
    assert.equal(calls.includes("PATCH"),false);
  }
  const calls:string[]=[];
  const fakeFetch:typeof fetch=async(input,init)=>{
    const url=String(input),method=init?.method??"GET";calls.push(method);
    if(url.includes("/export"))return new Response(pdf,{status:200});
    if(url.includes("/upload/"))return Response.json({id:"new-pdf"});
    if(method==="PATCH")return Response.json({error:"cleanup refused"},{status:403});
    return Response.json({files:[{id:"old-pdf",name:"Synthetic quote.pdf"}]});
  };
  const saved=await replaceQuotePdf({token:"fixture",docId:"synthetic-doc",title:"Synthetic quote",business:"emporo",fetchImpl:fakeFetch});
  assert.equal(saved.fileId,"new-pdf");assert.equal(saved.trashed,0);assert.equal(saved.retained,1);
  assert.ok(calls.indexOf("POST")<calls.indexOf("PATCH"));
});
