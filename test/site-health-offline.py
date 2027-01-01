import fcntl
import json
import os
import pathlib
import subprocess
import tempfile
import unittest

SCRIPT = pathlib.Path(__file__).resolve().parents[1] / "openclaw/jobs/site-health.sh"

class HealthTests(unittest.TestCase):
    def setUp(self):
        self.tm = tempfile.TemporaryDirectory()
        self.addCleanup(self.tm.cleanup)
        self.root = pathlib.Path(self.tm.name)
        self.state = self.root / "state.json"
        self.sent = self.root / "send.log"
        mocks = self.root / "bin"
        mocks.mkdir()
        curl = mocks / "curl"
        curl.write_text('#!/bin/bash\ncase "${!#}" in *tape*) printf "%s" "$TAPE_STATUS";; *) printf "%s" "$ORO_STATUS";; esac\n')
        python = mocks / "python3"
        python.write_text('#!/bin/bash\nif [[ "$1" == */telegram_dual_write.py ]]; then\n  printf "%s\\n" "$*" >>"$SEND_LOG"\n  cat >>"$SEND_LOG"\n  exit "$SEND_CODE"\nfi\nexec /usr/bin/python3 "$@"\n')
        curl.chmod(0o700)
        python.chmod(0o700)
        self.env = {**os.environ, "PATH": str(mocks)+":"+os.environ["PATH"], "OPENCLAW_SITE_HEALTH_STATE": str(self.state), "SEND_LOG": str(self.sent), "SEND_CODE": "0", "TAPE_STATUS": "200", "ORO_STATUS": "200"}

    def run_check(self, **kwargs):
        return subprocess.run(["bash", str(SCRIPT)], env={**self.env, **kwargs}, capture_output=True, text=True)

    def test_healthy_silent(self):
        r = self.run_check()
        self.assertEqual(r.returncode, 0, r.stderr)
        self.assertEqual(r.stdout.strip(), "NO_REPLY")
        self.assertFalse(self.sent.exists())

    def test_fail_repeat_recovery(self):
        self.assertIn("网站体检失败", self.run_check(TAPE_STATUS="503").stdout)
        self.assertIn("--category jobs --kind site_health --loud", self.sent.read_text())
        self.assertEqual(self.run_check(TAPE_STATUS="503").stdout.strip(), "NO_REPLY")
        self.assertIn("网站已恢复", self.run_check().stdout)
        self.assertEqual(self.run_check().stdout.strip(), "NO_REPLY")

    def test_changed_failure_not_suppressed(self):
        self.run_check(TAPE_STATUS="503")
        self.assertIn("网站体检失败", self.run_check(TAPE_STATUS="503", ORO_STATUS="502").stdout)

    def test_persistent_after_hour(self):
        self.run_check(TAPE_STATUS="503")
        state = json.loads(self.state.read_text())
        state["last_notice"] -= 3601
        self.state.write_text(json.dumps(state))
        self.assertIn("网站体检失败", self.run_check(TAPE_STATUS="503").stdout)

    def test_concurrent_run_skipped(self):
        with open(str(self.state) + ".lock", "w") as lock:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
            r = self.run_check(TAPE_STATUS="503")
            self.assertEqual(r.returncode, 0, r.stderr)
            self.assertEqual(r.stdout.strip(), "NO_REPLY")
            self.assertFalse(self.sent.exists())

    def test_legacy_failure_state_is_not_silenced(self):
        self.state.write_text('{"fail": true}')
        self.assertIn("网站体检失败", self.run_check(TAPE_STATUS="503").stdout)

    def test_failed_delivery_preserves_state(self):
        self.run_check()
        old = self.state.read_bytes()
        r = self.run_check(TAPE_STATUS="503", SEND_CODE="1")
        self.assertNotEqual(r.returncode, 0)
        self.assertEqual(self.state.read_bytes(), old)
        self.assertIn("网站体检失败", self.run_check(TAPE_STATUS="503").stdout)

    def test_failed_recovery_retried(self):
        self.run_check(TAPE_STATUS="503")
        old = self.state.read_bytes()
        self.assertNotEqual(self.run_check(SEND_CODE="1").returncode, 0)
        self.assertEqual(self.state.read_bytes(), old)
        self.assertIn("网站已恢复", self.run_check().stdout)

if __name__ == "__main__":
    unittest.main()
