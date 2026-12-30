#!/usr/bin/env python3
"""kitteh-gate decision (ThreeLaneStudios/pane-tester-panel#36, PR 2).

Decides whether a pull request may merge. Runs from the base branch only and
reads everything live through `gh api`; it never looks at PR code.

Rules, in order:
  1. Bump-only PR (changed files, including renamed-from names, equal the
     bump allowlist exactly): pass.
  2. PR authored by the Dependabot bot, matched by numeric id: pass.
  3. Every other PR needs BOTH:
     STATUS: the newest "Kitteh" status made by the Kitteh bot (by id) on the
       live head SHA is success. T_k is the oldest success in the unbroken
       run of successes that ends at the newest one.
     LABEL: the last labeled/unlabeled event for the label named exactly
       kitteh-reviewed is `labeled`, by Matt (by id), strictly after T_k, and
       the label is on the PR now.
An AUTO PR under rule 3 also has to stay inside its limits (#1404). It is auto
when its branch starts with auto/, or its title, body or a commit message
references an issue with the auto-build label (still so if anyone but Matt
removed it). auto_file_refusals() says what it may not change.

Exit codes: 0 pass, 1 denied, 2 error. Any API error, missing field or paging
failure is an error, so the gate fails closed. Messages name the input.

Settings come from the environment (exported by
scripts/ci-guards/kitteh-gate-config.sh, the only place the ids live):
KITTEH_BOT_ID, KITTEH_MATT_ID, KITTEH_DEPENDABOT_ID, KITTEH_STATUS_CONTEXT,
KITTEH_LABEL_NAME, BUMP_ALLOWLIST. Per run: REPO, PR_NUMBER, GH_TOKEN.
"""
import json
import os
import re
import subprocess
import sys
from datetime import datetime

PAGE_SIZE = 100
# Stop paging after this many pages (10,000 items). Hitting it is an error,
# never a pass.
MAX_PAGES = 100

# The auto pull request rule. The test suite pins these values.
AUTO_LABEL = "auto-build"
AUTO_BRANCH_PREFIX = "auto/"
AUTO_ALLOWED_ROOTS = r"^src/|^src-tauri/src/|^CHANGELOG\.md\Z"
# Files that handle keys, user data or updates, judged by path, any case.
AUTO_REFUSED_NAMES = (r"keychain|secret|consent|oauth|credential|auth(?!or)|security|migrat"
                      r"|(?<!a)sync|backup|import|database|filesystem_policy|updater|updatebar"
                      r"|updatingscreen|capabilit|entitle")
AUTO_TEST_FILES = r"^src-tauri/src/(.*/)?tests/|\.test\.(ts|js)$|_tests?\.rs$"
AUTO_MAX_FILES = 15
AUTO_MAX_LINES = 750
AUTO_MAX_ALL_LINES = 2000
AUTO_MAX_COMMITS = 250  # the API lists no more than this
AUTO_MAX_REFS = 100
API_FILE_LIMIT = 3000  # the API lists no more than this
# #N, pane#N, ThreeLaneStudios/pane#N, the issue URL path and GH-N.
ISSUE_REFERENCE = re.compile(
    r"(?:(?<![A-Za-z0-9/-])(?:(?:(?:ThreeLaneStudios/)?pane)?#|GH-)"
    r"|ThreeLaneStudios/pane/issues/)([0-9]+)", re.IGNORECASE)

REPO_ROOT = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "..")


class GateError(Exception):
    """Anything that stops the gate from deciding. Always fails closed."""


def need(obj, path, what):
    """Read obj[path[0]][path[1]]... or raise naming the missing input."""
    cur = obj
    for key in path:
        if not isinstance(cur, dict) or key not in cur or cur[key] is None:
            raise GateError(f"missing input: {what}")
        cur = cur[key]
    return cur


def need_int(obj, path, what):
    value = need(obj, path, what)
    if isinstance(value, bool) or not isinstance(value, int):
        raise GateError(f"bad input: {what} is not a number")
    return value


def parse_time(value, what):
    if not isinstance(value, str):
        raise GateError(f"bad input: {what} is not a timestamp")
    try:
        return datetime.fromisoformat(value.replace("Z", "+00:00"))
    except ValueError:
        raise GateError(f"bad input: {what} is not a timestamp")


def env_int(name):
    raw = os.environ.get(name, "")
    if not raw.isdigit():
        raise GateError(f"missing setting: {name} (source scripts/ci-guards/kitteh-gate-config.sh)")
    return int(raw)


def env_text(name):
    raw = os.environ.get(name, "")
    if not raw:
        raise GateError(f"missing setting: {name} (source scripts/ci-guards/kitteh-gate-config.sh)")
    return raw


