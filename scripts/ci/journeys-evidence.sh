#!/usr/bin/env bash
# =============================================================================
# journeys-evidence.sh (#637 PR 1)
# =============================================================================
# Source this file, then call:
#   journeys_save_attempt_evidence <journey> <attempt> <passed|failed> [early-exit-step] [after-run]
#
# What it does, in plain words: after a journey attempt finishes, it writes a
# small record of how that attempt went, and (for a failed attempt) copies the
# attempt's failure screenshot(s) and failure.json into a folder of their own.
# The runner deletes those live files before the next attempt, so without this
# copy a journey that fails once and passes on the retry leaves no evidence of
# what broke.
#
# Where things go (both folders can be overridden for tests):
#   $JOURNEYS_OUTPUT_DIR   (default e2e/journeys-output)   the live files
#   $JOURNEYS_ATTEMPTS_DIR (default e2e/journeys-attempts) the kept evidence
#     <attempts>/<journey>/attempt<N>.json      {journey, attempt, outcome, step}
#     <attempts>/<journey>/attempt<N>/          FAILED-*.png and failure.json
#
# The optional fourth argument is for an attempt that exited before the app ran
# (keyring-start, seed, app-launch). Such an attempt wrote no failure.json or
# screenshot, so the record uses the given step and copies nothing from the live
# folder (anything there is from an earlier attempt).
#
# #740: with a fifth argument `after-run`, the given step labels an attempt in
# which the app DID run (today only `keyring-lost`: the test machine's key
# store was found gone). The record uses the given step, and this attempt's
# own failure.json and screenshots are still kept, as for any failed attempt
# (the runner clears both live files at the start of every attempt, so what is
# there is this attempt's). The journey's own failing step stays in the kept
# failure.json and is printed.
#
# It never fails the run: a problem saving evidence prints a warning and
# returns 0, because losing the evidence must not change a journey's result.

journeys_save_attempt_evidence() {
  local name="${1:?journey name}" attempt="${2:?attempt number}" outcome="${3:?passed|failed}" early_step="${4:-}" after_run="${5:-}"
  local out_root="${JOURNEYS_OUTPUT_DIR:-e2e/journeys-output}"
  local att_root="${JOURNEYS_ATTEMPTS_DIR:-e2e/journeys-attempts}"
  local live="${out_root}/${name}"
  local keep="${att_root}/${name}/attempt${attempt}"
  local step=""

  case "$outcome" in
    passed|failed) ;;
    *) echo "⚠️  journeys-evidence: unknown outcome '${outcome}' for ${name} attempt ${attempt}"; return 0 ;;
  esac

  mkdir -p "${att_root}/${name}" || { echo "⚠️  journeys-evidence: cannot create ${att_root}/${name}"; return 0; }

  case "$after_run" in
    ''|after-run) ;;
    *) echo "⚠️  journeys-evidence: unknown fifth argument '${after_run}' for ${name} attempt ${attempt}, treated as an early exit"; after_run="" ;;
  esac

  if [ "$outcome" = "failed" ] && [ -n "$early_step" ] && [ -z "$after_run" ]; then
    step="$early_step"
    echo "journeys-evidence: ${name} attempt ${attempt} failed before the app ran (step: ${step}), no live evidence to keep"
  elif [ "$outcome" = "failed" ]; then
    if [ -f "${live}/failure.json" ]; then
      step=$(node -e "try{const j=JSON.parse(require('fs').readFileSync(process.argv[1],'utf8'));process.stdout.write(String(j.step))}catch(e){}" "${live}/failure.json")
    fi
    local had_files=0
    if [ -f "${live}/failure.json" ] || ls "${live}"/FAILED-*.png >/dev/null 2>&1; then
      had_files=1
      mkdir -p "$keep" || { echo "⚠️  journeys-evidence: cannot create ${keep}"; return 0; }
      cp -f "${live}"/FAILED-*.png "$keep"/ 2>/dev/null || true
      cp -f "${live}/failure.json" "$keep"/ 2>/dev/null || true
    fi
    # #740: keyring-attempt.sh check writes keyring-evidence.txt (and the bus
    # profile) straight into the attempt folder, so that folder holds evidence
    # even when the journey left no screenshot or failure.json.
    if [ -f "${keep}/keyring-evidence.txt" ]; then
      had_files=1
    fi
    if [ -n "$early_step" ]; then
      echo "journeys-evidence: ${name} attempt ${attempt} failed (labelled ${early_step}; the journey's own step: ${step:-none recorded}), evidence kept: $([ "$had_files" -eq 1 ] && echo "${keep}" || echo "none on disk")"
      step="$early_step"
    else
      echo "journeys-evidence: ${name} attempt ${attempt} failed (step: ${step:-none recorded}), evidence kept: $([ "$had_files" -eq 1 ] && echo "${keep}" || echo "none on disk")"
    fi
  fi

  node -e "
    const fs = require('fs');
    const [file, journey, attempt, outcome, step] = process.argv.slice(1);
    const rec = { journey, attempt: Number(attempt), outcome, step: step === '' ? null : step };
    fs.writeFileSync(file, JSON.stringify(rec, null, 2) + '\n');
  " "${att_root}/${name}/attempt${attempt}.json" "$name" "$attempt" "$outcome" "$step" \
    || echo "⚠️  journeys-evidence: could not write attempt${attempt}.json for ${name}"
  return 0
}
