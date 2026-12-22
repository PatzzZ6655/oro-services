"""Temporary contacts rank first on Slack job cards, with one SMS link each."""

import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import oro_common as oc  # noqa: E402


class TemporaryContactSlackTests(unittest.TestCase):
    def test_ranks_temporary_first_with_badge_note_and_one_sms_each(self):
        people = oc._people_from_endpoint({
            "contacts": [
                {"name": "Sam Tenant", "phone": "0412345678", "role": "tenant"},
                {"name": "Ada Friend", "phone": "0498765432", "role": "other", "note": "Tenant's friend"},
                {"name": "Pat Owner", "phone": "0411000000", "role": "owner"},
                {"name": "Ada Friend", "phone": "0498 765 432", "role": "other", "note": "duplicate"},
            ],
        })
        self.assertEqual([person["name"] for person in people], ["Ada Friend", "Sam Tenant"])
        self.assertEqual(people[0]["note"], "Tenant's friend")
        self.assertEqual(people[0]["role"], "other")
        text = "\n".join(oc.format_active_job_lines({
            "brand": "Emoro",
            "address": "12 Test Street, Richmond",
            "status": "Scheduled",
            "id": "job-1",
            "tenants": [
                {"name": "Sam Tenant", "phone": "0412345678", "role": "tenant"},
                {"name": "Ada Friend", "phone": "0498765432", "role": "other", "note": "代开门"},
            ],
        }))
        self.assertLess(text.index("Ada Friend"), text.index("Sam Tenant"))
        self.assertIn("临时", text)
        self.assertIn("代开门", text)
        self.assertEqual(text.count("💬短信"), 2)
        self.assertNotIn("Pat Owner", text)

    def test_a_job_with_only_a_temporary_contact_does_not_rename_the_tenant(self):
        common = oc._own_job_to_common({
            "id": "job-2",
            "title": "Ray_12 Test Street_Tap",
            "brand": "emoro",
            "address": "12 Test Street",
            "status": "Scheduled",
            "contacts": [{"name": "Ada Friend", "phone": "0498765432", "role": "other", "note": "keys"}],
            "tenant": "",
            "phone": "",
        })
        self.assertFalse(common.get("tenant"))
        shown = oc.tenants_for_job(common)
        self.assertEqual(shown[0]["name"], "Ada Friend")
        self.assertTrue(oc.is_temporary_contact(shown[0]))


if __name__ == "__main__":
    unittest.main()
