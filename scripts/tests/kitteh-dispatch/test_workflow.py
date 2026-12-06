#!/usr/bin/env python3
"""Static checks for .github/workflows/kitteh-dispatch.yml.

Usage:
  test_workflow.py WORKFLOW            check the file; exit 1 listing every failure
  test_workflow.py --mutants WORKFLOW  break one rule at a time in a copy of the
                                       file and require the check to reject each

Parses the file with a YAML parser (never regexes the whole file for structure).
"""
import copy
import re
import sys

import yaml

SECRETS = ("KITTEH_DISPATCH_APP_ID", "KITTEH_DISPATCH_PRIVATE_KEY")
FULL_SHA = re.compile(r"^[^@\s]+@[0-9a-f]{40}$")
# Expressions an env: value may use. Nothing PR-controlled (title, body, branch
# name, label, author login) is on this list; the PR number is a number.
ALLOWED_EXPR = (
    re.compile(r"^github\.token$"),
    re.compile(r"^github\.repository$"),
    re.compile(r"^github\.event\.pull_request\.number$"),
    re.compile(r"^steps\.[A-Za-z0-9_-]+\.outputs\.[A-Za-z0-9_-]+$"),
    re.compile(r"^secrets\.KITTEH_DISPATCH_(APP_ID|PRIVATE_KEY)$"),
)
EXPR = re.compile(r"\$\{\{(.*?)\}\}", re.S)
FORBIDDEN_IN_RUN = (
    "github.event.pull_request.title",
    "github.event.pull_request.body",
    "github.event.pull_request.head.ref",
    "github.event.pull_request.head.label",
    "github.event.pull_request.labels",
    "github.head_ref",
)


def trigger_of(doc):
    # PyYAML reads the bare key `on` as the boolean True.
    return doc.get("on", doc.get(True))


def truthy_false(value):
    return value is False or str(value).lower() == "false"


