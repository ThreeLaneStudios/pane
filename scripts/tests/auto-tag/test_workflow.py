#!/usr/bin/env python3
"""Static checks for .github/workflows/auto-tag-dev.yml (pane #713, PR 2: the tag step).

Usage:
  test_workflow.py WORKFLOW            check the file; exit 1 listing every failure
  test_workflow.py --mutants WORKFLOW  break one rule at a time in a copy of the
                                       file and require the check to reject each

Parses the file with a YAML parser (never regexes the whole file for structure).

The expected shape is two jobs:
  decide  no environment, no secret, no token. Checks out with full history and
          runs scripts/auto-tag/decide.sh, as in PR 1. Its outputs carry the
          decision (tag, version, tip) to the next job.
  tag     needs decide, runs only if needs.decide.outputs.tag == 'true', and is
          the only job with the Environment release-tag. It checks out, mints
          a token from the Pane Tagger app (the only place a secret appears),
          and runs scripts/auto-tag/create-tag.sh in one step (the only place
          the token appears), after checking the version and commit again.
Every expression in the file must be one of an exact list, each at an exact
place, so a secret, the token, or an event value cannot appear anywhere else.
"""
import re
import sys

import yaml

FULL_SHA = re.compile(r"^[^@\s]+@[0-9a-f]{40}$")

CHECKOUT = "actions/checkout@11d5960a326750d5838078e36cf38b85af677262"
MINT = "actions/create-github-app-token@f418cff399f7aef4c2f0ad47e25ca7a6abbdd6fc"

DECIDE_ENV = {"TIP": "${{ github.sha }}", "BASE": "${{ github.event.before }}"}
DECIDE_OUTPUTS = {
    "tag": "${{ steps.decide.outputs.tag }}",
    "version": "${{ steps.decide.outputs.version }}",
    "tip": "${{ steps.decide.outputs.tip }}",
}
INVOCATION = 'bash scripts/auto-tag/decide.sh "$GITHUB_WORKSPACE" "$TIP" "$BASE" origin'
TIP_CHECK = '[[ "$TIP" =~ ^[0-9a-f]{40}$ ]]'
BASE_CHECK = '[[ "$BASE" =~ ^[0-9a-f]{40}$ ]]'

TAG_IF = "needs.decide.outputs.tag == 'true'"
ENVIRONMENT = "release-tag"
MINT_WITH = {
    "app-id": "${{ secrets.PANE_TAGGER_APP_ID }}",
    "private-key": "${{ secrets.PANE_TAGGER_PRIVATE_KEY }}",
    "owner": "${{ github.repository_owner }}",
    "repositories": "${{ github.event.repository.name }}",
    "permission-contents": "write",
}
TOKEN_EXPR = "${{ steps.app-token.outputs.token }}"
TAG_ENV = {
    "GH_TOKEN": TOKEN_EXPR,
    "VERSION": "${{ needs.decide.outputs.version }}",
    "TIP": "${{ needs.decide.outputs.tip }}",
}
CREATE = "bash scripts/auto-tag/create-tag.sh"
TAG_STEP = "      - name: Create the dev tag\n"
VERSION_CHECK = '[[ "$VERSION" =~ ^[0-9]+\\.[0-9]+\\.[0-9]+$ ]]'
SAME_COMMIT_CHECK = '[ "$TIP" = "$GITHUB_SHA" ]'

# Every expression allowed in the file, by where it sits. Nothing else may
# hold "${{" anywhere (keys, values, names, run blocks).
ALLOWED_EXPRESSIONS = {
    **{("jobs", "decide", "outputs", k): v for k, v in DECIDE_OUTPUTS.items()},
    **{("jobs", "decide", "steps", 1, "env", k): v for k, v in DECIDE_ENV.items()},
    **{("jobs", "tag", "steps", 1, "with", k): v for k, v in MINT_WITH.items() if "${{" in v},
    **{("jobs", "tag", "steps", 2, "env", k): v for k, v in TAG_ENV.items()},
}

# Text that could create, move, delete, or push a tag, or call the API, from
# a run block. The tag step calls create-tag.sh and nothing else does.
FORBIDDEN_IN_RUN = ("git tag", "git push", "update-ref", "git/refs", "git/tags", "gh ", "curl", "wget",
                    "--force", "--delete", "DELETE", "PATCH", "GH_TOKEN", "secrets")
# Never anywhere in the parsed workflow (comments are not parsed).
FORBIDDEN_VALUES = ("github.token", "GITHUB_TOKEN", "pull_request_target", "--force", "force:")


