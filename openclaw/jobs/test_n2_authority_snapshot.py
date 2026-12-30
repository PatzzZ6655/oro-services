"""Synthetic offline tests: no provider, state, or user traffic outside tmp."""
import io
import json
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

import oro_common as oc
import keys_return as kr
import new_work_order as nw

A, B = 'a'*32, 'b'*32

def row(ident=A, **kw):
    return dict(id=ident, source='own', brand='emporo', authorityAliases=[], title='Synthetic_12 Fixture Street_Repair',
                address='12 Fixture Street', status='New Work Order', vacant=True,
                completedAt='2026-11-20', keysReturned=False, **kw)

def response(jobs, marker='n2-v1'):
    d={'ok': True, 'jobs':jobs}
    if marker is not None: d['authoritySnapshot']=marker
    return io.BytesIO(json.dumps(d).encode())

class SnapshotTests(unittest.TestCase):
    def setUp(self):
        self.tmp=tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        for p in (patch.object(oc,'STATE_DIR',Path(self.tmp.name)),patch.object(oc,'DRY_RUN',False),patch.object(oc,'read_secret_text',return_value='synthetic'),patch.object(oc,'notion_request',side_effect=AssertionError('no direct Notion read'))):
            p.start(); self.addCleanup(p.stop)
    def fetch(self, jobs, marker='n2-v1'):
        with patch.object(oc.urllib.request,'urlopen',return_value=response(jobs,marker)):
            return oc.fetch_cutoff_snapshot()
    def test_latch_downgrade_and_bad_marker(self):
        self.assertTrue(self.fetch([row()])[1]); self.assertTrue((oc.STATE_DIR/'n2-authority-snapshot.json').exists())
        with self.assertRaisesRegex(RuntimeError,'cannot downgrade'): self.fetch([],None)
        with self.assertRaisesRegex(RuntimeError,'unsupported'): self.fetch([], 'future')
    def test_duplicate_alias_and_malformed_rejected(self):
        one=row(); one['authorityAliases']=[B]
        with self.assertRaisesRegex(RuntimeError,'duplicate'): self.fetch([one,row(B)])
        with self.assertRaisesRegex(RuntimeError,'invalid list'): self.fetch(None)
        with self.assertRaisesRegex(RuntimeError,'missing authority snapshot'): self.fetch([one],None)
    def test_full_snapshot_no_other_notion_read_and_hold_card(self):
        one=row(migrationHold=True); two=row(B); two['source']='notion'; two['brand']='emoro'
        with patch.object(oc,'fetch_cutoff_snapshot',return_value=([one,two],True)):
            actual=oc.iter_cutoff_jobs(); self.assertEqual(len(actual),2); self.assertEqual(actual[1]['_authority_source'],'notion')
            groups,_=oc.active_jobs_by_group(actual)
            self.assertEqual(groups[0][0], "Migration Review")
            card=oc.format_job_section_mrkdwn(groups[0][1][0])
            self.assertIn('Migration review required',card);self.assertNotIn('maps',card);self.assertNotIn('SMS',card)
            keys=kr.keys_jobs(); self.assertEqual(len(keys),2); self.assertTrue(any('Keys-return review required' in kr.format_line(k) for k in keys))
    def test_test_marker_after_underscore_is_not_real(self):
        self.assertTrue(oc.is_test_job({"title":"Fixture_TEST ONLY"}))
        self.assertFalse(oc.is_test_job({"title":"ProTESTing"}))
    def test_new_job_alias_not_reposted_and_hold_not_consumed(self):
        one=row(); one['authorityAliases']=[B]; one=oc._own_job_to_common(one)
        hold=oc._own_job_to_common(row('c'*32,migrationHold=True))
        state={'seeded':True,'posted':[B]}
        with patch.object(nw,'nwo_jobs',return_value=[one,hold]),patch.object(oc,'load_state',return_value=state),patch.object(oc,'slack_post_blocks') as send,patch.object(oc,'save_state') as save:
            self.assertEqual(nw.main(),0);send.assert_not_called();save.assert_not_called()
        self.assertEqual(state['posted'],[B])

if __name__=='__main__': unittest.main()
