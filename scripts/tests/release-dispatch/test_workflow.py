#!/usr/bin/env python3
"""Checks for release-published.yml and release-dispatch.yml (#1208).

Usage:
  test_workflow.py PUBLISHED DISPATCH              static checks
  test_workflow.py --behaviour PUBLISHED DISPATCH  run the dispatch steps with a fake gh
  test_workflow.py --mutants PUBLISHED DISPATCH    break one rule at a time in a
                                                   copy and require a rejection

Each mode exits 1 and lists what failed.
"""
import json
import os
import pathlib
import re
import subprocess
import sys
import tempfile

import yaml

SECRETS = ("KITTEH_DISPATCH_APP_ID", "KITTEH_DISPATCH_PRIVATE_KEY")
WEBHOOK = "DISCORD_CI_WEBHOOK_URL"
FULL_SHA = re.compile(r"^[^@\s]+@[0-9a-f]{40}$")
EXPR = re.compile(r"\$\{\{(.*?)\}\}", re.S)
ALLOWED_EXPR = (
    re.compile(r"^github\.token$"),
    re.compile(r"^github\.repository$"),
    re.compile(r"^steps\.[A-Za-z0-9_-]+\.outputs\.[A-Za-z0-9_-]+$"),
    re.compile(r"^secrets\.KITTEH_DISPATCH_(APP_ID|PRIVATE_KEY)$"),
    re.compile(r"^secrets\.DISCORD_CI_WEBHOOK_URL$"),
)
JOB_IF = (
    "github.event.workflow_run.conclusion == 'success' && "
    "github.event.workflow_run.head_repository.full_name == github.repository && "
    "github.event.workflow_run.path == '.github/workflows/release-published.yml' && "
    "(github.event.workflow_run.event == 'release' || "
    "github.event.workflow_run.event == 'workflow_dispatch')"
)
ENDPOINT = "repos/ThreeLaneStudios/pane-tester-panel/actions/workflows/release.yml/dispatches"
MESSAGE = 'Release draft did not start. Start "Release draft" by hand.'


def trigger_of(doc):
    # PyYAML reads the bare key `on` as the boolean True.
    return doc.get("on", doc.get(True))


def check_published(doc, text):
    errs = []
    if doc.get("name") != "Release published":
        errs.append("published: name must be 'Release published'")
    if trigger_of(doc) != {"release": {"types": ["released"]}, "workflow_dispatch": None}:
        errs.append("published: triggers must be exactly release [released] and workflow_dispatch")
    if doc.get("permissions") != {}:
        errs.append("published: top-level permissions must be {}")
    for key in ("env", "defaults"):
        if key in doc:
            errs.append(f"published: the file must not set {key}")
    if "secrets" in text:
        errs.append("published: the file must not mention secrets")
    if "${{" in text:
        errs.append("published: the file must hold no expression")
    jobs = doc.get("jobs") or {}
    if len(jobs) != 1:
        return errs + ["published: exactly one job is expected"]
    job = next(iter(jobs.values()))
    if set(job) - {"name", "runs-on", "timeout-minutes", "steps"}:
        errs.append("published: the job may hold only name, runs-on, timeout-minutes, and steps")
    steps = job.get("steps") or []
    if len(steps) != 1 or set(steps[0]) - {"name", "run"}:
        errs.append("published: exactly one plain run step is expected")
    elif not re.fullmatch(r'echo "[^"$`\\]*"', str(steps[0].get("run", "")).strip()):
        errs.append("published: the step must be a single echo")
    return errs


