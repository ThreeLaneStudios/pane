#!/usr/bin/env bash
# =============================================================================
# new issue alert tests (#1402)
# =============================================================================
# new-issue-alert.yml runs only when an issue is opened or when started by
# hand, so it is tested here. test_build.py runs build.py on made-up events
# with a fake `gh` (no network). test_workflow.py parses the workflow, runs its
# build step with the real id config, and is itself shown to fail on mutated
# copies of the workflow.
#
# Run: bash scripts/tests/issue-alert/run-tests.sh
# Needs PyYAML.
# =============================================================================
set -uo pipefail

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
REPO_ROOT="$(cd "$SCRIPT_DIR/../../.." && pwd)"
WORKFLOW="$REPO_ROOT/.github/workflows/new-issue-alert.yml"

PASS=0
FAIL=0
ok()  { echo "  PASS: $1"; PASS=$((PASS + 1)); }
bad() { echo "  FAIL: $1"; FAIL=$((FAIL + 1)); }

if ! python3 -I -c 'import yaml' 2>/dev/null; then
  echo "PyYAML is not installed (needed to parse the workflow)"
  exit 1
fi

run_test() { # label, command...
  local label="$1" out
  shift
  if out=$("$@" 2>&1); then
    echo "$out" | sed 's/^/  /'
    ok "$label"
  else
    echo "$out" | sed 's/^/  /'
    bad "$label"
  fi
}

echo "Message builder"
run_test "build.py decides and cleans correctly" python3 -I "$SCRIPT_DIR/test_build.py"
echo ""
echo "Workflow shape"
run_test "the workflow passes every static check" python3 -I "$SCRIPT_DIR/test_workflow.py" "$WORKFLOW"
echo ""
echo "Build step with the real id config"
run_test "team authors stay quiet, others are sent" python3 -I "$SCRIPT_DIR/test_workflow.py" --behaviour "$WORKFLOW"
echo ""
echo "Mutants"
run_test "static check rejects every mutant" python3 -I "$SCRIPT_DIR/test_workflow.py" --mutants "$WORKFLOW"

echo ""
echo "Result: $PASS passed, $FAIL failed"
[ "$FAIL" -eq 0 ]
