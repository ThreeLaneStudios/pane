#!/usr/bin/env bash
# =============================================================================
# test-copy tests
# =============================================================================
# Part of #690 (PR 1, the test copy build). Offline, no network. Four parts:
#   1. scripts/ci/test-copy-authorize.sh against table scenarios
#      (make_fixtures.py). Each names the exit code (0 decided, 2 error), the
#      build=true|false answer, and text the output must contain.
#   2. The same scenarios against mutated copies of the authorizer
#      (authorizer_mutants.py). Every mutant must fail at least one scenario.
#   3. test_workflow.py: static checks of .github/workflows/test-copy.yml,
#      then the same checks against mutated copies, each of which must be
#      rejected.
#   4. test_label_gate.py: the MATT_ONLY_LABELS array in label-gate.yml is
#      pinned, with mutants.
# Plus: no maintainer id is written in the new files (ids live only in
# scripts/ci-guards/kitteh-gate-config.sh).
#
# Run: bash scripts/tests/test-copy/run-tests.sh
# Optional: AUTHORIZER_UNDER_TEST=/path/to/other-authorizer.sh
# =============================================================================
set -uo pipefail

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
REPO_ROOT="$(cd "$SCRIPT_DIR/../../.." && pwd)"
AUTHORIZER="${AUTHORIZER_UNDER_TEST:-$REPO_ROOT/scripts/ci/test-copy-authorize.sh}"
WORKFLOW="$REPO_ROOT/.github/workflows/test-copy.yml"
LABEL_GATE="$REPO_ROOT/.github/workflows/label-gate.yml"

# shellcheck source=scripts/ci-guards/kitteh-gate-config.sh
source "$REPO_ROOT/scripts/ci-guards/kitteh-gate-config.sh"

WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT

PASS=0
FAIL=0
ok()  { echo "  PASS: $1"; PASS=$((PASS + 1)); }
bad() { echo "  FAIL: $1"; FAIL=$((FAIL + 1)); }

echo "Running test-copy test suite against: $AUTHORIZER"
echo ""

python3 -I "$SCRIPT_DIR/make_fixtures.py" "$WORK/scenarios" >/dev/null || { echo "fixture build failed"; exit 1; }

# run_one SCRIPT SCENARIO_DIR OUT_FILE: run the authorizer for one scenario.
# Prints the exit code.
run_one() {
  local script="$1" dir="$2" out="$3"
  (
    export KITTEH_MATT_ID
    export TC_EVENTS_FILE="$dir/events.ndjson" TC_LABELS_FILE="$dir/labels.ndjson"
    while IFS= read -r kv; do
      [ -n "$kv" ] && export "$kv"
    done <"$dir/env.txt"
    bash "$script"
  ) >"$out" 2>&1
  echo $?
}

# check_one: verdict for one scenario ("ok" or why not).
check_one() {
  local out="$1" got="$2" want_exit="$3" want_build="$4" needle="$5"
  if [ "$got" -ne "$want_exit" ]; then echo "exit $got, wanted $want_exit"; return; fi
  local lines
  lines="$(grep -c '^build=' "$out" || true)"
  if [ "$lines" -ne 1 ]; then echo "printed $lines build= lines, wanted exactly 1"; return; fi
  if ! grep -qx "build=$want_build" "$out"; then echo "build is not $want_build"; return; fi
  if [ -n "$needle" ] && ! grep -qF -- "$needle" "$out"; then echo "output lacks '$needle'"; return; fi
  echo ok
}

# ---------------------------------------------------------------------------
# 1. Authorizer scenarios
# ---------------------------------------------------------------------------
echo "test-copy-authorize.sh scenarios"
while IFS='|' read -r dir name want_exit want_build needle; do
  out_file="$WORK/out.txt"
  got="$(run_one "$AUTHORIZER" "$WORK/scenarios/$dir" "$out_file")"
  verdict="$(check_one "$out_file" "$got" "$want_exit" "$want_build" "$needle")"
  if [ "$verdict" = ok ]; then
    ok "$name"
  else
    bad "$name ($verdict)"
    sed 's/^/       | /' "$out_file" | head -6
  fi
done <"$WORK/scenarios/manifest.txt"

# ---------------------------------------------------------------------------
# 2. Authorizer mutants: each must fail at least one scenario.
# ---------------------------------------------------------------------------
echo ""
echo "test-copy-authorize.sh mutants"
if [ ! -f "$AUTHORIZER" ]; then
  bad "authorizer not found at $AUTHORIZER, so its mutants cannot be built"
elif ! python3 -I "$SCRIPT_DIR/authorizer_mutants.py" "$AUTHORIZER" "$WORK/mutants" >"$WORK/mut.txt" 2>&1; then
  bad "could not build the authorizer mutants"
  sed 's/^/       | /' "$WORK/mut.txt"
else
  while IFS='|' read -r mfile mname; do
    caught=""
    while IFS='|' read -r dir name want_exit want_build needle; do
      got="$(run_one "$mfile" "$WORK/scenarios/$dir" "$WORK/mout.txt")"
      verdict="$(check_one "$WORK/mout.txt" "$got" "$want_exit" "$want_build" "$needle")"
      if [ "$verdict" != ok ]; then caught="$name"; break; fi
    done <"$WORK/scenarios/manifest.txt"
    if [ -n "$caught" ]; then
      ok "mutant caught: $mname (by: $caught)"
    else
      bad "MUTANT MISSED: $mname"
    fi
  done <"$WORK/mutants/mutants.txt"
fi

# ---------------------------------------------------------------------------
# 3. and 4. Static checks of the two workflows, with mutants
# ---------------------------------------------------------------------------
echo ""
echo "test-copy.yml and label-gate.yml static checks"
if python3 -I -c 'import yaml' 2>/dev/null; then
  for pair in "test_workflow.py|$WORKFLOW" "test_label_gate.py|$LABEL_GATE"; do
    tool="${pair%%|*}"
    file="${pair#*|}"
    if out=$(python3 -I "$SCRIPT_DIR/$tool" "$file" 2>&1); then
      ok "$tool: file passes every static check"
    else
      bad "$tool: static checks"
      echo "$out" | sed 's/^/       | /' | head -30
    fi
    if out=$(python3 -I "$SCRIPT_DIR/$tool" --mutants "$file" 2>&1); then
      echo "$out" | sed 's/^/    /'
      ok "$tool: rejects every mutant"
    else
      bad "$tool: missed a mutant (or the file already fails)"
      echo "$out" | sed 's/^/       | /' | head -40
    fi
  done
else
  bad "PyYAML is not installed (needed to parse the workflows)"
fi

# ---------------------------------------------------------------------------
# Ids live only in kitteh-gate-config.sh
# ---------------------------------------------------------------------------
echo ""
echo "id single-definition check"
for f in "$AUTHORIZER" "$WORKFLOW" "$SCRIPT_DIR"/*.py "$SCRIPT_DIR"/*.sh; do
  [ -f "$f" ] || continue
  hit=""
  for id in "$KITTEH_MATT_ID" "$KITTEH_BRIT_ID" "$KITTEH_BOT_ID" "$KITTEH_DEPENDABOT_ID"; do
    if grep -qw -- "$id" "$f"; then hit="$id"; fi
  done
  if [ -n "$hit" ]; then
    bad "an id from kitteh-gate-config.sh is written in ${f#"$REPO_ROOT"/}"
  else
    ok "no id written in ${f#"$REPO_ROOT"/}"
  fi
done

echo ""
echo "Result: $PASS passed, $FAIL failed"
[ "$FAIL" -eq 0 ]