def check_dispatch(doc, text):
    errs = []
    err = errs.append

    if trigger_of(doc) != {"workflow_run": {"workflows": ["Release published"], "types": ["completed"]}}:
        err("dispatch: trigger must be exactly workflow_run of 'Release published', completed")
    if doc.get("permissions") != {"contents": "read"}:
        err("dispatch: top-level permissions must be exactly contents: read")
    for key in ("env", "defaults"):
        if key in doc:
            err(f"dispatch: the file must not set {key}")

    jobs = doc.get("jobs") or {}
    if len(jobs) != 1:
        return errs + ["dispatch: exactly one job is expected"]
    job = next(iter(jobs.values()))
    if set(job) - {"name", "if", "runs-on", "timeout-minutes", "environment", "steps"}:
        err("dispatch: the job sets a key outside name, if, runs-on, timeout-minutes, environment, steps")
    if job.get("environment") != "kitteh-dispatch":
        err("dispatch: the job must name environment: kitteh-dispatch")
    cond = " ".join(str(job.get("if", "")).split())
    if cond != JOB_IF:
        err(f"dispatch: the job 'if' must be exactly the four conditions (got: {cond!r})")

    steps = job.get("steps") or []
    for s in steps:
        if "uses" in s and not FULL_SHA.match(s["uses"]):
            err(f"dispatch: uses is not pinned to a 40 hex commit SHA: {s['uses']}")
    checkouts = [s for s in steps if str(s.get("uses", "")).startswith("actions/checkout@")]
    if len(checkouts) != 1:
        err("dispatch: exactly one checkout step is expected")
    for s in checkouts:
        if s.get("with") != {"persist-credentials": False}:
            err("dispatch: checkout must set only persist-credentials: false (default branch, no ref)")

    by_id = {s.get("id"): s for s in steps if s.get("id")}
    latest, mint = by_id.get("latest"), by_id.get("app-token")
    dispatch = [s for s in steps if "/dispatches" in str(s.get("run", ""))]
    failure = [s for s in steps if WEBHOOK in yaml.safe_dump(s)]
    if latest is None or mint is None or len(dispatch) != 1 or len(failure) != 1:
        return errs + ["dispatch: steps latest, app-token, one dispatch call, and one webhook step are required"]
    dispatch, failure = dispatch[0], failure[0]
    order = [steps.index(s) for s in (latest, mint, dispatch, failure)]
    if order != sorted(order):
        err("dispatch: order must be latest, mint, dispatch, failure message")

    for s in steps:
        if "secrets." in yaml.safe_dump(s) and s is not mint and s is not failure:
            err("dispatch: a secrets expression appears outside the mint and failure steps")
        if s is failure and any(n in yaml.safe_dump(s) for n in SECRETS):
            err("dispatch: an App secret appears in the failure step")
    for name in SECRETS:
        if text.count(f"secrets.{name}") != 1:
            err(f"dispatch: secret {name} must appear exactly once in the file")
    if not str(mint.get("uses", "")).startswith("actions/create-github-app-token@"):
        err("dispatch: the mint step must use actions/create-github-app-token")
    if mint.get("with") != {
        "app-id": "${{ secrets.KITTEH_DISPATCH_APP_ID }}",
        "private-key": "${{ secrets.KITTEH_DISPATCH_PRIVATE_KEY }}",
        "owner": "ThreeLaneStudios",
        "repositories": "pane-tester-panel",
        "permission-actions": "write",
    }:
        err("dispatch: the token must be actions: write on pane-tester-panel only, from the two secrets")

    if latest.get("env") != {"GH_TOKEN": "${{ github.token }}", "REPO": "${{ github.repository }}"}:
        err("dispatch: the latest step must run on github.token and github.repository only")
    if dispatch.get("env") != {
        "GH_TOKEN": "${{ steps.app-token.outputs.token }}",
        "TAG": "${{ steps.latest.outputs.tag }}",
    }:
        err("dispatch: the dispatch step must take the app token and the checked tag through env")
    for s in steps:
        if s is not dispatch and "steps.app-token.outputs" in yaml.safe_dump(s):
            err("dispatch: the app token is used outside the dispatch step")

    for s in steps:
        want = "failure()" if s is failure else None
        if s.get("if") != want:
            err(f"dispatch: step 'if' must be {want!r}: {s.get('name', s.get('id'))}")
        if "continue-on-error" in s:
            err("dispatch: no step may set continue-on-error")
        if "shell" in s:
            err("dispatch: no step may set shell")
        if "${{" in str(s.get("run", "")):
            err(f"dispatch: a run block holds an expression: {s.get('name', s.get('id'))}")
        for field in ("env", "with"):
            for k, v in (s.get(field) or {}).items():
                for expr in EXPR.findall(str(v)):
                    if not any(p.match(expr.strip()) for p in ALLOWED_EXPR):
                        err(f"dispatch: {field} {k} uses a disallowed expression: {expr.strip()}")
    return errs


def check(pub_text, dis_text):
    errs = []
    for text, fn in ((pub_text, check_published), (dis_text, check_dispatch)):
        if "pull_request_target" in text:
            errs.append("pull_request_target must not appear")
        errs += fn(yaml.safe_load(text), text)
    return errs


