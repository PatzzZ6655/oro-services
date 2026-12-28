import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { clearA9B2SchemaReadyCache, detectA9B2SchemaReady } from "@/lib/platform/outbox/schema-ready";
import { clearStage1SchemaReadyCache, detectStage1SchemaReady } from "@/lib/platform/gmail-production/schema-ready";
import { openIsolatedPg } from "./isolated-pg";

function sql(kind: "migrations" | "rollbacks", name: string): string {
  return readFileSync(new URL(`../db/${kind}/${name}`, import.meta.url), "utf8");
}

test("068 applies, rolls back, and re-applies on isolated local PostgreSQL without changing 067", async () => {
  const db = await openIsolatedPg();
  try {
    assert.equal(await detectA9B2SchemaReady(db.query), true);
    assert.equal(await detectStage1SchemaReady(db.query), false);
    await db.query(sql("migrations", "068_phase9b2_stage1_production_gmail.sql"));
    clearStage1SchemaReadyCache(db.query);
    clearA9B2SchemaReadyCache(db.query);
    assert.equal(await detectStage1SchemaReady(db.query), true);
    assert.equal(await detectA9B2SchemaReady(db.query), true);
    await db.query(sql("rollbacks", "068_phase9b2_stage1_production_gmail.sql"));
    clearStage1SchemaReadyCache(db.query);
    assert.equal(await detectStage1SchemaReady(db.query), false);
    assert.equal(await detectA9B2SchemaReady(db.query), true);
    await db.query(sql("migrations", "068_phase9b2_stage1_production_gmail.sql"));
    clearStage1SchemaReadyCache(db.query);
    assert.equal(await detectStage1SchemaReady(db.query), true);
  } finally {
    await db.close();
  }
});
