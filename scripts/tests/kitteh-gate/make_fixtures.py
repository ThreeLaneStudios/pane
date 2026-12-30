#!/usr/bin/env python3
"""Builds the kitteh-gate test scenarios.

Usage: make_fixtures.py OUTDIR
Writes one JSON scenario per case into OUTDIR plus OUTDIR/manifest.txt with the
columns (separated by |): name, expected exit code, text the output must contain, text the
output must NOT contain, env to set (k=v, comma separated), env to unset.

Ids come from the environment (sourced from scripts/ci-guards/
kitteh-gate-config.sh by the runner), so no id is written down here.

Exit codes the gate must use: 0 pass, 1 denied, 2 error (fails closed).
"""
import json
import os
import sys
from datetime import datetime, timedelta, timezone

OUT = sys.argv[1]
BOT = int(os.environ["KITTEH_BOT_ID"])
MATT = int(os.environ["KITTEH_MATT_ID"])
DEP = int(os.environ["KITTEH_DEPENDABOT_ID"])
BUMP = os.environ["BUMP_ALLOWLIST"].split("\n")
OTHER = 111
REPO = "ThreeLaneStudios/pane"
NUM = 4242
HEAD = "a" * 40
OLD = "b" * 40
LABEL = os.environ["KITTEH_LABEL_NAME"]
CTX = os.environ["KITTEH_STATUS_CONTEXT"]
T0 = datetime(2026, 12, 1, 10, 0, 0, tzinfo=timezone.utc)

_seq = [1000]


def T(n):
    return (T0 + timedelta(seconds=n)).strftime("%Y-%m-%dT%H:%M:%SZ")


def nid():
    _seq[0] += 1
    return _seq[0]


def status(state, n, creator=BOT, ctx=CTX):
    return {"id": nid(), "state": state, "context": ctx, "created_at": T(n),
            "creator": {"id": creator, "login": "someone"}}


def event(kind, n, actor=MATT, label=LABEL):
    return {"id": nid(), "event": kind, "created_at": T(n),
            "actor": {"id": actor, "login": "someone"}, "label": {"name": label}}


def newest_first(items):
    return sorted(items, key=lambda s: (s["created_at"], s["id"]), reverse=True)


def pr(author_id=1234, login="somebody", sha=HEAD, labels=(), branch="feat/1-x",
       title="a change", body=""):
    return {"number": NUM, "state": "open", "user": {"id": author_id, "login": login},
            "head": {"sha": sha, "ref": branch}, "title": title, "body": body,
            "labels": [{"name": n} for n in labels]}


def changed(name, additions=1, deletions=0, old=None):
    f = {"filename": name, "status": "renamed" if old else "modified",
         "additions": additions, "deletions": deletions}
    if old:
        f["previous_filename"] = old
    return f


def scen(statuses=(), events=(), labels=(), files=None, author_id=1234,
         login="somebody", sha=HEAD, old_statuses=(), branch="feat/1-x",
         title="a change", body="", messages=("a commit",), **extra):
    if files is None:
        files = [changed("src/a.ts")]
    head_pr = pr(author_id, login, sha, labels, branch, title, body)
    head_pr["commits"] = len(messages)
    sc = {"repo": REPO, "number": NUM, "pr": head_pr,
          "commits": [{"commit": {"message": m}} for m in messages],
          "files": files,
          "statuses": {sha: newest_first(list(statuses)), OLD: newest_first(list(old_statuses))},
          "events": sorted(events, key=lambda e: (e["created_at"], e["id"]))}
    sc.update(extra)
    # Deep copy so a case that deletes a field cannot change a shared fixture.
    return json.loads(json.dumps(sc))


cases = []


def case(name, sc, exit_code, needle="", absent="", env="", unset=""):
    cases.append((name, sc, exit_code, needle, absent, env, unset))


OK = [status("success", 10)]
GOOD_EVENT = [event("labeled", 20)]
L = [LABEL]

# --- the status rule ---
case("no_status", scen(events=GOOD_EVENT, labels=L), 1, "STATUS:", "LABEL:")
case("status_wrong_creator", scen([status("success", 10, creator=OTHER)], GOOD_EVENT, L), 1, "STATUS:", "LABEL:")
case("status_wrong_context", scen([status("success", 10, ctx="kitteh")], GOOD_EVENT, L), 1, "STATUS:", "LABEL:")
for st in ("failure", "error", "pending"):
    case(f"status_{st}", scen([status(st, 10)], GOOD_EVENT, L), 1, "STATUS:", "LABEL:")
