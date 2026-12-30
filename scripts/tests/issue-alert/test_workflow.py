#!/usr/bin/env python3
"""Checks for new-issue-alert.yml (#1402).

Usage:
  test_workflow.py WORKFLOW              static checks
  test_workflow.py --behaviour WORKFLOW  run the build step with the real id config
  test_workflow.py --mutants WORKFLOW    break one rule at a time in a copy and
                                         require a rejection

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

ROOT = pathlib.Path(__file__).resolve().parents[3]
CONFIG = "scripts/ci-guards/kitteh-gate-config.sh"
WEBHOOK = "DISCORD_CI_WEBHOOK_URL"
FULL_SHA = re.compile(r"^[^@\s]+@[0-9a-f]{40}$")
EXPR = re.compile(r"\$\{\{(.*?)\}\}", re.S)
ALLOWED_EXPR = ("github.token", f"secrets.{WEBHOOK}")
JOB_IF = "github.event_name == 'issues' || github.ref == 'refs/heads/main'"


def check(text):
    errs = []
    err = errs.append
    doc = yaml.safe_load(text)

    # PyYAML reads the bare key `on` as the boolean True.
    on = doc.get("on", doc.get(True)) or {}
    if set(on) != {"issues", "workflow_dispatch"} or on.get("issues") != {"types": ["opened"]}:
        err("triggers must be exactly issues [opened] and workflow_dispatch")
    inputs = (on.get("workflow_dispatch") or {}).get("inputs") or {}
    if list(inputs) != ["issue_number"] or inputs["issue_number"].get("required") is not True:
        err("the hand start must take exactly one required input, issue_number")
    if "pull_request_target" in text:
        err("pull_request_target must not appear")
    if doc.get("name") != "New issue alert":
        err("name must be 'New issue alert'")
    if doc.get("permissions") != {"contents": "read", "issues": "read"}:
        err("permissions must be exactly contents: read and issues: read")
    for key in ("env", "defaults", "concurrency"):
        if key in doc:
            err(f"the file must not set {key}")
    if "github.event.issue" in text:
        err("no part of the issue may appear in an expression")

    jobs = doc.get("jobs") or {}
    if len(jobs) != 1:
        return errs + ["exactly one job is expected"]
    job = next(iter(jobs.values()))
    if set(job) - {"name", "if", "runs-on", "timeout-minutes", "steps"}:
        err("the job sets a key outside name, if, runs-on, timeout-minutes, steps")
    if job.get("if") != JOB_IF:
        err("the job 'if' must limit hand starts to main")

    steps = job.get("steps") or []
    for s in steps:
        if "uses" in s and not (FULL_SHA.match(s["uses"]) and s["uses"].startswith("actions/checkout@")):
            err(f"only a SHA pinned checkout may be used: {s['uses']}")
    if len(steps) != 3 or steps[0].get("with") != {"persist-credentials": False}:
        return errs + ["steps must be a credential-free checkout, build, and post"]
    build, post = steps[1], steps[2]
    if build.get("id") != "build" or "if" in build:
        err("the second step must be id build, with no 'if'")
    if build.get("env") != {"GH_TOKEN": "${{ github.token }}"}:
        err("the build step env must be GH_TOKEN from github.token only")
    if post.get("if") != "steps.build.outputs.send == 'true'":
        err("the post step must run only on send=true")
    if post.get("env") != {WEBHOOK: "${{ secrets.DISCORD_CI_WEBHOOK_URL }}"}:
        err("the post step env must be the webhook only")
    if post.get("run") != "bash scripts/ci/post-discord-webhook.sh discord-payload.json":
        err("the post step must only call the shared post script")
    if text.count("secrets.") != 1:
        err("the webhook must be the only secret, on one step only")
    for s in steps:
        if "continue-on-error" in s or "shell" in s:
            err("no step may set continue-on-error or shell")
        if "${{" in str(s.get("run", "")):
            err("a run block holds an expression")
        for field in ("env", "with"):
            for value in (s.get(field) or {}).values():
                for expr in EXPR.findall(str(value)):
                    if expr.strip() not in ALLOWED_EXPR:
                        err(f"disallowed expression: {expr.strip()}")
    return errs


def behaviour(text):
    steps = next(iter(yaml.safe_load(text)["jobs"].values()))["steps"]
    build = next(s for s in steps if s.get("id") == "build")
    ids = subprocess.run(
        ["bash", "-c", f'source "{CONFIG}" && echo "$KITTEH_MATT_ID $KITTEH_BRIT_ID"'],
        cwd=ROOT, capture_output=True, text=True, check=True).stdout.split()
    errs = []
    cases = [(int(ids[0]), False), (int(ids[1]), False), (1, True)]
    for author, send in cases:
        with tempfile.TemporaryDirectory() as tmp:
            work = pathlib.Path(tmp)
            os.symlink(ROOT / "scripts", work / "scripts")
            (work / "event.json").write_text(json.dumps(
                {"issue": {"number": 7, "title": "t", "user": {"id": author, "login": "a"}}}))
            env = {"PATH": os.environ["PATH"], "GITHUB_EVENT_NAME": "issues",
                   "GITHUB_EVENT_PATH": str(work / "event.json"),
                   "GITHUB_REPOSITORY": "owner/repo", "GITHUB_OUTPUT": str(work / "out")}
            r = subprocess.run(["bash", "--noprofile", "--norc", "-e", "-c", build["run"]],
                               cwd=work, env=env, capture_output=True, text=True)
            out = (work / "out").read_text() if (work / "out").exists() else ""
            made = (work / "discord-payload.json").exists()
            if r.returncode != 0 or out != f"send={str(send).lower()}\n" or made != send:
                errs.append(f"author case send={send}: exit {r.returncode}, output {out!r}, "
                            f"payload {made}: {r.stdout}{r.stderr}")
    return errs


MUTANTS = (
    # (name, old, new)
    ("edited issues too", "types: [opened]", "types: [opened, edited]"),
    ("pull_request_target added", "on:\n", "on:\n  pull_request_target:\n"),
    ("write permission", "issues: read", "issues: write"),
    ("concurrency group", "jobs:\n", "concurrency:\n  group: a\njobs:\n"),
    ("job concurrency", "    runs-on:", "    concurrency: a\n    runs-on:"),
    ("hand start from any branch", "github.ref == 'refs/heads/main'", "true"),
    ("checkout keeps the token", "persist-credentials: false", "persist-credentials: true"),
    ("checkout pinned to a tag", "actions/checkout@", "actions/checkout@v4 #"),
    ("webhook on the build step", "GH_TOKEN: ${{ github.token }}",
     "GH_TOKEN: ${{ github.token }}\n          DISCORD_CI_WEBHOOK_URL: ${{ secrets.DISCORD_CI_WEBHOOK_URL }}"),
    ("title in a run block", "python3 -I scripts/issue-alert/build.py discord-payload.json",
     'echo "${{ github.event.issue.title }}"'),
    ("post always runs", "if: steps.build.outputs.send == 'true'", "if: always()"),
    ("webhook printed", "run: bash scripts/ci/post-discord-webhook.sh discord-payload.json",
     'run: echo "$DISCORD_CI_WEBHOOK_URL"'),
)


def mutants(text):
    base = check(text)
    if base:
        return ["the unmutated file already fails"] + base
    errs = []
    for name, old, new in MUTANTS:
        if old not in text:
            errs.append(f"mutant '{name}' needs {old!r}, which is not in the file")
            continue
        try:
            caught = check(text.replace(old, new, 1))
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
    if mode not in ("", "--behaviour", "--mutants") or len(args) != 1:
        sys.exit("usage: test_workflow.py [--behaviour|--mutants] WORKFLOW")
    text = pathlib.Path(args[0]).read_text()
    errs = {"": check, "--behaviour": behaviour, "--mutants": mutants}[mode](text)
    for e in errs:
        print(f"FAIL: {e}")
    return 1 if errs else 0


if __name__ == "__main__":
    sys.exit(main())
