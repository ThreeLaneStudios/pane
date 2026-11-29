#!/usr/bin/env bash
# =============================================================================
# check-release-build-scan-coverage.sh — #470 §25.13 ruling 4
# =============================================================================
# "A guard so no pipeline is missed again." Fails CI if any GitHub Actions
# workflow job, or any shell script under scripts/, invokes a release-profile
# build of a shipped artifact (Pane or the Gateway) WITHOUT also calling the
# shared test-hook scan (scripts/check-no-test-hooks-in-binary.sh, "G9")
# somewhere in that same job/script.
#
# General rule, not a list of the three known callers (release-publish.yml,
# updater-release-assets.yml, scripts/build-gateway-dmg.sh) — it keys on the
# STRUCTURE of a release-build invocation (a `cargo build --release` or
# `tauri build` line that targets `src-tauri`/`src-gateway` and isn't a
# `--debug` build), not on a maintained filename list. A brand new workflow
# or script added later that builds Pane/the Gateway in release mode and
# forgets to call the scan will be caught by this guard without anyone
# updating it — this is itself how a 4th, unnamed call site
# (`scripts/build.sh`) was found while writing this guard: Matt's ruling
# named three callers, this guard structurally found a fourth.
#
# Known, stated residual gap (not disguised as full generality): this guard
# can only catch a release build that's actually TEXTUALLY PRESENT as a
# `cargo build --release` / `tauri build` invocation in a workflow YAML `run:`
# block or a tracked `scripts/*.sh` file. It would NOT catch:
#   - a release build invoked from a path this guard doesn't scan (e.g. a
#     Makefile, a non-`.sh` script, a step that shells out to a program that
#     itself calls `cargo build --release` one level removed), or
#   - a composite/reusable GitHub Action (`uses: ./.github/actions/...`)
#     whose own implementation does the release build — this guard only
#     reads `run:` step bodies, not the referenced action's source.
# Both are real, stated gaps, not hidden by this script's design.
#
# Internal-tool builds are exempted structurally, not by name: a
# `cargo build --release --manifest-path <path>` line is only treated as a
# SHIPPED-artifact build if <path> starts with `src-tauri/` or
# `src-gateway/` (the two crates that produce something a user receives).
# `scripts/section-4-analyzer`'s own release build, for example, is excluded
# by this rule because its manifest path is neither — not because this
# script knows its name.
#
# Usage: check-release-build-scan-coverage.sh
# Exit: 0 if every release-build invocation found has a scan call in the
# same job/script; 1 and a report otherwise.
# =============================================================================
set -euo pipefail

REPO_ROOT="$(git -C "$(dirname "$0")" rev-parse --show-toplevel)"
cd "$REPO_ROOT"

if ! command -v python3 >/dev/null 2>&1; then
  echo "❌ check-release-build-scan-coverage.sh: python3 is required." >&2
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
    print("❌ check-release-build-scan-coverage.sh: PyYAML is required (pip install pyyaml).", file=sys.stderr)
    sys.exit(2)

repo_root = sys.argv[1]
os.chdir(repo_root)

SCAN_CALL_RE = re.compile(r'check-no-test-hooks-in-binary\.sh')

# A line counts as a shipped-artifact release-build invocation if it
# matches one of these AND isn't exempted below.
BUILD_PATTERNS = [
    re.compile(r'\bcargo\s+build\s+--release\b'),
    re.compile(r'\b(?:npx|pnpm exec)\s+tauri\s+build\b'),
    re.compile(r'\bcargo\s+tauri\s+build\b'),
]
DEBUG_FLAG_RE = re.compile(r'--debug\b')
MANIFEST_PATH_RE = re.compile(r'--manifest-path\s+"?([^\s"]+)')
SHIPPED_MANIFEST_PREFIXES = ("src-tauri/", "src-gateway/", "src-tauri", "src-gateway")

THIS_SCRIPT_BASENAME = "check-no-test-hooks-in-binary.sh"

def is_shipped_build_line(line: str) -> bool:
    """A release-build-shaped line that targets a SHIPPED artifact
    (Pane or the Gateway), not an internal CI tool."""
    stripped = line.strip()
    if stripped.startswith("#"):
        return False
    if not any(p.search(line) for p in BUILD_PATTERNS):
        return False
    if DEBUG_FLAG_RE.search(line):
        return False  # explicit debug build — not a shipped-release concern

    m = MANIFEST_PATH_RE.search(line)
    if m:
        manifest = m.group(1)
        # A --manifest-path pointing somewhere other than src-tauri/
        # src-gateway is an internal tool build (e.g. the section-4
        # analyzer), not a shipped artifact — exempt structurally, not
        # by name.
        if not manifest.startswith(SHIPPED_MANIFEST_PREFIXES):
            return False
    # A plain `tauri build` / `pnpm exec tauri build` with no
    # --manifest-path always targets src-tauri (Tauri's own project
    # root) — always a shipped-artifact build.
    return True

failures = []

# ---------------------------------------------------------------------------
# 1. GitHub Actions workflows — per job, concatenate every step's `run:`
#    body in order, then apply the same line-level check.
# ---------------------------------------------------------------------------
for wf_path in sorted(glob.glob(".github/workflows/*.yml")):
    with open(wf_path) as f:
        try:
            doc = yaml.safe_load(f)
        except yaml.YAMLError as e:
            print(f"❌ check-release-build-scan-coverage.sh: failed to parse {wf_path}: {e}", file=sys.stderr)
            sys.exit(2)
    if not isinstance(doc, dict):
        continue
    jobs = doc.get("jobs") or {}
    for job_name, job in jobs.items():
        if not isinstance(job, dict):
            continue
        steps = job.get("steps") or []
        run_lines = []
        for step in steps:
            if not isinstance(step, dict):
                continue
            run = step.get("run")
            if isinstance(run, str):
                run_lines.extend(run.splitlines())
        full_text = "\n".join(run_lines)
        has_scan = bool(SCAN_CALL_RE.search(full_text))
        offending = [ln for ln in run_lines if is_shipped_build_line(ln)]
        if offending and not has_scan:
            failures.append(
                f"{wf_path} job '{job_name}': release-build invocation(s) with no "
                f"check-no-test-hooks-in-binary.sh call in the same job:\n"
                + "\n".join(f"    {ln.strip()}" for ln in offending)
            )

# ---------------------------------------------------------------------------
# 2. Shell scripts under scripts/ (recursively) — per file.
# ---------------------------------------------------------------------------
for sh_path in sorted(glob.glob("scripts/**/*.sh", recursive=True)):
    base = os.path.basename(sh_path)
    if base == THIS_SCRIPT_BASENAME or sh_path.startswith("scripts/ci-guards/"):
        continue  # the scan script and this guard's own machinery
    with open(sh_path, errors="replace") as f:
        lines = f.readlines()
    full_text = "".join(lines)
    has_scan = bool(SCAN_CALL_RE.search(full_text))
    offending = [ln for ln in lines if is_shipped_build_line(ln)]
    if offending and not has_scan:
        failures.append(
            f"{sh_path}: release-build invocation(s) with no "
            f"check-no-test-hooks-in-binary.sh call anywhere in this script:\n"
            + "\n".join(f"    {ln.strip()}" for ln in offending)
        )

if failures:
    print("❌ G9-coverage guard FAIL — release build(s) found with no test-hook scan:\n")
    for item in failures:
        print(item)
        print()
    sys.exit(1)

print("✅ G9-coverage guard PASS — every release-build invocation found has a check-no-test-hooks-in-binary.sh call in the same job/script.")
sys.exit(0)
PYEOF