# ---------------------------------------------------------------------------
# Behaviour: run the real shell of the dispatch steps.
# ---------------------------------------------------------------------------
FAKE_GH = """#!/usr/bin/env bash
printf '%s\\n' "$*" >>"$GH_CALLS"
case "$*" in
  *releases/latest*) [ -n "${FAKE_FAIL:-}" ] && exit 1; printf '%s\\n' "$FAKE_TAG" ;;
esac
"""


def run_step(run, work, extra):
    env = {"PATH": f"{work}{os.pathsep}{os.environ['PATH']}", **extra}
    # The same flags Actions uses for a run step with no shell set.
    return subprocess.run(["bash", "--noprofile", "--norc", "-e", "-c", run],
                          cwd=work, env=env, capture_output=True, text=True)


def behaviour(dis_text):
    job = next(iter((yaml.safe_load(dis_text).get("jobs") or {}).values()), {})
    steps = job.get("steps") or []
    latest = next((s for s in steps if s.get("id") == "latest"), None)
    dispatch = next((s for s in steps if "/dispatches" in str(s.get("run", ""))), None)
    failure = next((s for s in steps if s.get("if") == "failure()"), None)
    if not (latest and dispatch and failure):
        return ["the latest, dispatch, and failure steps must all exist to be run"]
    errs = []
    with tempfile.TemporaryDirectory() as tmp:
        work = pathlib.Path(tmp)
        (work / "gh").write_text(FAKE_GH)
        (work / "gh").chmod(0o755)
        calls, out = work / "calls", work / "out"
        base = {"GH_CALLS": str(calls), "GITHUB_OUTPUT": str(out),
                "GH_TOKEN": "test-token-not-real", "REPO": "ThreeLaneStudios/pane"}

        def latest_with(tag, **more):
            calls.write_text("")
            out.write_text("")
            return run_step(latest["run"], work, {**base, "FAKE_TAG": tag, **more})

        for tag in ("v1.0.89", "v10.20.300"):
            r = latest_with(tag)
            if r.returncode != 0 or out.read_text() != f"tag={tag}\n":
                errs.append(f"good tag {tag}: exit {r.returncode}, output {out.read_text()!r}")
            if calls.read_text() != "api repos/ThreeLaneStudios/pane/releases/latest --jq .tag_name\n":
                errs.append(f"latest release read wrongly: {calls.read_text()!r}")
        for tag in ("v1.0.114-dev", "1.0.89", "v1.0", "v1.0.89.1", "xv1.0.89", "",
                    "v1.0.89;echo", "v1.0.89\ntag=v9.9.9"):
            r = latest_with(tag)
            if r.returncode == 0 or out.read_text():
                errs.append(f"bad tag {tag!r} was accepted")
        r = latest_with("v1.0.89", FAKE_FAIL="1")
        if r.returncode == 0 or out.read_text():
            errs.append("an unreadable latest release was not an error")

        calls.write_text("")
        r = run_step(dispatch["run"], work, {**base, "TAG": "v1.0.89"})
        want = f"api -X POST {ENDPOINT} -f ref=main -f inputs[to]=v1.0.89 -f inputs[rehearsal]=false\n"
        if r.returncode != 0 or calls.read_text() != want:
            errs.append(f"dispatch call: exit {r.returncode}, got {calls.read_text()!r}")

        script = work / "scripts" / "ci"
        script.mkdir(parents=True)
        (script / "post-discord-webhook.sh").write_text('cp "$1" sent.json\n')
        r = run_step(failure["run"], work, {})
        sent = work / "sent.json"
        try:
            payload = json.loads(sent.read_text())
        except (OSError, ValueError):
            payload = None
        if r.returncode != 0 or payload != {"content": MESSAGE, "allowed_mentions": {"parse": []}}:
            errs.append(f"failure message: exit {r.returncode}, payload {payload!r}")
    return errs


