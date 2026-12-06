#!/usr/bin/env python3
"""Static checks for .github/workflows/e2e-linux.yml (#637 PR 2).

Usage:
  test_workflow.py WORKFLOW            check the file; exit 1 listing every failure
  test_workflow.py --mutants WORKFLOW  break one rule at a time in a copy of the
                                       parsed file and require the check to
                                       reject each copy

Parses the file with a YAML parser. Nothing here regexes the whole file for
structure; text matching is limited to single run blocks and the list of
`uses:` references.
"""
import copy
import re
import sys

import yaml

SHA_PINNED = re.compile(r"^[^@\s]+@[0-9a-f]{40}$")
# Every `uses:` reference the file had before PR 2 (all tag pins; none was SHA
# pinned). PR 2 adds no new action. Anything not on this list is rejected, and
# a reference on this list that is SHA pinned must stay pinned.
EXISTING_USES = {
    "actions/checkout@v4",
    "dtolnay/rust-toolchain@stable",
    "Swatinem/rust-cache@v2",
    "actions/setup-node@v4",
    "actions/create-github-app-token@v3",
    "actions/upload-artifact@v4",
}
DOCS_SECRETS = ("DOCS_APP_CLIENT_ID", "DOCS_APP_PRIVATE_KEY")


def trigger_of(doc):
    # PyYAML reads the bare key `on` as the boolean True.
    return doc.get("on", doc.get(True))


def cond_of(node):
    return str(node.get("if", "")).replace("${{", "").replace("}}", "").strip()


def needs_of(job):
    n = job.get("needs", [])
    return [n] if isinstance(n, str) else list(n)


