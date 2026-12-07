#!/usr/bin/env python3
"""Static checks for .github/workflows/auto-tag-dev.yml (pane #713, PR 1: dry-run).

Usage:
  test_workflow.py WORKFLOW            check the file; exit 1 listing every failure
  test_workflow.py --mutants WORKFLOW  break one rule at a time in a copy of the
                                       file and require the check to reject each

Parses the file with a YAML parser (never regexes the whole file for structure).
The dry-run holds no secret, no app, no token, and no environment, and creates
no tag. PR 2 adds the tag step and changes these checks with it.
"""
import re
import sys

import yaml

FULL_SHA = re.compile(r"^[^@\s]+@[0-9a-f]{40}$")
EXPR = re.compile(r"\$\{\{(.*?)\}\}", re.S)
# The only expressions the workflow may use, and only in the decide step's env.
DECIDE_ENV = {"TIP": "${{ github.sha }}", "BASE": "${{ github.event.before }}"}
INVOCATION = 'bash scripts/auto-tag/decide.sh "$GITHUB_WORKSPACE" "$TIP" "$BASE" origin'
TIP_CHECK = '[[ "$TIP" =~ ^[0-9a-f]{40}$ ]]'
BASE_CHECK = '[[ "$BASE" =~ ^[0-9a-f]{40}$ ]]'
# Anything that could create, move, or push a tag, or call the API.
FORBIDDEN_IN_RUN = ("git tag", "git push", "update-ref", "git/refs", "git/tags", "gh ", "curl", "wget")
FORBIDDEN_IN_FILE = ("secrets.", "github.token", "GITHUB_TOKEN", "create-github-app-token", "environment:")


def trigger_of(doc):
    # PyYAML reads the bare key `on` as the boolean True.
    return doc.get("on", doc.get(True))


def check(doc, text):
    errs = []
    err = errs.append

    if trigger_of(doc) != {"push": {"branches": ["main"]}}:
        err("trigger must be exactly push to branches [main] (no other event, no tags, no paths)")
    if doc.get("permissions") != {"contents": "read"}:
        err("top-level permissions must be exactly contents: read")
    conc = doc.get("concurrency") or {}
    if conc.get("group") != "auto-tag-dev" or conc.get("cancel-in-progress") is not False:
        err("concurrency must be group auto-tag-dev with cancel-in-progress: false")
    for needle in FORBIDDEN_IN_FILE:
        if needle in text:
            err(f"the dry-run must not contain {needle!r}")

    jobs = doc.get("jobs") or {}
    if len(jobs) != 1:
        err("exactly one job is expected")
        return errs
    job = next(iter(jobs.values()))
    for key in ("permissions", "environment", "env", "services", "container", "if", "continue-on-error"):
        if key in job:
            err(f"the job must not set {key}")
    steps = job.get("steps") or []
    if len(steps) != 2:
        err("the dry-run has exactly two steps: checkout, then decide")
        return errs
    checkout, decide = steps

    for s in steps:
        if "uses" in s and not FULL_SHA.match(str(s["uses"])):
            err(f"uses is not pinned to a 40 hex commit SHA: {s['uses']}")
        if s.get("continue-on-error") not in (None, False):
            err("no step may set continue-on-error")
        if "if" in s:
            err("no step may set an if (the dry-run always decides)")
        run = str(s.get("run", ""))
        if "${{" in run:
            err(f"a run block holds an expression: {s.get('name', s.get('id'))}")
        for bad in FORBIDDEN_IN_RUN:
            if bad in run:
                err(f"a run block contains {bad!r} (the dry-run creates no tag and calls no API)")
        for section in ("env", "with"):
            for k, v in (s.get(section) or {}).items():
                for expr in EXPR.findall(str(v)):
                    if s is not decide or section != "env":
                        err(f"{section} {k} uses an expression outside the decide step's env: {expr.strip()}")

    if not str(checkout.get("uses", "")).startswith("actions/checkout@"):
        err("the first step must be actions/checkout")
    w = checkout.get("with") or {}
    for bad in ("ref", "repository", "token", "ssh-key"):
        if bad in w:
            err(f"checkout must not set {bad}")
    if w.get("fetch-depth") != 0 or isinstance(w.get("fetch-depth"), bool):
        err("checkout must set fetch-depth: 0 (BASE and every commit in BASE..TIP must be present)")
    if w.get("persist-credentials") is not False:
        err("checkout must set persist-credentials: false")

    if decide.get("id") != "decide":
        err("the second step must have id: decide")
    if decide.get("env") != DECIDE_ENV:
        err("the decide step env must be exactly TIP from github.sha and BASE from github.event.before")
    run = str(decide.get("run", ""))
    if "set -euo pipefail" not in run:
        err("the decide step must run with set -euo pipefail")
    call = run.find(INVOCATION)
    if call < 0:
        err(f"the decide step must run: {INVOCATION}")
    for label, needle in (("TIP", TIP_CHECK), ("BASE", BASE_CHECK)):
        at = run.find(needle)
        if at < 0 or (call >= 0 and at > call):
            err(f"the decide step must check {label} is 40 hex before calling decide.sh")
    return errs


