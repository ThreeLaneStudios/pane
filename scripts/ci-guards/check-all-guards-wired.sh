#!/usr/bin/env bash
# =============================================================================
# check-all-guards-wired.sh — #470 §25.13 PR 487 round 5, ruling 3
# =============================================================================
# Reed's audit found scripts/ci-guards/check-release-build-scan-coverage.sh
# — a guard whose whole purpose is catching an unscanned release pipeline —
# was itself never invoked by any workflow. It existed only as a comment in
# release-publish.yml. That is the exact failure mode that let
# updater-release-assets.yml go unscanned in the first place: a script that
# exists, reads correctly, and is completely dead from CI's point of view.
#
# This guard is the general version of "did that happen again": it
# enumerates every script directly under scripts/ci-guards/ AT RUN TIME (no
# maintained list of today's scripts — a script written next month that
# nobody wires into a workflow is caught the same way, with no edit to this
# file) and fails if any of them has no real invocation in any workflow's
# `run:` step.
#
# Scope: scripts/ci-guards/*.sh, recursively, EXCLUDING
# scripts/ci-guards/tests/ — that subdirectory is run-guards.sh's own
# bundled unit-test fixtures and runner (tests/run-tests.sh, tests/
# fixtures/*.rs|*.ts|*.sh), a self-contained, already-invoked-by-run-
# guards.sh-dispatch subsystem, not itself a collection of independent
# guard scripts a workflow is expected to call directly. This is a named,
# documented exception (one directory, by structural role), not a
# maintained list of today's scripts — the same "exempt by what it is, not
# by name" principle check-release-build-scan-coverage.sh already uses for
# scripts/section-4-analyzer.
#
# Distinguishing a REAL invocation from a textual mention (the exact thing
# that hid Blocker 2 — a comment in release-publish.yml named the coverage
# guard's path without ever calling it):
#
# A workflow `run:` line counts as invoking a given guard script only if,
# after (a) stripping a bash trailing comment — a `#` at the start of the
# line or preceded by whitespace, the same rule bash itself uses — and (b)
# splitting what's left on shell command separators (&&, ||, ;, |) into
# individual commands, at least one resulting command, after stripping any
# leading `VAR=value ` environment-variable prefixes and an optional
# `bash `/`sh `/`. `/`source ` interpreter word, STARTS WITH the guard
# script's own repo-relative path (optionally prefixed with `./`) as its
# own whitespace-delimited token.
#
# This repo already has a real example of each case this rule has to get
# right, found incidentally while writing it (not constructed to order):
#   - release-publish.yml's own stale comment,
#     `# guard (scripts/ci-guards/check-release-build-scan-coverage.sh)`,
#     disappears entirely in step (a) — a whole-line comment contributes
#     nothing to check against.
#   - scripts/ci-guards/core-paths.sh's CORE_PATHS array entry,
#     `"scripts/ci-guards/run-guards.sh$"`, survives step (a) (no `#`
#     anywhere on that line) but is rejected at the final check: the
#     command's real first token is the double-quote character, not the
#     literal, unquoted path — it's a grep pattern naming a path for an
#     unrelated purpose (which PR paths get Kitteh's strict audit), never
#     an executed command.
#   - .github/workflows/no-temp-workflows-on-main.yml's
#     `./scripts/ci-guards/check-no-temp-workflows-on-main.sh "..."` and
#     forbid-hardcoded-constants.yml's
#     `REPO_ROOT="${GITHUB_WORKSPACE}" bash scripts/ci-guards/run-guards.sh
#     g1` are both accepted — a bare `./` call and an env-var-prefixed
#     `bash` call, the two real invocation shapes this repo's workflows
#     actually use today.
#
# Known, stated limitation (same spirit as check-release-build-scan-
# coverage.sh naming its own gaps rather than hiding them): a real
# invocation written with the ENTIRE command wrapped in one quoted string
# (e.g. a line that is literally `"./scripts/ci-guards/x.sh"` with no
# interpreter word) would not be recognized either, since that also has a
# non-path character as its first token. No call site in this repo does
# that today, and it would be a very unusual way to invoke a script.
#
# Usage: check-all-guards-wired.sh
# Exit: 0 if every scripts/ci-guards/*.sh (excluding tests/) has a real
# invocation in some workflow's run: step; 1 and a report otherwise.
# =============================================================================
set -euo pipefail

REPO_ROOT="$(git -C "$(dirname "$0")" rev-parse --show-toplevel)"
cd "$REPO_ROOT"

