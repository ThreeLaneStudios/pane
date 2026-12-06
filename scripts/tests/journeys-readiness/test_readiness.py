#!/usr/bin/env python3
"""Cases for scripts/ci/journeys-readiness.py (#637 PR 3).

Each case builds a scenario for the fake `gh` (fixtures/gh), runs the real script
end to end with `python3 -I`, and checks the exit code, the output, the step
summary, and the calls the fake saw (a POST means an issue would have been
opened). A few cases call the pure `evaluate()` directly with supplied data.

Usage: test_readiness.py            prints "  PASS: <case>" or "  FAIL: <case>"
Env:   READINESS_UNDER_TEST=/path   the script to test (default: the repo's)
Exit:  1 if any case failed.
"""
import importlib.util
import json
import os
import subprocess
import sys
import tempfile

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.abspath(os.path.join(HERE, "..", "..", ".."))
SCRIPT = os.environ.get("READINESS_UNDER_TEST") or os.path.join(ROOT, "scripts", "ci", "journeys-readiness.py")
FAKE_DIR = os.path.join(HERE, "fixtures")
REPO = "ThreeLaneStudios/pane"
OWNER = "ThreeLaneStudios"
TITLE = "Make journeys-result a required check"
MARKER = "<!-- journeys-required-readiness:v1 -->"
GATE_STEP = "Gate on every journey's own result"
WORK = tempfile.mkdtemp(prefix="readiness-test-")

passed = 0
failed = 0


def check(name, cond, detail=""):
    global passed, failed
    if cond:
        passed += 1
        print(f"  PASS: {name}")
    else:
        failed += 1
        print(f"  FAIL: {name}")
        if detail:
            for line in str(detail).splitlines()[:25]:
                print(f"    {line}")


def job(name, conclusion, steps=None):
    return {"name": name, "conclusion": conclusion, "steps": steps or []}


def jobs_for_kind(kind):
    if kind == "clean":
        return [job("classify", "success"), job("smoke", "success"), job("journeys-result", "success")]
    if kind == "na":
        return [job("classify", "success"), job("smoke", "skipped"), job("journeys-result", "success")]
    if kind == "red":
        return [job("classify", "success"),
                job("smoke", "failure", [{"name": GATE_STEP, "conclusion": "failure"}, {"name": "Set up job", "conclusion": "success"}]),
                job("journeys-result", "failure")]
    if kind == "anomaly":
        return [job("classify", "success"), job("smoke", "failure", [{"name": "Install", "conclusion": "failure"}]),
                job("journeys-result", "success")]
    if kind == "cancelled":
        return [job("classify", "success"), job("smoke", "cancelled"), job("journeys-result", "cancelled")]
    if kind == "nojr":
        return [job("classify", "success"), job("smoke", "success")]
    if kind == "zero":
        return []
    raise ValueError(kind)


class Sc:
    """A scenario, built newest run first."""

    def __init__(self):
        self.runs, self.prs, self.issues, self.fail, self.fail_jobs = [], {}, [], [], []
        self.n = 0

    def add(self, kind="clean", branch=None, run_conclusion=None, draft=False, prs="auto", latest=None):
        n = self.n
        self.n += 1
        rid = 90000 - n
        branch = branch or f"feat/b{n}"
        conclusion = run_conclusion or {"clean": "success", "na": "success", "nojr": "success", "red": "failure",
                                        "anomaly": "failure", "cancelled": "cancelled", "zero": "failure"}[kind]
        run = {"id": rid, "head_branch": branch, "head_repository": {"owner": {"login": OWNER}},
               "conclusion": conclusion, "created_at": f"2026-12-05T{(23 - n // 60) % 24:02d}:{59 - n % 60:02d}:00Z",
               "html_url": f"https://github.com/{REPO}/actions/runs/{rid}", "event": "pull_request",
               "run_attempt": 2 if latest else 1, "pull_requests": [], "jobs": jobs_for_kind(kind)}
        if latest:
            run["jobs_latest"] = jobs_for_kind(latest)
        self.runs.append(run)
        key = f"{OWNER}:{branch}"
        if prs == "auto":
            self.prs.setdefault(key, [{"number": 100 + n, "draft": draft}])
        elif prs is not None:
            self.prs[key] = prs
        return rid

    def many(self, count, kind="clean", branches=None, **kw):
        ids = []
        for i in range(count):
            b = f"feat/shared{i % branches}" if branches else None
            ids.append(self.add(kind, branch=b, **kw))
        return ids

    def doc(self):
        return {"repo": REPO, "runs": self.runs, "prs": self.prs, "issues": self.issues,
                "fail": self.fail, "fail_jobs_for": self.fail_jobs}


