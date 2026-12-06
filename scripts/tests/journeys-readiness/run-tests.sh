#!/usr/bin/env bash
# =============================================================================
# journeys-readiness self-test (#637 PR 3)
# =============================================================================
# No app, no network. Proves, with a fake `gh` (fixtures/gh):
#   scripts/ci/journeys-readiness.py                      the streak rules, the exactly-once issue,
#                                                         dry run, threshold, paging, fail closed
#   .github/workflows/journeys-required-readiness.yml     its own shape (test_workflow.py, PyYAML)
# Run: bash scripts/tests/journeys-readiness/run-tests.sh
# Overrides, used to show the tests fail against a stub or a mutant:
#   READINESS_UNDER_TEST=/path  WORKFLOW_UNDER_TEST=/path
# Mutant mode: bash scripts/tests/journeys-readiness/run-tests.sh --mutants
#   breaks one rule at a time in a copy of the script and requires this suite to fail for
#   every one, in the case that names that rule.
# =============================================================================
set -uo pipefail

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
REPO_ROOT="$(cd "$SCRIPT_DIR/../../.." && pwd)"
READINESS="${READINESS_UNDER_TEST:-$REPO_ROOT/scripts/ci/journeys-readiness.py}"
WORKFLOW="${WORKFLOW_UNDER_TEST:-$REPO_ROOT/.github/workflows/journeys-required-readiness.yml}"
export PYTHONDONTWRITEBYTECODE=1

