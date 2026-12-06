#!/usr/bin/env bash
# =============================================================================
# kitteh-dispatch tests
# =============================================================================
# Part of ThreeLaneStudios/pane-tester-panel#36 (PR 4). Two parts:
#   1. scripts/kitteh-dispatch/decide.py against scenarios served by the fake
#      `gh` of the kitteh-gate tests (no network). Each case names the exit
#      code (0 decided, 2 error), text the step summary must contain, and
#      whether the explicit dispatch signal (dispatch=true in GITHUB_OUTPUT)
#      may appear. Only the dispatch cases may write it.
#   2. test_workflow.py parses .github/workflows/kitteh-dispatch.yml, and is
#      itself shown to fail on mutated copies of the workflow.
#
# Run: bash scripts/tests/kitteh-dispatch/run-tests.sh
# Optional: DECIDE_UNDER_TEST=/path/to/other-decide.py (used to show the tests
# fail against a stub or a mutant).
# =============================================================================
set -uo pipefail

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
REPO_ROOT="$(cd "$SCRIPT_DIR/../../.." && pwd)"
DECIDE="${DECIDE_UNDER_TEST:-$REPO_ROOT/scripts/kitteh-dispatch/decide.py}"
FAKE_GH_DIR="$REPO_ROOT/scripts/tests/kitteh-gate/fixtures"
WORKFLOW="$REPO_ROOT/.github/workflows/kitteh-dispatch.yml"

# shellcheck source=scripts/ci-guards/kitteh-gate-config.sh
source "$REPO_ROOT/scripts/ci-guards/kitteh-gate-config.sh"

WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT

PASS=0
FAIL=0
ok()  { echo "  PASS: $1"; PASS=$((PASS + 1)); }
bad() { echo "  FAIL: $1"; FAIL=$((FAIL + 1)); }

echo "Running kitteh-dispatch test suite against: $DECIDE"
echo ""

python3 -I "$SCRIPT_DIR/make_fixtures.py" "$WORK/scenarios" >/dev/null || { echo "fixture build failed"; exit 1; }

while IFS='|' read -r name want_exit needle want_dispatch env_set env_unset; do
  out_file="$WORK/out.txt"
  gh_out="$WORK/github_output.txt"
  summary="$WORK/summary.txt"
  : >"$gh_out"
  : >"$summary"
  (
    export PATH="$FAKE_GH_DIR:$PATH"
    export FAKE_SCENARIO="$WORK/scenarios/$name.json"
    export REPO="ThreeLaneStudios/pane" PR_NUMBER=4242 GH_TOKEN=test-token-not-real
    export GITHUB_OUTPUT="$gh_out" GITHUB_STEP_SUMMARY="$summary"
    if [ -n "$env_set" ]; then export "$env_set"; fi
    if [ -n "$env_unset" ]; then unset "$env_unset"; fi
    python3 -I "$DECIDE"
  ) >"$out_file" 2>&1
  got=$?
  verdict=ok
  [ "$got" -eq "$want_exit" ] || verdict="exit $got, wanted $want_exit"
  if [ "$verdict" = ok ] && [ -n "$needle" ] && ! grep -qF -- "$needle" "$out_file"; then
    verdict="output lacks '$needle'"
  fi
  # Every decision, errors included, writes its reason to the step summary.
  if [ "$verdict" = ok ] && [ -n "$needle" ] && ! grep -qF -- "$needle" "$summary"; then
    verdict="step summary lacks '$needle'"
  fi
  has_signal=no
  grep -qxF 'dispatch=true' "$gh_out" && has_signal=yes
  if [ "$verdict" = ok ] && [ "$has_signal" != "$want_dispatch" ]; then
    verdict="dispatch signal is '$has_signal', wanted '$want_dispatch'"
  fi
  # A dispatch signal is only ever valid with exit 0.
  if [ "$verdict" = ok ] && [ "$has_signal" = yes ] && [ "$got" -ne 0 ]; then
    verdict="dispatch signal written on a failed run"
  fi
  # Every run that decides writes an explicit true or false, so "no output" is
  # never mistaken for an answer.
  if [ "$verdict" = ok ] && [ "$got" -eq 0 ] && ! grep -qE '^dispatch=(true|false)$' "$gh_out"; then
    verdict="no explicit dispatch=true or dispatch=false written"
  fi
  if [ "$verdict" = ok ] && [ "$got" -ne 0 ] && [ -s "$gh_out" ]; then
    verdict="wrote step outputs on an error"
  fi
  if [ "$verdict" = ok ]; then
    ok "$name"
  else
    bad "$name ($verdict)"
    sed 's/^/       | /' "$out_file" | head -8
  fi
done <"$WORK/scenarios/manifest.txt"

# ---------------------------------------------------------------------------
# The workflow file
# ---------------------------------------------------------------------------
echo ""
echo "kitteh-dispatch.yml static checks"
if python3 -I -c 'import yaml' 2>/dev/null; then
  if out=$(python3 -I "$SCRIPT_DIR/test_workflow.py" "$WORKFLOW" 2>&1); then
    ok "workflow passes every static check"
  else
    bad "workflow static checks"
    echo "$out" | sed 's/^/       | /' | head -20
  fi
  # Each mutant breaks one rule; the static test must reject every one.
  if out=$(python3 -I "$SCRIPT_DIR/test_workflow.py" --mutants "$WORKFLOW" 2>&1); then
    echo "$out" | sed 's/^/  /'
    ok "static test rejects every workflow mutant"
  else
    bad "static test missed a workflow mutant"
    echo "$out" | sed 's/^/       | /' | head -30
  fi
else
  bad "PyYAML is not installed (needed to parse the workflow)"
fi

# ---------------------------------------------------------------------------
# The ids live only in kitteh-gate-config.sh.
# ---------------------------------------------------------------------------
echo ""
echo "id single-definition check"
for id in "$KITTEH_MATT_ID" "$KITTEH_BRIT_ID"; do
  if (cd "$REPO_ROOT" && git grep -l -w -- "$id" -- scripts .github ':!scripts/ci-guards/kitteh-gate-config.sh' | grep -q .); then
    bad "an author id is written outside kitteh-gate-config.sh"
  else
    ok "author id defined once (only in kitteh-gate-config.sh)"
  fi
done

echo ""
echo "Result: $PASS passed, $FAIL failed"
[ "$FAIL" -eq 0 ]
