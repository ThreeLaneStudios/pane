#!/usr/bin/env bash
# =============================================================================
# journeys-needed and journeys-result self-test (#637 PR 2)
# =============================================================================
# No app, no network. Proves:
#   scripts/ci/journeys-needed.sh   which changed paths run the journeys
#   scripts/ci/journeys-result.sh   the always-reporting journeys-result verdict
#   .github/workflows/e2e-linux.yml its own shape (test_workflow.py, PyYAML)
# Run: bash scripts/tests/journeys-needed/run-tests.sh
# Overrides, used to show the tests fail against a stub or a mutant:
#   NEEDED_UNDER_TEST=/path  RESULT_UNDER_TEST=/path  WORKFLOW_UNDER_TEST=/path
# Mutant mode: bash scripts/tests/journeys-needed/run-tests.sh --mutants
#   breaks one rule at a time in a copy of each script and requires this suite
#   to fail for every one.
# =============================================================================
set -uo pipefail

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
REPO_ROOT="$(cd "$SCRIPT_DIR/../../.." && pwd)"
NEEDED="${NEEDED_UNDER_TEST:-$REPO_ROOT/scripts/ci/journeys-needed.sh}"
RESULT="${RESULT_UNDER_TEST:-$REPO_ROOT/scripts/ci/journeys-result.sh}"
WORKFLOW="${WORKFLOW_UNDER_TEST:-$REPO_ROOT/.github/workflows/e2e-linux.yml}"
FIX="$SCRIPT_DIR/fixtures"

# shellcheck source=scripts/ci-guards/kitteh-gate-config.sh
source "$REPO_ROOT/scripts/ci-guards/kitteh-gate-config.sh"

# ---- mutant mode ------------------------------------------------------------
if [ "${1:-}" = "--mutants" ]; then
  MWORK="$(mktemp -d)"
  trap 'rm -rf "$MWORK"' EXIT
  killed=0; survived=0
  # mutate <name> <script> <sed-expression>
  mutate() {
    local name="$1" src="$2" expr="$3" copy="$MWORK/$1.sh" env_name
    sed -E "$expr" "$src" > "$copy"
    if cmp -s "$src" "$copy"; then
      echo "  MUTANT NOT APPLIED (pattern did not match): $name"; survived=$((survived + 1)); return
    fi
    case "$src" in
      *journeys-needed.sh) env_name=NEEDED_UNDER_TEST ;;
      *) env_name=RESULT_UNDER_TEST ;;
    esac
    if env "$env_name=$copy" bash "$0" >/dev/null 2>&1; then
      echo "  SURVIVED: $name"; survived=$((survived + 1))
    else
      echo "  killed:   $name"; killed=$((killed + 1))
    fi
  }
  N="$REPO_ROOT/scripts/ci/journeys-needed.sh"
  R="$REPO_ROOT/scripts/ci/journeys-result.sh"
  echo "mutants of journeys-needed.sh"
  mutate "dispatch-not-run"           "$N" 's/\[ "\$\{EVENT_NAME:-\}" = "workflow_dispatch" \]/false/'
  mutate "dependabot-not-skipped"     "$N" 's/= "\$\{KITTEH_DEPENDABOT_ID\}"/= "0"/'
  mutate "list-error-skips"           "$N" 's/-n "\$\{CHANGED_FILES_ERROR:-\}"/-z "${CHANGED_FILES_ERROR:-}"/'
  mutate "empty-input-passes"         "$N" 's/\[ "\$\{#paths\[@\]\}" -eq 0 \]/false/'
  mutate "bump-subset-skips"          "$N" 's/\[ "\$bump_sorted" = "\$paths_sorted" \]/[ -z "$(comm -23 <(echo "$paths_sorted") <(echo "$bump_sorted"))" ]/'
  mutate "harness-e2e-dropped"        "$N" 's#e2e/\*[|]#e2e-never/*|#'
  mutate "harness-scripts-ci-dropped" "$N" 's#scripts/ci/\*[|]#scripts/ci-never/*|#'
  mutate "harness-workflow-dropped"   "$N" 's#[|]\.github/workflows/e2e-linux\.yml\)#|.github/workflows/never.yml)#'
  mutate "skip-list-too-wide-src"     "$N" 's#src-gateway/\*\)#src-gateway/*|src/*)#'
  mutate "skip-list-too-wide-tests"   "$N" 's#docs/\*[|]LICENSE[|]NOTICE#docs/*|tests/*|LICENSE|NOTICE#'
  mutate "default-is-skip"            "$N" 's/^run_default=true$/run_default=false/'
  echo "mutants of journeys-result.sh"
  mutate "classify-failed-passes"     "$R" 's/if \[ "\$CLASSIFY_RESULT" != "success" \]; then/if false; then/'
  mutate "smoke-skipped-passes"       "$R" 's/\[ "\$SMOKE_RESULT" = "success" \]/[ "$SMOKE_RESULT" = "success" -o "$SMOKE_RESULT" = "skipped" ]/'
  mutate "smoke-failed-passes"        "$R" 's/\[ "\$SMOKE_RESULT" = "success" \]/true/'
  mutate "smoke-anything-but-failed-passes" "$R" 's/\[ "\$SMOKE_RESULT" = "success" \]/[ "$SMOKE_RESULT" != "failure" ]/'
  mutate "bad-run-value-passes"       "$R" 's/\[ "\$RUN" != "true" \]/false/'
  echo "journeys-needed mutants: $killed killed, $survived survived"
  [ "$survived" -eq 0 ]
  exit $?
