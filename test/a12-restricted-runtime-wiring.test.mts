import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
test("A12 restricted scope wiring (isolated module fixtures)",()=>{
  const result=spawnSync(process.execPath,["--experimental-vm-modules","--test",fileURLToPath(new URL("./a12-restricted-runtime-wiring.mjs",import.meta.url))],{encoding:"utf8",timeout:30000});
  assert.equal(result.status,0,result.stdout+"\n"+result.stderr);
});
