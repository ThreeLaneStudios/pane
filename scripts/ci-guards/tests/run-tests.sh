#!/usr/bin/env bash
# =============================================================================
# CI Guard Unit Tests — G1–G6
# =============================================================================
# Tests: 2 per guard (catches violation, passes clean) = 12 total (G1–G5)
#        + 2 G6 tests = 14 total
# Each test runs rg against a fixture file and asserts expected output.
#
# Run: scripts/ci-guards/tests/run-tests.sh
# Also called by: run-guards.sh test
# Also called by: .github/workflows/forbid-hardcoded-constants.yml (self-check step)
# =============================================================================
set -euo pipefail

# Locate ripgrep — check PATH first, then known locations (local dev, CI)
if ! command -v rg &>/dev/null; then
  for candidate in \
    /opt/homebrew/bin/rg \
    /usr/bin/rg \
    /usr/local/bin/rg \
    "/opt/homebrew/lib/node_modules/@anthropic-ai/claude-code/vendor/ripgrep/arm64-darwin/rg" \
    "/opt/homebrew/lib/node_modules/@anthropic-ai/claude-code/vendor/ripgrep/x64-darwin/rg"; do
    if [[ -x "$candidate" ]]; then
      export PATH="$(dirname "$candidate"):${PATH}"
      break
    fi
  done
fi

if ! command -v rg &>/dev/null; then
  echo "❌ ripgrep (rg) not found. Install via: brew install ripgrep" >&2
  exit 1
fi

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
FIXTURES="${SCRIPT_DIR}/fixtures"

PASS=0
FAIL=0

# ---------------------------------------------------------------------------
# Utility
# ---------------------------------------------------------------------------
assert_match() {
  local test_name="$1" pattern="$2" file="$3"
  if rg -q -e "$pattern" "$file" 2>/dev/null; then
    echo "  ✅ PASS: ${test_name}"
    ((PASS++)) || true
  else
    echo "  ❌ FAIL: ${test_name}"
    echo "     Expected pattern to match in ${file}:"
    echo "     Pattern: ${pattern}"
    ((FAIL++)) || true
  fi
}

assert_no_match() {
  local test_name="$1" pattern="$2" file="$3"
  if rg -q -e "$pattern" "$file" 2>/dev/null; then
    echo "  ❌ FAIL: ${test_name}"
    echo "     Expected NO match but pattern matched in ${file}:"
    echo "     Pattern: ${pattern}"
    rg -e "$pattern" "$file" | head -5
    ((FAIL++)) || true
  else
    echo "  ✅ PASS: ${test_name}"
    ((PASS++)) || true
  fi
}

assert_match_filtered() {
  # Matches pattern but then applies a grep -v filter; expects at least one line remaining
  local test_name="$1" pattern="$2" file="$3" filter="$4"
  local raw_matches
  raw_matches=$(rg -e "$pattern" "$file" 2>/dev/null || true)
  local filtered
  filtered=$(echo "$raw_matches" | grep -v "$filter" | grep -v '^$' || true)
  if [[ -n "$filtered" ]]; then
    echo "  ✅ PASS: ${test_name}"
    ((PASS++)) || true
  else
    echo "  ❌ FAIL: ${test_name}"
    echo "     Expected filtered results to be non-empty in ${file}"
    echo "     Pattern: ${pattern}, Filter: ${filter}"
    ((FAIL++)) || true
  fi
}

assert_no_match_filtered() {
  # Matches pattern and applies grep -v filter; expects zero lines remaining
  local test_name="$1" pattern="$2" file="$3" filter="$4"
  local raw_matches
  raw_matches=$(rg -e "$pattern" "$file" 2>/dev/null || true)
  local filtered
  filtered=$(echo "$raw_matches" | grep -v "$filter" | grep -v '^$' || true)
  if [[ -z "$filtered" ]]; then
    echo "  ✅ PASS: ${test_name}"
    ((PASS++)) || true
  else
    echo "  ❌ FAIL: ${test_name}"
    echo "     Expected NO filtered results in ${file} but got:"
    echo "$filtered"
    ((FAIL++)) || true
  fi
}