fi

WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT

PASS=0
FAIL=0
ok()  { echo "  PASS: $1"; PASS=$((PASS + 1)); }
bad() { echo "  FAIL: $1"; FAIL=$((FAIL + 1)); }

echo "journeys-needed / journeys-result self-test"
echo "  classifier: $NEEDED"
echo "  result:     $RESULT"
echo "  workflow:   $WORKFLOW"
echo ""

# classify <event> <author_id> <list-file|-> [error]: sets N_OUT and N_RC.
classify() {
  local event="$1" author="$2" list="$3" err="${4:-}"
  if [ "$list" = "-" ]; then list=/dev/null; fi
  N_OUT="$(EVENT_NAME="$event" PR_AUTHOR_ID="$author" CHANGED_FILES_ERROR="$err" bash "$NEEDED" < "$list" 2>&1)"
  N_RC=$?
}
# list_of <path>...: writes a list file, prints its path.
list_of() { local f="$WORK/list.$RANDOM"; printf '%s\n' "$@" > "$f"; echo "$f"; }
out_has() { grep -qxF -- "$1" <<<"$N_OUT"; }
reason_has() { grep -E '^reason=' <<<"$N_OUT" | grep -qF -- "$1"; }

# need <label> <want run> <want harness> <reason needle|-> <event> <author> <list|-> [error]
need() {
  local label="$1" wrun="$2" wharn="$3" needle="$4" event="$5" author="$6" list="$7" err="${8:-}" good=1
  classify "$event" "$author" "$list" "$err"
  [ "$N_RC" -eq 0 ] || { good=0; echo "    exit $N_RC, wanted 0"; }
  out_has "run=$wrun" || { good=0; echo "    missing: run=$wrun"; }
  out_has "harness=$wharn" || { good=0; echo "    missing: harness=$wharn"; }
  if [ "$needle" != "-" ] && ! reason_has "$needle"; then good=0; echo "    reason missing: $needle"; fi
  if [ "$good" -eq 1 ]; then ok "$label"; else bad "$label"; echo "    output: $N_OUT"; fi
}

