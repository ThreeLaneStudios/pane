#!/usr/bin/env python3
"""kitteh-dispatch decision (ThreeLaneStudios/pane-tester-panel#36, PR 4).

Decides whether a pull request should start a Kitteh audit automatically.
Runs from the base branch only and reads everything live through `gh api`
with the workflow's own read-only token; it never looks at PR code and never
sees the dispatch token.

Rules, in order (the first that applies decides):
  1. Draft PR: SKIP (draft).
  2. Author numeric id not on the automatic list: SKIP (author not on the
     automatic list). This covers Dependabot, forks and every other author.
     Matching is by id, never by login.
  3. Bump-only PR (changed files, renamed-from names included, equal the bump
     allowlist exactly; the rule is gate.py's is_bump_only): SKIP (bump-only).
  4. Otherwise: DISPATCH.

The only positive signal is the line `dispatch=true` in $GITHUB_OUTPUT. A skip
writes `dispatch=false`. An error writes no output at all and exits 2, so the
steps after this one never run. Every decision, errors included, writes its
reason to $GITHUB_STEP_SUMMARY.

Exit codes: 0 decided (skip or dispatch), 2 error. Any API error, missing
field, bad value or paging failure is an error, so the workflow fails closed.

Settings come from the environment (exported by
scripts/ci-guards/kitteh-gate-config.sh, the only place the ids live):
KITTEH_AUTO_AUTHOR_IDS (space separated numeric ids), BUMP_ALLOWLIST. Per
run: REPO, PR_NUMBER, GH_TOKEN.
"""
import importlib.util
import os
import re
import sys

sys.dont_write_bytecode = True  # importing gate.py must leave no files behind

# `python3 -I` drops the script directory from sys.path, so load gate.py by
# path. It holds the API reader and the bump-only rule this script shares.
_GATE = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "kitteh-gate", "gate.py")
_spec = importlib.util.spec_from_file_location("kitteh_gate", _GATE)
gate = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(gate)
GateError = gate.GateError


def load_config():
    raw = os.environ.get("KITTEH_AUTO_AUTHOR_IDS", "")
    ids = raw.split()
    if not ids or not all(re.fullmatch(r"[0-9]+", i) for i in ids):
        raise GateError("missing setting: KITTEH_AUTO_AUTHOR_IDS (source scripts/ci-guards/kitteh-gate-config.sh)")
    return {
        "author_ids": {int(i) for i in ids},
        "bump_files": [l for l in gate.env_text("BUMP_ALLOWLIST").split("\n") if l],
    }


def read_pr(api, repo, number):
    pr = api.get(f"repos/{repo}/pulls/{number}")
    if gate.need_int(pr, ["number"], "PR number") != int(number):
        raise GateError("bad input: the API returned a different PR number")
    draft = gate.need(pr, ["draft"], "PR draft flag")
    if not isinstance(draft, bool):
        raise GateError("bad input: PR draft flag is not true or false")
    author = gate.need_int(pr, ["user", "id"], "PR author id")
    sha = gate.need(pr, ["head", "sha"], "PR head sha")
    if not isinstance(sha, str) or not re.fullmatch(r"[0-9a-f]{40}", sha):
        raise GateError("bad input: PR head sha is not a 40 character hex id")
    return draft, author, sha


def decide(api, cfg, repo, number):
    """Return (dispatch, reason). Raises GateError when it cannot decide."""
    draft, author, sha = read_pr(api, repo, number)
    if draft:
        return False, f"SKIP (draft): PR #{number} is a draft; it starts when it is marked ready"
    if author not in cfg["author_ids"]:
        return False, (f"SKIP (author not on the automatic list): PR #{number} author id "
                       f"{author} is a manual run")
    names = gate.changed_names(api, repo, number)
    if gate.is_bump_only(names, cfg["bump_files"]):
        return False, (f"SKIP (bump-only): PR #{number} changes only the bump allowlist files")
    return True, f"DISPATCH: PR #{number} head {sha[:12]}, author id {author}, {len(names)} changed paths"


def write(path_var, text):
    path = os.environ.get(path_var)
    if path:
        with open(path, "a") as f:
            f.write(text)


def main():
    try:
        repo = os.environ.get("REPO", "")
        if not re.fullmatch(r"[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+", repo):
            raise GateError("missing setting: REPO (owner/name)")
        number = os.environ.get("PR_NUMBER", "")
        # ASCII digits only; str.isdigit() would also accept other scripts.
        if not re.fullmatch(r"[0-9]+", number):
            raise GateError("missing setting: PR_NUMBER (ASCII digits only)")
        dispatch, reason = decide(gate.GhApi(), load_config(), repo, number)
    except GateError as exc:
        reason, code, signal = f"ERROR: {exc}", 2, None
    else:
        code, signal = 0, ("true" if dispatch else "false")
    print(reason)
    write("GITHUB_STEP_SUMMARY", f"### kitteh-dispatch\n\n{reason}\n")
    if signal is not None:
        write("GITHUB_OUTPUT", f"dispatch={signal}\n")
    return code


if __name__ == "__main__":
    sys.exit(main())
