#!/usr/bin/env bash
# =============================================================================
# release-dispatch tests (#1208)
# =============================================================================
# Starting the release draft when a release is published takes two workflows:
# release-published.yml records the publish, and release-dispatch.yml starts
# the draft. test_workflow.py parses both, runs the dispatch steps' shell
# against a fake `gh` (no network), and is itself shown to fail on mutated
# copies of the workflows.
#
# Run: bash scripts/tests/release-dispatch/run-tests.sh
# Needs PyYAML.
# =============================================================================
set -uo pipefail

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
REPO_ROOT="$(cd "$SCRIPT_DIR/../../.." && pwd)"
PUBLISHED="$REPO_ROOT/.github/workflows/release-published.yml"
DISPATCH="$REPO_ROOT/.github/workflows/release-dispatch.yml"

PASS=0
FAIL=0
ok()  { echo "  PASS: $1"; PASS=$((PASS + 1)); }
bad() { echo "  FAIL: $1"; FAIL=$((FAIL + 1)); }

if ! python3 -I -c 'import yaml' 2>/dev/null; then
  echo "PyYAML is not installed (needed to parse the workflows)"
  exit 1
fi

run_mode() { # label, mode flag (may be empty)
  local label="$1" out
  shift
  if out=$(python3 -I "$SCRIPT_DIR/test_workflow.py" "$@" "$PUBLISHED" "$DISPATCH" 2>&1); then
    echo "$out" | sed 's/^/  /'
    ok "$label"
  else
    echo "$out" | sed 's/^/  /'
    bad "$label"
  fi
}

echo "Workflow shape"
run_mode "both workflows pass every static check"
echo ""
echo "Dispatch steps against a fake gh"
run_mode "only a published vX.Y.Z tag starts the draft" --behaviour
echo ""
echo "Mutants"
run_mode "static check rejects every mutant" --mutants

echo ""
echo "Result: $PASS passed, $FAIL failed"
[ "$FAIL" -eq 0 ]