def check(doc, text):
    errs = []

    def err(msg):
        errs.append(msg)

    # Trigger
    on = trigger_of(doc)
    if not isinstance(on, dict) or list(on.keys()) != ["pull_request_target"]:
        err("trigger must be exactly pull_request_target")
    else:
        t = on["pull_request_target"]
        if t.get("branches") != ["main"]:
            err("trigger branches must be [main]")
        if t.get("types") != ["opened", "reopened", "synchronize", "ready_for_review"]:
            err("trigger types must be opened, reopened, synchronize, ready_for_review")

    # Permissions: read-only at the top, none widened on the job
    if doc.get("permissions") != {"contents": "read", "pull-requests": "read"}:
        err("top-level permissions must be exactly contents: read and pull-requests: read")

    # Concurrency: per PR number, cancelling
    conc = doc.get("concurrency") or {}
    if "github.event.pull_request.number" not in str(conc.get("group", "")):
        err("concurrency group must include the PR number")
    if conc.get("cancel-in-progress") is not True:
        err("concurrency cancel-in-progress must be true")

    jobs = doc.get("jobs") or {}
    if len(jobs) != 1:
        err("exactly one job is expected")
        return errs
    job = next(iter(jobs.values()))
    if "permissions" in job:
        err("the job must not set its own permissions")
    if job.get("environment") != "kitteh-dispatch":
        err("the job must name environment: kitteh-dispatch")
    for key in ("env", "services", "container"):
        if key in job:
            err(f"the job must not set {key} (secrets and tokens belong to single steps)")
    steps = job.get("steps") or []
    if not steps:
        err("no steps")
        return errs

    # Every `uses:` pinned to a full commit SHA
    for s in steps:
        if "uses" in s and not FULL_SHA.match(s["uses"]):
            err(f"uses is not pinned to a 40 hex commit SHA: {s['uses']}")

    # Checkout: base only, no credentials, never the PR head
    checkouts = [s for s in steps if str(s.get("uses", "")).startswith("actions/checkout@")]
    if len(checkouts) != 1:
        err("exactly one checkout step is expected")
    for s in checkouts:
        w = s.get("with") or {}
        for bad in ("ref", "repository", "token", "ssh-key"):
            if bad in w:
                err(f"checkout must not set {bad} (base checkout only)")
        if not truthy_false(w.get("persist-credentials")):
            err("checkout must set persist-credentials: false")
    if re.search(r"github\.event\.pull_request\.head|github\.head_ref|refs/pull/", text):
        err("the PR head is referenced somewhere in the file")

    # Steps by role
    by_id = {s.get("id"): s for s in steps if s.get("id")}
    decide = by_id.get("decide")
    mint = by_id.get("app-token")
    if decide is None or mint is None:
        err("steps with id decide and app-token are required")
        return errs
    idx = {id(s): i for i, s in enumerate(steps)}
    dispatch_steps = [s for s in steps if "actions/workflows/kitteh.yml/dispatches" in str(s.get("run", ""))]
    if len(dispatch_steps) != 1:
        err("exactly one step must call the kitteh.yml dispatches endpoint")
        return errs
    dispatch = dispatch_steps[0]
    if not (idx[id(decide)] < idx[id(mint)] < idx[id(dispatch)]):
        err("order must be decide, then mint, then dispatch")

    # Secrets only in the mint step; nothing else in the job names a secret
    for s in steps:
        blob = yaml.safe_dump(s)
        for name in SECRETS:
            if name in blob and s is not mint:
                err(f"secret {name} appears outside the mint step")
        if re.search(r"secrets\.", blob) and s is not mint:
            err("a secrets expression appears outside the mint step")
    for name in SECRETS:
        if text.count(f"secrets.{name}") != 1:
            err(f"secret {name} must appear exactly once in the file")
    if not str(mint.get("uses", "")).startswith("actions/create-github-app-token@"):
        err("the mint step must use actions/create-github-app-token")
    w = mint.get("with") or {}
    if w.get("owner") != "ThreeLaneStudios" or str(w.get("repositories")) != "pane-tester-panel":
        err("the token must be scoped to owner ThreeLaneStudios, repositories pane-tester-panel")
    if "secrets.KITTEH_DISPATCH_APP_ID" not in str(w.get("app-id", "")):
        err("the mint step must take app-id from KITTEH_DISPATCH_APP_ID")
    if "secrets.KITTEH_DISPATCH_PRIVATE_KEY" not in str(w.get("private-key", "")):
        err("the mint step must take private-key from KITTEH_DISPATCH_PRIVATE_KEY")

    # The decide step never sees the app token, and runs on the workflow token
    d_blob = yaml.safe_dump(decide)
    if "app-token" in d_blob or "secrets." in d_blob:
        err("the decide step must not reference the app token or any secret")
    if str((decide.get("env") or {}).get("GH_TOKEN")) != "${{ github.token }}":
        err("the decide step must use github.token as GH_TOKEN")

    # The explicit positive signal gates both the mint and the dispatch steps
    want = "steps.decide.outputs.dispatch == 'true'"
    for label, s in (("mint", mint), ("dispatch", dispatch)):
        cond = str(s.get("if", "")).replace("${{", "").replace("}}", "").strip()
        if cond != want:
            err(f"the {label} step 'if' must be exactly: {want} (got: {cond!r})")
    for s in steps:
        cond = str(s.get("if", ""))
        if re.search(r"always\(\)|failure\(\)|cancelled\(\)|success\(\)", cond):
            err("no step may use a status function in its 'if'")
        if s.get("continue-on-error") not in (None, False):
            err("no step may set continue-on-error")

    # The dispatch step: app token from the mint step, via env, to this step only
    denv = dispatch.get("env") or {}
    if str(denv.get("GH_TOKEN")) != "${{ steps.app-token.outputs.token }}":
        err("the dispatch step must read the app token from steps.app-token.outputs.token")
    for s in steps:
        if s is not dispatch and "steps.app-token.outputs" in yaml.safe_dump(s):
            err("the app token is used outside the dispatch step")
    run = str(dispatch.get("run", ""))
    for needle in ("-X POST", "repos/ThreeLaneStudios/pane-tester-panel/actions/workflows/kitteh.yml/dispatches",
                   "ref=main", "inputs[pr]=", "inputs[post]=true"):
        if needle not in run:
            err(f"the dispatch call lacks {needle}")
    if not re.search(r"\^\[0-9\]\+\$", run):
        err("the dispatch step must check the PR number is digits only")

    # No expression inside any run: block; every env: expression on the allow list
    for s in steps:
        r = str(s.get("run", ""))
        if "${{" in r:
            err(f"a run block holds an expression: {s.get('name', s.get('id'))}")
        for bad in FORBIDDEN_IN_RUN:
            if bad in r:
                err(f"a run block uses {bad}")
        for k, v in (s.get("env") or {}).items():
            for expr in EXPR.findall(str(v)):
                if not any(p.match(expr.strip()) for p in ALLOWED_EXPR):
                    err(f"env {k} uses a disallowed expression: {expr.strip()}")
        for k, v in (s.get("with") or {}).items():
            for expr in EXPR.findall(str(v)):
                if not any(p.match(expr.strip()) for p in ALLOWED_EXPR):
                    err(f"with {k} uses a disallowed expression: {expr.strip()}")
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

    yield from sub("trigger becomes pull_request", "pull_request_target:", "pull_request:")
    yield from sub("checks out the PR head", "persist-credentials: false\n",
                   "persist-credentials: false\n          ref: ${{ github.event.pull_request.head.sha }}\n")
    yield from sub("checkout keeps credentials", "persist-credentials: false", "persist-credentials: true")
    yield from sub("write permission", "contents: read", "contents: write")
    yield from sub("extra permission", "pull-requests: read\n", "pull-requests: read\n  statuses: write\n")
    yield from sub("no environment", "    environment: kitteh-dispatch\n", "")
    yield from sub("wrong environment", "environment: kitteh-dispatch", "environment: production")
    yield from sub("secret in the decide step", "GH_TOKEN: ${{ github.token }}",
                   "GH_TOKEN: ${{ github.token }}\n          LEAK: ${{ secrets.KITTEH_DISPATCH_PRIVATE_KEY }}")
    yield from sub("app token in the decide step", "GH_TOKEN: ${{ github.token }}",
                   "GH_TOKEN: ${{ steps.app-token.outputs.token }}")
    yield from sub("dispatch not gated", "      - name: Start the Kitteh audit\n        if: steps.decide.outputs.dispatch == 'true'\n",
                   "      - name: Start the Kitteh audit\n")
    yield from sub("dispatch gated on always()", "      - name: Start the Kitteh audit\n        if: steps.decide.outputs.dispatch == 'true'\n",
                   "      - name: Start the Kitteh audit\n        if: always()\n")
    yield from sub("dispatch gated on not-false", "      - name: Start the Kitteh audit\n        if: steps.decide.outputs.dispatch == 'true'\n",
                   "      - name: Start the Kitteh audit\n        if: steps.decide.outputs.dispatch != 'false'\n")
    yield from sub("mint not gated", "        id: app-token\n        if: steps.decide.outputs.dispatch == 'true'\n",
                   "        id: app-token\n")
    yield from sub("action pinned to a tag", "actions/create-github-app-token@",
                   "actions/create-github-app-token@v3 #")
    yield from sub("checkout pinned to a tag", "actions/checkout@11d5960a326750d5838078e36cf38b85af677262",
                   "actions/checkout@v4")
    yield from sub("title in a run block", 'echo "dispatching for $PR_NUMBER"',
                   'echo "${{ github.event.pull_request.title }}"')
    yield from sub("branch name in a run block", 'echo "dispatching for $PR_NUMBER"',
                   'echo "${{ github.event.pull_request.head.ref }}"')
    yield from sub("title in an env value", "REPO: ${{ github.repository }}",
                   "REPO: ${{ github.event.pull_request.title }}")
    yield from sub("no cancel-in-progress", "cancel-in-progress: true", "cancel-in-progress: false")
    yield from sub("token scoped to every repo", "repositories: pane-tester-panel", "repositories: pane")
    yield from sub("number check removed", "[[ \"$PR_NUMBER\" =~ ^[0-9]+$ ]]", "true")
    yield from sub("dispatch ref not main", "-f ref=main", "-f ref=feature")


def main():
    args = sys.argv[1:]
    mutants = bool(args and args[0] == "--mutants")
    if mutants:
        args = args[1:]
    if len(args) != 1:
        sys.exit("usage: test_workflow.py [--mutants] WORKFLOW")
    doc, text = load(args[0])
    errs = check(doc, text)
    if not mutants:
        for e in errs:
            print(f"FAIL: {e}")
        if errs:
            return 1
        print("kitteh-dispatch.yml: all static checks pass")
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
            mdoc = yaml.safe_load(mtext)
            merrs = check(mdoc, mtext)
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
