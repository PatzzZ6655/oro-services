import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { overlapLayout } from "@/lib/jobs-app/calendar-overlap";

test("overlapping events share the column and a lone event stays full width", () => {
  assert.deepEqual(overlapLayout([{ id: "only", start: 540, end: 600 }]), [
    { id: "only", column: 0, columns: 1, left: 0, width: 1, z: 1 },
  ]);

  const pair = overlapLayout([
    { id: "visit", start: 540, end: 630 },
    { id: "google", start: 540, end: 600 },
  ]);
  assert.equal(pair[0]?.id, "visit");
  assert.equal(pair[0]?.left, 0);
  assert.equal(pair[0]?.width, 0.6);
  assert.equal(pair[1]?.id, "google");
  assert.equal(pair[1]?.left, 0.4);
  assert.equal(pair[1]?.width, 0.6);
  assert.ok((pair[1]?.z ?? 0) > (pair[0]?.z ?? 0));

  const apart = overlapLayout([
    { id: "morning", start: 540, end: 600 },
    { id: "later", start: 600, end: 660 },
  ]);
  assert.equal(apart[0]?.width, 1);
  assert.equal(apart[1]?.width, 1);
  assert.equal(apart[1]?.left, 0);

  const chain = overlapLayout([
    { id: "a", start: 0, end: 30 },
    { id: "b", start: 20, end: 50 },
    { id: "c", start: 30, end: 60 },
  ]);
  assert.equal(chain.find((item) => item.id === "c")?.column, 0);
  assert.equal(chain[0]?.columns, 2);
  assert.equal(chain.find((item) => item.id === "b")?.left, 0.4);

  const three = overlapLayout([
    { id: "a", start: 0, end: 40 },
    { id: "b", start: 10, end: 40 },
    { id: "c", start: 20, end: 40 },
  ]);
  assert.equal(three.every((item) => item.columns === 3), true);
  assert.deepEqual(three.map((item) => item.column), [0, 1, 2]);
  assert.ok((three[2]?.left ?? 0) > (three[1]?.left ?? 0));
  assert.ok((three[2]?.z ?? 0) > (three[0]?.z ?? 0));

  const screen = readFileSync(new URL("../src/components/jobs/calendar-screen.tsx", import.meta.url), "utf8");
  assert.match(screen, /overlapLayout/);
  assert.match(screen, /border-white/);
});