class Res:
    pass


_seq = [0]


def go(sc, threshold="20", dry="1", unset_dry=False, extra=None):
    _seq[0] += 1
    base = os.path.join(WORK, f"case{_seq[0]}")
    scenario, log, summary = base + ".json", base + ".log", base + ".summary.md"
    with open(scenario, "w") as f:
        json.dump(sc.doc(), f)
    open(log, "w").close()
    open(summary, "w").close()
    env = {"PATH": FAKE_DIR + os.pathsep + os.environ.get("PATH", ""), "HOME": WORK, "FAKE_SCENARIO": scenario,
           "FAKE_LOG": log, "REPO": REPO, "GH_TOKEN": "test-token-not-real", "EVENT_NAME": "workflow_dispatch",
           "GITHUB_STEP_SUMMARY": summary, "THRESHOLD": threshold, "PYTHONDONTWRITEBYTECODE": "1"}
    if not unset_dry:
        env["DRY_RUN"] = dry
    env.update(extra or {})
    p = subprocess.run([sys.executable, "-I", SCRIPT], env=env, capture_output=True, text=True, timeout=300)
    r = Res()
    r.rc, r.out, r.err = p.returncode, p.stdout, p.stderr
    r.all = p.stdout + p.stderr
    r.summary = open(summary).read()
    r.calls = open(log).read().splitlines()
    r.posts = [c for c in r.calls if c.startswith("POST ")]
    pj = log + ".post.json"
    r.post = json.load(open(pj)) if os.path.exists(pj) else None
    return r


def dbg(r):
    return f"rc={r.rc}\nout: {r.out[-700:]}\nerr: {r.err[-400:]}\nsummary: {r.summary[-700:]}\nposts: {r.posts}"


# ---------------------------------------------------------------- evaluate (pure)
def load_module():
    spec = importlib.util.spec_from_file_location("journeys_readiness_under_test", SCRIPT)
    mod = importlib.util.module_from_spec(spec)
    try:
        spec.loader.exec_module(mod)
    except SystemExit as exc:  # a script that exits at import is not importable
        raise RuntimeError(f"the script exited at import (code {exc.code})")
    return mod


def run_obj(rid, branch, conclusion="success"):
    return {"id": rid, "head_branch": branch, "head_repository": {"owner": {"login": OWNER}},
            "conclusion": conclusion, "created_at": "2026-12-05T00:00:00Z", "html_url": f"https://x/{rid}"}


print("-- evaluate() on supplied data, no gh --")
try:
    mod = load_module()
    calls = []

    def no_subprocess(*a, **k):
        calls.append(a)
        raise AssertionError("evaluate must not call a subprocess")

    real_run = subprocess.run
    mod.subprocess.run = no_subprocess  # the same module object as ours: restored below
    runs = [run_obj(5, "a"), run_obj(4, "b"), run_obj(3, "c", "failure"), run_obj(2, "d"), run_obj(1, "e")]
    jobs = {5: jobs_for_kind("clean"), 4: jobs_for_kind("clean"), 3: jobs_for_kind("red"), 2: jobs_for_kind("clean"),
            1: jobs_for_kind("nojr")}
    prs = {"a": [{"number": 1, "draft": False}], "b": [{"number": 2, "draft": False}], "c": [{"number": 3, "draft": False}],
           "d": [{"number": 4, "draft": False}], "e": [{"number": 5, "draft": False}]}
    try:
        res = mod.evaluate(iter(runs), lambda rid: jobs[rid], lambda o, b: prs[b], 2)
    finally:
        mod.subprocess.run = real_run
    check("evaluate: classifies supplied runs and calls no subprocess",
          not calls and res["current"] == 2 and res["longest"] == 2 and res["last_break"]["run"]["id"] == 3
          and res["window"] is not None and [r["id"] for r in res["window"]["clean"]] == [5, 4], res)
    res = mod.evaluate(iter(runs), lambda rid: jobs[rid], lambda o, b: prs[b], 3)
    check("evaluate: two clean runs then a red is no window of 3",
          res["window"] is None and res["current"] == 2, res)
    many = [run_obj(100 - i, f"x{i}") for i in range(40)]
    res = mod.evaluate(iter(many), lambda rid: jobs_for_kind("clean"), lambda o, b: [{"number": 1, "draft": False}], 20, max_runs=25)
    check("evaluate: stops at max_runs and reports the cap", res["scanned"] == 25 and res["capped"] is True, res)