def load(path):
    with open(path) as f:
        text = f.read()
    return yaml.safe_load(text), text


def mutate_text(text):
    """Yield (name, mutated text). Each breaks exactly one rule."""
    def sub(name, old, new):
        if old not in text:
            raise SystemExit(f"mutant '{name}' needs {old!r}, which is not in the file")
        yield name, text.replace(old, new, 1)

    step_tail = "\n      - name: Push the tag\n        run: git push origin v1.0.0-dev\n"
    app_tail = ("\n      - name: Mint\n        uses: actions/create-github-app-token@f418cff399f7aef4c2f0ad47e25ca7a6abbdd6fc\n"
                "        with:\n          app-id: x\n")
    yield from sub("adds pull_request_target", "on:\n  push:\n", "on:\n  pull_request_target:\n  push:\n")
    yield from sub("adds workflow_dispatch", "on:\n  push:\n", "on:\n  workflow_dispatch:\n  push:\n")
    yield from sub("trigger widened to every branch", "branches: [main]", "branches: ['**']")
    yield from sub("trigger adds tags", "branches: [main]", "branches: [main]\n    tags: ['v*']")
    yield from sub("contents: write", "contents: read", "contents: write")
    yield from sub("extra permission", "contents: read\n", "contents: read\n  actions: write\n")
    yield from sub("job widens permissions", "    timeout-minutes: 5\n",
                   "    timeout-minutes: 5\n    permissions:\n      contents: write\n")
    yield from sub("adds an environment", "    timeout-minutes: 5\n", "    timeout-minutes: 5\n    environment: release-tag\n")
    yield from sub("secret in the decide step", "BASE: ${{ github.event.before }}",
                   "BASE: ${{ github.event.before }}\n          KEY: ${{ secrets.PANE_TAGGER_PRIVATE_KEY }}")
    yield from sub("token in the decide step", "BASE: ${{ github.event.before }}",
                   "BASE: ${{ github.event.before }}\n          GH_TOKEN: ${{ github.token }}")
    yield from sub("other event value in env", "TIP: ${{ github.sha }}", "TIP: ${{ github.event.head_commit.message }}")
    yield from sub("event value interpolated in run", '"$BASE" origin', '"${{ github.event.before }}" origin')
    yield from sub("checkout unpinned", "actions/checkout@11d5960a326750d5838078e36cf38b85af677262",
                   "actions/checkout@v4")
    yield from sub("fetch-depth 2", "fetch-depth: 0", "fetch-depth: 2")
    yield from sub("checkout keeps credentials", "persist-credentials: false", "persist-credentials: true")
    yield from sub("TIP check removed", TIP_CHECK, "true")
    yield from sub("BASE check removed", BASE_CHECK, "true")
    yield from sub("decide.sh not called", INVOCATION, "echo skipped")
    yield from sub("cancel-in-progress true", "cancel-in-progress: false", "cancel-in-progress: true")
    yield from sub("decide may fail silently", "        id: decide\n", "        id: decide\n        continue-on-error: true\n")
    yield name_tail("adds a tag-push step", text, step_tail)
    yield name_tail("adds an app-token step", text, app_tail)


def name_tail(name, text, tail):
    return name, text.rstrip("\n") + "\n" + tail


def main():
    args = sys.argv[1:]
    mutants = bool(args and args[0] == "--mutants")
    if mutants:
        args = args[1:]
    if len(args) != 1:
        sys.exit("usage: test_workflow.py [--mutants] WORKFLOW")
    try:
        doc, text = load(args[0])
    except OSError as e:
        print(f"FAIL: cannot read the workflow: {e}")
        return 1
    errs = check(doc, text)
    if not mutants:
        for e in errs:
            print(f"FAIL: {e}")
        if errs:
            return 1
        print("auto-tag-dev.yml: all static checks pass")
        return 0
    if errs:
        print("the unmutated file already fails:")
        for e in errs:
            print(f"  FAIL: {e}")
        return 1
    missed = 0
    n = 0
    for name, mtext in mutate_text(text):
        n += 1
        try:
            merrs = check(yaml.safe_load(mtext), mtext)
        except yaml.YAMLError:
            merrs = ["unparseable"]
        if merrs:
            print(f"mutant caught: {name} -> {merrs[0]}")
        else:
            print(f"MUTANT MISSED: {name}")
            missed += 1
    print(f"{n - missed}/{n} mutants caught")
    return 1 if missed else 0


if __name__ == "__main__":
    sys.exit(main())