case("success_on_older_sha_only", scen(events=GOOD_EVENT, labels=L, old_statuses=OK), 1, "STATUS:", "LABEL:")
case("success_then_failure", scen([status("success", 10), status("failure", 12)], [event("labeled", 20)], L), 1, "STATUS:")

# --- the label rule ---
case("success_no_label", scen(OK, [], []), 1, "LABEL:", "STATUS:")
case("label_by_other_actor", scen(OK, [event("labeled", 20, actor=OTHER)], L), 1, "LABEL:", "STATUS:")
case("label_before_status", scen(OK, [event("labeled", 5)], L), 1, "LABEL:", "STATUS:")
case("label_same_second_as_status", scen(OK, [event("labeled", 10)], L), 1, "LABEL:", "STATUS:")
case("label_after_status_GREEN", scen(OK, GOOD_EVENT, L), 0, "LABEL ok")
case("label_after_status_core_path_GREEN",
     scen(OK, GOOD_EVENT, L, files=[{"filename": ".github/workflows/x.yml", "status": "modified"}]), 0, "LABEL ok")
case("label_removed_after", scen(OK, [event("labeled", 20), event("unlabeled", 22)], []), 1, "LABEL:", "STATUS:")
case("label_unlabeled_then_labeled_again_GREEN",
     scen(OK, [event("labeled", 20), event("unlabeled", 22), event("labeled", 24)], L), 0, "LABEL ok")
case("label_relabeled_by_other_last",
     scen(OK, [event("labeled", 20), event("unlabeled", 22), event("labeled", 24, actor=OTHER)], L), 1, "LABEL:", "STATUS:")
case("label_event_says_labeled_but_not_on_pr_now", scen(OK, GOOD_EVENT, []), 1, "LABEL:", "STATUS:")
case("label_named_not_kitteh_reviewed",
     scen(OK, [event("labeled", 20, label="not-" + LABEL)], ["not-" + LABEL]), 1, "LABEL:", "STATUS:")
case("label_named_in_other_case",
     scen(OK, [event("labeled", 20, label="Kitteh-Reviewed")], ["Kitteh-Reviewed"]), 1, "LABEL:", "STATUS:")
case("only_event_is_for_not_kitteh_reviewed_while_exact_label_is_on_pr",
     scen(OK, [event("labeled", 20, label="not-" + LABEL)], [LABEL, "not-" + LABEL]), 1, "LABEL:", "STATUS:")
case("pr_label_is_a_superstring_event_is_exact",
     scen(OK, GOOD_EVENT, ["not-" + LABEL]), 1, "LABEL:", "STATUS:")

# --- unbroken run of successes ---
case("success_failure_success_label_between_first_two",
     scen([status("success", 10), status("failure", 14), status("success", 18)], [event("labeled", 12)], L),
     1, "LABEL:", "STATUS:")
case("success_failure_success_label_after_last_GREEN",
     scen([status("success", 10), status("failure", 14), status("success", 18)], [event("labeled", 20)], L),
     0, "LABEL ok")
case("unbroken_run_label_after_oldest_success_GREEN",
     scen([status("success", 10), status("success", 14), status("success", 18)], [event("labeled", 12)], L),
     0, "LABEL ok")

# --- bump-only and Dependabot ---
bump_files = [{"filename": f, "status": "modified"} for f in BUMP]
case("bump_only_GREEN", scen(files=bump_files), 0, "bump-only")
case("bump_only_plus_one_file", scen(files=bump_files + [{"filename": "src/a.ts", "status": "added"}]), 1, "STATUS:")
case("bump_only_one_file_missing", scen(files=bump_files[:-1]), 1, "STATUS:")
renamed = [dict(f) for f in bump_files]
renamed[1] = {"filename": renamed[1]["filename"], "status": "renamed",
              "previous_filename": "src-tauri/src/ai/old.rs"}
case("rename_into_bump_file_from_core_path", scen(files=renamed), 1, "STATUS:")
case("bump_only_extra_file_on_page_two",
     scen(files=bump_files + [{"filename": "src/late.ts", "status": "added"}], max_per_page=len(BUMP)),
     1, "STATUS:")
case("dependabot_by_id_GREEN", scen(author_id=DEP, login="dependabot[bot]"), 0, "Dependabot")
case("dependabot_login_with_other_id", scen(author_id=999, login="dependabot[bot]"), 1, "STATUS:")
case("login_contains_dependabot_other_id", scen(author_id=998, login="not-dependabot-at-all"), 1, "STATUS:")