def check(doc, text):
    errs = []

    def err(msg):
        errs.append(msg)

    on = trigger_of(doc)
    if not isinstance(on, dict):
        err("the trigger must be a mapping")
        return errs
    if "pull_request" not in on or "workflow_dispatch" not in on:
        err("pull_request and workflow_dispatch must both stay as triggers")
    pr = on.get("pull_request")
    if isinstance(pr, dict):
        for bad in ("paths", "paths-ignore"):
            if bad in pr:
                err(f"pull_request must have no {bad} filter (the workflow must always start)")
    if "pull_request_target" in on or "pull_request_target" in text:
        err("pull_request_target must not appear anywhere in this workflow")

    if doc.get("permissions") != {"contents": "read"}:
        err("top-level permissions must stay exactly contents: read")

    conc = doc.get("concurrency") or {}
    group = str(conc.get("group", ""))
    if "github.event.pull_request.number" not in group:
        err("concurrency group must include the pull request number")
    cip = str(conc.get("cancel-in-progress", ""))
    if conc.get("cancel-in-progress") is not True and "pull_request" not in cip:
        err("concurrency cancel-in-progress must be true (or tied to pull_request runs)")

    jobs = doc.get("jobs") or {}
    for need in ("classify", "smoke", "journeys-result", "keyring-unlock-forced-lock"):
        if need not in jobs:
            err(f"job {need} is missing")
    if errs and any("is missing" in e for e in errs):
        return errs
    for jid, job in jobs.items():
        if "permissions" in job:
            err(f"job {jid} must not set its own permissions")

    classify, smoke, result, keyring = (jobs[k] for k in ("classify", "smoke", "journeys-result", "keyring-unlock-forced-lock"))

    # classify: runs the classifier, reads renamed-from paths, passes the author id
    outs = classify.get("outputs") or {}
    for k in ("run", "harness", "reason"):
        if k not in outs:
            err(f"classify must expose output {k}")
    csteps = classify.get("steps") or []
    cblob = yaml.safe_dump(csteps)
    if "scripts/ci/journeys-needed.sh" not in cblob:
        err("classify must run scripts/ci/journeys-needed.sh")
    if "--no-renames" not in cblob:
        err("classify must list changed files with --no-renames so renamed-from paths are included")
    if "CHANGED_FILES_ERROR" not in cblob:
        err("classify must hand a list failure to the classifier (CHANGED_FILES_ERROR)")
    if "github.event.pull_request.user.id" not in cblob:
        err("classify must pass the numeric author id (github.event.pull_request.user.id)")
    if "scripts/tests/journeys-needed/run-tests.sh" not in cblob:
        err("classify must run the classifier and result self-test before deciding")
    # The decide step pipes the classifier into tee. Without pipefail the pipe
    # reports tee's status, so a classifier that exits 1 would leave classify
    # green. The step must enable pipefail (set -o pipefail, or set -eo
    # pipefail and so on) on a line before the first line that has a pipe.
    decide = [s for s in csteps if s.get("id") == "decide"]
    if len(decide) != 1:
        err("classify must have exactly one step with id: decide")
    else:
        lines = str(decide[0].get("run", "")).splitlines()
        pipe_at = next((i for i, l in enumerate(lines) if re.search(r"\s\|\s", l) and not l.lstrip().startswith("#")), None)
        pf_at = next((i for i, l in enumerate(lines)
                      if re.match(r"^\s*set\s+(-\w+\s+)*-[A-Za-z]*o\s+pipefail\b", l)), None)
        if pipe_at is None:
            err("the classify decide step is expected to pipe the classifier into tee")
        elif pf_at is None or pf_at > pipe_at:
            err("the classify decide step must enable pipefail before the line that pipes the classifier")
    checkout = [s for s in csteps if str(s.get("uses", "")).startswith("actions/checkout@")]
    if len(checkout) != 1 or str((checkout[0].get("with") or {}).get("fetch-depth")) != "0":
        err("classify must check out with fetch-depth: 0")

    # smoke: runs only on the classifier's explicit positive output
    if "classify" not in needs_of(smoke):
        err("smoke must need classify")
    if cond_of(smoke) != "needs.classify.outputs.run == 'true'":
        err(f"smoke 'if' must be exactly: needs.classify.outputs.run == 'true' (got {cond_of(smoke)!r})")
    if "classify" not in needs_of(keyring) or cond_of(keyring) != "needs.classify.outputs.harness == 'true'":
        err("keyring-unlock-forced-lock must need classify and run only when harness == 'true'")

    # journeys-result: always runs, covers classify and smoke, exact name
    if result.get("name") != "journeys-result":
        err("the journeys-result job must have name: journeys-result")
    if cond_of(result) != "always()":
        err(f"journeys-result 'if' must be exactly always() (got {cond_of(result)!r})")
    nd = needs_of(result)
    if "classify" not in nd or "smoke" not in nd:
        err("journeys-result must need both classify and smoke")
    if result.get("continue-on-error") not in (None, False):
        err("journeys-result must not set continue-on-error")
    rsteps = result.get("steps") or []
    rblob = yaml.safe_dump(rsteps)
    if "scripts/ci/journeys-result.sh" not in rblob:
        err("journeys-result must run scripts/ci/journeys-result.sh")
    for s in rsteps:
        if s.get("continue-on-error") not in (None, False):
            err("no journeys-result step may set continue-on-error")
        if "if" in s and cond_of(s) not in ("always()",):
            err("a journeys-result step may only use 'if: always()'")
    renv = {}
    for s in rsteps:
        renv.update(s.get("env") or {})
    for k, expr in (("CLASSIFY_RESULT", "needs.classify.result"), ("RUN", "needs.classify.outputs.run"),
                    ("SMOKE_RESULT", "needs.smoke.result")):
        if expr not in str(renv.get(k, "")):
            err(f"journeys-result must read {k} from {expr}")

    # No expression inside a run block of the two new jobs (values go through env)
    for label, steps in (("classify", csteps), ("journeys-result", rsteps)):
        for s in steps:
            if "${{" in str(s.get("run", "")):
                err(f"a {label} run block holds an expression: {s.get('name')}")

    # strict mode on
    gate = [s for s in (smoke.get("steps") or []) if "scripts/ci/journeys-gate.sh" in str(s.get("run", ""))]
    if len(gate) != 1:
        err("smoke must run scripts/ci/journeys-gate.sh exactly once")
    else:
        if str((gate[0].get("env") or {}).get("JOURNEYS_STRICT")) != "1":
            err("the gate step must set JOURNEYS_STRICT to 1")
        if gate[0].get("id") is None:
            err("the gate step needs an id so its verdict can be a job output")
    if "verdict" not in (smoke.get("outputs") or {}):
        err("smoke must expose the gate's verdict as a job output")
    if "JOURNEY_MAX_ATTEMPTS" in text:
        err("the workflow must not set JOURNEY_MAX_ATTEMPTS (retry count is unchanged)")

    # docs-credential guard: every step that needs the paneapp-ai checkout is guarded
    senv = smoke.get("env") or {}
    has = str(senv.get("HAS_DOCS_APP", ""))
    if not all(f"secrets.{n}" in has for n in DOCS_SECRETS):
        err("smoke env HAS_DOCS_APP must be computed from both docs secrets")
    guard = "env.HAS_DOCS_APP == 'true'"
    # Exactly these steps need the docs credentials or the checkout they make.
    must_guard = (
        "Mint paneapp-ai installation token", "Checkout paneapp-ai (release)", "Install paneapp-ai dependencies",
        "Drop the generated docs page", "Build paneapp-ai", "Install Playwright Chromium",
        "Serve the built paneapp-ai site", "Screenshot the real rendered", "Stop paneapp-ai preview server",
        "Log paneapp-ai working-tree state",
    )
    steps = smoke.get("steps") or []
    for prefix in must_guard:
        hits = [s for s in steps if str(s.get("name", "")).startswith(prefix)]
        if len(hits) != 1:
            err(f"expected exactly one smoke step named {prefix!r}")
        elif guard not in cond_of(hits[0]):
            err(f"step needs the guard {guard}: {hits[0].get('name')}")
    for s in steps:
        name = str(s.get("name", ""))
        blob = yaml.safe_dump(s)
        listed = any(name.startswith(p) for p in must_guard)
        if guard in cond_of(s) and not listed:
            err(f"step is guarded but is not one of the docs preview steps: {name}")
        if ("paneapp-ai-site" in blob or "paneapp-ai-token" in blob) and not listed and "Upload" not in name:
            err(f"step uses the docs checkout but is not guarded: {name}")
        if any(f"secrets.{n}" in blob for n in DOCS_SECRETS) and guard not in cond_of(s):
            err(f"a step references a docs secret but lacks the guard: {name}")
        if re.search(r"\$\{\{\s*secrets\.", blob) and "create-github-app-token" not in str(s.get("uses", "")):
            err(f"a secret is used outside the mint step: {name}")
    if not any("docs preview not run: no docs secrets" in str(s.get("run", "")) and "HAS_DOCS_APP != 'true'" in cond_of(s)
               for s in steps):
        err("a step must report 'docs preview not run: no docs secrets' when the secrets are absent")
    for n in DOCS_SECRETS:
        if text.count(f"secrets.{n}") > 2:
            err(f"secret {n} appears more than twice (env guard and mint step)")
    if re.search(r"echo[^\n]*\$\{\{\s*secrets\.", text):
        err("a secret is echoed")

    # Actions: nothing new, and pinned stays pinned
    for jid, job in jobs.items():
        for s in job.get("steps") or []:
            u = s.get("uses")
            if not u:
                continue
            if SHA_PINNED.match(u):
                continue
            if u not in EXISTING_USES:
                err(f"job {jid} uses an action that is not on the existing list and not SHA pinned: {u}")
    return errs


