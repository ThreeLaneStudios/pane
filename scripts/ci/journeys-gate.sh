#!/usr/bin/env bash
# =============================================================================
# journeys-gate.sh (#637 PR 1)
# =============================================================================
# The pass/fail decision for a journey run, moved out of the workflow so it can
# be tested (scripts/tests/journeys-gate/run-tests.sh). Reads what the runner
# left on disk and labels each journey:
#   passed  manifest.json exists and no attempt failed
#   FLAKED  manifest.json exists but an earlier attempt failed (passed on retry)
#   FAILED  no manifest.json
# FLAKED relies on the per-attempt records (attempt*.json). A passed journey
# with no readable record of a first-try pass could have been retried with the
# evidence lost, so strict mode treats it as UNVERIFIED and fails (#637 PR 2,
# fail closed). Non-strict mode leaves that case as plain passed.
# Exit code: 1 if any journey FAILED, or if any FLAKED or UNVERIFIED and
# JOURNEYS_STRICT=1; otherwise 0. JOURNEYS_STRICT defaults to 0 (a FLAKED
# journey is reported but does not fail the job). The workflow sets it to 1.
#
# Inputs (environment, all optional):
#   JOURNEYS_DIR           journey files             (default e2e/journeys)
#   JOURNEYS_OUTPUT_DIR    live output               (default e2e/journeys-output)
#   JOURNEYS_ATTEMPTS_DIR  kept per-attempt records  (default e2e/journeys-attempts)
#   JOURNEYS_STRICT        0 or 1                    (default 0)
#   GITHUB_STEP_SUMMARY    when set, a table is appended to it
#   GITHUB_OUTPUT          when set, one line "verdict=<plain sentence>" is
#                          appended (read by the journeys-result job)

JOURNEYS_DIR="${JOURNEYS_DIR:-e2e/journeys}"
OUT="${JOURNEYS_OUTPUT_DIR:-e2e/journeys-output}"
ATT="${JOURNEYS_ATTEMPTS_DIR:-e2e/journeys-attempts}"
STRICT="${JOURNEYS_STRICT:-0}"

# json_field <file> <key>: prints the value, or nothing if missing.
json_field() {
  node -e "try{const j=JSON.parse(require('fs').readFileSync(process.argv[1],'utf8'));const v=j[process.argv[2]];if(v!==null&&v!==undefined)process.stdout.write(String(v))}catch(e){}" "$1" "$2"
}

total=0
failed=0
flaked=0
unverified=0
failed_names=""
rows=""
verdict_parts=""