# ---------------------------------------------------------------------------
# G1 Tests: hardcoded temperature literals
# ---------------------------------------------------------------------------
echo ""
echo "── G1: Hardcoded temperature literals ──────────────────────────────"

# Test 1: G1 catches violation in Rust fixture
assert_match \
  "G1-rust-violation: catches 'temperature: 0.7' in Rust" \
  '"temperature"\s*:\s*[0-9]' \
  "${FIXTURES}/g1_violation.rs"

# Test 2: G1 does not trigger on clean Rust fixture
assert_no_match \
  "G1-rust-clean: does not fire when temperature is a variable" \
  '"temperature"\s*:\s*[0-9]' \
  "${FIXTURES}/g1_clean.rs"

# Test 3: G1 catches violation in TypeScript fixture
assert_match \
  "G1-ts-violation: catches '\"temperature\": 0' in TypeScript" \
  '"temperature"\s*:\s*[0-9]' \
  "${FIXTURES}/g1_violation.ts"

# Test 4: G1 does not trigger on clean TypeScript fixture
assert_no_match \
  "G1-ts-clean: does not fire when temperature is config.temperature" \
  '"temperature"\s*:\s*[0-9]' \
  "${FIXTURES}/g1_clean.ts"

# ---------------------------------------------------------------------------
# G2 Tests: hardcoded max_tokens in streaming paths
# ---------------------------------------------------------------------------
echo ""
echo "── G2: Hardcoded max_tokens literals ───────────────────────────────"

# Test 5: G2 catches violation fixture
assert_match \
  "G2-violation: catches '\"max_tokens\": 4096' literal" \
  '"max_tokens"\s*:\s*[0-9]+' \
  "${FIXTURES}/g2_violation.rs"

# Test 6: G2 does not trigger on clean fixture (variable, not literal)
assert_no_match \
  "G2-clean: does not fire when max_tokens is request.max_tokens" \
  '"max_tokens"\s*:\s*[0-9]+' \
  "${FIXTURES}/g2_clean.rs"

# ---------------------------------------------------------------------------
# G3 Tests: model ID literals in production Rust
# ---------------------------------------------------------------------------
echo ""
echo "── G3: Model ID literals in production Rust ────────────────────────"

# Test 7: G3 catches violation fixture
assert_match \
  "G3-violation: catches '\"anthropic/claude-opus-4-6\"' literal" \
  '"anthropic/claude-[a-z0-9._-]+"' \
  "${FIXTURES}/g3_violation.rs"

# Test 8: G3 does not trigger on clean fixture
assert_no_match \
  "G3-clean: does not fire when no model ID literal present" \
  '"anthropic/claude-[a-z0-9._-]+"' \
  "${FIXTURES}/g3_clean.rs"

# ---------------------------------------------------------------------------
# G4 Tests: frontend model IDs without PICKER-SEED annotation
# ---------------------------------------------------------------------------
echo ""
echo "── G4: Frontend model IDs without PICKER-SEED annotation ───────────"

# Test 9: G4 catches violation after filtering — violation file has model IDs, none annotated
assert_match_filtered \
  "G4-violation: catches unannotated model IDs in TypeScript" \
  "anthropic/claude-[a-z0-9._-]+" \
  "${FIXTURES}/g4_violation.ts" \
  "// PICKER-SEED:"

# Test 10: G4 passes clean — all model IDs have PICKER-SEED annotation
assert_no_match_filtered \
  "G4-clean: all model IDs annotated with PICKER-SEED are not flagged" \
  "anthropic/claude-[a-z0-9._-]+" \
  "${FIXTURES}/g4_clean.ts" \
  "// PICKER-SEED:"

