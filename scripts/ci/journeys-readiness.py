#!/usr/bin/env python3
"""journeys-readiness.py (#637 PR 3): tells the maintainer when `journeys-result` can be made a required check.

A deliberately temporary script. It is removed, with its workflow and tests, in a small follow-up
once the maintainer has closed the issue it opens.

What it does, in order:
  1. Looks for the one issue it ever opens (fixed marker or exact title, open or closed, pull requests
     ignored). If it exists, says so and stops before reading any run.
  2. Reads the e2e-linux.yml pull request runs, newest first (at most 300), with each run's FIRST
     attempt jobs, and decides which runs are clean (see classify_run).
  3. Writes the current streak, the best window, and what broke it to the step summary.
  4. If a window of THRESHOLD clean runs exists, opens the issue (or, in a dry run, prints it).

Environment:
  REPO               owner/name
  GH_TOKEN           read by `gh`
  THRESHOLD          clean runs in a row that count as ready (default 20)
  DRY_RUN            anything but "0" or "false" is a dry run, and so is an unset value (default 1)
  GITHUB_STEP_SUMMARY  file the report is appended to (optional)
A real open with THRESHOLD below 20 is refused. Any API error stops the script with exit 1 and
nothing is opened (fail closed).
"""
import itertools
import json
import os
import subprocess
import sys
import tempfile
import urllib.parse

TITLE = "Make journeys-result a required check"
MARKER = "<!-- journeys-required-readiness:v1 -->"
WORKFLOW_FILE = "e2e-linux.yml"
RESULT_JOB = "journeys-result"
SMOKE_JOB = "smoke"
MIN_REAL_THRESHOLD = 20
PAGE_SIZE = 100
MAX_RUNS = 300
LIST_LIMIT = 30


class ApiError(Exception):
    pass


def log(msg):
    print(f"[READINESS] {msg}", file=sys.stderr)


def gh_api(endpoint, method="GET", body=None):
    cmd = ["gh", "api"]
    tmp = None
    if method != "GET":
        cmd += ["-X", method]
    if body is not None:
        tmp = tempfile.NamedTemporaryFile("w", suffix=".json", delete=False)
        json.dump(body, tmp)
        tmp.close()
        cmd += ["--input", tmp.name]
    cmd.append(endpoint)
    try:
        p = subprocess.run(cmd, capture_output=True, text=True)
    finally:
        if tmp:
            os.unlink(tmp.name)
    if p.returncode != 0:
        raise ApiError(f"gh api {method} {endpoint} failed (exit {p.returncode}): {p.stderr.strip()[:300]}")  # M:swallow
    try:
        return json.loads(p.stdout)
    except ValueError as exc:
        raise ApiError(f"gh api {method} {endpoint} returned something that is not JSON: {exc}")


class Fetcher:
    """The thin layer over `gh api`. Everything it returns is plain API data."""

    def __init__(self, repo):
        self.repo = repo
        self._prs = {}

    def runs(self):
        page = 1
        while True:
            data = gh_api(f"repos/{self.repo}/actions/workflows/{WORKFLOW_FILE}/runs"
                          f"?event=pull_request&status=completed&per_page={PAGE_SIZE}&page={page}")
            items = data.get("workflow_runs") if isinstance(data, dict) else None
            if not isinstance(items, list):
                raise ApiError("the run list has no workflow_runs list")
            yield from items
            if len(items) < PAGE_SIZE:
                return
            page += 1

    def jobs(self, run_id):
        data = gh_api(f"repos/{self.repo}/actions/runs/{run_id}/attempts/1/jobs?per_page={PAGE_SIZE}")  # M:attempt
        items = data.get("jobs") if isinstance(data, dict) else None
        if not isinstance(items, list):
            raise ApiError(f"the jobs of run {run_id} have no jobs list")
        return items

    def prs(self, owner, branch):
        key = (owner, branch)
        if key not in self._prs:
            head = urllib.parse.quote(owner + ":" + branch, safe="/:")
            data = gh_api(f"repos/{self.repo}/pulls?state=all&head={head}&per_page={PAGE_SIZE}")
            if not isinstance(data, list):
                raise ApiError(f"the pull requests of {owner}:{branch} are not a list")
            self._prs[key] = data
        return self._prs[key]

    def issues(self):
        page = 1
        while True:
            data = gh_api(f"repos/{self.repo}/issues?state=all&per_page={PAGE_SIZE}&page={page}")
            if not isinstance(data, list):
                raise ApiError("the issue list is not a list")
            yield from data
            if len(data) < PAGE_SIZE:
                return
            page += 1


