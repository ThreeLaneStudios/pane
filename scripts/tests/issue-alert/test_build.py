#!/usr/bin/env python3
"""Tests for scripts/issue-alert/build.py (#1402).

Each test runs the script as the workflow does, on a made-up event file, with
made-up team ids and a fake `gh` on PATH.
"""
import json
import os
import pathlib
import subprocess
import sys
import tempfile
import unittest

BUILD = pathlib.Path(__file__).resolve().parents[2] / "issue-alert" / "build.py"
REPO = "owner/repo"
TEAM_A, TEAM_B, OUTSIDER = 1111, 2222, 3333
LINK = f"https://github.com/{REPO}/issues/7"
ZW = "\u200b"

FAKE_GH = """#!/usr/bin/env bash
printf '%s\\n' "$*" >>"$GH_CALLS"
if [ -n "${FAKE_FAIL:-}" ]; then echo "gh: Not Found (HTTP 404)" >&2; exit 1; fi
cat "$FAKE_ISSUE"
"""


def issue(author=OUTSIDER, title="A bug", number=7, login="someone", body="SECRET BODY"):
    return {"number": number, "title": title, "body": body,
            "user": {"id": author, "login": login}}


class Build(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.work = pathlib.Path(self.tmp.name)
        (self.work / "gh").write_text(FAKE_GH)
        (self.work / "gh").chmod(0o755)

    def run_build(self, event, name="issues", api=None, **extra):
        work = self.work
        (work / "event.json").write_text(event if isinstance(event, str) else json.dumps(event))
        (work / "api.json").write_text(json.dumps(api))
        (work / "out").write_text("")
        (work / "calls").write_text("")
        (work / "payload.json").unlink(missing_ok=True)
        env = {
            "PATH": f"{work}{os.pathsep}{os.environ['PATH']}",
            "GITHUB_EVENT_NAME": name, "GITHUB_EVENT_PATH": str(work / "event.json"),
            "GITHUB_REPOSITORY": REPO, "GITHUB_OUTPUT": str(work / "out"),
            "KITTEH_MATT_ID": str(TEAM_A), "KITTEH_BRIT_ID": str(TEAM_B),
            "GH_CALLS": str(work / "calls"), "FAKE_ISSUE": str(work / "api.json"),
            **extra,
        }
        env = {k: v for k, v in env.items() if v is not None}
        r = subprocess.run([sys.executable, "-I", str(BUILD), str(work / "payload.json")],
                           env=env, capture_output=True, text=True)
        out = (work / "out").read_text()
        payload = work / "payload.json"
        return r, out, json.loads(payload.read_text()) if payload.exists() else None

    def sent(self, **fields):
        r, out, payload = self.run_build({"action": "opened", "issue": issue(**fields)})
        self.assertEqual((r.returncode, out), (0, "send=true\n"), r.stdout + r.stderr)
        return payload

    def assert_red(self, result):
        r, out, payload = result
        self.assertNotEqual(r.returncode, 0, r.stdout)
        self.assertEqual((out, payload), ("", None))
        self.assertIn("::error::", r.stdout)

    def test_outsider_sends_exactly_one_line_payload(self):
        self.assertEqual(self.sent(), {
            "content": f"New issue from someone: A bug {LINK}",
            "allowed_mentions": {"parse": []},
            "flags": 4,
        })

    def test_team_ids_send_nothing(self):
        for author in (TEAM_A, TEAM_B):
            r, out, payload = self.run_build({"issue": issue(author=author)})
            self.assertEqual((r.returncode, out, payload), (0, "send=false\n", None), r.stderr)

    def test_hostile_title_is_made_harmless(self):
        title = ("@everyone <@123> see https://evil.example/x and evil.example/y [a](b) "
                 "**bold** `code` ||spoil||")
        content = self.sent(title=title)["content"]
        self.assertNotIn("@everyone", content)
        self.assertIn(f"@{ZW}everyone", content)
        self.assertIn(f"\\<@{ZW}123\\>", content)
        self.assertEqual(content.count("://"), 1, "only our own link may be a link")
        self.assertIn(f"evil.example{ZW}/y", content)
        self.assertIn("\\[a\\]\\(b\\)", content)
        self.assertIn("\\*\\*bold\\*\\* \\`code\\` \\|\\|spoil\\|\\|", content)

    def test_newlines_and_hidden_characters_are_removed(self):
        content = self.sent(title="one\n# head\r\n\u202eflip\u200bped")["content"]
        self.assertEqual(content, f"New issue from someone: one \\# head flipped {LINK}")

    def test_long_title_is_cut_to_100_characters(self):
        content = self.sent(title="x" * 300)["content"]
        self.assertEqual(content, f"New issue from someone: {'x' * 99}\u2026 {LINK}")

    def test_empty_title_is_named_as_such(self):
        self.assertIn("(no title)", self.sent(title="\u200b  ")["content"])

    def test_login_is_cleaned_too(self):
        content = self.sent(login="x_y[bot]\n@here")["content"]
        self.assertIn(f"x\\_y\\[bot\\] @{ZW}here", content)

    def test_body_never_appears_and_title_is_not_logged(self):
        r, _, payload = self.run_build({"issue": issue(title="::warning::TITLE")})
        self.assertNotIn("SECRET BODY", json.dumps(payload))
        self.assertNotIn("SECRET BODY", r.stdout + r.stderr)
        self.assertNotIn("TITLE", r.stdout + r.stderr)

    def test_missing_or_bad_team_ids_fail(self):
        for name in ("KITTEH_MATT_ID", "KITTEH_BRIT_ID"):
            for value in (None, "", "abc"):
                with self.subTest(name=name, value=value):
                    self.assert_red(self.run_build({"issue": issue()}, **{name: value}))

    def test_bad_event_fails(self):
        for event in ("not json", [], {}, {"issue": {"number": 7, "title": "t"}},
                      {"issue": issue(number="7")}, {"issue": issue(author="3333")}):
            with self.subTest(event=event):
                self.assert_red(self.run_build(event))

    def test_other_event_fails(self):
        self.assert_red(self.run_build({"issue": issue()}, name="push"))

    def test_hand_start_reads_the_named_issue_and_sends_any_author(self):
        r, out, payload = self.run_build(
            {"inputs": {"issue_number": "7"}}, name="workflow_dispatch", api=issue(author=TEAM_A))
        self.assertEqual((r.returncode, out), (0, "send=true\n"), r.stdout + r.stderr)
        self.assertEqual(payload["content"], f"New issue from someone: A bug {LINK}")
        self.assertEqual((self.work / "calls").read_text(), f"api repos/{REPO}/issues/7\n")

    def test_hand_start_refuses_a_non_digit_number(self):
        for number in ("", "7a", "-7", "7/../8", "7\n8", "\u0667", None):
            with self.subTest(number=number):
                self.assert_red(self.run_build(
                    {"inputs": {"issue_number": number}}, name="workflow_dispatch", api=issue()))
                self.assertEqual((self.work / "calls").read_text(), "")

    def test_hand_start_fails_when_the_issue_cannot_be_read(self):
        result = self.run_build({"inputs": {"issue_number": "7"}}, name="workflow_dispatch",
                                api=issue(), FAKE_FAIL="1")
        self.assert_red(result)
        self.assertIn("HTTP 404", result[0].stdout)

    def test_hand_start_refuses_a_different_issue(self):
        self.assert_red(self.run_build(
            {"inputs": {"issue_number": "8"}}, name="workflow_dispatch", api=issue()))


if __name__ == "__main__":
    unittest.main()