# --- real paging ---
noise = [status("success", 100 + i, creator=OTHER, ctx="ci/other") for i in range(140)]
case("paging_statuses_over_100_kitteh_on_page_two_GREEN",
     scen([status("success", 10)] + noise, [event("labeled", 20)], L), 0, "LABEL ok")
run = [status("success", 2 * i + 2) for i in range(150)]
case("paging_statuses_run_of_150_label_after_oldest_GREEN",
     scen(run, [event("labeled", 3)], L), 0, "LABEL ok")
ev_noise = [event("labeled", 30 + i, label="bug") for i in range(34)]
case("paging_events_over_30_label_on_page_two_GREEN",
     scen(OK, ev_noise + [event("labeled", 100)], L, max_per_page=30), 0, "LABEL ok")
ev_many = [event("labeled", 20)] + [event("labeled", 30 + i, label="bug") for i in range(240)] \
    + [event("labeled", 400, actor=OTHER)]
case("paging_events_over_100_last_event_on_page_three",
     scen(OK, ev_many, L), 1, "LABEL:", "STATUS:")

# --- fails closed ---
# The head moves while the gate runs: the first PR read serves HEAD, later
# reads serve another SHA. The gate must error, not decide on stale data.
case("head_changed_mid_run", scen(OK, GOOD_EVENT, L, pr_head_after_first_read="c" * 40),
     2, "head changed", "PASS")
# A paged list that fails on page two is an error, not a partial answer.
case("api_failure_files_page_two",
     scen(OK, GOOD_EVENT, L, files=[{"filename": f"src/f{i}.ts", "status": "added"} for i in range(6)],
          max_per_page=2, fail_from_page={"files": 2}), 2, "ERROR:")
for kind in ("pr", "files", "statuses", "events"):
    case(f"api_failure_{kind}", scen(OK, GOOD_EVENT, L, fail=[kind]), 2, "ERROR:")
bad = scen(OK, GOOD_EVENT, L)
del bad["pr"]["head"]["sha"]
case("missing_head_sha", bad, 2, "head sha")
bad = scen(OK, GOOD_EVENT, L)
del bad["pr"]["user"]["id"]
case("missing_author_id", bad, 2, "author id")
bad = scen(OK, GOOD_EVENT, L)
del bad["pr"]["labels"]
case("missing_pr_labels", bad, 2, "labels")
bad = scen(OK, GOOD_EVENT, L)
del bad["events"][0]["actor"]
case("label_event_missing_actor", bad, 2, "actor")
bad = scen(OK, GOOD_EVENT, L)
del bad["statuses"][HEAD][0]["creator"]
case("status_missing_creator", bad, 2, "creator")
bad = scen(OK, GOOD_EVENT, L)
bad["pr"]["head"]["sha"] = "not-a-sha; echo hi"
case("head_sha_not_hex", bad, 2, "head sha")
case("pr_number_not_numeric", scen(OK, GOOD_EVENT, L), 2, "PR_NUMBER", env="PR_NUMBER=12;echo hi")
case("pr_number_missing", scen(OK, GOOD_EVENT, L), 2, "PR_NUMBER", unset="PR_NUMBER")
case("config_bot_id_missing", scen(OK, GOOD_EVENT, L), 2, "KITTEH_BOT_ID", unset="KITTEH_BOT_ID")
case("config_matt_id_missing", scen(OK, GOOD_EVENT, L), 2, "KITTEH_MATT_ID", unset="KITTEH_MATT_ID")
case("config_dependabot_id_missing", scen(OK, GOOD_EVENT, L), 2, "KITTEH_DEPENDABOT_ID", unset="KITTEH_DEPENDABOT_ID")
case("config_bump_allowlist_missing", scen(OK, GOOD_EVENT, L), 2, "BUMP_ALLOWLIST", unset="BUMP_ALLOWLIST")

# --- the auto pull request rule (#1404) ---
AUTO = "auto/2026-12-30"


def auto(files=None, **kw):
    """An auto PR (by branch) with a good status and label."""
    kw.setdefault("branch", AUTO)
    return scen(OK, GOOD_EVENT, L, files=files, **kw)


def build_label(kind, n, actor=MATT):
    return event(kind, n, actor=actor, label="auto-build")


SCRIPT = [changed("scripts/x.sh")]
MARKED = {"77": [build_label("labeled", 1)]}


