import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { newDb } from "pg-mem";
import { sqlStatements, type Query } from "@/lib/jobs/queries";
import { emptyDrawing } from "@/lib/draw/model";
import { requireDrawingUser } from "@/lib/draw/http";
import { duplicateDrawing, listDrawings, listVersions, readDrawing, restoreVersion, saveDrawing, softDeleteDrawing, versionsToKeep } from "@/lib/draw/store";

const migration = readFileSync(new URL("../db/migrations/002_drawings.sql", import.meta.url), "utf8");
const owner = "pat.z@orosvc.com";
const id = "11111111-1111-4111-8111-111111111111";

function memoryQuery(): Query {
  const db = newDb();
  for (const statement of sqlStatements(migration)) db.public.none(statement);
  const { Pool } = db.adapters.createPg();
  const pool = new Pool();
  return async (text, params = []) => {
    const result = await pool.query(text, params);
    return result.rows as never[];
  };
}

function sample(address: string, drawingId = id) {
  const drawing = emptyDrawing("Pat", "2026-11-29", drawingId);
  drawing.address = address;
  return drawing;
}

test("drawings stay with their owner, soft-delete hides them, and only the last 20 versions remain", async () => {
  const query = memoryQuery();
  const first = await saveDrawing(query, owner, sample("1 Test Street"));
  assert.equal("updatedAt" in first, true);
  const listed = await listDrawings(query, owner);
  assert.deepEqual(listed.map((row) => row.title), ["1 Test Street"]);
  assert.equal((await listDrawings(query, "other@orosvc.com")).length, 0);

  for (let index = 0; index < 24; index += 1) {
    const drawing = sample(`1 Test Street ${index}`);
    await saveDrawing(query, owner, drawing);
  }
  const versions = await listVersions(query, owner, id);
  assert.equal(versions.length, versionsToKeep);
  const oldest = versions[versions.length - 1];
  assert.ok(oldest);
  const restored = await restoreVersion(query, owner, id, oldest.id);
  assert.equal(restored?.id, id);
  assert.equal((await listVersions(query, owner, id)).length, versionsToKeep);

  const copyId = "22222222-2222-4222-8222-222222222222";
  const copy = await duplicateDrawing(query, owner, id, copyId);
  assert.equal(copy?.id, copyId);
  const copied = await readDrawing(query, owner, copyId);
  assert.match(copied?.drawing.address ?? "", /^Copy of /);

  assert.equal(await softDeleteDrawing(query, owner, id), true);
  assert.equal(await readDrawing(query, owner, id), null);
  assert.equal((await listDrawings(query, owner)).some((row) => row.id === id), false);
  assert.equal((await listDrawings(query, owner)).some((row) => row.id === copyId), true);
});

test("a signed-out drawings request is refused", async () => {
  const response = await requireDrawingUser(new Request("http://localhost:3000/internal/api/drawings"));
  assert.equal(response instanceof Response, true);
  if (response instanceof Response) assert.equal(response.status, 401);
});