def trigger_of(doc):
    # PyYAML reads the bare key `on` as the boolean True.
    return doc.get("on", doc.get(True))


def walk(node, path=()):
    """Yield (path, key_or_value) for every key and scalar in the document."""
    if isinstance(node, dict):
        for k, v in node.items():
            yield path + (k,), k
            yield from walk(v, path + (k,))
    elif isinstance(node, list):
        for i, v in enumerate(node):
            yield from walk(v, path + (i,))
    else:
        yield path, node


def where(path):
    return ".".join(str(p) for p in path)


def check(doc, text):
    errs = []
    err = errs.append
    if not isinstance(doc, dict):
        return ["the workflow is not a YAML mapping"]

    if trigger_of(doc) != {"push": {"branches": ["main"]}}:
        err("trigger must be exactly push to branches [main] (no other event, no tags, no paths)")
    if "pull_request_target" in text:
        err("the file must not mention pull_request_target")
    if doc.get("permissions") != {"contents": "read"}:
        err("top-level permissions must be exactly contents: read")
    conc = doc.get("concurrency") or {}
    if conc.get("group") != "auto-tag-dev" or conc.get("cancel-in-progress") is not False:
        err("concurrency must be group auto-tag-dev with cancel-in-progress: false")
    if "env" in doc or "defaults" in doc:
        err("the workflow must not set top-level env or defaults")

    # Every expression, at its one allowed place, with its one allowed value.
    seen = set()
    for path, val in walk(doc):
        s = str(val)
        for bad in FORBIDDEN_VALUES:
            if bad in s:
                err(f"{where(path)} contains {bad!r}")
        if "${{" not in s:
            continue
        if path in ALLOWED_EXPRESSIONS and ALLOWED_EXPRESSIONS[path] == val:
            seen.add(path)
            continue
        if "secrets." in s:
            err(f"a secret is used outside the mint step: {where(path)}")
        elif "app-token" in s:
            err(f"the app token is used outside the tag step's GH_TOKEN: {where(path)}")
        else:
            err(f"expression not allowed here: {where(path)} = {s.strip()}")
    for path in ALLOWED_EXPRESSIONS:
        if path not in seen:
            err(f"expected expression missing: {where(path)} = {ALLOWED_EXPRESSIONS[path]}")

    jobs = doc.get("jobs") or {}
    if set(jobs) != {"decide", "tag"}:
        err("exactly two jobs are expected: decide and tag")
        return errs
    for name, job in jobs.items():
        for key in ("permissions", "env", "services", "container", "continue-on-error", "defaults",
                    "strategy", "uses", "secrets"):
            if key in job:
                err(f"job {name} must not set {key}")
        for i, s in enumerate(job.get("steps") or []):
            if "uses" in s and not FULL_SHA.match(str(s["uses"])):
                err(f"job {name} step {i}: uses is not pinned to a 40 hex commit SHA: {s['uses']}")
            if s.get("continue-on-error") not in (None, False):
                err(f"job {name} step {i}: continue-on-error is not allowed")
            if "if" in s:
                err(f"job {name} step {i}: a step-level if is not allowed (the gate is on the tag job)")
            if "shell" in s or "working-directory" in s:
                err(f"job {name} step {i}: shell and working-directory are not allowed")
            run = str(s.get("run", ""))
            for bad in FORBIDDEN_IN_RUN:
                if bad in run:
                    err(f"job {name} step {i}: a run block contains {bad!r}")

    errs += check_decide(jobs["decide"])
    errs += check_tag(jobs["tag"])
    return errs


def check_checkout(step, label, full_history):
    errs = []
    if step.get("uses") != CHECKOUT:
        errs.append(f"{label}: the first step must be {CHECKOUT}")
    w = step.get("with") or {}
    for bad in ("ref", "repository", "token", "ssh-key"):
        if bad in w:
            errs.append(f"{label}: checkout must not set {bad}")
    if w.get("persist-credentials") is not False:
        errs.append(f"{label}: checkout must set persist-credentials: false")
    if full_history:
        if w.get("fetch-depth") != 0 or isinstance(w.get("fetch-depth"), bool):
            errs.append(f"{label}: checkout must set fetch-depth: 0 (BASE and every commit in BASE..TIP)")
    elif "fetch-depth" in w:
        errs.append(f"{label}: checkout must not set fetch-depth")
    return errs