except Exception as exc:  # the stub has no evaluate(): every case here fails
    check("evaluate: classifies supplied runs and calls no subprocess", False, repr(exc))
    check("evaluate: two clean runs then a red is no window of 3", False, repr(exc))
    check("evaluate: stops at max_runs and reports the cap", False, repr(exc))

# ---------------------------------------------------------------- the window rule
print("-- the 20-run window --")
s = Sc(); s.many(19); s.add("nojr")
r = go(s, dry="0")
check("19 clean runs: no issue, streak 19", r.rc == 0 and not r.posts and "would open" not in r.out
      and "Current clean streak: 19 of 20." in r.summary, dbg(r))

s = Sc(); s.many(20); s.add("nojr")
r = go(s, dry="0")
check("20 clean runs: opens exactly one issue with the exact title",
      r.rc == 0 and len(r.posts) == 1 and r.post and r.post.get("title") == TITLE, dbg(r))
body = (r.post or {}).get("body", "")

s = Sc(); s.many(20); s.add("nojr")
r = go(s, dry="1")
check("20 clean runs in a dry run: prints the issue and creates nothing",
      r.rc == 0 and not r.posts and "DRY RUN: would open this issue" in r.out and TITLE in r.out, dbg(r))

s = Sc(); s.many(9); s.add("red"); s.many(6); s.add("nojr")
r = go(s, dry="0")
check("a red in the middle: current streak 9, the break is named with its step",
      r.rc == 0 and "Current clean streak: 9 of 20." in r.summary and f"Last broken by run {s.runs[9]['id']}" in r.summary
      and GATE_STEP in r.summary and "Best window in the scan: 9" in r.summary, dbg(r))

s = Sc(); s.many(3); s.add("red"); s.many(20); s.add("red"); s.add("nojr")
r = go(s, dry="0")
check("a window earlier in the scan opens the issue even when today's streak is 3",
      r.rc == 0 and len(r.posts) == 1 and "Current clean streak: 3 of 20." in r.summary, dbg(r))

# ---------------------------------------------------------------- what counts
print("-- what counts, breaks, and is left out --")
s = Sc(); s.many(10); s.many(3, "na"); s.many(9); s.add("nojr")
r = go(s, dry="0")
check("not applicable runs between clean ones neither count nor break",
      r.rc == 0 and not r.posts and "Current clean streak: 19 of 20." in r.summary
      and "Not applicable" in r.summary, dbg(r))

s = Sc(); s.many(8); s.many(3, "na"); s.many(12); s.add("nojr")
na_ids = [s.runs[i]["id"] for i in (8, 9, 10)]
r = go(s, dry="0")
na_part = body_na = (r.post or {}).get("body", "")
check("not applicable runs inside a window are listed apart and not counted",
      r.rc == 0 and len(r.posts) == 1 and all(str(i) in body_na for i in na_ids)
      and body_na.count("/actions/runs/") == 23 and "did not count" in body_na, dbg(r) + "\n" + body_na[-600:])

s = Sc(); s.add("clean", branch="feat/B"); s.many(9); b = s.add("cancelled", branch="feat/B"); s.many(9); s.add("nojr")
r = go(s, dry="0")
check("a cancelled run that a newer push superseded is ignored",
      r.rc == 0 and not r.posts and "Current clean streak: 19 of 20." in r.summary and str(b) in r.summary
      and "Superseded" in r.summary, dbg(r))

s = Sc(); s.many(5); c = s.add("cancelled"); s.many(3); s.add("nojr")
r = go(s, dry="0")
check("the newest cancelled run on its branch breaks the streak",
      r.rc == 0 and "Current clean streak: 5 of 20." in r.summary and f"Last broken by run {c}" in r.summary, dbg(r))

s = Sc(); s.many(4); z = s.add("zero"); s.many(20); s.add("nojr")
r = go(s, dry="0")
check("a run with zero jobs breaks the streak (it is not the end of history)",
      r.rc == 0 and len(r.posts) == 1 and "Current clean streak: 4 of 20." in r.summary and f"Last broken by run {z}" in r.summary, dbg(r))

s = Sc(); s.many(5); s.add("nojr"); s.many(30)
r = go(s, dry="0")
check("a run with jobs but no journeys-result ends the history there",
      r.rc == 0 and not r.posts and "Current clean streak: 5 of 20." in r.summary and "history ends" in r.summary, dbg(r))

