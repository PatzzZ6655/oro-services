import assert from "node:assert/strict";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import test from "node:test";

const script = new URL("../openclaw/jobs/notion_backup.sh", import.meta.url);

function runBackupAlert(home: string, exhausted: { id: string; lastError: string }[]): { calls: number; log: string } {
  const bin = join(home, "bin");
  mkdirSync(bin, { recursive: true });
  mkdirSync(join(home, ".openclaw/secrets"), { recursive: true });
  mkdirSync(join(home, ".openclaw/jobs"), { recursive: true });
  mkdirSync(join(home, ".openclaw/state"), { recursive: true });
  writeFileSync(join(home, ".openclaw/secrets/cron_secret"), "cron-secret-value\n");
  writeFileSync(join(home, "exhausted.json"), JSON.stringify({ ok: true, exhausted }));
  writeFileSync(join(bin, "curl"), `#!/bin/bash
out=""
while [ $# -gt 0 ]; do
  if [ "$1" = "-o" ]; then out="$2"; shift 2; continue; fi
  if [ "$1" = "-K" ]; then shift; cat >/dev/null; continue; fi
  shift
done
cat "$HOME/exhausted.json" > "$out"
printf '200'
`);
  writeFileSync(join(home, ".openclaw/jobs/telegram_dual_write.py"), `#!/usr/bin/env python3
import os, sys
open(os.path.join(os.environ["HOME"], "telegram-calls"), "a", encoding="utf-8").write("called\\n")
sys.stdin.read()
`);
  chmodSync(join(bin, "curl"), 0o755);
  chmodSync(join(home, ".openclaw/jobs/telegram_dual_write.py"), 0o755);
  const result = spawnSync("bash", [script.pathname], {
    env: { ...process.env, HOME: home, PATH: `${bin}:${process.env.PATH ?? ""}` },
    encoding: "utf8",
  });
  assert.equal(result.status, 0, result.stderr);
  let calls = 0;
  try {
    calls = readFileSync(join(home, "telegram-calls"), "utf8").trim().split("\n").filter(Boolean).length;
  } catch {
    calls = 0;
  }
  const log = readFileSync(join(home, ".openclaw/state/notion-backup.log"), "utf8");
  return { calls, log };
}

test("exhausted Notion backup rows alert once and do not repeat every run", () => {
  const home = mkdtempSync(join(tmpdir(), "notion-backup-alert-"));
  const rows = [
    { id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", lastError: "Notion patch failed (400)." },
    { id: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb", lastError: "Notion patch failed (400)." },
  ];
  const first = runBackupAlert(home, rows);
  assert.equal(first.calls, 1);
  assert.match(first.log, /telegram_alert=sent/);
  const second = runBackupAlert(home, rows);
  assert.equal(second.calls, 1);
  assert.match(second.log, /telegram_alert=suppressed_repeat/);
});

test("a newly exhausted backup row alerts again without repeating the old ids", () => {
  const home = mkdtempSync(join(tmpdir(), "notion-backup-alert-new-"));
  const firstRows = [{ id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", lastError: "Notion patch failed (400)." }];
  assert.equal(runBackupAlert(home, firstRows).calls, 1);
  const next = runBackupAlert(home, [
    ...firstRows,
    { id: "cccccccc-cccc-4ccc-8ccc-cccccccccccc", lastError: "Notion patch failed (502)." },
  ]);
  assert.equal(next.calls, 2);
  assert.match(next.log, /exhausted_new=1/);
});
