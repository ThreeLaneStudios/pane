#!/usr/bin/env bash
# =============================================================================
# journeys-gate self-test (#637 PR 1)
# =============================================================================
# Proves two scripts with fixture trees, no app and no network:
#   scripts/ci/journeys-evidence.sh  keeps a failed attempt's evidence
#   scripts/ci/journeys-gate.sh      labels passed / FLAKED / FAILED and sets
#                                    the exit code
# Run: bash scripts/tests/journeys-gate/run-tests.sh
# Optional overrides, used to show the tests fail against a stub or a mutant:
#   GATE_UNDER_TEST=/path/to/gate.sh  EVIDENCE_UNDER_TEST=/path/to/evidence.sh
# =============================================================================
set -uo pipefail

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
REPO_ROOT="$(cd "$SCRIPT_DIR/../../.." && pwd)"
GATE="${GATE_UNDER_TEST:-$REPO_ROOT/scripts/ci/journeys-gate.sh}"
EVIDENCE="${EVIDENCE_UNDER_TEST:-$REPO_ROOT/scripts/ci/journeys-evidence.sh}"
FIX="$SCRIPT_DIR/fixtures"

WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT

PASS=0
FAIL=0
ok()  { echo "  PASS: $1"; PASS=$((PASS + 1)); }
bad() { echo "  FAIL: $1"; FAIL=$((FAIL + 1)); }

echo "journeys-gate self-test"
echo "  gate:     $GATE"
echo "  evidence: $EVIDENCE"
echo ""

# --- fixture helpers ---------------------------------------------------------
# new_tree <case>: fresh dirs, two journeys named alpha and beta.
new_tree() {
  T="$WORK/$1"
  rm -rf "$T"
  mkdir -p "$T/journeys" "$T/output" "$T/attempts"
  : > "$T/journeys/alpha.journey.ts"
  : > "$T/journeys/beta.journey.ts"
  : > "$T/summary.md"
}
# pass_journey <name>: leave the files a passing attempt leaves behind.
pass_journey() {
  mkdir -p "$T/output/$1"
  cp "$FIX/manifest.json" "$T/output/$1/manifest.json"
}
# fail_live <name>: leave the files a failing attempt leaves behind.
fail_live() {
  mkdir -p "$T/output/$1"
  cp "$FIX/failure.json" "$T/output/$1/failure.json"
  cp "$FIX/FAILED-open-image-generation.png" "$T/output/$1/"
}
# save <name> <attempt> <outcome>: call the evidence function the way the runner does.
save() {
  (
    export JOURNEYS_OUTPUT_DIR="$T/output" JOURNEYS_ATTEMPTS_DIR="$T/attempts"
    # shellcheck disable=SC1090
    source "$EVIDENCE"
    journeys_save_attempt_evidence "$1" "$2" "$3"
  )
}
# run_gate <strict 0|1>: sets GATE_OUT and GATE_RC.
run_gate() {
  GATE_OUT="$(
    JOURNEYS_DIR="$T/journeys" JOURNEYS_OUTPUT_DIR="$T/output" \
    JOURNEYS_ATTEMPTS_DIR="$T/attempts" JOURNEYS_STRICT="$1" \
    GITHUB_STEP_SUMMARY="$T/summary.md" bash "$GATE" 2>&1
  )"
  GATE_RC=$?
}
expect() { # <label> <want_rc> <needle|-> <absent_needle|->
  local label="$1" want="$2" needle="$3" absent="$4" good=1
  [ "$GATE_RC" -eq "$want" ] || { good=0; echo "    exit $GATE_RC, wanted $want"; }
  if [ "$needle" != "-" ] && ! grep -qF -- "$needle" <<<"$GATE_OUT"; then
    good=0; echo "    output missing: $needle"
  fi
  if [ "$absent" != "-" ] && grep -qF -- "$absent" <<<"$GATE_OUT"; then
    good=0; echo "    output has: $absent"
  fi
  if [ "$good" -eq 1 ]; then ok "$label"; else bad "$label"; fi
}