shopt -s nullglob
for journey_file in "$JOURNEYS_DIR"/*.journey.ts; do
  name=$(basename "$journey_file" .journey.ts)
  total=$((total + 1))

  # The first attempt that failed, if any (attempt records are numbered).
  first_fail_attempt=""
  first_fail_step=""
  for rec in $(ls "$ATT/$name"/attempt*.json 2>/dev/null | sort -V); do
    if [ "$(json_field "$rec" outcome)" = "failed" ]; then
      first_fail_attempt=$(json_field "$rec" attempt)
      first_fail_step=$(json_field "$rec" step)
      break
    fi
  done

  # Did attempt 1 leave a readable record saying it passed? If not, and nothing
  # failed, a retry cannot be ruled out.
  first_try_recorded=0
  if [ "$(json_field "$ATT/$name/attempt1.json" outcome)" = "passed" ]; then
    first_try_recorded=1
  fi
  attempts_failed=0
  for rec in $(ls "$ATT/$name"/attempt*.json 2>/dev/null | sort -V); do
    [ "$(json_field "$rec" outcome)" = "failed" ] && attempts_failed=$((attempts_failed + 1))
  done

  if [ -f "$OUT/$name/manifest.json" ]; then
    if [ -n "$first_fail_attempt" ]; then
      flaked=$((flaked + 1))
      step_text="${first_fail_step:-never started (no failure.json)}"
      passed_attempt=$(ls "$ATT/$name"/attempt*.json 2>/dev/null | sort -V | while read -r rec; do
        [ "$(json_field "$rec" outcome)" = "passed" ] && json_field "$rec" attempt && break
      done)
      echo "⚠️  ${name}: FLAKED (step '${step_text}' failed on attempt ${first_fail_attempt}, passed on attempt ${passed_attempt:-later})"
      echo "::warning title=Journey flaked::${name} step '${step_text}' failed on attempt ${first_fail_attempt} and passed on attempt ${passed_attempt:-later}. A retry is not a fix."
      rows="${rows}| ${name} | FLAKED | step '${step_text}' failed on attempt ${first_fail_attempt}, passed on attempt ${passed_attempt:-later} |"$'\n'
      verdict_parts="${verdict_parts} FLAKED: ${name} failed step '${step_text}' on attempt ${first_fail_attempt} and passed on attempt ${passed_attempt:-later}. A retry is not a fix."
    elif [ "$first_try_recorded" -ne 1 ]; then
      unverified=$((unverified + 1))
      if [ "$STRICT" = "1" ]; then
        echo "❌ ${name}: no attempt record for a first-try pass, so a hidden retry cannot be ruled out (strict mode fails closed)"
      else
        echo "✅ ${name}: passed (first-try status not checked, JOURNEYS_STRICT=${STRICT})"
      fi
      rows="${rows}| ${name} | $([ "$STRICT" = "1" ] && echo UNVERIFIED || echo passed) | no attempt record for a first-try pass |"$'\n'
      verdict_parts="${verdict_parts} UNVERIFIED: ${name} passed but has no attempt record, so a hidden retry cannot be ruled out."
    else
      echo "✅ ${name}: passed"
      rows="${rows}| ${name} | passed | |"$'\n'
    fi
    continue
  fi

  failed=$((failed + 1))
  failed_names="${failed_names} ${name}"
  if [ -f "$OUT/$name/failure.json" ]; then
    step=$(json_field "$OUT/$name/failure.json" step)
    echo "❌ ${name}: step '${step}' failed (no manifest.json)"
    rows="${rows}| ${name} | FAILED | step '${step}' failed |"$'\n'
    case "$attempts_failed" in
      0) how="" ;;
      1) how=" on its only attempt" ;;
      2) how=" on both attempts" ;;
      *) how=" on all ${attempts_failed} attempts" ;;
    esac
    verdict_parts="${verdict_parts} FAILED: ${name} broke at step '${step}'${how}."
  else
    echo "❌ ${name}: no manifest.json and no failure.json -- never started or crashed before its first step (see pane-test-${name}-attempt*.log)"
    rows="${rows}| ${name} | FAILED | never started or crashed before its first step |"$'\n'
    verdict_parts="${verdict_parts} FAILED: ${name} never started or crashed before its first step."
  fi
done

# Zero journey files (wrong directory, moved folder) must not read as success.
if [ "$total" -eq 0 ]; then
  echo "❌ no journey files found in ${JOURNEYS_DIR} (*.journey.ts) -- failing: zero journeys is not a pass."
  if [ -n "${GITHUB_OUTPUT:-}" ]; then
    echo "verdict=FAILED: no journey files were found in ${JOURNEYS_DIR}, and zero journeys is not a pass." >> "$GITHUB_OUTPUT"
  fi
  if [ -n "${GITHUB_STEP_SUMMARY:-}" ]; then
    printf '### Journeys\n\nNo journey files found in `%s`. Failing.\n' "$JOURNEYS_DIR" >> "$GITHUB_STEP_SUMMARY"
  fi
  exit 1
fi

strict_unverified=0
[ "$STRICT" = "1" ] && strict_unverified="$unverified"
if [ "$failed" -eq 0 ] && [ "$flaked" -eq 0 ] && [ "$unverified" -eq 0 ]; then
  summary_line="All ${total} journeys passed."
  verdict="All ${total} journeys passed on the first try."
  echo "---- ${total} journeys, all ${total} journeys passed ----"
elif [ "$failed" -eq 0 ] && [ "$flaked" -eq 0 ] && [ "$STRICT" != "1" ]; then
  summary_line="All ${total} journeys passed (first-try status not checked for ${unverified})."
  verdict="All ${total} journeys passed (first-try status not checked for ${unverified}, records missing)."
  echo "---- ${summary_line} ----"
else
  summary_line="${total} journeys: $((total - failed - flaked - strict_unverified)) passed, ${flaked} FLAKED, ${failed} FAILED$([ "$STRICT" = "1" ] && echo ", ${unverified} UNVERIFIED")."
  verdict="${verdict_parts# }"
  echo "---- ${summary_line} ----"
fi
echo "${verdict}"
if [ -n "${GITHUB_OUTPUT:-}" ]; then
  echo "verdict=$(printf '%s' "$verdict" | tr -d '\r\n')" >> "$GITHUB_OUTPUT"
fi

if [ -n "${GITHUB_STEP_SUMMARY:-}" ]; then
  {
    echo "### Journeys"
    echo ""
    echo "${summary_line}"
    echo ""
    echo "${verdict}"
    echo ""
    echo "| Journey | Result | Detail |"
    echo "|---|---|---|"
    printf '%s' "$rows"
    if [ "$flaked" -gt 0 ]; then
      echo ""
      echo "FLAKED means the journey failed an attempt and passed on a retry. A retry is not a fix. Attempt evidence is in the \`pane-journey-attempt-evidence\` artifact."
    fi
  } >> "$GITHUB_STEP_SUMMARY"
fi

if [ "$failed" -ne 0 ]; then
  echo "❌ smoke job: ${failed}/${total} journey(s) failed (${failed_names# }) -- failing this job now. Every reporting/teardown/upload step already ran (record-and-continue, unaffected by this) -- this is the only step whose job is turning a recorded failure into a red check. See the pane-journey-screenshots / pane-journey-attempt-evidence / pane-journey-process-logs artifacts for the evidence."
  exit 1
fi
if [ "$flaked" -ne 0 ] && [ "$STRICT" = "1" ]; then
  echo "❌ smoke job: ${flaked}/${total} journey(s) FLAKED and JOURNEYS_STRICT=1 -- failing this job. A pass on a retry is never green."
  exit 1
fi
if [ "$unverified" -ne 0 ] && [ "$STRICT" = "1" ]; then
  echo "❌ smoke job: ${unverified}/${total} journey(s) have no attempt record and JOURNEYS_STRICT=1 -- failing this job (cannot rule out a hidden retry)."
  exit 1
fi
if [ "$flaked" -ne 0 ]; then
  echo "⚠️  smoke job: ${flaked}/${total} journey(s) FLAKED (passed only on a retry). Not failing the job (JOURNEYS_STRICT=${STRICT})."
  exit 0
fi
echo "✅ smoke job: all ${total} journeys passed."
