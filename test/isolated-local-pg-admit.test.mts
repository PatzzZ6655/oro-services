import test from "node:test";
import assert from "node:assert/strict";
import { openIsolatedPg } from "./isolated-pg";
import { admitIsolatedLocalPg } from "@/lib/platform/isolated-local-pg";

test("isolated admission requires live loopback a2 identity and rejects production or localhost hostnames", async () => {
  const db = await openIsolatedPg({ lifecycle: false });
  try {
    assert.equal(await admitIsolatedLocalPg(db.url, db.query, { NODE_ENV: "test" }), true);
    assert.equal(await admitIsolatedLocalPg(db.url, db.query, { NODE_ENV: "production" }), false);
    assert.equal(await admitIsolatedLocalPg(db.url.replace("127.0.0.1", "localhost"), db.query, { NODE_ENV: "test" }), false);
    const identity = await db.query<{ db: string; host: string }>("SELECT current_database() db, host(inet_server_addr()) host");
    assert.match(identity[0]!.db, /^a2_[a-f0-9]{32}$/);
    assert.ok(["127.0.0.1", "::1"].includes(identity[0]!.host));
  } finally {
    await db.close();
  }
});