# --- gate: all passed first try ----------------------------------------------
new_tree g1; pass_journey alpha; pass_journey beta
save alpha 1 passed; save beta 1 passed
run_gate 0
expect "all passed first try: exit 0" 0 "all 2 journeys passed" "::warning"
run_gate 1
expect "all passed first try, strict: exit 0" 0 "-" "::warning"

# --- gate: FLAKED, non-strict ---------------------------------------------------
new_tree g2; fail_live alpha; save alpha 1 failed; rm -rf "$T/output/alpha"
pass_journey alpha; save alpha 2 passed; pass_journey beta; save beta 1 passed
run_gate 0
expect "FLAKED non-strict: exit 0" 0 "FLAKED" "-"
expect "FLAKED warning names journey, step, attempt" 0 \
  "::warning title=Journey flaked::alpha step 'open-image-generation' failed on attempt 1 and passed on attempt 2. A retry is not a fix." "-"

# --- gate: FLAKED, strict --------------------------------------------------------
run_gate 1
expect "FLAKED strict: exit 1" 1 "FLAKED" "-"

# --- gate: FAILED with failure.json ----------------------------------------------
new_tree g3; fail_live alpha; save alpha 1 failed; save alpha 2 failed
pass_journey beta; save beta 1 passed
run_gate 0
expect "FAILED with failure.json: exit 1, names the step" 1 "alpha: step 'open-image-generation' failed" "-"

# --- gate: FAILED with no failure.json ----------------------------------------------
new_tree g4; save alpha 1 failed; save alpha 2 failed
pass_journey beta; save beta 1 passed
run_gate 0
expect "FAILED without failure.json: exit 1, says never started" 1 "never started" "-"

# --- gate: FAILED outranks FLAKED in the same run ---------------------------------------
new_tree g5; fail_live alpha; save alpha 1 failed; save alpha 2 failed
fail_live beta; save beta 1 failed; rm -rf "$T/output/beta"; pass_journey beta; save beta 2 passed
run_gate 0
expect "FAILED plus FLAKED in one run: exit 1, both reported" 1 "FLAKED" "-"
expect "FAILED plus FLAKED: failed journey named" 1 "alpha: step" "-"

# --- gate: summary table ------------------------------------------------------------------
new_tree g6; fail_live alpha; save alpha 1 failed; rm -rf "$T/output/alpha"
pass_journey alpha; save alpha 2 passed; pass_journey beta; save beta 1 passed
run_gate 0
if grep -q '| alpha | FLAKED' "$T/summary.md" && grep -q '| beta | passed' "$T/summary.md"; then
  ok "step summary table lists each journey with its label"
else
  bad "step summary table lists each journey with its label"
fi