# ---------------------------------------------------------------------------
# Mutants: each breaks one rule and the static check must reject it.
# ---------------------------------------------------------------------------
MUTANTS = (
    # (name, which file, old, new)
    ("publish on prereleases too", "p", "types: [released]", "types: [published]"),
    ("published file gets a permission", "p", "permissions: {}", "permissions: {contents: read}"),
    ("published file checks out code", "p", "    steps:\n", "    steps:\n      - uses: actions/checkout@v4\n"),
    ("published file names an environment", "p", "    steps:\n", "    environment: kitteh-dispatch\n    steps:\n"),
    ("published file reads a secret", "p", "    steps:\n",
     "    env:\n      X: ${{ secrets.KITTEH_DISPATCH_APP_ID }}\n    steps:\n"),
    ("published file renamed", "p", "name: Release published", "name: Published"),
    ("direct release trigger", "d", "on:\n", "on:\n  release:\n    types: [released]\n"),
    ("pull_request_target added", "d", "on:\n", "on:\n  pull_request_target:\n"),
    ("write permission", "d", "contents: read", "contents: write"),
    ("no success condition", "d", "github.event.workflow_run.conclusion == 'success' &&", ""),
    ("no repository condition", "d",
     "github.event.workflow_run.head_repository.full_name == github.repository &&", ""),
    ("no path condition", "d",
     "github.event.workflow_run.path == '.github/workflows/release-published.yml' &&", ""),
    ("any event", "d", "(github.event.workflow_run.event == 'release' ||",
     "(true || github.event.workflow_run.event == 'release' ||"),
    ("fork event allowed", "d", "github.event.workflow_run.event == 'workflow_dispatch')",
     "github.event.workflow_run.event == 'workflow_dispatch' || github.event.workflow_run.event == 'pull_request')"),
    ("no environment", "d", "    environment: kitteh-dispatch\n", ""),
    ("checks out the triggering run", "d", "persist-credentials: false\n",
     "persist-credentials: false\n          ref: ${{ github.event.workflow_run.head_sha }}\n"),
    ("action pinned to a tag", "d", "actions/create-github-app-token@", "actions/create-github-app-token@v3 #"),
    ("token on another repo", "d", "repositories: pane-tester-panel", "repositories: pane"),
    ("token gets more", "d", "permission-actions: write\n",
     "permission-actions: write\n          permission-contents: write\n"),
    ("secret in the latest step", "d", "REPO: ${{ github.repository }}",
     "REPO: ${{ secrets.KITTEH_DISPATCH_PRIVATE_KEY }}"),
    ("app token in the latest step", "d", "GH_TOKEN: ${{ github.token }}",
     "GH_TOKEN: ${{ steps.app-token.outputs.token }}"),
    ("expression in a run block", "d", 'echo "starting the release draft for $TAG"',
     'echo "${{ github.event.workflow_run.head_branch }}"'),
    ("dispatch runs after a bad tag", "d", "      - name: Start the release draft\n",
     "      - name: Start the release draft\n        if: always()\n"),
    ("tag step failure ignored", "d", "        id: latest\n",
     "        id: latest\n        continue-on-error: true\n"),
    ("failure message always sent", "d", "if: failure()", "if: always()"),
)


def mutants(pub_text, dis_text):
    base = check(pub_text, dis_text)
    if base:
        return ["the unmutated files already fail"] + base
    errs = []
    for name, which, old, new in MUTANTS:
        texts = {"p": pub_text, "d": dis_text}
        if old not in texts[which]:
            errs.append(f"mutant '{name}' needs {old!r}, which is not in the file")
            continue
        texts[which] = texts[which].replace(old, new, 1)
        try:
            caught = check(texts["p"], texts["d"])
        except yaml.YAMLError:
            errs.append(f"mutant '{name}' does not parse, so it proves nothing")
            continue
        if not caught:
            errs.append(f"MUTANT MISSED: {name}")
    if not errs:
        print(f"{len(MUTANTS)}/{len(MUTANTS)} mutants caught")
    return errs


def main():
    args = sys.argv[1:]
    mode = args.pop(0) if args and args[0].startswith("--") else ""
    if mode not in ("", "--behaviour", "--mutants") or len(args) != 2:
        sys.exit("usage: test_workflow.py [--behaviour|--mutants] PUBLISHED DISPATCH")
    pub_text, dis_text = (pathlib.Path(a).read_text() for a in args)
    if mode == "--behaviour":
        errs = behaviour(dis_text)
    elif mode == "--mutants":
        errs = mutants(pub_text, dis_text)
    else:
        errs = check(pub_text, dis_text)
    for e in errs:
        print(f"FAIL: {e}")
    return 1 if errs else 0


if __name__ == "__main__":
    sys.exit(main())