def find_existing(issues):
    """The number of the issue this script already opened, or None. Open and closed issues count."""
    for item in issues:
        if "pull_request" in item:  # M:prfilter
            continue
        if MARKER in (item.get("body") or "") or item.get("title") == TITLE:  # M:titlematch
            return item["number"]
    return None


def failing_steps(jobs):
    names = []
    for j in jobs:
        for s in j.get("steps") or []:
            if s.get("conclusion") == "failure":
                names.append(s.get("name", "?"))
    return names


def describe_break(run, jobs, why):
    bits = [why]
    shown = [f"{j.get('name')} {j.get('conclusion')}" for j in jobs if j.get("conclusion") not in ("success", "skipped")]
    if shown:
        bits.append("jobs: " + ", ".join(shown))
    steps = failing_steps(jobs)
    if steps:
        bits.append('failing step(s): "' + '", "'.join(steps) + '"')
    return "; ".join(bits)


def classify_run(run, seen, jobs_for, prs_for):
    """Returns (kind, detail, prs). Kinds: clean, na, break, superseded, excluded, unmapped, end."""
    owner = ((run.get("head_repository") or {}).get("owner") or {}).get("login")
    branch = run.get("head_branch") or ""
    prs = prs_for(owner, branch) if owner and branch else []
    numbers = [p.get("number") for p in prs]
    is_draft = any(p.get("draft") for p in prs)  # M:anydraft
    if branch.startswith("proof/"):  # M:proofprefix
        return "excluded", "proof branch", numbers
    if is_draft:  # M:draftflag
        return "excluded", "draft pull request", numbers
    if not prs:  # M:unmapped
        return "unmapped", "no pull request found for this branch", numbers
    if run.get("conclusion") == "cancelled":
        if (owner, branch) in seen:  # M:superseded
            return "superseded", "cancelled, a newer run exists on the branch", numbers
        return "break", "cancelled and the newest run on its branch (no verdict exists)", numbers  # M:cancelbreak
    jobs = jobs_for(run["id"])
    if not jobs:  # M:zerojobs
        return "break", "the run has no jobs (a workflow file error)", numbers
    by_name = {j.get("name"): j for j in jobs}
    result = by_name.get(RESULT_JOB)
    if result is None:  # M:endhistory
        return "end", "no journeys-result job: the run predates the always-reporting check", numbers
    if result.get("conclusion") != "success":
        return "break", describe_break(run, jobs, f"{RESULT_JOB} {result.get('conclusion') or 'has no conclusion'}"), numbers  # M:redbreak
    smoke = (by_name.get(SMOKE_JOB) or {}).get("conclusion")
    if smoke == "success":  # M:smokesuccess
        return "clean", "", numbers
    if smoke == "skipped":  # M:naskipped
        return "na", "journeys not applicable (smoke skipped)", numbers
    return "break", describe_break(run, jobs, f"{RESULT_JOB} success but smoke {smoke or 'missing'}"), numbers  # M:anomaly


