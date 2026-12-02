#!/usr/bin/env bash
# =============================================================================
# checkpoint.sh — CI reliability PR, piece (d): append one timestamped
# phase marker to a job's checkpoint log.
#
# `keyring-unlock-proof` (.github/workflows/e2e-linux.yml) is this
# script's only caller today. That job was once cancelled at its
# 20-minute timeout having uploaded NOTHING — the per-attempt logs
# artifact only existed from the "Run the keychain-writing seed 40
# times" step onward, so a cancellation during any EARLIER phase (e.g.
# stuck inside `apt-get`, piece (c) of this same PR) left Reed to
# reconstruct what had happened from indirect evidence (the Actions UI's
# own "which step was running" state), not from anything the job itself
# wrote down.
#
# This script is called at the START and END of every phase in that
# job, writing to a log path that is pre-created (and already uploaded
# with `if-no-files-found: error`, not `warn`) before the first slow
# step runs. A cancelled run's checkpoint log therefore always has at
# least one line, and its LAST line is always the most specific
# evidence available: a "start" marker with no matching "done" names
# the exact phase that was running when the run died, by itself,
# without needing the Actions UI at all.
#
# Usage:
#   bash scripts/ci/checkpoint.sh <log-path> <phase-name> <start|done|failed>
#
# Deliberately NOT a function sourced into every step's shell (each
# `run:` block is already a fresh, separate shell per GitHub Actions
# step — there is no single shell to source a function into across
# steps). A tiny invoked script, not a sourced function, is the correct
# shape for "shared code called from N independent shells" — the same
# reasoning that already produced apt-install.sh (piece (c)) and
# run-journeys-isolated.sh as standalone scripts rather than
# function libraries.
# =============================================================================
set -euo pipefail

if [ "$#" -ne 3 ]; then
  echo "❌ checkpoint.sh: usage: checkpoint.sh <log-path> <phase-name> <start|done|failed>" >&2
  exit 1
fi

LOG_PATH="$1"
PHASE="$2"
STATUS="$3"

mkdir -p "$(dirname "$LOG_PATH")"
echo "$(date -u +%FT%TZ) phase=${PHASE} status=${STATUS}" >> "$LOG_PATH"
