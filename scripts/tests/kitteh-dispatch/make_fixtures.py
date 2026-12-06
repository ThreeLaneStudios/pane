#!/usr/bin/env python3
"""Builds the kitteh-dispatch test scenarios.

Usage: make_fixtures.py OUTDIR
Writes one JSON scenario per case (served by the fake `gh` from
scripts/tests/kitteh-gate/fixtures) plus OUTDIR/manifest.txt with the columns,
separated by |: name, expected exit code, text the output must contain,
dispatch signal wanted (yes or no), env to set (k=v), env to unset.

Exit codes decide.py must use: 0 decided (skip or dispatch), 2 error.
Only the case marked "yes" may ever write dispatch=true.

Ids come from the environment (sourced from scripts/ci-guards/
kitteh-gate-config.sh by the runner), so no id is written down here.
"""
import json
import os
import sys

OUT = sys.argv[1]
MATT = int(os.environ["KITTEH_MATT_ID"])
BRIT = int(os.environ["KITTEH_BRIT_ID"])
DEP = int(os.environ["KITTEH_DEPENDABOT_ID"])
BUMP = os.environ["BUMP_ALLOWLIST"].split("\n")
STRANGER = 111
REPO = "ThreeLaneStudios/pane"
NUM = 4242
HEAD = "a" * 40
SRC = [{"filename": "src/a.ts", "status": "modified"}]


def pr(author_id=MATT, login="matthewcarano", draft=False, sha=HEAD, fork=False):
    return {"number": NUM, "state": "open", "draft": draft,
            "user": {"id": author_id, "login": login},
            "head": {"sha": sha, "repo": {"fork": fork}}, "labels": []}


def scen(files=SRC, **kw):
    extra = {k: kw.pop(k) for k in ("fail", "max_per_page", "fail_from_page") if k in kw}
    sc = {"repo": REPO, "number": NUM, "pr": pr(**kw), "files": files}
    sc.update(extra)
    return json.loads(json.dumps(sc))


def bump_files(rename=False):
    files = [{"filename": n, "status": "modified"} for n in BUMP]
    if rename:
        files[0] = {"filename": BUMP[0], "status": "renamed", "previous_filename": "docs/old.md"}
    return files


cases = []


def case(name, sc, exit_code, needle, dispatch, env="", unset=""):
    cases.append((name, sc, exit_code, needle, dispatch, env, unset))


# --- the dispatch cases -----------------------------------------------------
case("dispatch-matt", scen(), 0, "DISPATCH", "yes")
case("dispatch-brit", scen(author_id=BRIT, login="britfreed"), 0, "DISPATCH", "yes")
# A bump file plus one other file is not bump-only.
case("dispatch-bump-plus-one", scen(files=bump_files() + SRC), 0, "DISPATCH", "yes")
# Paging: 130 source files over pages of 2 still dispatch.
many = [{"filename": f"src/f{i}.ts", "status": "added"} for i in range(130)]
case("dispatch-many-files-paged", scen(files=many, max_per_page=2), 0, "DISPATCH", "yes")

# --- one case per skip reason -----------------------------------------------
case("skip-draft", scen(draft=True), 0, "SKIP (draft)", "no")
case("skip-draft-brit", scen(author_id=BRIT, login="britfreed", draft=True), 0, "SKIP (draft)", "no")
case("skip-author-stranger", scen(author_id=STRANGER, login="someone"), 0,
     "SKIP (author not on the automatic list)", "no")
case("skip-author-lookalike-login", scen(author_id=STRANGER, login="matthewcarano"), 0,
     "SKIP (author not on the automatic list)", "no")
case("skip-author-lookalike-brit", scen(author_id=STRANGER, login="britfreed"), 0,
     "SKIP (author not on the automatic list)", "no")
case("skip-dependabot", scen(author_id=DEP, login="dependabot[bot]"), 0,
     "SKIP (author not on the automatic list)", "no")
