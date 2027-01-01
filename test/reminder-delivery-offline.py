"""Isolated verification: all job inputs synthetic, no provider or real Telegram traffic."""
import contextlib
import io
import pathlib
import os
import subprocess
import tempfile
import sys
import unittest
from unittest.mock import patch

# Keep the checkout clean for the migration admission tests that run next.
sys.dont_write_bytecode = True

ROOT=pathlib.Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT/"openclaw/jobs"))
import keys_return as kr
import oro_common as oc

def row(**kwargs):
    return {"id":"a"*32,"source":"own","brand":"emoro","title":"Synthetic fixture","address":"fixture","vacantCollectKeys":True,"vacant":True,"completedAt":"2026-01-02","keysReturned":False,**kwargs}

class KeyReminder(unittest.TestCase):
    def setUp(self):
        for p in (patch.object(oc,"notion_request",side_effect=AssertionError("no direct Notion call")), patch.object(oc,"job_log"), patch.object(oc,"DRY_RUN",False)):
            m=p.start()
            self.addCleanup(p.stop)
        self.log=oc.job_log

    def run_main(self):
        out=io.StringIO()
        with contextlib.redirect_stdout(out):
            rc=kr.main()
        return rc,out.getvalue()

    def test_empty_success_distinguishable(self):
        with patch.object(oc,"fetch_cutoff_snapshot",return_value=([],True)):
            self.assertEqual(self.run_main(),(0,"NO_REPLY\n"))
            self.log.assert_called_with("keys_return","authority=n2-v1 snapshot_ok candidates=0")

    def test_fetch_failure_nonzero_and_no_notification(self):
        with patch.object(oc,"fetch_cutoff_snapshot",side_effect=RuntimeError("cutoff-jobs HTTP 503")):
            rc,out=self.run_main()
            self.assertNotEqual(rc,0)
            self.assertEqual(out,"NO_REPLY\n")
            self.log.assert_called()

    def test_returned_keys_excluded(self):
        with patch.object(oc,"fetch_cutoff_snapshot",return_value=([row(keysReturned=True)],True)):
            self.assertEqual(self.run_main(),(0,"NO_REPLY\n"))

    def test_active_keys_reminder(self):
        with patch.object(oc,"fetch_cutoff_snapshot",return_value=([row()],True)):
            rc,out=self.run_main()
            self.assertEqual(rc,0)
            self.assertIn("Return keys",out)

    def test_migration_hold_remains_review(self):
        with patch.object(oc,"fetch_cutoff_snapshot",return_value=([row(migrationHold=True)],True)):
            rc,out=self.run_main()
            self.assertEqual(rc,0)
            self.assertIn("Keys-return review required",out)

    def test_no_appointment_required_if_not_complete(self):
        with patch.object(oc,"fetch_cutoff_snapshot",return_value=([row(completedAt="")],True)):
            self.assertEqual(self.run_main(),(0,"NO_REPLY\n"))

class WrapperPolicy(unittest.TestCase):
    def run_wrapper(self,name,category,producer_rc=0,send_rc=0,message="fixture reminder"):
        with tempfile.TemporaryDirectory() as temp:
            root=pathlib.Path(temp)
            jobs=root/"jobs"
            (jobs/"life-reminders").mkdir(parents=True)
            bin_dir=root/"bin"
            bin_dir.mkdir()
            mock=bin_dir/"python3"
            mock.write_text("""#!/bin/sh
case "$1" in
  */telegram_dual_write.py)
    printf '%s\\n' "$*" > "$MARKER"
    cat >> "$MARKER"
    exit "$SEND_RC" ;;
  *) printf '%s\\n' "$MESSAGE"; exit "$PRODUCER_RC" ;;
esac
""")
            mock.chmod(0o700)
            script=root/"wrapper.sh"
            # Only the copied fixture is rewritten away from any real filesystem paths.
            script.write_text((ROOT/"openclaw/jobs"/name).read_text().replace("/home/ubuntu/.openclaw/jobs",str(jobs)))
            marker=root/"marker"
            env={**os.environ,"PATH":str(bin_dir)+":"+os.environ["PATH"],"MARKER":str(marker),"PRODUCER_RC":str(producer_rc),"SEND_RC":str(send_rc),"MESSAGE":message}
            result=subprocess.run(["sh",str(script)],env=env,capture_output=True,text=True)
            trace=marker.read_text() if marker.exists() else None
            return result,trace

    def test_wrapper_uses_silent(self):
        for name,category in (("keys_return.sh","jobs"),("life-reminders/birthdays.sh","life"),("life-reminders/evening.sh","life")):
            with self.subTest(name=name):
                r,trace=self.run_wrapper(name,category)
                self.assertEqual(r.returncode,0)
                self.assertIn(f"--category {category} --silent",trace)
                self.assertIn("fixture reminder",trace)

    def test_wrapper_propagates_delivery_failure(self):
        for name,category in (("keys_return.sh","jobs"),("life-reminders/birthdays.sh","life"),("life-reminders/evening.sh","life")):
            with self.subTest(name=name):
                r,trace=self.run_wrapper(name,category,send_rc=1)
                self.assertNotEqual(r.returncode,0)
                self.assertIsNotNone(trace)

    def test_wrapper_never_sends_when_producer_fails(self):
        for name,category in (("keys_return.sh","jobs"),("life-reminders/birthdays.sh","life"),("life-reminders/evening.sh","life")):
            with self.subTest(name=name):
                r,trace=self.run_wrapper(name,category,producer_rc=1)
                self.assertNotEqual(r.returncode,0)
                self.assertIsNone(trace)

    def test_routine_silence_and_visible_delivery_failure(self):
        for name,category in (("keys_return.sh","jobs"),("life-reminders/birthdays.sh","life"),("life-reminders/evening.sh","life")):
            with self.subTest(name=name):
                lines=(ROOT/"openclaw/jobs"/name).read_text().splitlines()
                send=[l for l in lines if "telegram_dual_write.py" in l]
                self.assertEqual(len(send),1)
                self.assertIn(f"--category {category} --silent",send[0])
                self.assertNotIn("|| true",send[0])

if __name__=="__main__":
    unittest.main()
