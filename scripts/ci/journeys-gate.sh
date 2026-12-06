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
# FLAKED relies on the per-attempt records (attempt*.json). If one is missing, a
# retried journey reads as plain passed. PR 2's strict mode must fail closed
# when a record is missing (Kitteh audit finding 6).
# Exit code: 1 if any journey FAILED, or if any FLAKED and JOURNEYS_STRICT=1;
# otherwise 0. JOURNEYS_STRICT defaults to 0 (a FLAKED journey is reported but
# does not fail the job); a later PR turns it on.
#
# Inputs (environment, all optional):
#   JOURNEYS_DIR           journey files             (default e2e/journeys)
#   JOURNEYS_OUTPUT_DIR    live output               (default e2e/journeys-output)
#   JOURNEYS_ATTEMPTS_DIR  kept per-attempt records  (default e2e/journeys-attempts)
#   JOURNEYS_STRICT        0 or 1                    (default 0)
#   GITHUB_STEP_SUMMARY    when set, a table is appended to it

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
failed_names=""
rows=""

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
  else
    echo "❌ ${name}: no manifest.json and no failure.json -- never started or crashed before its first step (see pane-test-${name}-attempt*.log)"
    rows="${rows}| ${name} | FAILED | never started or crashed before its first step |"$'\n'
  fi
done

# Zero journey files (wrong directory, moved folder) must not read as success.
if [ "$total" -eq 0 ]; then
  echo "❌ no journey files found in ${JOURNEYS_DIR} (*.journey.ts) -- failing: zero journeys is not a pass."
  if [ -n "${GITHUB_STEP_SUMMARY:-}" ]; then
    printf '### Journeys\n\nNo journey files found in `%s`. Failing.\n' "$JOURNEYS_DIR" >> "$GITHUB_STEP_SUMMARY"
  fi
  exit 1
fi

if [ "$failed" -eq 0 ] && [ "$flaked" -eq 0 ]; then
  summary_line="All ${total} journeys passed."
  echo "---- ${total} journeys, all ${total} journeys passed ----"
else
  summary_line="${total} journeys: $((total - failed - flaked)) passed, ${flaked} FLAKED, ${failed} FAILED."
  echo "---- ${summary_line} ----"
fi

if [ -n "${GITHUB_STEP_SUMMARY:-}" ]; then
  {
    echo "### Journeys"
    echo ""
    echo "${summary_line}"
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
  echo "❌ smoke job: ${flaked}/${total} journey(s) FLAKED and JOURNEYS_STRICT=1 -- failing this job."
  exit 1
fi
if [ "$flaked" -ne 0 ]; then
  echo "⚠️  smoke job: ${flaked}/${total} journey(s) FLAKED (passed only on a retry). Not failing the job (JOURNEYS_STRICT=${STRICT})."
  exit 0
fi
echo "✅ smoke job: all ${total} journeys passed."