# ---------------------------------------------------------------------------
# G5 Tests: context-window literals outside context_budget.rs
# ---------------------------------------------------------------------------
echo ""
echo "── G5: Context-window integer literals ─────────────────────────────"

# Test 11: G5 catches violation (file not named context_budget.rs)
assert_match \
  "G5-violation: catches 200_000 and 128_000 in non-context_budget file" \
  '\b200_000\b|\b128_000\b' \
  "${FIXTURES}/g5_violation.rs"

# Test 12: G5 clean fixture has no window literals at all
assert_no_match \
  "G5-clean: no window literals in clean fixture" \
  '\b200_000\b|\b128_000\b|\b200000\b|\b128000\b' \
  "${FIXTURES}/g5_clean.rs"

# ---------------------------------------------------------------------------
# G6 Tests: OC protocol version literals in gateway source
# ---------------------------------------------------------------------------
echo ""
echo "── G6: OC protocol integer literals in src-gateway/src/ ──────────────────"

# Test 13: G6 catches violation fixture (hardcoded protocol literals including in test module)
assert_match \
  "G6-violation: catches hardcoded \"protocol\": 4 literal (including in test module)" \
  '"protocol"\s*:\s*[0-9]' \
  "${FIXTURES}/g6_violation.rs"

# Test 14: G6 does not trigger on clean fixture (protocol expressed as named constant)
assert_no_match \
  "G6-clean: does not fire when protocol is a named constant (OC_PROTOCOL_MIN)" \
  '"protocol"\s*:\s*[0-9]' \
  "${FIXTURES}/g6_clean.rs"

# ---------------------------------------------------------------------------
# G8 Tests: unguarded Keychain-delete / rm-rf-~/Pane patterns
# ---------------------------------------------------------------------------
echo ""
echo "── G8: Unguarded Keychain-delete / rm-rf-~/Pane patterns ────────────"

# Test 15: G8 catches the unguarded delete-generic-password candidate
assert_match \
  "G8-violation: catches 'security delete-generic-password' candidate line" \
  'security delete-generic-password' \
  "${FIXTURES}/g8_violation.sh"

# Test 16: G8 catches the unguarded rm -rf ~/Pane candidate
assert_match \
  "G8-violation: catches 'rm -rf ~/Pane' candidate line" \
  'rm -rf.*~/Pane' \
  "${FIXTURES}/g8_violation.sh"

# Test 17: G8's guard pattern IS present in the clean fixture, above both
# candidate lines (full guard/skip logic is exercised by run-guards.sh g8
# directly against these fixtures in CI; here we just pin that the guard
# pattern itself is detectable so a future edit can't silently drop it).
assert_match \
  "G8-clean: PANE_TEST_ROOT guard pattern present ahead of the candidates" \
  '\$\{PANE_TEST_ROOT:\?' \
  "${FIXTURES}/g8_clean.sh"

# Test 18: G8's path-shape anchor does not fire on Pane.app / scratch-dir /
# PaneGateway-dmg paths — none of these are the dangerous ~/Pane shape.
assert_no_match \
  "G8-clean: rm -rf of Pane.app/scratch-dir/PaneGateway-dmg never matches the anchored pattern" \
  'rm -rf.*~/Pane($|["'"'"'[:space:]/])' \
  "${FIXTURES}/g8_path_shape_safe.sh"

# ---------------------------------------------------------------------------
# End-to-end mode tests (#1000): run the real run-guards.sh against a temp
# tree. The violating literal is built at run time so this file never holds a
# model ID literal that a guard could flag.
# ---------------------------------------------------------------------------
GUARD_REPO="$(cd "${SCRIPT_DIR}/../../.." && pwd)"
RUNNER="${GUARD_REPO}/scripts/ci-guards/run-guards.sh"
WORKFLOW="${GUARD_REPO}/.github/workflows/forbid-hardcoded-constants.yml"
E2E_TMP="$(mktemp -d)"
trap 'rm -rf "${E2E_TMP}"' EXIT

MODEL_LITERAL='"anthropic/claude-'"opus"'-4-6"'