s = Sc(); s.many(3); a = s.add("anomaly"); s.many(2); s.add("nojr")
r = go(s, dry="0")
check("journeys-result success with smoke failure breaks the streak",
      r.rc == 0 and "Current clean streak: 3 of 20." in r.summary and f"Last broken by run {a}" in r.summary, dbg(r))

# ---------------------------------------------------------------- exclusions
s = Sc(); s.many(3); d = s.add("red", draft=True); dn = s.runs[-1]; s.many(3); s.add("nojr")
r = go(s, dry="0")
check("draft pull request: excluded and listed by number",
      r.rc == 0 and "Current clean streak: 6 of 20." in r.summary and "Excluded" in r.summary
      and f"#{s.prs[OWNER + ':' + dn['head_branch']][0]['number']}" in r.summary, dbg(r))

s = Sc(); s.many(3); s.add("red", branch="proof/637-x"); pn = s.runs[-1]; s.many(3); s.add("nojr")
r = go(s, dry="0")
check("proof/ branch that is not a draft: excluded and listed",
      r.rc == 0 and "Current clean streak: 6 of 20." in r.summary and "Excluded" in r.summary and "proof/637-x" in r.summary, dbg(r))

s = Sc(); s.many(3)
s.add("red", branch="feat/shared", prs=[{"number": 301, "draft": False}, {"number": 302, "draft": True}])
s.many(3); s.add("nojr")
r = go(s, dry="0")
check("branch shared by two pull requests, one a draft: excluded",
      r.rc == 0 and "Current clean streak: 6 of 20." in r.summary and "#302" in r.summary, dbg(r))

s = Sc(); s.many(19); u = s.add("clean", prs=None); s.add("nojr")
r = go(s, dry="0")
check("a run whose pull request cannot be found is excluded and listed as could not map",
      r.rc == 0 and not r.posts and "Current clean streak: 19 of 20." in r.summary and "could not map" in r.summary.lower()
      and str(u) in r.summary, dbg(r))

s = Sc(); s.many(3); s.add("red", latest="clean"); s.many(3); s.add("nojr")
rr = s.runs[3]["id"]
r = go(s, dry="0")
check("a rerun that went green: the first attempt (red) is what counts",
      r.rc == 0 and "Current clean streak: 3 of 20." in r.summary and f"Last broken by run {rr}" in r.summary, dbg(r))

# ---------------------------------------------------------------- exactly one issue
print("-- exactly one issue, ever --")
s = Sc(); s.many(20); s.add("nojr")
s.issues = [{"number": 5, "title": "Something else", "body": MARKER + "\nold", "state": "open"}]
r = go(s, dry="0")
check("an existing OPEN issue with the marker: nothing created, notice printed",
      r.rc == 0 and not r.posts and "readiness issue already opened (#5): nothing further to do" in r.out
      and not any("actions/workflows" in c for c in r.calls), dbg(r))

s.issues = [{"number": 6, "title": "Something else", "body": MARKER, "state": "closed"}]
r = go(s, dry="0")
check("an existing CLOSED issue with the marker: nothing created",
      r.rc == 0 and not r.posts and "readiness issue already opened (#6)" in r.out, dbg(r))

s.issues = [{"number": 8, "title": TITLE, "body": "typed by hand", "state": "open"}]
r = go(s, dry="0")
check("an existing issue with the exact title and no marker: nothing created",
      r.rc == 0 and not r.posts and "readiness issue already opened (#8)" in r.out, dbg(r))

s.issues = [{"number": 7, "title": TITLE, "body": MARKER, "state": "open", "pull_request": {"url": "x"}}]
r = go(s, dry="0")
check("a pull request carrying the marker and title is ignored",
      r.rc == 0 and len(r.posts) == 1, dbg(r))

s.issues = [{"number": i, "title": f"t{i}", "body": "", "state": "open"} for i in range(1, 121)] + \
           [{"number": 200, "title": "late", "body": MARKER, "state": "closed"}]
r = go(s, dry="0")
check("the issue list is read past its first page",
      r.rc == 0 and not r.posts and "readiness issue already opened (#200)" in r.out, dbg(r))

# ---------------------------------------------------------------- failures fail closed
print("-- API failures fail closed --")
s = Sc(); s.many(20); s.add("nojr"); s.fail = ["issues"]
r = go(s, dry="0")
check("API failure on the issue list: exit 1, nothing created, says so",
      r.rc == 1 and not r.posts and "issues" in r.all.lower(), dbg(r))