class GhApi:
    """Reads the GitHub API through the gh CLI. Read-only GET calls."""

    def get(self, endpoint, missing_ok=False):
        """One GET. With missing_ok, HTTP 404 or 410 returns None."""
        try:
            done = subprocess.run(
                ["gh", "api", "-H", "Accept: application/vnd.github+json", endpoint],
                capture_output=True, text=True, timeout=60)
        except (OSError, subprocess.TimeoutExpired) as exc:
            raise GateError(f"API call failed: {endpoint.split('?')[0]}: {type(exc).__name__}")
        if done.returncode != 0:
            if missing_ok and re.search(r"\(HTTP (404|410)\)", done.stderr or ""):
                return None
            detail = (done.stderr or "").strip().splitlines()[:1]
            raise GateError(f"API call failed: {endpoint.split('?')[0]}: {' '.join(detail)}")
        try:
            return json.loads(done.stdout)
        except ValueError:
            raise GateError(f"API call returned bad JSON: {endpoint.split('?')[0]}")

    def pages(self, endpoint, missing_ok=False):
        """All items of a list endpoint. Reads until an empty page.

        With missing_ok, HTTP 404 or 410 on the first page returns None.
        """
        items = []
        for page in range(1, MAX_PAGES + 1):
            chunk = self.get(f"{endpoint}?per_page={PAGE_SIZE}&page={page}",
                             missing_ok=missing_ok and page == 1)
            if chunk is None and missing_ok and page == 1:
                return None
            if not isinstance(chunk, list):
                raise GateError(f"API call returned a non-list: {endpoint}")
            if not chunk:
                return items
            items.extend(chunk)
        raise GateError(f"paging did not finish after {MAX_PAGES} pages: {endpoint}")


def load_config():
    return {
        "bot_id": env_int("KITTEH_BOT_ID"),
        "matt_id": env_int("KITTEH_MATT_ID"),
        "dependabot_id": env_int("KITTEH_DEPENDABOT_ID"),
        "context": env_text("KITTEH_STATUS_CONTEXT"),
        "label": env_text("KITTEH_LABEL_NAME"),
        "bump_files": [l for l in env_text("BUMP_ALLOWLIST").split("\n") if l],
    }


def read_pr(api, repo, number):
    pr = api.get(f"repos/{repo}/pulls/{number}")
    sha = need(pr, ["head", "sha"], "PR head sha")
    if not isinstance(sha, str) or not re.fullmatch(r"[0-9a-f]{40}", sha):
        raise GateError("bad input: PR head sha is not a 40 character hex id")
    need_int(pr, ["user", "id"], "PR author id")
    labels = need(pr, ["labels"], "PR labels")
    if not isinstance(labels, list):
        raise GateError("bad input: PR labels is not a list")
    names = [need(l, ["name"], "PR label name") for l in labels]
    return pr, sha, names


def changed_names(api, repo, number):
    """Every path the PR touches: new names and renamed-from names."""
    names = set()
    for f in api.pages(f"repos/{repo}/pulls/{number}/files"):
        names.add(need(f, ["filename"], "changed file name"))
        old = f.get("previous_filename")
        if old:
            names.add(old)
    return names


def is_bump_only(names, bump_files):
    """True when the changed names equal the bump allowlist exactly.

    The one definition of "bump-only". kitteh-gate (below) and
    scripts/kitteh-dispatch/decide.py both call it.
    """
    return bool(names) and set(names) == set(bump_files)


def status_rule(api, cfg, repo, sha):
    """Return (ok, message, t_k)."""
    mine = []
    for s in api.pages(f"repos/{repo}/commits/{sha}/statuses"):
        if need(s, ["context"], "status context") != cfg["context"]:
            continue
        creator = need_int(s, ["creator", "id"], f"{cfg['context']} status creator id")
        if creator != cfg["bot_id"]:
            continue
        state = need(s, ["state"], f"{cfg['context']} status state")
        when = parse_time(need(s, ["created_at"], f"{cfg['context']} status created_at"), "status created_at")
        mine.append((when, need_int(s, ["id"], "status id"), state))
    if not mine:
        return False, (f"STATUS: no '{cfg['context']}' status from the Kitteh bot "
                       f"(id {cfg['bot_id']}) on head {sha[:12]}"), None
    mine.sort(reverse=True)
    newest_when, _, newest_state = mine[0]
    if newest_state != "success":
        return False, (f"STATUS: newest '{cfg['context']}' status on head {sha[:12]} "
                       f"is '{newest_state}', not success"), None
    t_k = newest_when
    for when, _, state in mine:
        if state != "success":
            break
        t_k = when
    return True, f"STATUS ok: success since {t_k.isoformat()}", t_k


