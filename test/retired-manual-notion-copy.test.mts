import assert from "node:assert/strict";
import test from "node:test";

test("legacy manual Notion copy is denied before database or provider access in Neon-only mode", async t => {
  const old = process.env.PLATFORM_NEON_ONLY;
  process.env.PLATFORM_NEON_ONLY = "1";
  let allowed = false, calls = 0;
  try {
    t.mock.module(new URL("../src/lib/draw/http.ts", import.meta.url).href, { namedExports: {
      requireDrawingUser: async () => allowed ? { email: "fixture@example.test" } : new Response(null, { status: 401 }),
      drawingsJson: (body: unknown,status=200) => Response.json(body,{status,headers:{"cache-control":"private, no-store"}}),
    } });
    t.mock.module(new URL("../src/lib/platform/copy.ts", import.meta.url).href,{namedExports:{copyPlatform:async()=>{calls++;throw Error("must never import");}}});
    const { POST } = await import("@/app/internal/api/platform/route");
    const request=()=>new Request("http://localhost/internal/api/platform",{method:"POST"});
    assert.equal((await POST(request())).status,401);
    allowed=true;
    const res=await POST(request());
    assert.equal(res.status,410);
    assert.match((await res.json()).message,/Nothing was changed/);
    assert.equal(calls,0);
  } finally { if(old===undefined)delete process.env.PLATFORM_NEON_ONLY;else process.env.PLATFORM_NEON_ONLY=old; }
});