def check_decide(job):
    errs = []
    err = errs.append
    for key in ("environment", "if", "needs"):
        if key in job:
            err(f"job decide must not set {key} (it holds no secret and always runs)")
    if job.get("outputs") != DECIDE_OUTPUTS:
        err("job decide outputs must be exactly tag, version, and tip from steps.decide.outputs")
    steps = job.get("steps") or []
    if len(steps) != 2:
        err("job decide has exactly two steps: checkout, then decide")
        return errs
    checkout, decide = steps
    errs += check_checkout(checkout, "job decide", full_history=True)
    if decide.get("id") != "decide":
        err("job decide: the second step must have id: decide")
    if decide.get("env") != DECIDE_ENV:
        err("job decide: env must be exactly TIP from github.sha and BASE from github.event.before")
    if "with" in decide or "uses" in decide:
        err("job decide: the decide step must be a run step only")
    run = str(decide.get("run", ""))
    if "set -euo pipefail" not in run:
        err("job decide: the decide step must run with set -euo pipefail")
    call = run.find(INVOCATION)
    if call < 0:
        err(f"job decide: the decide step must run: {INVOCATION}")
    for label, needle in (("TIP", TIP_CHECK), ("BASE", BASE_CHECK)):
        at = run.find(needle)
        if at < 0 or (call >= 0 and at > call):
            err(f"job decide: must check {label} is 40 hex before calling decide.sh")
    return errs


def check_tag(job):
    errs = []
    err = errs.append
    needs = job.get("needs")
    if needs not in ("decide", ["decide"]):
        err("job tag must have needs: decide")
    if job.get("if") != TAG_IF:
        err(f"job tag must run only if {TAG_IF}")
    if job.get("environment") != ENVIRONMENT:
        err(f"job tag must set environment: {ENVIRONMENT} (a plain name, nothing else)")
    if "outputs" in job:
        err("job tag must not set outputs (the token must not leave the tag step)")
    steps = job.get("steps") or []
    if len(steps) != 3:
        err("job tag has exactly three steps: checkout, mint, tag")
        return errs
    checkout, mint, tag = steps
    errs += check_checkout(checkout, "job tag", full_history=False)

    if mint.get("uses") != MINT:
        err(f"job tag: the second step must be {MINT}")
    if mint.get("id") != "app-token":
        err("job tag: the mint step must have id: app-token")
    if mint.get("with") != MINT_WITH:
        err("job tag: the mint step must pass exactly the app id, the key, this owner, this "
            "repository, and permission-contents: write")
    if "env" in mint or "run" in mint:
        err("job tag: the mint step must have no env and no run")

    if tag.get("env") != TAG_ENV:
        err("job tag: the tag step env must be exactly GH_TOKEN from the mint step, VERSION, and TIP")
    if "uses" in tag or "with" in tag:
        err("job tag: the tag step must be a run step only")
    run = str(tag.get("run", ""))
    if "set -euo pipefail" not in run:
        err("job tag: the tag step must run with set -euo pipefail")
    call = run.find(CREATE)
    if call < 0:
        err(f"job tag: the tag step must run: {CREATE}")
    if run.count("bash ") != 1:
        err("job tag: the tag step must run create-tag.sh and no other script")
    for label, needle in (("VERSION is X.Y.Z", VERSION_CHECK), ("TIP is 40 hex", TIP_CHECK),
                          ("TIP is this run's commit", SAME_COMMIT_CHECK)):
        at = run.find(needle)
        if at < 0 or (call >= 0 and at > call):
            err(f"job tag: must check {label} immediately before calling create-tag.sh")
    return errs


def load(path):
    with open(path) as f:
        text = f.read()
    return yaml.safe_load(text), text