def evaluate(runs, jobs_for, prs_for, threshold, max_runs=MAX_RUNS):
    """Pure: decides from the data it is handed. Runs are newest first."""
    seen = set()
    scanned = 0
    end_run = None
    segments = [[]]  # newest first; each holds ("clean"|"na", run) entries between two breaks
    out = {"excluded": [], "unmapped": [], "superseded": [], "na": [], "breaks": []}
    for run in itertools.islice(runs, max_runs):
        scanned += 1
        kind, detail, numbers = classify_run(run, seen, jobs_for, prs_for)
        owner = ((run.get("head_repository") or {}).get("owner") or {}).get("login")
        seen.add((owner, run.get("head_branch") or ""))
        if kind == "end":
            end_run = run
            break
        if kind == "clean":
            segments[-1].append(("clean", run))
        elif kind == "na":
            segments[-1].append(("na", run))
            out["na"].append(run)
        elif kind == "break":
            out["breaks"].append((run, detail))
            segments.append([])
        elif kind == "excluded":
            out["excluded"].append((run, detail, numbers))
        elif kind == "unmapped":
            out["unmapped"].append(run)
        elif kind == "superseded":
            out["superseded"].append(run)
    cleans = [sum(1 for k, _ in seg if k == "clean") for seg in segments]
    window = None
    for seg, n in zip(segments, cleans):
        if n >= threshold:  # M:threshold
            picked, na, count = [], [], 0
            for k, run in seg:
                if k == "clean":
                    if count >= threshold:
                        break
                    picked.append(run)
                    count += 1
                elif 0 < count < threshold:
                    na.append(run)
            window = {"clean": picked, "na": na}
            break
    res = dict(out)
    res.update({
        "scanned": scanned,
        "end_run": end_run,
        "capped": end_run is None and scanned >= max_runs,
        "current": cleans[0],  # M:current
        "longest": max(cleans),
        "last_break": ({"run": out["breaks"][0][0], "why": out["breaks"][0][1]} if out["breaks"] else None),
        "window": window,
    })
    return res


def ids(runs, limit=LIST_LIMIT):
    shown = [str(r["id"]) for r in runs[:limit]]
    more = len(runs) - len(shown)
    return ", ".join(shown) + (f", and {more} more" if more > 0 else "")


def render_summary(res, threshold):
    L = ["### journeys-required-readiness", ""]
    L.append(f"Current clean streak: {res['current']} of {threshold}.")
    L.append(f"Best window in the scan: {res['longest']} clean runs in a row.")
    lb = res["last_break"]
    if lb:
        run = lb["run"]
        L.append(f"Last broken by run {run['id']} ({str(run.get('created_at', ''))[:10]}, branch {run.get('head_branch')}): "
                 f"{lb['why']}. {run.get('html_url', '')}")
    else:
        L.append("No run in the scan has broken the streak.")
    if res["window"]:
        L.append(f"A window of {threshold} clean runs exists in the scan.")
    else:
        L.append(f"No window of {threshold} clean runs exists yet, so no issue is opened.")
    tail = ""
    if res["end_run"]:
        tail = (f" The history ends at run {res['end_run']['id']}: it has no {RESULT_JOB} job, so it predates the "
                "always-reporting check and nothing older is read.")
    if res["capped"]:
        tail += f" The scan is limited to {MAX_RUNS} runs (3 pages) and stopped there."
    L.append(f"Scanned {res['scanned']} runs of the journeys workflow.{tail}")
    L.append("")
    L.append("Left out of the streak, and why:")
    if res["excluded"]:
        L.append("- Excluded (draft or proof pull request, neither counts nor breaks): " + "; ".join(
            f"run {r['id']} ({why}" + (", " + ", ".join(f"#{n}" for n in nums) if nums else "") + f", branch {r.get('head_branch')})"
            for r, why, nums in res["excluded"][:LIST_LIMIT]) + (
            f"; and {len(res['excluded']) - LIST_LIMIT} more" if len(res["excluded"]) > LIST_LIMIT else ""))
    if res["unmapped"]:
        L.append("- Could not map to a pull request (excluded): run " + ids(res["unmapped"]))
    if res["superseded"]:
        L.append("- Superseded (cancelled because a newer push has its own run): run " + ids(res["superseded"]))
    if res["na"]:
        L.append(f"- Not applicable (docs-only, bump-only, or Dependabot; the journeys did not run, so they neither count nor break): "
                 f"{len(res['na'])} runs, " + ids(res["na"]))
    if not (res["excluded"] or res["unmapped"] or res["superseded"] or res["na"]):
        L.append("- Nothing was left out.")
    L.append("")
    return "\n".join(L)


