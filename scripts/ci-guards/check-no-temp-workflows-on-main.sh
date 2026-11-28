#!/usr/bin/env bash
# =============================================================================
# check-no-temp-workflows-on-main.sh — #470 §25.13 ruling 3
# =============================================================================
# A temp proof workflow (observed convention: `_tmp-<name>.yml`, e.g.
# `_tmp-journeys-proof.yml` from #485, `_tmp-470-safety-linux-proof.yml` from
# this PR) is a legitimate, standard way to prove a branch's CI behavior
# before the branch is merged. It is NOT legitimate once it reaches `main` —
# `_tmp-journeys-proof.yml` survived PR #485's merge and sat on `main`
# unnoticed. This guard catches that: it fails if any `.github/workflows/`
# file whose name starts with the temp prefix is present in the tree it is
# run against.
#
# Scoping (so this guard cannot fire on a branch that is legitimately mid-PR
# with its own temp proof workflow in flight): the *workflow* that calls this
# script triggers only on `push: branches: [main]` — see
# `.github/workflows/no-temp-workflows-on-main.yml`. It is never invoked by a
# `pull_request` trigger and never runs against a feature branch's ref at
# all, so a branch's own in-flight `_tmp-*.yml` can never cause this guard to
# run, let alone fail. The script itself is trigger-agnostic (it just scans
# whatever tree it's pointed at) so it can also be run by hand against any
# ref for a spot check.
#
# Usage: check-no-temp-workflows-on-main.sh [REPO_ROOT]
#   REPO_ROOT defaults to the current git toplevel.
# =============================================================================
set -euo pipefail

REPO_ROOT="${1:-$(git rev-parse --show-toplevel)}"
WORKFLOWS_DIR="$REPO_ROOT/.github/workflows"

if [ ! -d "$WORKFLOWS_DIR" ]; then
  echo "❌ check-no-temp-workflows-on-main.sh: no .github/workflows/ dir at $WORKFLOWS_DIR" >&2
  exit 1
fi

shopt -s nullglob
temp_files=("$WORKFLOWS_DIR"/_tmp-*.yml "$WORKFLOWS_DIR"/_tmp-*.yaml)
shopt -u nullglob

if [ ${#temp_files[@]} -gt 0 ]; then
  echo "❌ check-no-temp-workflows-on-main.sh: temp proof workflow(s) found on main — these are only legitimate mid-PR, remove before/at merge:"
  for f in "${temp_files[@]}"; do
    echo "    ${f#"$REPO_ROOT"/}"
  done
  exit 1
fi

echo "✅ check-no-temp-workflows-on-main.sh: no _tmp- prefixed workflow files present."
exit 0
