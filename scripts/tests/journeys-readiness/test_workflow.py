#!/usr/bin/env python3
"""Static checks for .github/workflows/journeys-required-readiness.yml (#637 PR 3).

Usage:
  test_workflow.py WORKFLOW            check the file; exit 1 listing every failure
  test_workflow.py --mutants WORKFLOW  break one rule at a time in a copy of the parsed
                                       file and require the check to reject each copy

The file is parsed with a YAML parser; nothing here regexes the whole file for structure.
"""
import copy
import re
import sys

import yaml

NAME = "journeys-required-readiness"
OWN_PATHS = [
    ".github/workflows/journeys-required-readiness.yml",
    "scripts/ci/journeys-readiness.py",
    "scripts/tests/journeys-readiness/**",
]


def trigger_of(doc):
    return doc.get("on", doc.get(True))


def needs_of(job):
    n = job.get("needs", [])
    return [n] if isinstance(n, str) else list(n)


def check(doc, text, path=""):
    errs = []

    def err(msg):
        errs.append(msg)

    if "/_tmp-" in path.replace("\\", "/") or path.split("/")[-1].startswith("_tmp-"):
        err("the workflow file must not be named _tmp-*")
    if doc.get("name") != NAME:
        err(f"workflow name must be {NAME}")
    on = trigger_of(doc)
    if not isinstance(on, dict):
        return ["the trigger must be a mapping"]
    if set(on) != {"schedule", "workflow_dispatch", "pull_request"}:
        err(f"triggers must be exactly schedule, workflow_dispatch, pull_request (got {sorted(map(str, on))})")
    if "pull_request_target" in on or "pull_request_target" in text:
        err("pull_request_target must not appear anywhere")
    sched = on.get("schedule") or []
    if len(sched) != 1 or not re.match(r"^\d+ \d+ \* \* \*$", str((sched[0] or {}).get("cron", ""))):
        err("schedule must be one daily cron")
    elif str(sched[0]["cron"]).split()[0] in ("0", "30"):
        err("the cron minute must be off the hour")
    pr = on.get("pull_request")
    if not isinstance(pr, dict) or sorted(pr.get("paths") or []) != sorted(OWN_PATHS):
        err("pull_request must be limited by paths to exactly this workflow's own three files")
    inputs = ((on.get("workflow_dispatch") or {}).get("inputs")) or {}
    th, dr = inputs.get("threshold") or {}, inputs.get("dry_run") or {}
    if str(th.get("default")) != "20" or th.get("type") != "string":
        err("dispatch input threshold must be a string defaulting to '20'")
    if dr.get("default") is not True or dr.get("type") != "boolean":
        err("dispatch input dry_run must be a boolean defaulting to true")

    if doc.get("permissions") != {}:
        err("workflow-level permissions must be exactly {}")
    conc = doc.get("concurrency") or {}
    grp = str(conc.get("group") or "")
    if not grp.startswith(NAME) or conc.get("cancel-in-progress") is not False:
        err(f"concurrency must be a group starting {NAME} with cancel-in-progress: false")
    if "github.event_name" not in grp or "pull_request.number" not in grp:
        err("concurrency group must separate pull request previews (by pull request number) from scheduled and dispatched runs")

    jobs = doc.get("jobs") or {}
    if set(jobs) != {"selftest", "readiness", "readiness-preview"}:
        err(f"jobs must be exactly selftest, readiness, readiness-preview (got {sorted(jobs)})")
        return errs
    selftest, readiness, preview = jobs["selftest"], jobs["readiness"], jobs["readiness-preview"]

    for jid, job in jobs.items():
        if "timeout-minutes" not in job:
            err(f"job {jid} needs timeout-minutes")
        if job.get("continue-on-error") not in (None, False):
            err(f"job {jid} must not set continue-on-error")
    writers = [j for j, job in jobs.items() if (job.get("permissions") or {}).get("issues") == "write"]
    if writers != ["readiness"]:
        err(f"issues: write must be on the readiness job and nowhere else (got {writers})")
    for jid, job in jobs.items():
        for scope, level in (job.get("permissions") or {}).items():
            if scope not in ("contents", "actions", "issues"):
                err(f"job {jid} has an unexpected permission {scope}")
    if selftest.get("permissions") != {"contents": "read"}:
        err("selftest permissions must be exactly contents: read")
    if readiness.get("permissions") != {"contents": "read", "actions": "read", "issues": "write"}:
        err("readiness permissions must be exactly contents read, actions read, issues write")
    if preview.get("permissions") != {"contents": "read", "actions": "read"}:
        err("readiness-preview permissions must be exactly contents read and actions read (no issues)")

    if "selftest" not in needs_of(readiness):
        err("readiness must need selftest")
    if str(readiness.get("if", "")).replace("${{", "").replace("}}", "").strip() != "github.event_name != 'pull_request'":
        err("readiness must run only when the event is not a pull request")
    if str(preview.get("if", "")).replace("${{", "").replace("}}", "").strip() != "github.event_name == 'pull_request'":
        err("readiness-preview must run only on pull requests")

    blob = yaml.safe_dump(doc)
    if re.search(r"secrets\.", text):
        err("no secret may be referenced (the token is github.token only)")
    for jid in ("readiness", "readiness-preview"):
        env = {}
        for s in jobs[jid].get("steps") or []:
            env.update(s.get("env") or {})
        if "github.token" not in str(env.get("GH_TOKEN", "")):
            err(f"{jid} must set GH_TOKEN from github.token")
    for jid, job in jobs.items():
        for s in job.get("steps") or []:
            if "${{" in str(s.get("run", "")):
                err(f"a run block holds an expression in job {jid}: {s.get('name')}")
            u = s.get("uses")
            if u and u != "actions/checkout@v4":
                err(f"job {jid} uses an action other than the existing actions/checkout@v4: {u}")
    for jid in ("selftest", "readiness", "readiness-preview"):
        if "actions/checkout@v4" not in blob or not any(
                str(s.get("uses", "")) == "actions/checkout@v4" for s in jobs[jid].get("steps") or []):
            err(f"{jid} must check out the repository")
    if not any("scripts/tests/journeys-readiness/run-tests.sh" in str(s.get("run", "")) for s in selftest.get("steps") or []):
        err("selftest must run scripts/tests/journeys-readiness/run-tests.sh")

    # readiness: threshold 20 and a real run on schedule; the dispatch inputs decide otherwise,
    # and the safe value is the default.
    rrun = "\n".join(str(s.get("run", "")) for s in readiness.get("steps") or [])
    if "scripts/ci/journeys-readiness.py" not in rrun:
        err("readiness must run scripts/ci/journeys-readiness.py")
    m = re.search(r'if \[ "\$EVENT_NAME" = "schedule" \]; then\s*\n\s*THRESHOLD=20\s*\n\s*DRY_RUN=0\s*\n\s*else(.*)$', rrun, re.S)
    if not m:
        err("readiness must set THRESHOLD=20 and DRY_RUN=0 on schedule, in one if/else on EVENT_NAME")
    else:
        other = m.group(1)
        if 'THRESHOLD="$INPUT_THRESHOLD"' not in other:
            err("on dispatch, readiness must take the threshold from the input")
        if not re.search(r'if \[ "\$INPUT_DRY_RUN" = "false" \]; then\s*\n\s*DRY_RUN=0\s*\n\s*else\s*\n\s*DRY_RUN=1\s*\n\s*fi', other):
            err("on dispatch, readiness must run for real only when the dry_run input is false (default dry)")
    renv = {}
    for s in readiness.get("steps") or []:
        renv.update(s.get("env") or {})
    if "github.event_name" not in str(renv.get("EVENT_NAME", "")) or "inputs.threshold" not in str(renv.get("INPUT_THRESHOLD", "")) \
            or "inputs.dry_run" not in str(renv.get("INPUT_DRY_RUN", "")):
        err("readiness must pass the event name and both inputs through env")

    # readiness-preview: a dry run at threshold 2, hard coded; never reads the inputs
    penv = {}
    for s in preview.get("steps") or []:
        penv.update(s.get("env") or {})
    if str(penv.get("DRY_RUN")) != "1":
        err("readiness-preview must hard-code DRY_RUN to 1")
    if str(penv.get("THRESHOLD")) != "2":
        err("readiness-preview must hard-code THRESHOLD to 2")
    if "inputs." in yaml.safe_dump(preview):
        err("readiness-preview must not read any input")
    prun = "\n".join(str(s.get("run", "")) for s in preview.get("steps") or [])
    if "scripts/ci/journeys-readiness.py" not in prun:
        err("readiness-preview must run scripts/ci/journeys-readiness.py")
    if "IS_FORK" not in prun or "exit 0" not in prun or "head.repo.fork" not in str(penv.get("IS_FORK", "")):
        err("readiness-preview must end 0 with a warning when the pull request is from a fork (read-only token)")
    return errs