if ! command -v python3 >/dev/null 2>&1; then
  echo "❌ check-all-guards-wired.sh: python3 is required." >&2
  exit 2
fi

python3 - "$REPO_ROOT" <<'PYEOF'
import glob
import os
import re
import sys

try:
    import yaml
except ImportError:
    print("❌ check-all-guards-wired.sh: PyYAML is required (pip install pyyaml).", file=sys.stderr)
    sys.exit(2)

repo_root = sys.argv[1]
os.chdir(repo_root)

CI_GUARDS_DIR = "scripts/ci-guards"
EXCLUDED_PREFIX = "scripts/ci-guards/tests/"

all_sh = sorted(glob.glob(os.path.join(CI_GUARDS_DIR, "**", "*.sh"), recursive=True))
guard_scripts = [p for p in all_sh if not p.startswith(EXCLUDED_PREFIX)]

if not guard_scripts:
    print(
        "❌ check-all-guards-wired.sh: no .sh files found directly under "
        "scripts/ci-guards/ — enumeration itself is broken, refusing to "
        "report a trivial pass.",
        file=sys.stderr,
    )
    sys.exit(2)

# ---------------------------------------------------------------------------
# Pool every run: step body (one entry per line) from every job, in every
# workflow. A guard script only needs ONE real invocation anywhere to count
# as wired — this rule doesn't care which workflow or job.
# ---------------------------------------------------------------------------
run_lines = []
for wf_path in sorted(glob.glob(".github/workflows/*.yml") + glob.glob(".github/workflows/*.yaml")):
    with open(wf_path) as f:
        try:
            doc = yaml.safe_load(f)
        except yaml.YAMLError as e:
            print(f"❌ check-all-guards-wired.sh: failed to parse {wf_path}: {e}", file=sys.stderr)
            sys.exit(2)
    if not isinstance(doc, dict):
        continue
    jobs = doc.get("jobs") or {}
    for job_name, job in jobs.items():
        if not isinstance(job, dict):
            continue
        for step in job.get("steps") or []:
            if not isinstance(step, dict):
                continue
            run = step.get("run")
            if isinstance(run, str):
                run_lines.extend(run.splitlines())

COMMAND_SPLIT_RE = re.compile(r'&&|\|\||[;|]')
ENV_PREFIX_RE = re.compile(r'''^(?:[A-Za-z_][A-Za-z0-9_]*=(?:"[^"]*"|'[^']*'|\S*)\s+)+''')
INTERPRETER_RE = re.compile(r'^(?:bash|sh|source|\.)\s+')
LEADING_DOTSLASH_RE = re.compile(r'^\./')


def strip_bash_comment(line):
    # A '#' at the very start of the line, or preceded by whitespace, starts
    # a bash comment — same rule bash's own tokenizer uses (outside quotes;
    # not attempting full shell-quote parsing here, same level of rigor the
    # rest of this repo's ci-guards scripts already use).
    m = re.search(r'(?:^|\s)#', line)
    return line[: m.start()] if m else line


def is_real_invocation(line, rel_path):
    code = strip_bash_comment(line)
    for piece in COMMAND_SPLIT_RE.split(code):
        p = piece.strip()
        if not p:
            continue
        p = ENV_PREFIX_RE.sub('', p)
        p = INTERPRETER_RE.sub('', p)
        p = LEADING_DOTSLASH_RE.sub('', p)
        if re.match(re.escape(rel_path) + r'(\s|$)', p):
            return True
    return False


missing = []
for script in guard_scripts:
    wired = any(is_real_invocation(line, script) for line in run_lines)
    if not wired:
        missing.append(script)

if missing:
    print(
        "❌ check-all-guards-wired.sh FAIL — guard script(s) under "
        "scripts/ci-guards/ with no real invocation in any workflow's "
        "run: step:\n"
    )
    for m in missing:
        print(f"    {m}")
    print()
    print(
        "A comment or quoted string literal naming the script's path does "
        "NOT count as wiring it in — only an actual command invocation "
        "does. This is the rule that would have caught #470 §25.13 PR 487 "
        "Blocker 2: check-release-build-scan-coverage.sh existed only as a "
        "comment in release-publish.yml, never an actual call, until this "
        "round wired it for real."
    )
    sys.exit(1)

print(
    f"✅ check-all-guards-wired.sh PASS — all {len(guard_scripts)} guard "
    f"script(s) under scripts/ci-guards/ (excluding tests/) are invoked by "
    f"at least one workflow:"
)
for s in guard_scripts:
    print(f"    {s}")
sys.exit(0)
PYEOF