def label_rule(api, cfg, repo, number, names_now, t_k):
    events = []
    for e in api.pages(f"repos/{repo}/issues/{number}/events"):
        kind = need(e, ["event"], "issue event type")
        if kind not in ("labeled", "unlabeled"):
            continue
        if need(e, ["label", "name"], "label event label name") != cfg["label"]:
            continue
        actor = need_int(e, ["actor", "id"], f"{cfg['label']} label event actor id")
        when = parse_time(need(e, ["created_at"], "label event created_at"), "label event created_at")
        events.append((when, need_int(e, ["id"], "label event id"), kind, actor))
    name = cfg["label"]
    if not events:
        return False, f"LABEL: the '{name}' label was never added"
    events.sort()
    when, _, kind, actor = events[-1]
    if kind != "labeled":
        return False, f"LABEL: the last '{name}' event is a removal"
    if actor != cfg["matt_id"]:
        return False, f"LABEL: the last '{name}' label was added by id {actor}, not the maintainer"
    # Without a valid Kitteh success there is no T_k to order against; the
    # STATUS failure already denies the PR, so only the other label checks run.
    if t_k is not None and not when > t_k:
        return False, (f"LABEL: '{name}' was added at {when.isoformat()}, "
                       f"not strictly after the Kitteh success at {t_k.isoformat()}")
    if name not in names_now:
        return False, f"LABEL: '{name}' is not on the PR now"
    if t_k is None:
        return True, "LABEL ok except order, which needs a valid Kitteh success"
    return True, f"LABEL ok: '{name}' added {when.isoformat()} by the maintainer, after the Kitteh success"


def read_list_file(*parts):
    path = os.path.join(REPO_ROOT, *parts)
    try:
        with open(path, encoding="utf-8") as f:
            return f.read()
    except (OSError, UnicodeError) as exc:
        raise GateError(f"cannot read path list {'/'.join(parts)}: {type(exc).__name__}")


def refused_path_lists():
    """The sensitive and core behavioral patterns, read from their own files."""
    core = read_list_file("scripts", "ci-guards", "core-paths.sh")
    block = re.search(r"^CORE_PATHS=\(\s*\n(.*?)\n\s*\)", core, re.S | re.M)
    lines = [l.strip() for l in block.group(1).split("\n") if l.strip()] if block else []
    if not lines or not all(re.fullmatch(r'"[^"]+"', l) for l in lines):
        raise GateError("cannot read path list scripts/ci-guards/core-paths.sh: unexpected shape")
    spec = read_list_file("scripts", "check-spec-first.sh")
    found = re.findall(r"^CORE_BEHAVIORAL_PATTERN='([^']+)'$", spec, re.M)
    if len(found) != 1:
        raise GateError("cannot read path list in scripts/check-spec-first.sh: "
                        "expected one CORE_BEHAVIORAL_PATTERN line")
    try:
        return [re.compile(l[1:-1]) for l in lines], re.compile(found[0])
    except re.error:
        raise GateError("cannot read path list: a pattern does not compile")


def auto_file_refusals(files):
    """Reasons an auto PR with these changed files is refused; [] when it is not.

    `files` are the objects of the pulls/N/files API. A rename is judged on
    both names. CHANGELOG.md is not counted toward the size limits. Needs no
    environment and no API.
    """
    sensitive, behavioral = refused_path_lists()
    if len(files) >= API_FILE_LIMIT:
        raise GateError(f"{len(files)} changed files: the API lists at most {API_FILE_LIMIT}")
    reasons = []
    count = lines = all_lines = 0
    for f in files:
        name = need(f, ["filename"], "changed file name")
        paths = [p for p in (name, f.get("previous_filename")) if p]
        for path in paths:
            if not re.search(AUTO_ALLOWED_ROOTS, path):
                why = "outside src/, src-tauri/src/ and CHANGELOG.md"
            elif any(p.search(path) for p in sensitive):
                why = "a sensitive path"
            elif behavioral.search(path):
                why = "a core behavioral file"
            elif re.search(AUTO_REFUSED_NAMES, path, re.IGNORECASE):
                why = "handles keys, user data or updates, by its name"
            else:
                continue
            shown = "".join(c if c.isprintable() else "?" for c in path)
            reasons.append(f"refused file {shown} ({why})")
        if name == "CHANGELOG.md":
            continue
        changed = need_int(f, ["additions"], "file additions") + need_int(f, ["deletions"], "file deletions")
        all_lines += changed
        if not all(re.search(AUTO_TEST_FILES, p) for p in paths):
            count += 1
            lines += changed
    for got, limit, what in ((count, AUTO_MAX_FILES, "non-test files"),
                             (lines, AUTO_MAX_LINES, "changed non-test lines"),
                             (all_lines, AUTO_MAX_ALL_LINES, "changed lines in all")):
        if got > limit:
            reasons.append(f"{got} {what}, over the limit of {limit}")
    return reasons


