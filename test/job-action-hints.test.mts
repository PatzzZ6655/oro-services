import assert from "node:assert/strict";
import test from "node:test";

import { actionHints, actionHint } from "@/lib/job-action-hints";

test("every action hint is one short line and stays inside this app", () => {
  const ids = Object.keys(actionHints);
  assert.ok(ids.length >= 20);
  for (const id of ids) {
    const text = actionHint(id as keyof typeof actionHints);
    assert.ok(text.length > 0 && text.length <= 40, id);
    assert.equal(/[\u4e00-\u9fff]/.test(text), true, id);
    assert.equal(/make|notion/i.test(text), false, id);
    assert.equal(text.includes("\n"), false, id);
  }
});
