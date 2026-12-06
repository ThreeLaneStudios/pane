#!/usr/bin/env bash
# =============================================================================
# journeys-result.sh (#637 PR 2)
# =============================================================================
# The verdict behind the one check named journeys-result. It runs at the end of
# e2e-linux.yml whatever happened before, so the check always reports and can
# never be left pending. It passes only in two cases:
#   - the classifier succeeded and said the journeys are not needed, or
#   - the classifier succeeded, said they are needed, and smoke succeeded.
# Everything else fails: a classifier that failed, was cancelled, or was skipped;
# a missing or unrecognised "run" value; and, when journeys were needed, a smoke
# job that failed, was cancelled, was skipped, or left no result.
# A skipped smoke counts as a failure when journeys were needed. Without that, a
# failed dependency would let the check report green.
#
# Writes one plain sentence to $GITHUB_STEP_SUMMARY and to the log.
#
# Inputs (environment):
#   CLASSIFY_RESULT  needs.classify.result
#   RUN              needs.classify.outputs.run
#   REASON           needs.classify.outputs.reason
#   SMOKE_RESULT     needs.smoke.result
#   SMOKE_VERDICT    needs.smoke.outputs.verdict (the gate's one-line verdict)

CLASSIFY_RESULT="${CLASSIFY_RESULT:-}"
RUN="${RUN:-}"
REASON="${REASON:-}"
SMOKE_RESULT="${SMOKE_RESULT:-}"
SMOKE_VERDICT="${SMOKE_VERDICT:-}"

say() { # <line>
  echo "$1"
  if [ -n "${GITHUB_STEP_SUMMARY:-}" ]; then
    printf '### journeys-result\n\n%s\n' "$1" >> "$GITHUB_STEP_SUMMARY"
  fi
}

if [ "$CLASSIFY_RESULT" != "success" ]; then
  say "FAILED: the classifier step did not succeed (result: ${CLASSIFY_RESULT:-missing}), so nobody can say whether the journeys were needed. Failing rather than guessing."
  exit 1
fi

if [ "$RUN" = "false" ]; then
  say "Not applicable: ${REASON:-no reason given}. No journey needs to run."
  exit 0
fi

if [ "$RUN" != "true" ]; then
  say "FAILED: the classifier gave no usable answer (run: '${RUN}'). Failing rather than guessing."
  exit 1
fi

if [ "$SMOKE_RESULT" = "success" ]; then
  say "Ran: ${REASON:-journeys needed}. ${SMOKE_VERDICT:-The smoke job succeeded.}"
  exit 0
fi

if [ -n "$SMOKE_VERDICT" ]; then
  say "${SMOKE_VERDICT} (smoke result: ${SMOKE_RESULT:-missing})"
else
  say "FAILED: the journeys were needed (${REASON:-no reason given}) but the smoke job result was '${SMOKE_RESULT:-missing}' and it left no journey verdict, so no journey was shown to pass."
fi
exit 1