def load(path):
    with open(path) as f:
        text = f.read()
    return yaml.safe_load(text), text


def mutants(doc, text):
    def m(name, fn, txt=None):
        d = copy.deepcopy(doc)
        t = txt if txt is not None else text
        fn(d)
        return name, d, t

    def jobs(d):
        return d["jobs"]

    def add_paths(d):
        d.setdefault("on", d.get(True))
        on = d["on"] if "on" in d else d[True]
        on["pull_request"] = {"paths": ["e2e/**"]}

    yield m("paths filter back on pull_request", add_paths)
    yield m("result loses if: always()", lambda d: jobs(d)["journeys-result"].pop("if"))
    yield m("result if becomes success()", lambda d: jobs(d)["journeys-result"].update({"if": "success()"}))
    yield m("result stops needing smoke", lambda d: jobs(d)["journeys-result"].update({"needs": ["classify"]}))
    yield m("result stops needing classify", lambda d: jobs(d)["journeys-result"].update({"needs": ["smoke"]}))
    yield m("result renamed", lambda d: jobs(d)["journeys-result"].update({"name": "journeys-done"}))
    yield m("smoke runs always", lambda d: jobs(d)["smoke"].pop("if"))
    yield m("smoke if is a negative test", lambda d: jobs(d)["smoke"].update({"if": "needs.classify.outputs.run != 'false'"}))
    yield m("smoke does not need classify", lambda d: jobs(d)["smoke"].update({"needs": []}))
    yield m("pull_request_target added", lambda d: None, text + "\n# pull_request_target\n")
    yield m("new unpinned action", lambda d: jobs(d)["classify"]["steps"].append({"uses": "someone/else@main"}))
    yield m("strict mode off", lambda d: [s["env"].update({"JOURNEYS_STRICT": "0"}) for s in jobs(d)["smoke"]["steps"] if "journeys-gate.sh" in str(s.get("run", ""))])
    yield m("no-renames dropped", lambda d: None, text)  # replaced below
    yield m("docs mint step unguarded", lambda d: [s.pop("if") for s in jobs(d)["smoke"]["steps"] if "create-github-app-token" in str(s.get("uses", ""))])
    yield m("docs guard computed from one secret", lambda d: jobs(d)["smoke"]["env"].update({"HAS_DOCS_APP": "${{ secrets.DOCS_APP_CLIENT_ID != '' }}"}))
    yield m("retry count set in the workflow", lambda d: None, text + "\n# JOURNEY_MAX_ATTEMPTS: 5\n")
    yield m("expression in a classify run block", lambda d: jobs(d)["classify"]["steps"].append({"run": "echo ${{ github.event.pull_request.title }}"}))
    yield m("job level permissions widened", lambda d: jobs(d)["journeys-result"].update({"permissions": {"pull-requests": "write"}}))
    yield m("concurrency not per pull request", lambda d: d.update({"concurrency": {"group": "e2e", "cancel-in-progress": True}}))
    def drop_pipefail(d):
        for s in jobs(d)["classify"]["steps"]:
            if s.get("id") == "decide":
                s["run"] = re.sub(r"(?m)^\s*set .*pipefail.*\n", "", s["run"])

    def pipefail_after_pipe(d):
        for s in jobs(d)["classify"]["steps"]:
            if s.get("id") == "decide":
                body = re.sub(r"(?m)^\s*set .*pipefail.*\n", "", s["run"])
                s["run"] = body + "set -euo pipefail\n"

    yield m("classify decide step loses pipefail", drop_pipefail)
    yield m("classify decide step sets pipefail after the pipe", pipefail_after_pipe)
    yield m("a docs preview step loses its guard", lambda d: [s.pop("if") for s in jobs(d)["smoke"]["steps"] if str(s.get("name", "")).startswith("Build paneapp-ai")])
    yield m("keyring job always runs", lambda d: jobs(d)["keyring-unlock-forced-lock"].pop("if"))


def main():
    args = sys.argv[1:]
    run_mutants = bool(args and args[0] == "--mutants")
    if run_mutants:
        args = args[1:]
    if len(args) != 1:
        sys.exit("usage: test_workflow.py [--mutants] WORKFLOW")
    doc, text = load(args[0])
    errs = check(doc, text)
    if not run_mutants:
        for e in errs:
            print(f"  workflow check failed: {e}")
        sys.exit(1 if errs else 0)
    if errs:
        print("the unmutated workflow already fails; fix that first")
        for e in errs:
            print(f"  {e}")
        sys.exit(1)
    survived = 0
    for name, d, t in mutants(doc, text):
        if name == "no-renames dropped":
            d = copy.deepcopy(doc)
            for s in d["jobs"]["classify"]["steps"]:
                if "run" in s:
                    s["run"] = s["run"].replace("--no-renames", "")
        killed = bool(check(d, t))
        print(f"  {'killed:  ' if killed else 'SURVIVED:'} {name}")
        survived += 0 if killed else 1
    sys.exit(1 if survived else 0)


if __name__ == "__main__":
    main()