def ref(files=SCRIPT, issues=MARKED, **kw):
    """A PR on an ordinary branch that may be auto through a reference."""
    kw.setdefault("branch", "feat/1-x")
    return auto(files, issue_events=issues, **kw)


case("auto_branch_script_denied_with_good_status_and_label", auto(SCRIPT), 1, "scripts/x.sh", "STATUS:")
case("auto_branch_message_says_why", auto(SCRIPT), 1, "FAIL AUTO: branch auto/2026-12-30")
case("auto_branch_any_case_denied", auto(SCRIPT, branch="Auto/x"), 1, "AUTO:")
case("auto_branch_src_only_GREEN", auto(), 0, "AUTO ok")
case("auto_without_status_still_names_file",
     scen(events=GOOD_EVENT, labels=L, files=SCRIPT, branch=AUTO), 1, "scripts/x.sh")
case("auto_src_without_label_denied", scen(OK, branch=AUTO), 1, "LABEL:")
case("non_auto_branch_scripts_GREEN", ref(issues={}), 0, "LABEL ok", "AUTO")
case("branch_automation_is_not_auto_GREEN", auto(SCRIPT, branch="automation/x"), 0, "LABEL ok", "AUTO")

case("ref_in_title_denied", ref(title="gate: a change (#77)"), 1, "issue #77")
case("ref_in_body_denied", ref(body="Fixes #77"), 1, "issue #77")
case("ref_in_commit_message_only_denied", ref(messages=("one", "two\n\nPart of #77")), 1, "issue #77")
case("ref_in_commit_on_page_two_denied",
     ref(messages=("one", "two", "three #77"), max_per_page=2), 1, "issue #77")
for name, text in (("short_repo", "pane#77"), ("full_repo", "ThreeLaneStudios/pane#77"),
                   ("url", "https://github.com/ThreeLaneStudios/pane/issues/77"), ("gh", "GH-77")):
    case(f"ref_form_{name}_denied", ref(body=f"Closes {text}."), 1, "issue #77")
case("ref_to_labelled_issue_src_only_GREEN", ref(None, body="Fixes #77"), 0, "AUTO ok")
case("ref_null_body_GREEN", ref(body=None), 0, "LABEL ok", "AUTO")
FOREIGN = {n: [build_label("labeled", 1)] for n in ("36", "37", "38", "39")}
case("ref_foreign_and_unknown_ignored_GREEN",
     ref(issues=FOREIGN, gone_issues=["556"],
         body="pane-other-repo#36 other/pane#37 foo-#38 x/GH-39 #555 #556"), 0, "LABEL ok", "AUTO")
case("ref_events_500_fails_closed", ref(broken_issues=["88"], body="#88"), 2, "ERROR:")
case("ref_101_distinct_fails_closed",
     ref(body=" ".join(f"#{n}" for n in range(1000, 1101))), 2, "references")
case("ref_100_distinct_GREEN",
     ref(body=" ".join(f"#{n}" for n in range(1000, 1100))), 0, "LABEL ok")

case("build_label_removed_by_other_still_counts",
     ref(issues={"77": [build_label("labeled", 1), build_label("unlabeled", 2, OTHER)]}, body="#77"),
     1, "issue #77")
case("build_label_removed_by_maintainer_ends_it_GREEN",
     ref(issues={"77": [build_label("labeled", 1), build_label("unlabeled", 2)]}, body="#77"),
     0, "LABEL ok", "AUTO")
case("build_label_readded_after_maintainer_removal",
     ref(issues={"77": [build_label("labeled", 1), build_label("unlabeled", 2),
                        build_label("labeled", 3, OTHER)]}, body="#77"), 1, "issue #77")
case("other_label_on_issue_GREEN",
     ref(issues={"77": [event("labeled", 1, label="bug")]}, body="#77"), 0, "LABEL ok", "AUTO")

# Refused paths.
for name, path in (
        ("services", "src/lib/services/x.ts"),
        ("settings", "src/lib/components/Settings.svelte"),
        ("onboarding", "src/lib/components/Onboarding.svelte"),
        ("chat_memory", "src/lib/chat-memory.ts"),
        ("sensitive_list", "src/recipes/a.ts"),
        ("keychain", "src-tauri/src/keychain.rs"),
        ("secrets", "src-tauri/src/secrets.rs"),
        ("auth_store", "src/lib/stores/authStore.ts"),
        ("consent", "src/lib/components/ConsentCard.svelte"),
        ("sync_name", "src-tauri/src/sync_db.rs"),
        ("e2e", "e2e/x"),
        ("package_json", "package.json"),
        ("nested_changelog", "docs/CHANGELOG.md"),
        ("test_outside_roots", "scripts/a.test.ts")):
    case(f"refused_{name}", auto([changed(path)]), 1, path)