def load(path):
    with open(path) as f:
        text = f.read()
    return yaml.safe_load(text), text


def mutants(doc, text, path):
    def m(name, fn, txt=None, p=None):
        d = copy.deepcopy(doc)
        fn(d)
        return name, d, (txt if txt is not None else text), (p if p is not None else path)

    def jobs(d):
        return d["jobs"]

    def run_of(d, jid):
        return [s for s in jobs(d)[jid]["steps"] if "run" in s and "journeys-readiness.py" in s["run"]][0]

    def on_of(d):
        return d["on"] if "on" in d else d[True]

    yield m("pull_request_target added", lambda d: None, text + "\n# pull_request_target\n")
    yield m("push trigger added", lambda d: on_of(d).update({"push": {}}))
    yield m("schedule removed", lambda d: on_of(d).pop("schedule"))
    yield m("cron on the hour", lambda d: on_of(d).update({"schedule": [{"cron": "0 7 * * *"}]}))
    yield m("pull_request paths filter dropped", lambda d: on_of(d)["pull_request"].pop("paths"))
    yield m("pull_request paths widened", lambda d: on_of(d)["pull_request"].update({"paths": ["**"]}))
    yield m("threshold default 10", lambda d: on_of(d)["workflow_dispatch"]["inputs"]["threshold"].update({"default": "10"}))
    yield m("dry_run default false", lambda d: on_of(d)["workflow_dispatch"]["inputs"]["dry_run"].update({"default": False}))
    yield m("top-level permissions widened", lambda d: d.update({"permissions": {"contents": "read"}}))
    yield m("preview gains issues write", lambda d: jobs(d)["readiness-preview"]["permissions"].update({"issues": "write"}))
    yield m("selftest gains issues write", lambda d: jobs(d)["selftest"]["permissions"].update({"issues": "write"}))
    yield m("readiness loses issues write", lambda d: jobs(d)["readiness"]["permissions"].pop("issues"))
    yield m("readiness gains pull-requests write", lambda d: jobs(d)["readiness"]["permissions"].update({"pull-requests": "write"}))
    yield m("readiness stops needing selftest", lambda d: jobs(d)["readiness"].pop("needs"))
    yield m("readiness runs on pull requests", lambda d: jobs(d)["readiness"].pop("if"))
    yield m("preview runs on every trigger", lambda d: jobs(d)["readiness-preview"].pop("if"))
    yield m("preview not a dry run", lambda d: [s["env"].update({"DRY_RUN": "0"}) for s in jobs(d)["readiness-preview"]["steps"] if "env" in s])
    yield m("preview threshold is 20", lambda d: [s["env"].update({"THRESHOLD": "20"}) for s in jobs(d)["readiness-preview"]["steps"] if "env" in s])
    yield m("preview reads the dry_run input", lambda d: [s["env"].update({"DRY_RUN": "${{ inputs.dry_run }}"}) for s in jobs(d)["readiness-preview"]["steps"] if "env" in s])
    yield m("preview loses the fork guard", lambda d: run_of(d, "readiness-preview").update(
        {"run": run_of(d, "readiness-preview")["run"].replace("IS_FORK", "NOPE")}))
    yield m("concurrency dropped", lambda d: d.pop("concurrency"))
    yield m("preview shares the daily concurrency group", lambda d: d["concurrency"].update({"group": NAME}))
    yield m("concurrency cancels in progress", lambda d: d["concurrency"].update({"cancel-in-progress": True}))
    yield m("file named _tmp-", lambda d: None, None, "/x/.github/workflows/_tmp-journeys-required-readiness.yml")
    yield m("a secret is referenced", lambda d: None, text + "\n# ${{ secrets.EXTRA }}\n")
    yield m("token is not github.token", lambda d: [s["env"].update({"GH_TOKEN": "${{ secrets.X }}"}) for s in jobs(d)["readiness"]["steps"] if "env" in s])
    yield m("unpinned action added", lambda d: jobs(d)["selftest"]["steps"].append({"uses": "someone/else@main"}))
    yield m("selftest dropped from the job", lambda d: jobs(d)["selftest"].update({"steps": [jobs(d)["selftest"]["steps"][0]]}))
    yield m("schedule threshold lowered", lambda d: run_of(d, "readiness").update(
        {"run": run_of(d, "readiness")["run"].replace("THRESHOLD=20", "THRESHOLD=5")}))
    yield m("schedule becomes a dry run", lambda d: run_of(d, "readiness").update(
        {"run": run_of(d, "readiness")["run"].replace("DRY_RUN=0\nelse", "DRY_RUN=1\nelse", 1)}))
    yield m("dispatch default becomes a real run", lambda d: run_of(d, "readiness").update(
        {"run": run_of(d, "readiness")["run"].replace("DRY_RUN=1\n  fi", "DRY_RUN=0\n  fi")}))
    yield m("expression in a run block", lambda d: run_of(d, "readiness").update({"run": "echo ${{ inputs.threshold }}\n" + run_of(d, "readiness")["run"]}))
    yield m("a job without a timeout", lambda d: jobs(d)["selftest"].pop("timeout-minutes"))
    yield m("an extra job", lambda d: jobs(d).update({"extra": {"runs-on": "ubuntu-latest", "steps": []}}))


def main():
    args = sys.argv[1:]
    run_mutants = bool(args and args[0] == "--mutants")
    if run_mutants:
        args = args[1:]
    if len(args) != 1:
        sys.exit("usage: test_workflow.py [--mutants] WORKFLOW")
    try:
        doc, text = load(args[0])
    except OSError as exc:
        print(f"  workflow check failed: cannot read {args[0]}: {exc}")
        sys.exit(1)
    errs = check(doc, text, args[0])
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
    for name, d, t, p in mutants(doc, text, args[0]):
        killed = bool(check(d, t, p))
        print(f"  {'killed:  ' if killed else 'SURVIVED:'} {name}")
        survived += 0 if killed else 1
    sys.exit(1 if survived else 0)


if __name__ == "__main__":
    main()