def is_auto_issue(api, cfg, repo, issue):
    """True while the newest auto-build event counts. No such issue: False."""
    events = api.pages(f"repos/{repo}/issues/{issue}/events", missing_ok=True)
    mine = []
    for e in events or []:
        if need(e, ["event"], "issue event type") not in ("labeled", "unlabeled"):
            continue
        if need(e, ["label", "name"], "label event label name").lower() != AUTO_LABEL:
            continue
        when = parse_time(need(e, ["created_at"], "label event created_at"), "label event created_at")
        mine.append((when, need_int(e, ["id"], "label event id"), e))
    if not mine:
        return False
    newest = max(mine, key=lambda m: m[:2])[2]
    if newest["event"] == "labeled":
        return True
    return need_int(newest, ["actor", "id"], f"{AUTO_LABEL} label event actor id") != cfg["matt_id"]


def auto_reason(api, cfg, repo, number, pr):
    """Why the PR is auto, or None when it is not."""
    branch = need(pr, ["head", "ref"], "PR head branch")
    if branch.lower().startswith(AUTO_BRANCH_PREFIX):
        return f"branch {branch}"
    title = need(pr, ["title"], "PR title")
    if "body" not in pr:
        raise GateError("missing input: PR body")
    if need_int(pr, ["commits"], "PR commit count") > AUTO_MAX_COMMITS:
        raise GateError(f"more than {AUTO_MAX_COMMITS} commits: not all messages can be read")
    texts = [title, pr["body"] or ""]
    texts += [need(c, ["commit", "message"], "commit message")
              for c in api.pages(f"repos/{repo}/pulls/{number}/commits")]
    refs = dict.fromkeys(int(n) for text in texts for n in ISSUE_REFERENCE.findall(text))
    if len(refs) > AUTO_MAX_REFS:
        raise GateError(f"more than {AUTO_MAX_REFS} distinct issue references")
    for issue in refs:
        if is_auto_issue(api, cfg, repo, issue):
            return f"references {AUTO_LABEL} issue #{issue}"
    return None


def decide(api, cfg, repo, number):
    """Return (passed, [messages]). Raises GateError when it cannot decide."""
    pr, sha, _ = read_pr(api, repo, number)
    names = changed_names(api, repo, number)
    if is_bump_only(names, cfg["bump_files"]):
        return True, ["PASS: bump-only PR (changed files equal the bump allowlist exactly)"]
    if need_int(pr, ["user", "id"], "PR author id") == cfg["dependabot_id"]:
        return True, ["PASS: PR author is the Dependabot bot (matched by id); it keeps its own audit"]

    auto_why = auto_reason(api, cfg, repo, number, pr)
    auto_refused = []
    if auto_why:
        files = api.pages(f"repos/{repo}/pulls/{number}/files")
        auto_refused = [f"AUTO: {auto_why}: {r}" for r in auto_file_refusals(files)]

    status_ok, status_msg, t_k = status_rule(api, cfg, repo, sha)
    events_pr, sha_after, names_now = read_pr(api, repo, number)
    if sha_after != sha:
        raise GateError("the PR head changed while the gate was running; re-run it")
    # The label read happens after the status read, so a label added between
    # the two reads cannot be paired with an older status.
    label_ok, label_msg = label_rule(api, cfg, repo, number, names_now, t_k)
    if status_ok and label_ok and not auto_refused:
        passed = [f"PASS: {status_msg}", f"PASS: {label_msg}"]
        if auto_why:
            passed.append(f"PASS: AUTO ok: inside the auto pull request limits ({auto_why})")
        return True, passed
    failed = [m for m in (status_msg, label_msg) if not m.startswith(("STATUS ok", "LABEL ok"))]
    return False, [f"FAIL {m}" for m in failed + auto_refused]


def main():
    try:
        repo = os.environ.get("REPO", "")
        if not re.fullmatch(r"[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+", repo):
            raise GateError("missing setting: REPO (owner/name)")
        number = os.environ.get("PR_NUMBER", "")
        if not number.isdigit():
            raise GateError("missing setting: PR_NUMBER (digits only)")
        passed, messages = decide(GhApi(), load_config(), repo, number)
    except GateError as exc:
        messages, code = [f"ERROR: {exc}"], 2
    else:
        code = 0 if passed else 1
    text = "\n".join(messages)
    print(text)
    summary = os.environ.get("GITHUB_STEP_SUMMARY")
    if summary:
        with open(summary, "a") as f:
            f.write("### kitteh-gate\n\n" + text.replace("\n", "\n\n") + "\n")
    return code


if __name__ == "__main__":
    sys.exit(main())