# ---- mutant mode ------------------------------------------------------------
# Each mutant is copied into its own sandbox laid out like the repo (scripts/ci/<script>).
# Two checks keep this honest:
#   control  the UNMUTATED script, run through the same sandbox, must pass the whole suite,
#            or the mutant run is invalid and aborts (exit 2).
#   cause    each mutant names the case that must catch it; it fails when that case did not
#            fail (killed only by something unrelated) or when the suite passed (survived).
if [ "${1:-}" = "--mutants" ]; then
  MWORK="$(mktemp -d)"
  trap 'rm -rf "$MWORK"' EXIT
  killed=0; survived=0; unrelated=0; PREFLIGHT=0
  sandbox() { # <name> <src-script>: prints the sandboxed script path
    local d="$MWORK/$1"
    mkdir -p "$d/scripts/ci"
    cp "$2" "$d/scripts/ci/$(basename "$2")"
    echo "$d/scripts/ci/$(basename "$2")"
  }
  S="$REPO_ROOT/scripts/ci/journeys-readiness.py"
  if ! cout="$(env "READINESS_UNDER_TEST=$(sandbox control "$S")" bash "$0" 2>&1)"; then
    echo "INVALID MUTANT RUN: the unmutated script fails the suite in the mutant sandbox:"
    echo "$cout" | grep 'FAIL' | sed 's/^/    /'
    exit 2
  fi
  echo "control: the unmutated script passes the whole suite through the mutant sandbox"
  printf '%-30s %-10s %s\n' "mutant" "result" "killed by case"
  # mutate <name> <expected-case regex> <sed -E expression>
  mutate() {
    local name="$1" want="$2" expr="$3" mpath out fails
    if [ "$PREFLIGHT" = 1 ]; then
      if ! grep -qE -- "$want" <<<"$case_names"; then
        echo "STALE MUTANT: '$name' names an intended case /$want/ that matches no existing case name"
        stale=$((stale + 1))
      fi
      return
    fi
    mkdir -p "$MWORK/src"
    sed -E "$expr" "$S" > "$MWORK/src/journeys-readiness.py"
    if cmp -s "$S" "$MWORK/src/journeys-readiness.py"; then
      printf '%-30s %-10s %s\n' "$name" "NOT-APPLIED" "pattern did not match"; survived=$((survived + 1)); return
    fi
    mpath="$(sandbox "$name" "$MWORK/src/journeys-readiness.py")"
    out="$(env "READINESS_UNDER_TEST=$mpath" bash "$0" 2>&1)"
    if [ $? -eq 0 ]; then
      printf '%-30s %-10s %s\n' "$name" "SURVIVED" "-"; survived=$((survived + 1)); return
    fi
    fails="$(grep -E '^  FAIL: ' <<<"$out" | sed 's/^  FAIL: //')"
    if grep -qE -- "$want" <<<"$fails"; then
      printf '%-30s %-10s %s\n' "$name" "killed" "$(grep -E -- "$want" <<<"$fails" | head -1)"
      killed=$((killed + 1))
    else
      printf '%-30s %-10s %s\n' "$name" "UNRELATED" "wanted /$want/, failing: $(echo "$fails" | head -3 | tr '\n' ';')"
      unrelated=$((unrelated + 1))
    fi
  }
  all_mutants() {
  mutate "threshold-gt"             '^20 clean runs: opens'                 's/n >= threshold:  # M:threshold/n > threshold:  # M:threshold/'
  mutate "threshold-plus-one"       '^20 clean runs: opens'                 's/n >= threshold:  # M:threshold/n >= threshold + 1:  # M:threshold/'
  mutate "threshold-minus-one"      '^19 clean runs'                        's/n >= threshold:  # M:threshold/n >= threshold - 1:  # M:threshold/'
  mutate "red-as-not-applicable"    'a red in the middle'                   's/return "break", describe_break[(]run, jobs, f"[{]RESULT_JOB[}] [{]result.*# M:redbreak/return "na", "x", numbers  # M:redbreak/'
  mutate "head-streak-only"         'a window earlier in the scan'          's/for seg, n in zip[(]segments, cleans[)]:/for seg, n in list(zip(segments, cleans))[:1]:/'
  mutate "na-counted-as-clean"      'not applicable runs'                   's/return "na", "journeys not applicable [(]smoke skipped[)]", numbers/return "clean", "", numbers/'
  mutate "na-counted-as-break"      'not applicable runs'                   's/return "na", "journeys not applicable [(]smoke skipped[)]", numbers/return "break", "x", numbers/'
  mutate "superseded-as-break"      'a cancelled run that a newer push'     's/return "superseded", "cancelled, a newer run exists on the branch", numbers/return "break", "x", numbers/'
  mutate "superseded-as-clean"      'a cancelled run that a newer push'     's/return "superseded", "cancelled, a newer run exists on the branch", numbers/return "clean", "", numbers/'
  mutate "newest-cancelled-ignored" 'the newest cancelled run'              's/return "break", "cancelled and the newest run on its branch [(]no verdict exists[)]", numbers/return "superseded", "x", numbers/'
  mutate "zero-jobs-is-the-end"     'a run with zero jobs'                  's/return "break", "the run has no jobs [(]a workflow file error[)]", numbers/return "end", "x", numbers/'
  mutate "no-result-job-is-a-break" 'a run with jobs but no journeys-result' 's/return "end", "no journeys-result job: the run predates the always-reporting check", numbers/return "break", "x", numbers/'
  mutate "no-result-job-is-clean"   'a run with jobs but no journeys-result' 's/return "end", "no journeys-result job: the run predates the always-reporting check", numbers/return "clean", "", numbers/'
  mutate "success-alone-is-clean"   'journeys-result success with smoke failure' 's/if smoke == "success":  # M:smokesuccess/if True:  # M:smokesuccess/'
  mutate "draft-flag-ignored"       '^draft pull request'                   's/if is_draft:  # M:draftflag/if False:  # M:draftflag/'
  mutate "proof-prefix-ignored"     'proof/ branch that is not a draft'     's/if branch.startswith[(]"proof\/"[)]:  # M:proofprefix/if False:  # M:proofprefix/'
  mutate "any-draft-to-all-draft"   'branch shared by two pull requests'    's/is_draft = any[(]p.get[(]"draft"[)] for p in prs[)]/is_draft = all(p.get("draft") for p in prs)/'
  mutate "unmappable-as-clean"      'cannot be found is excluded'           's/if not prs:  # M:unmapped/if False:  # M:unmapped/'
  mutate "reads-latest-attempt"     'a rerun that went green'               's#/attempts/1##'
  mutate "existing-search-skipped"  'an existing OPEN issue'                's/existing = find_existing[(]fetcher.issues[(][)][)]  # M:existing/existing = None  # M:existing/'
  mutate "closed-issues-filtered"   'an existing CLOSED issue'              's/    for item in issues:/    for item in [i for i in issues if i.get("state") == "open"]:/'
  mutate "marker-only-match"        'exact title and no marker'             's/ or item.get[(]"title"[)] == TITLE//'
  mutate "pull-request-not-filtered" 'a pull request carrying the marker'   's/if "pull_request" in item:  # M:prfilter/if False:  # M:prfilter/'
  mutate "api-error-swallowed"      'API failure on a jobs call|API failure on the run list' 's/raise ApiError[(]f"gh api [{]method[}].*# M:swallow/return {"jobs": [], "workflow_runs": [], "total_count": 0}  # M:swallow/'
  mutate "fail-closed-continues"    'API failure on the issue list'         's/sys.exit[(]1[)]  # M:failclosed/pass  # M:failclosed/'
  mutate "stops-after-page-1"       'crosses the page 1 to page 2 boundary' 's/^MAX_RUNS = 300/MAX_RUNS = 100/'
  mutate "scan-cap-removed"         'the scan stops at 300 runs'            's/^MAX_RUNS = 300/MAX_RUNS = 500/'
  mutate "dry-run-ignored"          'THRESHOLD=2 with DRY_RUN=1'            's/dry = os.environ.get[(]"DRY_RUN", "1"[)] not in [(]"0", "false"[)]  # M:dryrun/dry = False  # M:dryrun/'
  mutate "refusal-removed"          'THRESHOLD=2 with DRY_RUN=0'            's/if not dry and threshold < MIN_REAL_THRESHOLD:  # M:refusal/if False:  # M:refusal/'
  mutate "dry-default-flipped"      'unset DRY_RUN'                         's/os.environ.get[(]"DRY_RUN", "1"[)]/os.environ.get("DRY_RUN", "0")/'
  mutate "marker-dropped"           'issue body: starts with the marker'    's/lines = \[MARKER, ""/lines = ["", ""/'
  mutate "flaking-section-dropped"  'flake section says to remove'             's/If the check later starts flaking, remove/If the check misbehaves, remove/'
  }
  # Guard: every mutant must name an intended case that exists, checked before any mutant runs.
  case_names="$(grep -E '^  (PASS|FAIL): ' <<<"$cout" | sed -E 's/^  (PASS|FAIL): //')"
  PREFLIGHT=1; stale=0
  all_mutants
  if [ "$stale" -ne 0 ]; then
    echo "INVALID MUTANT RUN: $stale mutant(s) name an intended case that does not exist; fix the pattern in run-tests.sh"
    exit 2
  fi
  PREFLIGHT=0
  all_mutants
  echo "journeys-readiness mutants: $killed killed by the intended case, $unrelated killed by an unrelated case, $survived survived"
  [ "$survived" -eq 0 ] && [ "$unrelated" -eq 0 ]
  exit $?