def render_issue(res, threshold):
    w = res["window"]
    n = len(w["clean"])
    lines = [MARKER, "",
             f"`journeys-result` has been clean on the last {n} pull request runs that ran the journeys, in a row. "
             "Here are the runs. This issue was opened once, by a workflow, and it will not open another.", "",
             "## What happened", ""]
    for i, run in enumerate(w["clean"], 1):
        lines.append(f"{i}. [run {run['id']}]({run.get('html_url', '')}), {str(run.get('created_at', ''))[:10]}")
    if w["na"]:
        lines += ["", "These runs fell inside the window, but the journeys did not apply (docs-only, bump-only, or Dependabot). "
                      "They did not count:", ""]
        lines += [f"- [run {r['id']}]({r.get('html_url', '')}), {str(r.get('created_at', ''))[:10]}" for r in w["na"]]
    lines += ["",
              "A red that was a real catch also reset the count, so this number is conservative.", "",
              "## What to do (only the maintainer can do this)", "",
              "This issue does not make anything required. To make `journeys-result` a required check, "
              "edit the branch protection rule for `main` (a classic rule, not a ruleset):", "",
              "1. Open the pane repository, then Settings, then Branches.",
              "2. Under Branch protection rules, find the rule for `main` and click Edit.",
              "3. Under \"Require status checks to pass before merging\", search for `journeys-result` and select it. "
              "If it is not offered, a pull request must have run it in the last 7 days; open any app pull request and come back.",
              "4. Click Save changes.", "",
              "After that, a pull request cannot merge while `journeys-result` is red or pending. Docs-only, bump-only, "
              "and Dependabot pull requests report green (\"Not applicable\"), so they are not blocked.", "",
              "## If the check later flakes", "",
              "If the check later starts flaking, remove `journeys-result` from the required checks with the same classic "
              "screen (Settings, then Branches, then the rule for `main`; untick it, then Save changes). Then open a new issue "
              "that links #637 and the flaking run, and names the journey and step. Do not re-run until green.", "",
              "## Cleaning up", "",
              "Once `journeys-result` is required, this workflow (`journeys-required-readiness`), its script, and its tests "
              "can be removed. Close this issue and ask for the removal follow-up.", ""]
    return "\n".join(lines)


def write_summary(text):
    print(text)
    path = os.environ.get("GITHUB_STEP_SUMMARY")
    if path:
        with open(path, "a") as f:
            f.write(text + "\n")


def fail_closed(msg):
    print(f"[READINESS] FAILED, nothing was opened: {msg}", file=sys.stderr)
    sys.exit(1)  # M:failclosed


def main():
    try:
        threshold = int(os.environ.get("THRESHOLD") or "20")
    except ValueError:
        print("[READINESS] THRESHOLD must be a whole number", file=sys.stderr)
        return 1
    if threshold < 1:
        print("[READINESS] THRESHOLD must be at least 1", file=sys.stderr)
        return 1
    dry = os.environ.get("DRY_RUN", "1") not in ("0", "false")  # M:dryrun
    if not dry and threshold < MIN_REAL_THRESHOLD:  # M:refusal
        print(f"[READINESS] Refusing to open a real issue with THRESHOLD={threshold}: "
              f"a lowered threshold can only dry-run (the minimum for a real open is {MIN_REAL_THRESHOLD}).", file=sys.stderr)
        return 1
    repo = os.environ.get("REPO", "")
    if not repo:
        print("[READINESS] REPO is not set", file=sys.stderr)
        return 1
    log(f"Start: repo={repo} threshold={threshold} dry_run={dry}")
    fetcher = Fetcher(repo)
    existing = None
    try:
        existing = find_existing(fetcher.issues())  # M:existing
    except ApiError as exc:
        fail_closed(str(exc))
    if existing is not None:
        write_summary(f"readiness issue already opened (#{existing}): nothing further to do")
        return 0
    res = None
    try:
        res = evaluate(fetcher.runs(), fetcher.jobs, fetcher.prs, threshold)
    except ApiError as exc:
        fail_closed(str(exc))
    write_summary(render_summary(res, threshold))
    if res["window"] is None:
        return 0
    body = render_issue(res, threshold)
    if dry:
        write_summary("DRY RUN: would open this issue (nothing was created)\n\nTitle: " + TITLE + "\n\n" + body)
        return 0
    try:
        made = gh_api(f"repos/{repo}/issues", method="POST", body={"title": TITLE, "body": body})
    except ApiError as exc:
        fail_closed(f"could not create the issue: {exc}")
    write_summary(f"Opened issue #{made.get('number')}: {made.get('html_url')}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