echo "-- classifier --"
PR=pull_request
HUMAN="$KITTEH_MATT_ID"
need "docs-only list: not applicable, names docs"        false false "docs only"   $PR $HUMAN "$FIX/docs-only.txt"
need "CHANGELOG.md only: not applicable"                 false false "-"           $PR $HUMAN "$FIX/changelog-only.txt"
BUMP_LIST="$WORK/bump.txt"; printf '%s\n' "${EXPECTED_FILES[@]}" > "$BUMP_LIST"
need "the exact bump set: not applicable, says bump-only" false false "bump-only"  $PR $HUMAN "$BUMP_LIST"
BUMP_LIST_REV="$WORK/bump-rev.txt"; printf '%s\n' "${EXPECTED_FILES[@]}" | sort -r > "$BUMP_LIST_REV"
need "the bump set in another order and with repeats: still bump-only" false false "bump-only" $PR $HUMAN "$(printf '%s\n' "${EXPECTED_FILES[@]}" "${EXPECTED_FILES[0]}" | sort -r > "$WORK/b3.txt"; echo "$WORK/b3.txt")"
BUMP_PLUS="$WORK/bump-plus.txt"; { printf '%s\n' "${EXPECTED_FILES[@]}"; echo src/x.ts; } > "$BUMP_PLUS"
need "the bump set plus src/x.ts: run"                    true false "-"     $PR $HUMAN "$BUMP_PLUS"
BUMP_SHORT="$WORK/bump-short.txt"; printf '%s\n' "${EXPECTED_FILES[@]:0:4}" > "$BUMP_SHORT"
need "four of the five bump files: run (not an exact match)" true false "-"        $PR $HUMAN "$BUMP_SHORT"
need "only .github/workflows/foo.yml: not applicable"    false false "workflows"   $PR $HUMAN "$(list_of .github/workflows/foo.yml)"
need ".github/workflows/e2e-linux.yml: run, harness"     true  true  "e2e-linux.yml" $PR $HUMAN "$(list_of .github/workflows/e2e-linux.yml)"
need "scripts/ci/run-journeys-isolated.sh: run, harness" true  true  "scripts/ci/run-journeys-isolated.sh" $PR $HUMAN "$(list_of scripts/ci/run-journeys-isolated.sh)"
need "e2e/journeys/x.journey.ts: run, harness"           true  true  "e2e/journeys/x.journey.ts" $PR $HUMAN "$(list_of e2e/journeys/x.journey.ts)"
need "scripts/check-foo.sh: not applicable"              false false "scripts"     $PR $HUMAN "$(list_of scripts/check-foo.sh)"
need "src-gateway/src/a.ts: not applicable"              false false "gateway"     $PR $HUMAN "$(list_of src-gateway/src/a.ts)"
need "root LICENSE, NOTICE, .gitignore, README.md: not applicable" false false "-" $PR $HUMAN "$(list_of LICENSE NOTICE .gitignore README.md)"
need "an app file: run, names the file"                 true  false "src/lib/components/Settings.svelte" $PR $HUMAN "$FIX/app-only.txt"
need "src-tauri/Cargo.lock alone: run"                   true  false "src-tauri/Cargo.lock" $PR $HUMAN "$(list_of src-tauri/Cargo.lock)"
need "an unknown top-level newdir/x: run (the default)"  true  false "newdir/x"    $PR $HUMAN "$(list_of newdir/x)"
need "docs plus src plus scripts: run, names the app file" true false "src/lib/a.svelte" $PR $HUMAN "$FIX/mixed.txt"
for p in recipes/a.md clawhub/pane/SKILL.md tools/x.sh tests/a.test.ts; do
  need "$p: run (Matt's ruling 4)"                       true  false "$p"          $PR $HUMAN "$(list_of "$p")"
done
need "a nested lookalike docs/../src path is not skipped: src/docs/a.md runs" true false "-" $PR $HUMAN "$(list_of src/docs/a.md)"
need "a renamed-from path counts: src/old.ts plus docs/new.md runs" true false "src/old.ts" $PR $HUMAN "$(list_of docs/new.md src/old.ts)"
need "workflow_dispatch with no list: run, harness"      true  true  "-"           workflow_dispatch $HUMAN -
need "Dependabot author id on package.json: not applicable (Matt's ruling 3)" false false "Dependabot" $PR "$KITTEH_DEPENDABOT_ID" "$(list_of package.json pnpm-lock.yaml)"
need "a human author on the same list: run"              true  false "package.json" $PR $HUMAN "$(list_of package.json pnpm-lock.yaml)"
need "a login that only looks like Dependabot is not matched by name" true false "-" $PR "dependabot[bot]" "$(list_of package.json)"
need "list could not be read: run, harness (never skip)" true  true  "could not" $PR $HUMAN - "git diff failed"
need "list could not be read, even for a docs-only author list: run" true true "-" $PR $HUMAN "$FIX/docs-only.txt" "api error"