# --- gate: zero journeys is a failure, not a pass (Kitteh finding 4) -------------------------------
new_tree g7; rm -f "$T/journeys"/*.journey.ts
run_gate 0
expect "zero journey files: exit 1, says no journeys found" 1 "no journey files found" "all 0 journeys passed"

# --- gate: the script is not a no-op --------------------------------------------------------
if [ ! -s "$GATE" ] || ! grep -q "FLAKED" "$GATE"; then
  bad "gate script is a real implementation (not a no-op)"
else
  ok "gate script is a real implementation (not a no-op)"
fi

# --- evidence: attempt 1's files survive the live cleanup ------------------------------------
new_tree e1; fail_live alpha
save alpha 1 failed
rm -f "$T/output/alpha"/FAILED-*.png "$T/output/alpha/failure.json"
A="$T/attempts/alpha/attempt1"
[ -f "$A/FAILED-open-image-generation.png" ] && ok "evidence: attempt 1 screenshot kept after live cleanup" \
  || bad "evidence: attempt 1 screenshot kept after live cleanup"
[ -f "$A/failure.json" ] && ok "evidence: attempt 1 failure.json kept after live cleanup" \
  || bad "evidence: attempt 1 failure.json kept after live cleanup"
if [ -f "$T/attempts/alpha/attempt1.json" ] \
   && grep -q '"outcome": *"failed"' "$T/attempts/alpha/attempt1.json" \
   && grep -q 'open-image-generation' "$T/attempts/alpha/attempt1.json"; then
  ok "evidence: attempt1.json records outcome and failing step"
else
  bad "evidence: attempt1.json records outcome and failing step"
fi

# --- evidence: a passed attempt writes a record and no screenshot --------------------------------
new_tree e2; pass_journey alpha
save alpha 1 passed
if [ -f "$T/attempts/alpha/attempt1.json" ] && grep -q '"outcome": *"passed"' "$T/attempts/alpha/attempt1.json" \
   && [ ! -e "$T/attempts/alpha/attempt1/failure.json" ]; then
  ok "evidence: passed attempt records outcome, copies nothing"
else
  bad "evidence: passed attempt records outcome, copies nothing"
fi

# --- evidence: a failure with nothing on disk still leaves a record --------------------------------
new_tree e3
save alpha 1 failed
if [ -f "$T/attempts/alpha/attempt1.json" ] && grep -q '"outcome": *"failed"' "$T/attempts/alpha/attempt1.json"; then
  ok "evidence: failed attempt with no files still leaves a record"
else
  bad "evidence: failed attempt with no files still leaves a record"
fi

# --- evidence: attempts do not overwrite each other ------------------------------------------------------
new_tree e4; fail_live alpha; save alpha 1 failed
rm -rf "$T/output/alpha"; fail_live alpha
sed -i 's/open-image-generation/second-step/' "$T/output/alpha/failure.json"
save alpha 2 failed
if grep -q 'open-image-generation' "$T/attempts/alpha/attempt1/failure.json" \
   && grep -q 'second-step' "$T/attempts/alpha/attempt2/failure.json"; then
  ok "evidence: attempt 1 and attempt 2 are kept separately"
else
  bad "evidence: attempt 1 and attempt 2 are kept separately"
fi

# --- evidence: an early-exit attempt never inherits an earlier attempt's failure.json (Kitteh finding 3) ---
# Attempt 1 fails in Playwright at a named step and leaves failure.json live.
# Attempt 2 exits early (seed) and never runs the app. Its record must say
# 'seed', and nothing from attempt 1 may be copied into attempt2/.
new_tree e5; fail_live alpha
save alpha 1 failed
save_early() { # <name> <attempt> <step>
  (
    export JOURNEYS_OUTPUT_DIR="$T/output" JOURNEYS_ATTEMPTS_DIR="$T/attempts"
    # shellcheck disable=SC1090
    source "$EVIDENCE"
    journeys_save_attempt_evidence "$1" "$2" failed "$3"
  )
}
save_early alpha 2 seed
if grep -q '"step": *"seed"' "$T/attempts/alpha/attempt2.json"; then
  ok "evidence: early-exit attempt records its own step (seed), not attempt 1's"
else
  bad "evidence: early-exit attempt records its own step (seed), not attempt 1's"
fi
if [ ! -e "$T/attempts/alpha/attempt2/failure.json" ] && [ ! -e "$T/attempts/alpha/attempt2/FAILED-open-image-generation.png" ]; then
  ok "evidence: early-exit attempt copies no stale failure.json or screenshot"
else
  bad "evidence: early-exit attempt copies no stale failure.json or screenshot"
fi
if grep -q 'open-image-generation' "$T/attempts/alpha/attempt1/failure.json"; then
  ok "evidence: attempt 1 evidence untouched by the early-exit attempt"
else
  bad "evidence: attempt 1 evidence untouched by the early-exit attempt"
fi

# --- runner: clears the live failure.json at the start of each attempt -------------------------------
if grep -qE 'rm -f "e2e/journeys-output/\$\{name\}/failure\.json"' "$REPO_ROOT/scripts/ci/run-journeys-isolated.sh"; then
  ok "runner: live failure.json is cleared at the start of each attempt"
else
  bad "runner: live failure.json is cleared at the start of each attempt"
fi

echo ""
echo "Results: $PASS passed, $FAIL failed"
[ "$FAIL" -eq 0 ]