fi

PASS=0
FAIL=0
echo "journeys-readiness self-test"
echo "  script:   $READINESS"
echo "  workflow: $WORKFLOW"
echo ""

echo "-- journeys-readiness.py --"
cases_out="$(READINESS_UNDER_TEST="$READINESS" python3 -I "$SCRIPT_DIR/test_readiness.py" 2>&1)"
cases_rc=$?
echo "$cases_out"
PASS=$((PASS + $(grep -c '^  PASS: ' <<<"$cases_out")))
FAIL=$((FAIL + $(grep -c '^  FAIL: ' <<<"$cases_out")))
if [ "$cases_rc" -ne 0 ] && ! grep -q '^  FAIL: ' <<<"$cases_out"; then
  echo "  FAIL: the case runner exited $cases_rc without a failing case"
  FAIL=$((FAIL + 1))
fi

echo ""
echo "-- journeys-required-readiness.yml shape --"
if wf_out=$(python3 -I "$SCRIPT_DIR/test_workflow.py" "$WORKFLOW" 2>&1); then
  echo "  PASS: workflow shape checks pass"; PASS=$((PASS + 1))
else
  echo "  FAIL: workflow shape checks"; echo "$wf_out" | sed 's/^/    /'; FAIL=$((FAIL + 1))
fi
if [ -z "${READINESS_UNDER_TEST:-}${WORKFLOW_UNDER_TEST:-}" ]; then
  if m_out=$(python3 -I "$SCRIPT_DIR/test_workflow.py" --mutants "$WORKFLOW" 2>&1); then
    echo "  PASS: workflow shape checks reject every mutated copy"; PASS=$((PASS + 1))
  else
    echo "  FAIL: workflow shape checks reject every mutated copy"; echo "$m_out" | sed 's/^/    /'; FAIL=$((FAIL + 1))
  fi
fi

echo ""
echo "Results: $PASS passed, $FAIL failed"
[ "$FAIL" -eq 0 ]