make_tree() { # make_tree <dir> : clean tree with the guarded dirs present
  mkdir -p "$1/src-tauri/src" "$1/src" "$1/src-gateway/src" "$1/scripts"
  echo 'fn main() {}' > "$1/src-tauri/src/x.rs"
}

# run_runner <tree> <args...> : runs the real runner with no mode env set.
# Sets RUN_OUT and RUN_RC.
run_runner() {
  local tree="$1"; shift
  RUN_RC=0
  RUN_OUT="$(env -u G1_MODE -u G2_MODE -u G3_MODE -u G4_MODE -u G5_MODE -u G6_MODE -u G7_MODE -u G8_MODE \
    REPO_ROOT="$tree" bash "$RUNNER" "$@" 2>&1)" || RUN_RC=$?
}

check() { # check <name> <exit-code-of-condition>
  if [[ "$2" -eq 0 ]]; then
    echo "  ✅ PASS: $1"; ((PASS++)) || true
  else
    echo "  ❌ FAIL: $1"; ((FAIL++)) || true
  fi
}

G3_TREE="${E2E_TMP}/g3"; make_tree "$G3_TREE"
echo "const M: &str = ${MODEL_LITERAL};" > "$G3_TREE/src-tauri/src/x.rs"
CLEAN_TREE="${E2E_TMP}/clean"; make_tree "$CLEAN_TREE"

# Test 19: g3 with no mode env fails on a G3 violation.
run_runner "$G3_TREE" g3
check "E2E-1: g3 with no mode env exits non-zero on a G3 violation (rc=${RUN_RC})" "$([[ $RUN_RC -ne 0 ]]; echo $?)"

# Test 20: all with no mode env fails on a G3 violation.
run_runner "$G3_TREE" all
check "E2E-2: all with no mode env exits non-zero on a G3 violation (rc=${RUN_RC})" "$([[ $RUN_RC -ne 0 ]]; echo $?)"

# Test 21: clean tree passes.
run_runner "$CLEAN_TREE" all
check "E2E-3: all with no mode env exits 0 on a clean tree (rc=${RUN_RC})" "$([[ $RUN_RC -eq 0 ]]; echo $?)"

# Test 22: a G4-only violation stays report-only.
G4_TREE="${E2E_TMP}/g4"; make_tree "$G4_TREE"
echo "const m = ${MODEL_LITERAL};" > "$G4_TREE/src/m.ts"
run_runner "$G4_TREE" all
check "E2E-4: G4-only violation: all exits 0 and still prints VIOLATION (rc=${RUN_RC})" \
  "$([[ $RUN_RC -eq 0 && "$RUN_OUT" == *"VIOLATION"*"G4"* ]]; echo $?)"

# Test 23: all does not stop at the first failing guard (G3 then G6).
ALL_TREE="${E2E_TMP}/both"; make_tree "$ALL_TREE"
echo "const M: &str = ${MODEL_LITERAL};" > "$ALL_TREE/src-tauri/src/x.rs"
echo 'let b = r#"{"minProtocol": 3}"#;' > "$ALL_TREE/src-gateway/src/p.rs"
run_runner "$ALL_TREE" all
check "E2E-5: all reports both G3 and G6 failures and exits non-zero (rc=${RUN_RC})" \
  "$([[ $RUN_RC -ne 0 && "$RUN_OUT" == *"G3 FAIL"* && "$RUN_OUT" == *"G6 FAIL"* ]]; echo $?)"

# Test 24: explicit env override still works.
RUN_RC=0
env REPO_ROOT="$G3_TREE" G3_MODE=report bash "$RUNNER" g3 >/dev/null 2>&1 || RUN_RC=$?
check "E2E-6: G3_MODE=report override exits 0 on a G3 violation (rc=${RUN_RC})" "$([[ $RUN_RC -eq 0 ]]; echo $?)"

