import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, chmodSync, statSync, symlinkSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const yaml = readFileSync(".github/workflows/openclaw-deploy-jobs.yml", "utf8");
const step = yaml.split("      - name: Backup, sync, and verify jobs on VM\n")[1]
  .split("      - name: Remove SSH key\n")[0].split("        run: |\n")[1]
  .replace(/^          /gm, "");

function fixture(mode: "normal" | "missing" | "symlink" | "notExecutable" | "invalid" | "drift") {
  const root = mkdtempSync(join(tmpdir(), "salary-guard-fixture-"));
  try {
    const home = join(root, "home");
    const remoteJobs = join(home, ".openclaw", "jobs");
    const sourceJobs = join(root, "openclaw", "jobs");
    const bin = join(root, "bin");
    for (const dir of [remoteJobs, sourceJobs, bin]) mkdirSync(dir, { recursive: true });
    const write = (path: string, content: string, permissions = 0o755) => {
      writeFileSync(path, content); chmodSync(path, permissions);
    };
    const remoteSalary = join(remoteJobs, "remind-salary.sh");
    const confidentialFixture = "#!/bin/bash\n# synthetic private payroll text\nexit 0\n";
    write(join(sourceJobs, "remind-salary.sh"), "#!/bin/bash\n# tracked placeholder\n");
    write(join(remoteJobs, "ordinary.sh"), "#!/bin/bash\n# old\n");
    write(join(sourceJobs, "ordinary.sh"), "#!/bin/bash\n# updated\n");
    if (mode === "symlink") {
      const target = join(root, "salary-target");
      write(target, confidentialFixture);
      symlinkSync(target, remoteSalary);
    } else if (mode !== "missing") {
      write(remoteSalary, mode === "invalid" ? "#!/bin/bash\nif synthetic-private-parse-error\n" : confidentialFixture,
        mode === "notExecutable" ? 0o600 : 0o755);
    }
    const key = join(root, "synthetic-key");
    write(key, "not-a-real-key", 0o600);
    // All remote operations are executed under a synthetic HOME; no real SSH or
    // rsync process, network, real configuration, or real payroll data is used.
    write(join(bin, "ssh"), '#!/bin/bash\nexec bash -s\n');
    write(join(bin, "rsync"), `#!/bin/bash
set -euo pipefail
printf 'called\\n' > "$TEST_ROOT/rsync-called"
found=0
for arg in "$@"; do
  if [ "$arg" = "--exclude=/remind-salary.sh" ]; then found=1; fi
  if [ "$arg" = "--delete" ]; then exit 99; fi
done
[ "$found" = 1 ]
cp -p "$TEST_ROOT/openclaw/jobs/ordinary.sh" "$HOME/.openclaw/jobs/ordinary.sh"
if [ "$TEST_MODE" = "drift" ]; then
  printf '# synthetic concurrent change\\n' >> "$HOME/.openclaw/jobs/remind-salary.sh"
fi
`);
    const result = spawnSync("bash", ["-s"], {
      input: step, cwd: root, encoding: "utf8",
      env: { ...process.env, HOME: home, PATH: bin + ":" + process.env.PATH,
        OPENCLAW_HOST: "synthetic.invalid", OPENCLAW_USER: "fixture", OPENCLAW_KEY_FILE: key,
        TEST_ROOT: root, TEST_MODE: mode },
      timeout: 10000,
    });
    assert.doesNotMatch(result.stdout + result.stderr, /synthetic private payroll text|synthetic-private-parse-error/);
    assert.equal(result.error, undefined);
    if (mode === "normal") {
      assert.equal(result.status, 0, result.stderr);
      assert.equal(readFileSync(remoteSalary, "utf8"), confidentialFixture);
      assert.equal(statSync(remoteSalary).mode & 0o777, 0o755);
      assert.match(readFileSync(join(remoteJobs, "ordinary.sh"), "utf8"), /updated/);
      const backupRoot = join(home, ".openclaw", "backups");
      const dirs = readdirSync(backupRoot);
      assert.equal(dirs.length, 1);
      const backup = join(backupRoot, dirs[0]);
      assert.equal(statSync(backup).mode & 0o777, 0o700);
      assert.equal(readFileSync(join(backup, "jobs", "remind-salary.sh"), "utf8"), confidentialFixture);
    } else {
      assert.notEqual(result.status, 0);
      if (mode !== "drift") assert.ok(!readdirSync(root).includes("rsync-called"));
      else assert.match(result.stdout, /deployment verification failed/);
    }
  } finally { rmSync(root, { recursive: true, force: true }); }
}
for (const mode of ["normal", "missing", "symlink", "notExecutable", "invalid", "drift"] as const) {
  test("payroll deploy guard: " + mode, () => fixture(mode));
}