case("refused_rename_from_sync",
     auto([changed("src/a.ts", old="src-tauri/src/sync/a.rs")]), 1, "src-tauri/src/sync/a.rs")
case("refused_rename_to_outside", auto([changed("scripts/a.sh", old="src/a.ts")]), 1, "scripts/a.sh")
case("refused_on_page_two", auto([changed("src/a.ts"), changed("src/b.ts"), changed("e2e/late")],
                                 max_per_page=2), 1, "e2e/late")
case("allowed_async_and_author_names_GREEN",
     auto([changed("src/lib/asyncQueue.ts"), changed("src/lib/AuthorList.svelte"),
           changed("CHANGELOG.md")]), 0, "AUTO ok")


# Caps.
def many(n, pattern="src/f{}.ts"):
    return [changed(pattern.format(i)) for i in range(n)]


case("cap_15_files_GREEN", auto(many(15) + [changed("CHANGELOG.md")]), 0, "AUTO ok")
case("cap_16_files", auto(many(16)), 1, "16 non-test files")
case("cap_750_lines_GREEN", auto([changed("src/a.ts", 500, 250)]), 0, "AUTO ok")
case("cap_751_lines", auto([changed("src/a.ts", 500, 251)]), 1, "751 changed non-test lines")
case("cap_2000_all_GREEN",
     auto([changed("src/a.ts", 750), changed("src/a.test.ts", 1000, 250)]), 0, "AUTO ok")
case("cap_2001_all",
     auto([changed("src/a.ts", 750), changed("src/a.test.ts", 1000, 251)]), 1, "2001 changed lines in all")
case("cap_changelog_not_counted_GREEN",
     auto([changed("src/a.ts", 750), changed("src/a.test.ts", 1250), changed("CHANGELOG.md", 5000)]),
     0, "AUTO ok")
TESTS = ["src-tauri/src/tests/a.rs", "src-tauri/src/x/tests/b.rs", "src/a.test.ts", "src/a.test.js",
         "src-tauri/src/a_test.rs", "src-tauri/src/a_tests.rs"]
case("cap_test_files_not_non_test_GREEN",
     auto([changed(p, 200) for p in TESTS] + many(15)), 0, "AUTO ok")
case("cap_rename_from_source_to_test_name_is_non_test",
     auto([changed("src/a.test.ts", 751, old="src/a.ts")]), 1, "751 changed non-test lines")

# Bump-only and Dependabot are decided before the auto rule.
case("bump_only_on_auto_branch_with_ref_GREEN",
     ref([changed(f) for f in BUMP], branch=AUTO, body="#77"), 0, "bump-only")
case("dependabot_with_ref_GREEN",
     scen(files=SCRIPT, author_id=DEP, branch=AUTO, body="#77", issue_events=MARKED), 0, "Dependabot")

# Fails closed.
bad = ref(body="#1")
bad["pr"]["commits"] = 251
case("commits_over_250_fails_closed", bad, 2, "250 commits")
ok250 = ref(body="#1")
ok250["pr"]["commits"] = 250
case("commits_250_GREEN", ok250, 0, "LABEL ok")
bad = auto()
del bad["pr"]["head"]["ref"]
case("missing_head_branch", bad, 2, "head branch")
for field, needle in (("title", "title"), ("body", "body"), ("commits", "commit count")):
    bad = ref()
    del bad["pr"][field]
    case(f"missing_pr_{field}", bad, 2, needle)
bad = ref()
del bad["commits"][0]["commit"]["message"]
case("missing_commit_message", bad, 2, "commit message")
bad = auto()
del bad["files"][0]["additions"]
case("missing_file_additions", bad, 2, "additions")
case("api_failure_commits", ref(fail=["commits"]), 2, "ERROR:")
case("file_list_at_api_limit_fails_closed", auto(many(3000, "src/f{}.test.ts")), 2, "3000")

os.makedirs(OUT, exist_ok=True)
with open(os.path.join(OUT, "manifest.txt"), "w") as m:
    for name, sc, code, needle, absent, env, unset in cases:
        with open(os.path.join(OUT, name + ".json"), "w") as f:
            json.dump(sc, f)
        m.write("|".join([name, str(code), needle, absent, env, unset]) + "\n")
print(f"wrote {len(cases)} scenarios to {OUT}")
