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


def pr(author_id=1234, login="somebody", sha=HEAD, labels=()):
    return {"number": NUM, "state": "open", "user": {"id": author_id, "login": login},
            "head": {"sha": sha}, "labels": [{"name": n} for n in labels]}


def scen(statuses=(), events=(), labels=(), files=None, author_id=1234,
         login="somebody", sha=HEAD, old_statuses=(), **extra):
    if files is None:
        files = [{"filename": "src/a.ts", "status": "modified"}]
    sc = {"repo": REPO, "number": NUM, "pr": pr(author_id, login, sha, labels),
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

os.makedirs(OUT, exist_ok=True)
with open(os.path.join(OUT, "manifest.txt"), "w") as m:
    for name, sc, code, needle, absent, env, unset in cases:
        with open(os.path.join(OUT, name + ".json"), "w") as f:
            json.dump(sc, f)
        m.write("|".join([name, str(code), needle, absent, env, unset]) + "\n")
print(f"wrote {len(cases)} scenarios to {OUT}")
