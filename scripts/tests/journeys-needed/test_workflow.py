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
import os
import re
import subprocess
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
# #637 PR 3, decision 2a. The paneapp-ai docs preview depends on another repository (its
# `release` branch, its credentials, its links), so on a pull request these steps must not
# decide journeys-result: each one is `continue-on-error: true` with this id, and the report
# step below turns a failure into a visible warning. "Stop paneapp-ai preview server" is not
# listed: it ends in `|| true`, cannot fail, and stays as it was. No other smoke step may set
# continue-on-error.
NON_DECIDING = {
    "Mint paneapp-ai installation token": "paneapp-ai-token",
    "Checkout paneapp-ai (release)": "docs-checkout",
    "Install paneapp-ai dependencies": "docs-install",
    "Drop the generated docs page": "docs-drop-page",
    "Build paneapp-ai": "docs-build",
    "Install Playwright Chromium": "docs-playwright",
    "Serve the built paneapp-ai site": "docs-serve",
    "Screenshot the real rendered": "docs-screenshot",
    "Log paneapp-ai working-tree state": "docs-tree-log",
}
REPORT_PREFIX = "Report a docs preview failure"
# #637 PR 4. Anything an author of a pull request controls. None of it may sit inside a `run:` block in any
# job; values reach a script through `env:`, and the comment is built only from the gate's own verdict.
PR_CONTROLLED = re.compile(
    r"\$\{\{[^}]*(github\.event\.(pull_request|head_commit|commits|pusher|issue|comment|review|workflow_run)"
    r"|github\.head_ref|github\.ref_name|github\.event\.ref)"
)
RESULT_PERMISSIONS = {"contents": "read", "pull-requests": "write"}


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
    # #637 PR 4: only journeys-result may widen its token, to post the one comment. Everything else
    # keeps the top-level contents: read. A job-level block replaces the top-level one, so
    # journeys-result repeats contents: read for its checkout.
    for jid, job in jobs.items():
        perms = job.get("permissions")
        if jid == "journeys-result":
            if perms != RESULT_PERMISSIONS:
                err(f"journeys-result permissions must be exactly {RESULT_PERMISSIONS} (got {perms!r})")
        elif perms is not None:
            err(f"job {jid} must not set its own permissions (only journeys-result has pull-requests: write)")
        if jid != "journeys-result" and isinstance(perms, dict) and perms.get("pull-requests") == "write":
            err(f"only journeys-result may have pull-requests: write, not {jid}")
    if isinstance(doc.get("permissions"), dict) and doc["permissions"].get("pull-requests"):
        err("the top-level permissions must not grant pull-requests")
    for jid, job in jobs.items():
        for s in job.get("steps") or []:
            if PR_CONTROLLED.search(str(s.get("run", ""))):
                err(f"a run block in job {jid} holds a pull-request-controlled expression: {s.get('name')}")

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
    # #637 PR 4: decide first and record its outcome (it cannot fail the job itself), then the
    # comment step (cannot fail the job), then a last step that re-asserts the decision.
    decide_s = [s for s in rsteps if "scripts/ci/journeys-result.sh" in str(s.get("run", ""))]
    comment_s = [s for s in rsteps if "scripts/ci/journeys-comment.sh" in str(s.get("run", ""))]
    if len(decide_s) != 1 or len(comment_s) != 1:
        err("journeys-result must run journeys-result.sh once and journeys-comment.sh once")
    else:
        d, c = decide_s[0], comment_s[0]
        di, ci = rsteps.index(d), rsteps.index(c)
        fi = len(rsteps) - 1
        final = rsteps[fi]
        if d.get("id") != "decide":
            err("the journeys-result decision step must have id: decide")
        if d.get("continue-on-error") is not True:
            err("the decision step must set continue-on-error: true so it records its outcome and the final step decides the job")
        if "if" in d and cond_of(d) != "always()":
            err("the decision step may only use 'if: always()'")
        if c.get("id") != "comment":
            err("the comment step must have id: comment")
        if c.get("continue-on-error") is not True:
            err("the comment step must set continue-on-error: true so it cannot fail the job")
        if cond_of(c) != "always()":
            err(f"the comment step 'if' must be exactly always() (got {cond_of(c)!r})")
        if not di < ci < fi:
            err("order must be: decision step, then comment step, then the final assert step")
        if final is c or final is d or "journeys-comment.sh" in str(final.get("run", "")):
            err("the last step must be the assert step, not the decision or comment step")
        else:
            if cond_of(final) != "always()":
                err(f"the final assert step 'if' must be exactly always() (got {cond_of(final)!r})")
            if final.get("continue-on-error") not in (None, False):
                err("the final assert step must not set continue-on-error")
            if "steps.decide.outcome" not in str((final.get("env") or {}).get("DECISION_OUTCOME", "")):
                err("the final assert step must read DECISION_OUTCOME from steps.decide.outcome")
            frun = str(final.get("run", ""))
            # Behaviour, not text: only a success outcome may leave the job green.
            for outcome, want_zero in (("success", True), ("failure", False), ("skipped", False), ("cancelled", False), ("", False)):
                try:
                    rc = subprocess.run(["bash", "-e", "-c", frun], env={"PATH": os.environ.get("PATH", "/usr/bin:/bin"), "DECISION_OUTCOME": outcome},
                                        capture_output=True, text=True, timeout=20).returncode
                except Exception as e:  # noqa: BLE001
                    err(f"the final assert step could not be run: {e}")
                    break
                if (rc == 0) != want_zero:
                    err(f"the final assert step must {'pass' if want_zero else 'fail'} when the decision outcome is {outcome!r} (exit {rc})")
        if "steps.decide.outcome" not in str((c.get("env") or {}).get("DECISION_OUTCOME", "")):
            err("the comment step must read DECISION_OUTCOME from steps.decide.outcome")
        if str((c.get("env") or {}).get("GH_TOKEN", "")).replace(" ", "") != "${{github.token}}":
            err("the comment step must use GH_TOKEN: ${{ github.token }} and nothing else")
        for k, expr in (("RUN", "needs.classify.outputs.run"), ("SMOKE_RESULT", "needs.smoke.result"),
                        ("SMOKE_VERDICT", "needs.smoke.outputs.verdict")):
            if expr not in str((c.get("env") or {}).get(k, "")):
                err(f"the comment step must read {k} from {expr}")
    if "secrets." in rblob:
        err("journeys-result must use no secret (the comment uses github.token)")
    for s in rsteps:
        uses = str(s.get("uses", ""))
        if uses and not uses.startswith("actions/checkout@"):
            err(f"journeys-result may only use actions/checkout, not {uses}")
        if not uses and s not in decide_s + comment_s and s is not (rsteps[-1] if rsteps else None):
            err(f"journeys-result has a step that is not checkout, decision, comment, or the final assert: {s.get('name')}")
        if s.get("continue-on-error") not in (None, False) and s not in decide_s + comment_s:
            err("only the decision and comment steps of journeys-result may set continue-on-error")
        if "pull_request.title" in yaml.safe_dump(s) or "head_ref" in yaml.safe_dump(s):
            err(f"journeys-result must not read the pull request title or branch name: {s.get('name')}")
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
        listed = any(name.startswith(p) for p in must_guard + (REPORT_PREFIX,))
        if guard in cond_of(s) and not listed:
            err(f"step is guarded but is not one of the docs preview steps: {name}")
        if ("paneapp-ai-site" in blob or "paneapp-ai-token" in blob) and not listed and "Upload" not in name:
            err(f"step uses the docs checkout but is not guarded: {name}")
        # Decision 2a: a step that needs the paneapp-ai credentials or checkout needs BOTH the
        # guard and the non-deciding setting. The report step only reads outcomes.
        needs_docs = ("paneapp-ai-site" in blob or "paneapp-ai-token" in blob
                      or any(f"secrets.{n}" in blob for n in DOCS_SECRETS))
        if needs_docs and not name.startswith(REPORT_PREFIX) and "Upload" not in name:
            if guard not in cond_of(s):
                err(f"step needs the paneapp-ai credentials but lacks the guard: {name}")
            if s.get("continue-on-error") is not True:
                err(f"step needs the paneapp-ai credentials but is not non-deciding (continue-on-error: true): {name}")
        if s.get("continue-on-error") not in (None, False) and not any(name.startswith(p) for p in NON_DECIDING):
            err(f"only the docs preview steps may set continue-on-error: {name}")
        if any(f"secrets.{n}" in blob for n in DOCS_SECRETS) and guard not in cond_of(s):
            err(f"a step references a docs secret but lacks the guard: {name}")
        if re.search(r"\$\{\{\s*secrets\.", blob) and "create-github-app-token" not in str(s.get("uses", "")):
            err(f"a secret is used outside the mint step: {name}")
    if smoke.get("continue-on-error") not in (None, False):
        err("the smoke job must not set continue-on-error")
    for prefix, sid in NON_DECIDING.items():
        hits = [s for s in steps if str(s.get("name", "")).startswith(prefix)]
        if len(hits) != 1:
            err(f"docs preview step must match exactly one step, matched {len(hits)}: {prefix}")
        else:
            if hits[0].get("continue-on-error") is not True:
                err(f"docs preview step must set continue-on-error: true: {hits[0].get('name')}")
            if hits[0].get("id") != sid:
                err(f"docs preview step must have id {sid}: {hits[0].get('name')}")
    reports = [(i, s) for i, s in enumerate(steps) if str(s.get("name", "")).startswith(REPORT_PREFIX)]
    gate_at = next((i for i, s in enumerate(steps) if s.get("id") == "gate"), None)
    if len(reports) != 1:
        err("smoke must have exactly one docs preview report step")
    else:
        at, rep = reports[0]
        rblob2 = yaml.safe_dump(rep.get("env") or {})
        if cond_of(rep) != "always() && env.HAS_DOCS_APP == 'true'":
            err(f"the docs preview report step 'if' must be exactly: always() && env.HAS_DOCS_APP == 'true' (got {cond_of(rep)!r})")
        if rep.get("continue-on-error") not in (None, False):
            err("the docs preview report step must not set continue-on-error")
        if gate_at is None or at > gate_at:
            err("the docs preview report step must come before the gate step")
        for sid in NON_DECIDING.values():
            if f"steps.{sid}.outcome" not in rblob2:
                err(f"the docs preview report step must read steps.{sid}.outcome")
        run = str(rep.get("run", ""))
        if "::warning title=Docs preview failed::" not in run:
            err("the docs preview report step must emit a ::warning title=Docs preview failed:: annotation")
        if "GITHUB_STEP_SUMMARY" not in run or "does not affect journeys-result" not in run:
            err("the docs preview report step must write a step summary line saying it does not affect journeys-result")
        if "${{" in run or "secrets." in yaml.safe_dump(rep):
            err("the docs preview report step must hold no expression in its run block and no secret")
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
    yield m("smoke gains pull-requests: write", lambda d: jobs(d)["smoke"].update({"permissions": {"contents": "read", "pull-requests": "write"}}))
    yield m("classify gains pull-requests: write", lambda d: jobs(d)["classify"].update({"permissions": {"contents": "read", "pull-requests": "write"}}))
    yield m("top-level permissions gain pull-requests", lambda d: d["permissions"].update({"pull-requests": "write"}))
    yield m("journeys-result loses pull-requests: write", lambda d: jobs(d)["journeys-result"].update({"permissions": {"contents": "read"}}))
    yield m("journeys-result loses contents: read", lambda d: jobs(d)["journeys-result"].update({"permissions": {"pull-requests": "write"}}))
    yield m("journeys-result gains a third permission", lambda d: jobs(d)["journeys-result"]["permissions"].update({"issues": "write"}))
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

    # decision 2a: the docs preview steps are non-deciding, and nothing else is
    def smoke_steps(d):
        return jobs(d)["smoke"]["steps"]

    def step_named(d, prefix):
        return [s for s in smoke_steps(d) if str(s.get("name", "")).startswith(prefix)][0]

    for prefix in NON_DECIDING:
        yield m(f"docs step loses continue-on-error: {prefix}", lambda d, p=prefix: step_named(d, p).pop("continue-on-error", None))
    yield m("docs step removed", lambda d: smoke_steps(d).remove(step_named(d, "Build paneapp-ai")))
    yield m("docs step renamed", lambda d: step_named(d, "Serve the built paneapp-ai site").update({"name": "Serve the site"}))
    yield m("docs step duplicated", lambda d: smoke_steps(d).append(copy.deepcopy(step_named(d, "Install paneapp-ai dependencies"))))
    yield m("docs step loses its id", lambda d: step_named(d, "Build paneapp-ai").pop("id"))
    for prefix in ("Run every journey", "Gate on every journey", "Stop paneapp-ai preview server",
                   "Upload Pane process log", "Self-test the journey gate", "Run smoke e2e test"):
        yield m(f"another smoke step gains continue-on-error: {prefix}",
                lambda d, p=prefix: step_named(d, p).update({"continue-on-error": True}))
    yield m("the smoke job gains continue-on-error", lambda d: jobs(d)["smoke"].update({"continue-on-error": True}))
    yield m("a new docs step uses the token and is guarded but not non-deciding", lambda d: smoke_steps(d).append(
        {"name": "Extra docs step", "if": "env.HAS_DOCS_APP == 'true'", "run": "echo ${{ steps.paneapp-ai-token.outputs.token }}"}))
    yield m("a new docs step is non-deciding but not guarded", lambda d: smoke_steps(d).append(
        {"name": "Build paneapp-ai again", "continue-on-error": True, "working-directory": "paneapp-ai-site", "run": "npm run build"}))
    yield m("docs report step missing", lambda d: jobs(d)["smoke"].update(
        {"steps": [s for s in smoke_steps(d) if not str(s.get("name", "")).startswith(REPORT_PREFIX)]}))
    yield m("docs report step no longer reads the build outcome",
            lambda d: step_named(d, REPORT_PREFIX)["env"].pop([k for k, v in step_named(d, REPORT_PREFIX)["env"].items() if "docs-build" in str(v)][0]))
    yield m("docs report step loses its warning", lambda d: step_named(d, REPORT_PREFIX).update(
        {"run": str(step_named(d, REPORT_PREFIX)["run"]).replace("::warning title=Docs preview failed::", "")}))
    yield m("docs report step loses its summary line", lambda d: step_named(d, REPORT_PREFIX).update(
        {"run": str(step_named(d, REPORT_PREFIX)["run"]).replace("does not affect journeys-result", "")}))
    yield m("docs report step is not guarded", lambda d: step_named(d, REPORT_PREFIX).update({"if": "always()"}))
    yield m("docs report step skipped on failure", lambda d: step_named(d, REPORT_PREFIX).update({"if": "env.HAS_DOCS_APP == 'true'"}))
    yield m("docs report step sets continue-on-error", lambda d: step_named(d, REPORT_PREFIX).update({"continue-on-error": True}))

    def report_after_gate(d):
        steps = smoke_steps(d)
        rep = [s for s in steps if str(s.get("name", "")).startswith(REPORT_PREFIX)][0]
        steps.remove(rep)
        steps.append(rep)

    yield m("docs report step after the gate", report_after_gate)

    # #637 PR 4: the comment can never decide journeys-result
    def rsteps(d):
        return jobs(d)["journeys-result"]["steps"]

    def rstep(d, needle):
        return [s for s in rsteps(d) if needle in str(s.get("run", ""))][0]

    yield m("comment step may fail the job", lambda d: rstep(d, "journeys-comment.sh").pop("continue-on-error"))
    yield m("comment step skipped when the decision fails", lambda d: rstep(d, "journeys-comment.sh").pop("if"))
    yield m("comment step only on success", lambda d: rstep(d, "journeys-comment.sh").update({"if": "success()"}))
    yield m("decision step can fail the job itself", lambda d: rstep(d, "journeys-result.sh").pop("continue-on-error"))
    yield m("decision step loses its id", lambda d: rstep(d, "journeys-result.sh").pop("id"))
    yield m("final assert step removed", lambda d: rsteps(d).pop())
    yield m("final assert step is not last", lambda d: rsteps(d).append({"name": "Extra", "run": "echo hi"}))
    yield m("comment step moved after the final assert", lambda d: (lambda c: (rsteps(d).remove(c), rsteps(d).append(c)))(rstep(d, "journeys-comment.sh")))
    yield m("comment step moved before the decision", lambda d: (lambda c: (rsteps(d).remove(c), rsteps(d).insert(1, c)))(rstep(d, "journeys-comment.sh")))
    yield m("final assert always passes", lambda d: rsteps(d)[-1].update({"run": "true"}))
    yield m("final assert passes on skipped", lambda d: rsteps(d)[-1].update({"run": 'if [ "$DECISION_OUTCOME" = failure ]; then exit 1; fi'}))
    yield m("final assert reads the wrong outcome", lambda d: rsteps(d)[-1]["env"].update({"DECISION_OUTCOME": "${{ steps.comment.outcome }}"}))
    yield m("final assert skipped on failure", lambda d: rsteps(d)[-1].pop("if"))
    yield m("final assert is non-deciding", lambda d: rsteps(d)[-1].update({"continue-on-error": True}))
    yield m("comment step uses a different token", lambda d: rstep(d, "journeys-comment.sh")["env"].update({"GH_TOKEN": "${{ secrets.SOME_PAT }}"}))
    yield m("comment step reads the pull request title in run", lambda d: rstep(d, "journeys-comment.sh").update({"run": 'bash scripts/ci/journeys-comment.sh "${{ github.event.pull_request.title }}"'}))
    yield m("comment step reads the branch name in run", lambda d: rstep(d, "journeys-comment.sh").update({"run": 'echo ${{ github.head_ref }}'}))
    yield m("a smoke run block reads the pull request title", lambda d: jobs(d)["smoke"]["steps"].append({"name": "x", "run": "echo ${{ github.event.pull_request.title }}"}))
    yield m("a keyring run block reads the pull request body", lambda d: jobs(d)["keyring-unlock-forced-lock"]["steps"].append({"name": "x", "run": "echo ${{ github.event.pull_request.body }}"}))
    yield m("journeys-result gains a third-party action", lambda d: rsteps(d).insert(1, {"uses": "someone/else@v1"}))
    yield m("pull_request_target as the trigger key", lambda d: (lambda on: on.update({"pull_request_target": {}}))(d["on"] if "on" in d else d[True]))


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