case("skip-fork-stranger", scen(author_id=STRANGER, login="forker", fork=True), 0,
     "SKIP (author not on the automatic list)", "no")
case("skip-bump-only", scen(files=bump_files()), 0, "SKIP (bump-only)", "no")
case("skip-bump-only-brit", scen(author_id=BRIT, login="britfreed", files=bump_files()), 0,
     "SKIP (bump-only)", "no")
# Bump-only is decided on the whole file list, so the pages must be joined.
case("skip-bump-only-paged", scen(files=bump_files(), max_per_page=2), 0, "SKIP (bump-only)", "no")
# A rename out of a bump name leaves the renamed-from name in the set, so the
# set is no longer equal: this must dispatch, not skip (same rule as the gate).
case("dispatch-bump-renamed", scen(files=bump_files(rename=True)), 0, "DISPATCH", "yes")
# Draft is checked first and wins over everything else.
case("skip-draft-wins-over-bump", scen(draft=True, files=bump_files()), 0, "SKIP (draft)", "no")

# --- fail closed ------------------------------------------------------------
case("error-pr-api-fails", scen(fail=["pr"]), 2, "ERROR", "no")
case("error-files-api-fails", scen(fail=["files"]), 2, "ERROR", "no")
# Page one is served, page two fails: a gate that keeps what it has read
# would dispatch on a partial file list, so this must be an error.
case("error-files-fail-page-two",
     scen(files=many, max_per_page=2, fail_from_page={"files": 2}), 2, "ERROR", "no")
for field in ("draft", "user", "head"):
    sc = scen()
    del sc["pr"][field]
    case(f"error-missing-{field}", sc, 2, "missing input", "no")
sc = scen()
del sc["pr"]["head"]["sha"]
case("error-missing-head-sha", sc, 2, "missing input", "no")
sc = scen()
del sc["pr"]["user"]["id"]
case("error-missing-author-id", sc, 2, "missing input", "no")
sc = scen()
sc["pr"]["draft"] = None
case("error-draft-null", sc, 2, "missing input", "no")
sc = scen()
sc["pr"]["draft"] = "false"
case("error-draft-not-bool", sc, 2, "bad input", "no")
sc = scen()
sc["pr"]["user"]["id"] = str(MATT)
case("error-author-id-is-text", sc, 2, "bad input", "no")
case("error-bad-head-sha", scen(sha="nothex"), 2, "bad input", "no")
sc = scen()
sc["pr"]["number"] = NUM + 1
case("error-wrong-pr-returned", sc, 2, "bad input", "no")
sc = scen()
del sc["files"][0]["filename"]
case("error-file-without-name", sc, 2, "missing input", "no")
# PR number must be plain ASCII digits.
for label, value in (("letters", "12abc"), ("semicolon", "4242; echo hi"), ("empty", ""),
                     ("unicode-digit", "٤٢"), ("negative", "-4242")):
    case(f"error-pr-number-{label}", scen(), 2, "PR_NUMBER", "no", env=f"PR_NUMBER={value}")
case("error-pr-number-unset", scen(), 2, "PR_NUMBER", "no", unset="PR_NUMBER")
case("error-no-author-list", scen(), 2, "missing setting", "no", unset="KITTEH_AUTO_AUTHOR_IDS")
case("error-no-bump-list", scen(), 2, "missing setting", "no", unset="BUMP_ALLOWLIST")
case("error-bad-author-list", scen(), 2, "missing setting", "no", env="KITTEH_AUTO_AUTHOR_IDS=abc")
case("error-no-repo", scen(), 2, "REPO", "no", unset="REPO")

os.makedirs(OUT, exist_ok=True)
with open(os.path.join(OUT, "manifest.txt"), "w") as m:
    for name, sc, code, needle, dispatch, env, unset in cases:
        with open(os.path.join(OUT, f"{name}.json"), "w") as f:
            json.dump(sc, f)
        m.write(f"{name}|{code}|{needle}|{dispatch}|{env}|{unset}\n")
print(f"{len(cases)} scenarios written to {OUT}")