s = Sc(); s.many(25); s.add("nojr"); s.fail_jobs = [s.runs[2]["id"]]
r = go(s, dry="0")
check("API failure on a jobs call: exit 1, nothing created",
      r.rc == 1 and not r.posts, dbg(r))

s = Sc(); s.many(25); s.add("nojr"); s.fail = ["runs"]
r = go(s, dry="0")
check("API failure on the run list: exit 1, nothing created", r.rc == 1 and not r.posts, dbg(r))

s = Sc(); s.many(25); s.add("nojr"); s.fail = ["pulls"]
r = go(s, dry="0")
check("API failure on a pull request lookup: exit 1, nothing created", r.rc == 1 and not r.posts, dbg(r))

s = Sc(); s.many(20); s.add("nojr"); s.fail = ["post"]
r = go(s, dry="0")
check("API failure while creating the issue: exit 1 and says so", r.rc == 1 and "creat" in r.all.lower(), dbg(r))

# ---------------------------------------------------------------- paging
print("-- paging --")
s = Sc(); s.many(90, "na", branches=5); s.many(20, branches=5); s.add("nojr")
r = go(s, dry="1")
check("a window that crosses the page 1 to page 2 boundary is found, and history ends on page 2",
      r.rc == 0 and "DRY RUN: would open this issue" in r.out and "Current clean streak: 20 of 20." in r.summary
      and any("page=2" in c and "workflows" in c for c in r.calls), dbg(r))

s = Sc(); s.many(450, branches=5); s.add("nojr")
r = go(s, dry="1")
check("the scan stops at 300 runs, says so, and never asks for page 4",
      r.rc == 0 and any("page=3" in c and "workflows" in c for c in r.calls)
      and not any("page=4" in c and "workflows" in c for c in r.calls) and "300" in r.summary
      and "limited" in r.summary.lower(), dbg(r))

# ---------------------------------------------------------------- dry run and threshold
print("-- dry run and threshold --")
s = Sc(); s.many(5); s.add("nojr")
r = go(s, threshold="2", dry="1")
check("THRESHOLD=2 with DRY_RUN=1: prints the issue, creates nothing",
      r.rc == 0 and not r.posts and "DRY RUN: would open this issue" in r.out and TITLE in r.out, dbg(r))
r = go(s, threshold="2", dry="0")
check("THRESHOLD=2 with DRY_RUN=0: refused, exit 1, nothing created",
      r.rc == 1 and not r.posts and "refus" in r.all.lower(), dbg(r))
s = Sc(); s.many(20); s.add("nojr")
r = go(s, unset_dry=True)
check("unset DRY_RUN behaves as a dry run",
      r.rc == 0 and not r.posts and "DRY RUN: would open this issue" in r.out, dbg(r))
r = go(s, dry="")
check("empty DRY_RUN behaves as a dry run", r.rc == 0 and not r.posts and "DRY RUN" in r.out, dbg(r))
r = go(s, threshold="many", dry="1")
check("a threshold that is not a whole number: exit 1, nothing created", r.rc == 1 and not r.posts, dbg(r))

# ---------------------------------------------------------------- the issue text
print("-- the issue text --")
check("issue body: starts with the marker", body.splitlines()[:1] == [MARKER], body[:200])
check("issue body: names journeys-result and says 20 runs in a row",
      "`journeys-result`" in body and "last 20 pull request runs" in body and "in a row" in body, body[:400])
check("issue body: lists 20 run links", body.count("/actions/runs/") == 20, body)
check("issue body: classic branch protection clicks",
      all(t in body for t in ("Settings", "Branches", "Require status checks to pass before merging", "Save changes", "`main`")),
      body)
flake = body.split("## If the check later flakes", 1)[-1].split("## Cleaning up", 1)[0]
check("issue body: flake section says to remove the required check and open a new issue linking #637",
      "If the check later starts flaking" in flake and "remove `journeys-result`" in flake
      and "open a new issue" in flake.lower() and "#637" in flake and "flaking run" in flake, flake)
check("issue body: flake section never says to reopen an issue", "reopen" not in flake.lower(), flake)
check("issue body: says the workflow can be removed once the check is required",
      "can be removed" in body, body)
check("issue body: says only the maintainer makes it required", "does not make" in body, body)
EM = chr(0x2014)
check("issue body: no em dashes", bool(body) and EM not in body and EM not in (r.summary or ""), body)

print("")
print(f"Results: {passed} passed, {failed} failed")
sys.exit(1 if failed else 0)