def mutate_text(text):
    """Yield (name, mutated text). Each breaks exactly one rule."""
    def sub(name, old, new, count=1):
        if old not in text:
            raise SystemExit(f"mutant '{name}' needs {old!r}, which is not in the file")
        yield name, text.replace(old, new, count)

    def nth(name, old, new, n):
        """Replace only the n-th (1-based) occurrence of old."""
        at = -1
        for _ in range(n):
            at = text.find(old, at + 1)
            if at < 0:
                raise SystemExit(f"mutant '{name}' needs occurrence {n} of {old!r}")
        yield name, text[:at] + new + text[at + len(old):]

    decide_job = "  decide:\n"
    tag_job = "  tag:\n"
    tag_env_line = "          GH_TOKEN: ${{ steps.app-token.outputs.token }}\n"

    yield from sub("adds pull_request_target", "on:\n  push:\n", "on:\n  pull_request_target:\n  push:\n")
    yield from sub("adds workflow_dispatch", "on:\n  push:\n", "on:\n  workflow_dispatch:\n  push:\n")
    yield from sub("trigger widened to every branch", "branches: [main]", "branches: ['**']")
    yield from sub("trigger adds tags", "branches: [main]", "branches: [main]\n    tags: ['v*']")
    yield from sub("top contents: write", "permissions:\n  contents: read", "permissions:\n  contents: write")
    yield from sub("top extra permission", "permissions:\n  contents: read\n",
                   "permissions:\n  contents: read\n  actions: write\n")
    yield from sub("decide job widens permissions", decide_job,
                   decide_job + "    permissions:\n      contents: write\n")
    yield from sub("tag job widens permissions", tag_job, tag_job + "    permissions:\n      contents: write\n")
    yield from sub("environment on the decide job", decide_job, decide_job + "    environment: release-tag\n")
    yield from sub("environment dropped from the tag job", "    environment: release-tag\n", "")
    yield from sub("environment renamed", "    environment: release-tag\n", "    environment: production\n")
    yield from sub("tag job gate removed", "    if: needs.decide.outputs.tag == 'true'\n", "")
    yield from sub("tag job gate weakened", "needs.decide.outputs.tag == 'true'", "needs.decide.outputs.tag != 'false'")
    yield from sub("tag job runs always", "needs.decide.outputs.tag == 'true'", "always()")
    yield from sub("tag job needs removed", "    needs: decide\n", "")
    yield from sub("decide output hardcoded true", "tag: ${{ steps.decide.outputs.tag }}", "tag: 'true'")
    yield from sub("secret in the decide step", "BASE: ${{ github.event.before }}",
                   "BASE: ${{ github.event.before }}\n          KEY: ${{ secrets.PANE_TAGGER_PRIVATE_KEY }}")
    yield from sub("secret in the tag step", tag_env_line,
                   tag_env_line + "          KEY: ${{ secrets.PANE_TAGGER_PRIVATE_KEY }}\n")
    yield from sub("app token in the decide step", "BASE: ${{ github.event.before }}",
                   "BASE: ${{ github.event.before }}\n          GH_TOKEN: ${{ steps.app-token.outputs.token }}")
    yield from sub("app token handed to checkout", "        with:\n          persist-credentials: false\n",
                   "        with:\n          persist-credentials: false\n"
                   "          token: ${{ steps.app-token.outputs.token }}\n")
    yield from sub("app token as a job output", tag_job,
                   tag_job + "    outputs:\n      t: ${{ steps.app-token.outputs.token }}\n")
    yield from sub("workflow token in the tag step", tag_env_line,
                   "          GH_TOKEN: ${{ github.token }}\n")
    yield from sub("mint unpinned", MINT, "actions/create-github-app-token@v3")
    yield from nth("decide checkout unpinned", CHECKOUT, "actions/checkout@v4", 1)
    yield from nth("tag checkout unpinned", CHECKOUT, "actions/checkout@v4", 2)
    yield from sub("mint gets workflows write", "permission-contents: write",
                   "permission-contents: write\n          permission-workflows: write")
    yield from sub("mint not scoped to this repository",
                   "          repositories: ${{ github.event.repository.name }}\n", "")
    yield from sub("mint uses another secret", "secrets.PANE_TAGGER_APP_ID", "secrets.KITTEH_DISPATCH_APP_ID")
    yield from sub("VERSION check removed", VERSION_CHECK, "true")
    yield from nth("tag TIP check removed", TIP_CHECK, "true", 2)
    yield from sub("same-commit check removed", SAME_COMMIT_CHECK, "true")
    yield from sub("create-tag.sh not called", CREATE, "echo skipped")
    yield from sub("event value interpolated in run", '"$BASE" origin', '"${{ github.event.before }}" origin')
    yield from sub("decide.sh not called", INVOCATION, "echo skipped")
    yield from sub("fetch-depth 2", "fetch-depth: 0", "fetch-depth: 2")
    yield from nth("decide checkout keeps credentials", "persist-credentials: false", "persist-credentials: true", 1)
    yield from nth("tag checkout keeps credentials", "persist-credentials: false", "persist-credentials: true", 2)
    yield from sub("cancel-in-progress true", "cancel-in-progress: false", "cancel-in-progress: true")
    yield from sub("tag step may fail silently", TAG_STEP, TAG_STEP + "        continue-on-error: true\n")
    yield from sub("mint step gets its own gate", "        id: app-token\n",
                   "        id: app-token\n        if: always()\n")
    yield name_tail("adds a force tag-push step", text,
                    "      - name: Push\n        run: git push --force origin v1.0.0-dev\n")
    yield name_tail("adds a tag delete step", text,
                    "      - name: Delete\n        run: bash scripts/auto-tag/create-tag.sh --delete\n")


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
