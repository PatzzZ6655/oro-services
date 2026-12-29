import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { newDb } from "./pg-mem-db";
import { sqlStatements, type Query } from "@/lib/jobs/queries";
import { emptyDrawing } from "@/lib/draw/model";
import { requireDrawingUser } from "@/lib/draw/http";
import {
  drawingStorageSql,
  duplicateDrawing,
  listDrawings,
  listVersions,
  purgeExpiredDrawings,
  readDrawing,
  restoreVersion,
  saveDrawing,
  shouldSnapshot,
  softDeleteDrawing,
  storageLabel,
  versionsToKeep,
} from "@/lib/draw/store";

const migration = ["002_drawings.sql", "003_drawing_images.sql"]
  .map((file) => readFileSync(new URL(`../db/migrations/${file}`, import.meta.url), "utf8"))
  .join("\n");
const owner = "pat.z@orosvc.com";
const id = "11111111-1111-4111-8111-111111111111";
const plan = "data:image/png;base64,AAAA";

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

function sample(address: string, drawingId = id, background = "") {
  const drawing = emptyDrawing("Pat", "2026-11-29", drawingId);
  drawing.address = address;
  drawing.floors.gf.background = background;
  return drawing;
}

test("a version keeps the image once, and a snapshot waits two minutes unless the page closes", async () => {
  assert.equal(shouldSnapshot(false, 0, true), false);
  assert.equal(shouldSnapshot(true, null, false), true);
  assert.equal(shouldSnapshot(true, 30_000, false), false);
  assert.equal(shouldSnapshot(true, 30_000, true), true);
  assert.equal(shouldSnapshot(true, 120_000, false), true);
  assert.match(drawingStorageSql, /pg_total_relation_size\('staff_drawings'\)/);
  assert.match(drawingStorageSql, /staff_drawing_versions/);
  assert.match(drawingStorageSql, /staff_drawing_images/);
  assert.equal(storageLabel(1.5 * 1024 * 1024), "1.5 MB of 1 GB");

  const query = memoryQuery();
  const start = new Date("2026-11-29T00:00:00.000Z");
  const first = await saveDrawing(query, owner, sample("1 Test Street", id, plan), { now: start });
  assert.equal("snapshotted" in first && first.snapshotted, true);
  const again = await saveDrawing(query, owner, sample("1 Test Street", id, plan), { now: new Date(start.getTime() + 20_000) });
  assert.equal("snapshotted" in again && again.snapshotted, false);
  const images = await query<{ count: string }>(`SELECT count(*)::text AS count FROM staff_drawing_images`);
  assert.equal(images[0]?.count, "1");
  const stored = await query<{ body: string }>(`SELECT body FROM staff_drawing_versions WHERE drawing_id = $1`, [id]);
  assert.equal(stored[0]?.body.includes(plan), false);
  const open = await readDrawing(query, owner, id);
  assert.equal(open?.drawing.floors.gf.background, plan);

  const moved = sample("1 Test Street", id, plan);
  moved.floors.gf.runs = [{ id: "run", service: "drainage", status: "new", points: [{ x: 0, y: 0 }, { x: 10, y: 0 }], segments: [] }];
  const working = await saveDrawing(query, owner, moved, { now: new Date(start.getTime() + 40_000) });
  assert.equal("snapshotted" in working && working.snapshotted, false);
  assert.equal((await listVersions(query, owner, id)).length, 1);
  assert.equal((await readDrawing(query, owner, id))?.drawing.floors.gf.runs.length, 1);
  const closed = await saveDrawing(query, owner, moved, { snapshot: true, now: new Date(start.getTime() + 50_000) });
  assert.equal("snapshotted" in closed && closed.snapshotted, true);
  assert.equal((await listVersions(query, owner, id)).length, 2);
  assert.equal((await query<{ count: string }>(`SELECT count(*)::text AS count FROM staff_drawing_images`))[0]?.count, "1");
});

test("old deleted drawings and unused images are removed, and 20 versions are kept", async () => {
  const query = memoryQuery();
  const start = new Date("2026-11-01T00:00:00.000Z");
  for (let index = 0; index < 24; index += 1) {
    const drawing = sample(`1 Test Street ${index}`, id, plan);
    drawing.job = String(index);
    await saveDrawing(query, owner, drawing, { snapshot: true, now: new Date(start.getTime() + index * 60_000) });
  }
  assert.equal((await listVersions(query, owner, id)).length, versionsToKeep);
  const oldest = (await listVersions(query, owner, id)).at(-1);
  assert.ok(oldest);
  const restored = await restoreVersion(query, owner, id, oldest.id, new Date(start.getTime() + 30 * 60_000));
  assert.equal(restored?.floors.gf.background, plan);

  const otherId = "22222222-2222-4222-8222-222222222222";
  await saveDrawing(query, owner, sample("Keep me", otherId, plan), { snapshot: true, now: start });
  assert.equal(await softDeleteDrawing(query, owner, id, new Date("2026-10-01T00:00:00.000Z")), true);
  await purgeExpiredDrawings(query, new Date("2026-11-15T00:00:00.000Z"));
  assert.equal(await readDrawing(query, owner, id), null);
  assert.equal((await listDrawings(query, owner, new Date("2026-11-15T00:00:00.000Z"))).some((row) => row.id === otherId), true);
  const images = await query<{ count: string }>(`SELECT count(*)::text AS count FROM staff_drawing_images`);
  assert.equal(images[0]?.count, "1");

  const copy = await duplicateDrawing(query, owner, otherId, "33333333-3333-4333-8333-333333333333", start);
  assert.equal(copy?.id, "33333333-3333-4333-8333-333333333333");
  assert.equal((await query<{ count: string }>(`SELECT count(*)::text AS count FROM staff_drawing_images`))[0]?.count, "1");
});

test("a signed-out drawings request is refused", async () => {
  const response = await requireDrawingUser(new Request("http://localhost:3000/internal/api/drawings"));
  assert.equal(response instanceof Response, true);
  if (response instanceof Response) assert.equal(response.status, 401);
});