# Test 25: the modes table equals the pinned expectation, and the workflow
# no longer carries a copy.
EXPECTED_MODES="G1=fail
G2=fail
G3=fail
G4=report
G5=report
G6=fail
G7=fail
G8=fail"
ACTUAL_MODES="$(bash "$RUNNER" modes 2>&1 || true)"
check "E2E-7a: modes table equals the pinned expectation" "$([[ "$ACTUAL_MODES" == "$EXPECTED_MODES" ]]; echo $?)"
WF_MODE_LINES="$(rg -c 'G[0-9]_MODE' "$WORKFLOW" 2>/dev/null || true)"
check "E2E-7b: workflow defines no G*_MODE (matches: ${WF_MODE_LINES:-0})" "$([[ -z "$WF_MODE_LINES" ]]; echo $?)"
WF_MISSING=0
for n in 1 2 3 4 5 6 7 8; do
  rg -q "run-guards.sh g${n}\b" "$WORKFLOW" 2>/dev/null || WF_MISSING=1
  grep -q "^G${n}=" <<< "$ACTUAL_MODES" || WF_MISSING=1
done
check "E2E-7c: every g1..g8 workflow step has a modes entry" "$WF_MISSING"

# Test 26: drift pin. Every guard_gN function has a table entry.
FN_COUNT="$(rg -c '^guard_g[0-9]+\(\)' "$RUNNER" || echo 0)"
MODE_COUNT="$(grep -c '^G[0-9]*=' <<< "$ACTUAL_MODES" || true)"
check "E2E-8a: guard functions (${FN_COUNT}) equal table entries (${MODE_COUNT})" "$([[ "$FN_COUNT" == "$MODE_COUNT" && "$FN_COUNT" -gt 0 ]]; echo $?)"

# Test 27: a guard with no mode defined is a hard error, not a report.
NOMODE_RUNNER="${E2E_TMP}/run-guards-nomode.sh"
grep -v '^ *G3=' "$RUNNER" > "$NOMODE_RUNNER" || true
RUN_RC=0
RUN_OUT="$(env -u G3_MODE REPO_ROOT="$G3_TREE" bash "$NOMODE_RUNNER" g3 2>&1)" || RUN_RC=$?
check "E2E-8b: guard with no mode defined is a hard error (rc=${RUN_RC})" \
  "$([[ $RUN_RC -ne 0 && "$RUN_OUT" == *"no mode defined"* ]]; echo $?)"

# Test 27b: the same through `all` (set -e is off there). A clean tree, so the
# missing mode is the only possible cause of a failure.
RUN_RC=0
RUN_OUT="$(env -u G3_MODE REPO_ROOT="$CLEAN_TREE" bash "$NOMODE_RUNNER" all 2>&1)" || RUN_RC=$?
check "E2E-8b: all with a guard missing its mode exits non-zero and names it (rc=${RUN_RC})" \
  "$([[ $RUN_RC -ne 0 && "$RUN_OUT" == *"no mode defined for G3"* && "$RUN_OUT" == *"FAILED guards:"*"G3"* ]]; echo $?)"

# Test 28: every script under scripts/ci-guards/ is still wired.
RUN_RC=0
bash "${GUARD_REPO}/scripts/ci-guards/check-all-guards-wired.sh" >/dev/null 2>&1 || RUN_RC=$?
check "E2E-9: check-all-guards-wired.sh exits 0 (rc=${RUN_RC})" "$([[ $RUN_RC -eq 0 ]]; echo $?)"

# ---------------------------------------------------------------------------
# Summary
# ---------------------------------------------------------------------------
echo ""
echo "────────────────────────────────────────────────────────────────────"
TOTAL=$((PASS + FAIL))
echo "CI Guard Tests: ${PASS}/${TOTAL} passed"
if [[ "$FAIL" -gt 0 ]]; then
  echo "❌ ${FAIL} test(s) FAILED — guards are not working correctly"
  exit 1
else
  echo "✅ All ${PASS} tests passed"
  exit 0
fi