classify $PR $HUMAN -
if [ "$N_RC" -ne 0 ] && ! out_has "run=false"; then ok "empty input: non-zero exit, no skip decision"; else bad "empty input: non-zero exit, no skip decision"; echo "    rc=$N_RC out: $N_OUT"; fi
classify $PR $HUMAN "$(printf '\n\n' > "$WORK/blank.txt"; echo "$WORK/blank.txt")"
if [ "$N_RC" -ne 0 ] && ! out_has "run=false"; then ok "blank lines only: non-zero exit, no skip decision"; else bad "blank lines only: non-zero exit, no skip decision"; fi

# The classifier must not hold its own copy of the bump file names or the
# Dependabot id (scope condition 11).
leaks=0
for f in "${EXPECTED_FILES[@]}"; do
  if grep -qF -- "\"$f\"" "$NEEDED" "$RESULT" 2>/dev/null; then leaks=$((leaks + 1)); echo "    $f is written out in a script"; fi
done
if grep -q "$KITTEH_DEPENDABOT_ID" "$NEEDED" "$RESULT" 2>/dev/null; then leaks=$((leaks + 1)); echo "    the Dependabot id is written out in a script"; fi
[ "$leaks" -eq 0 ] && ok "scripts read the bump set and the Dependabot id from the shared config" || bad "scripts read the bump set and the Dependabot id from the shared config"

# --no-renames lists the old name of a renamed file; plain --name-only does not.
G="$WORK/gitrepo"; mkdir -p "$G"
(
  cd "$G" && git init -q . && git config user.email t@t && git config user.name t
  mkdir -p src docs && printf 'one\ntwo\nthree\nfour\nfive\nsix\n' > src/old.ts && git add -A && git commit -qm base
  git mv src/old.ts docs/new.md && git commit -qam rename
) >/dev/null 2>&1
with=$(cd "$G" && git diff --name-only --no-renames HEAD~1...HEAD | sort | tr '\n' ' ')
without=$(cd "$G" && git diff --name-only HEAD~1...HEAD | sort | tr '\n' ' ')
if [ "$with" = "docs/new.md src/old.ts " ] && [ "$without" = "docs/new.md " ]; then
  ok "git diff --name-only --no-renames keeps the renamed-from path (and plain --name-only drops it)"
else
  bad "git diff --name-only --no-renames keeps the renamed-from path"; echo "    with: $with / without: $without"
fi

# --- result gate: the full truth table ----------------------------------------
echo ""
echo "-- journeys-result truth table --"
# result <classify> <run> <smoke> [verdict]: sets R_OUT and R_RC; summary in $WORK/summary.md
result() {
  : > "$WORK/summary.md"
  R_OUT="$(CLASSIFY_RESULT="$1" RUN="$2" SMOKE_RESULT="$3" REASON="${REASON_FOR_TEST:-docs only}" SMOKE_VERDICT="${4:-}" \
    GITHUB_STEP_SUMMARY="$WORK/summary.md" bash "$RESULT" 2>&1)"
  R_RC=$?
}
rows=0; row_bad=0
for c in success failure cancelled skipped; do
  for r in true false; do
    for s in success failure cancelled skipped; do
      rows=$((rows + 1))
      # Expected, written out from the rules and not from the script.
      if [ "$c" = "success" ] && { [ "$r" = "false" ] || { [ "$r" = "true" ] && [ "$s" = "success" ]; }; }; then want=0; else want=1; fi
      result "$c" "$r" "$s" "All 10 journeys passed on the first try."
      if [ "$R_RC" -ne "$want" ]; then
        row_bad=$((row_bad + 1)); echo "    classify=$c run=$r smoke=$s: exit $R_RC, wanted $want"
      fi
    done
  done
done
[ "$row_bad" -eq 0 ] && ok "truth table: all $rows rows (classify x run x smoke) give the right exit code" \
  || bad "truth table: $row_bad of $rows rows wrong"

for case in "failure true skipped" "success true skipped" "success true failure" "success true cancelled" "cancelled false skipped" "skipped true skipped"; do
  # shellcheck disable=SC2086
  set -- $case
  result "$1" "$2" "$3"
  if [ "$R_RC" -eq 1 ]; then ok "must fail: classify=$1 run=$2 smoke=$3"; else bad "must fail: classify=$1 run=$2 smoke=$3 (exit $R_RC)"; fi
done
result success "" skipped
[ "$R_RC" -eq 1 ] && ok "must fail: run output missing" || bad "must fail: run output missing"
result success maybe success
[ "$R_RC" -eq 1 ] && ok "must fail: run output is neither true nor false" || bad "must fail: run output is neither true nor false"
result "" true success
[ "$R_RC" -eq 1 ] && ok "must fail: classify result missing" || bad "must fail: classify result missing"
result success true ""
[ "$R_RC" -eq 1 ] && ok "must fail: smoke result missing while journeys were needed" || bad "must fail: smoke result missing while journeys were needed"

REASON_FOR_TEST="docs only" result success false skipped
if [ "$R_RC" -eq 0 ] && grep -qF "Not applicable: docs only" "$WORK/summary.md"; then ok "not applicable: summary says 'Not applicable: docs only'"; else bad "not applicable: summary says 'Not applicable: docs only'"; fi
REASON_FOR_TEST="bump-only: bump-journeys already runs the journeys" result success false skipped
if grep -qF "Not applicable: bump-only" "$WORK/summary.md"; then ok "not applicable: summary says bump-only"; else bad "not applicable: summary says bump-only"; fi
REASON_FOR_TEST="app or unclassified files changed (first: src/lib/a.svelte)" result success true success "All 10 journeys passed on the first try."
if [ "$R_RC" -eq 0 ] && grep -qF "Ran: app or unclassified files changed (first: src/lib/a.svelte). All 10 journeys passed on the first try." "$WORK/summary.md"; then ok "ran and passed: one plain sentence in the summary"; else bad "ran and passed: one plain sentence in the summary"; cat "$WORK/summary.md"; fi
result success true failure "FAILED: generate-an-image broke at step 'open-image-generation' on both attempts."
if [ "$R_RC" -eq 1 ] && grep -qF "generate-an-image broke at step 'open-image-generation' on both attempts" "$WORK/summary.md" && grep -qF "generate-an-image" <<<"$R_OUT"; then ok "failed: summary and log name the journey and step"; else bad "failed: summary and log name the journey and step"; fi
result success true failure ""
if [ "$R_RC" -eq 1 ] && grep -qi "no journey verdict" "$WORK/summary.md"; then ok "failed with no gate verdict: says so plainly"; else bad "failed with no gate verdict: says so plainly"; fi
result failure true skipped
if grep -qiE "classif" "$WORK/summary.md"; then ok "classify failed: summary names the classifier"; else bad "classify failed: summary names the classifier"; fi

# --- static workflow shape ------------------------------------------------------
echo ""
echo "-- e2e-linux.yml shape --"
if wf_out=$(python3 -I "$SCRIPT_DIR/test_workflow.py" "$WORKFLOW" 2>&1); then ok "workflow shape checks pass"; else bad "workflow shape checks"; echo "$wf_out" | sed 's/^/    /'; fi
if [ -z "${NEEDED_UNDER_TEST:-}${RESULT_UNDER_TEST:-}${WORKFLOW_UNDER_TEST:-}" ]; then
  if m_out=$(python3 -I "$SCRIPT_DIR/test_workflow.py" --mutants "$WORKFLOW" 2>&1); then ok "workflow shape checks reject every mutated copy"; else bad "workflow shape checks reject every mutated copy"; echo "$m_out" | sed 's/^/    /'; fi
fi

echo ""
echo "Results: $PASS passed, $FAIL failed"
[ "$FAIL" -eq 0 ]
