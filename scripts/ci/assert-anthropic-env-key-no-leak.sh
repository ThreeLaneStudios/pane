#!/usr/bin/env bash
# =============================================================================
# assert-anthropic-env-key-no-leak.sh -- #585 seed-env PR (wires
# PANE_TEST_ANTHROPIC_KEY into the "anthropic-connected" seed capability,
# src-tauri/src/seed_journey_fixture.rs's anthropic_connected_key()).
#
# Two things, both against the SAME second, made-up marker
# (scripts/ci/leak-scan-marker-env-proof.txt -- the one literal this
# script, anthropic_connected_key_tests::second_marker_key() in
# seed_journey_fixture.rs, and this PR's own CHANGELOG entry all share, so
# none of them can drift apart into testing/scanning for a different
# string than the one actually threaded through PANE_TEST_ANTHROPIC_KEY):
#
#   1. "A check that cannot fail is not a check" (Matt's ruling on #598,
#      restated for #585 PR 1's own leak-scan self-test, restated again
#      here): proves scripts/ci/assert-no-key-leak.sh's own detection
#      mechanism generalizes past the ONE literal it has scanned for
#      since #605 (the first marker, scripts/ci/leak-scan-marker.txt) --
#      i.e. that it is data-driven by whatever MARKER_FILE resolves to
#      next to it, not hardcoded to that one string. Reuses that script
#      UNCHANGED (a byte-for-byte `cp`, never edited, never a second
#      scanner written here) by relocating a copy of it next to a copy of
#      THIS marker instead, in an isolated scratch directory this script
#      creates and destroys itself -- the real committed
#      scripts/ci/assert-no-key-leak.sh and scripts/ci/leak-scan-
#      marker.txt are never touched, read, or modified by this script.
#
#   2. The real leak check for THIS feature: scans every path given on
#      this script's own command line (the real seed-step log(s) from a
#      run that actually set PANE_TEST_ANTHROPIC_KEY to this second
#      marker -- see .github/workflows/anthropic-env-key-seed-proof.yml's
#      own "seed with the env var set" step) for that exact literal,
#      using the same relocated, unmodified scanner copy from (1). Zero
#      hits required -- anthropic_connected_key()'s own doc comment in
#      seed_journey_fixture.rs is the code-side half of this guarantee
#      (only the fixed source NAME is ever logged, never the key value);
#      this script is the CI-side proof that guarantee actually held on a
#      real run, not merely an assumption about the code.
#
# Usage: assert-anthropic-env-key-no-leak.sh <path> [path ...]
#   Each path is scanned the same way scripts/ci/assert-no-key-leak.sh's
#   own --required scan already works (file or directory, recursive).
# Exit: 0 if (1) the relocated scanner DOES detect this script's own
# planted copy of the second marker, AND (1b) it does NOT report a hit
# against a clean scratch directory with nothing planted (the same
# "cannot report a false positive either" sanity #609's pane-driver-proof
# STATE 0 self-test already holds its own comparison to), AND (2) zero
# hits of the second marker across every given real path. 1 otherwise,
# naming which of the three checks failed.
# =============================================================================
set -euo pipefail
trap 'echo "❌ assert-anthropic-env-key-no-leak.sh died at line ${LINENO}: ${BASH_COMMAND}" >&2' ERR

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REAL_SCANNER="${SCRIPT_DIR}/assert-no-key-leak.sh"
FIRST_MARKER_FILE="${SCRIPT_DIR}/leak-scan-marker.txt"
SECOND_MARKER_FILE="${SCRIPT_DIR}/leak-scan-marker-env-proof.txt"

if [ ! -f "$REAL_SCANNER" ]; then
  echo "❌ assert-anthropic-env-key-no-leak.sh: ${REAL_SCANNER} not found -- this script reuses \
it unmodified, it cannot run without it." >&2
  exit 1
fi
if [ ! -f "$SECOND_MARKER_FILE" ]; then
  echo "❌ assert-anthropic-env-key-no-leak.sh: ${SECOND_MARKER_FILE} not found." >&2
  exit 1
fi

SECOND_MARKER="$(cat "$SECOND_MARKER_FILE")"
if [ -z "$SECOND_MARKER" ]; then
  echo "❌ assert-anthropic-env-key-no-leak.sh: ${SECOND_MARKER_FILE} is empty -- refusing (would \
match everything)." >&2
  exit 1
fi
FIRST_MARKER="$(cat "$FIRST_MARKER_FILE" 2>/dev/null || true)"
if [ "$SECOND_MARKER" = "$FIRST_MARKER" ]; then
  echo "❌ assert-anthropic-env-key-no-leak.sh: the second marker (leak-scan-marker-env-proof.txt) \
must be DISTINCT from the first (leak-scan-marker.txt) -- identical markers could never tell an \
env-sourced seed apart from the fake-marker default silently falling through." >&2
  exit 1
fi

if [ "$#" -eq 0 ]; then
  echo "❌ assert-anthropic-env-key-no-leak.sh: usage: $0 <path> [path ...] -- a scan with nothing \
it insists on covering is not a scan." >&2
  exit 1
fi
real_paths=("$@")

SCRATCH_DIR="$(mktemp -d "${TMPDIR:-/tmp}/anthropic-env-key-proof.XXXXXX")"
cleanup() {
  rm -rf "$SCRATCH_DIR"
}
trap cleanup EXIT

# Relocate an UNMODIFIED copy of the real scanner next to an unmodified
# copy of the SECOND marker -- the scanner's own MARKER_FILE is always
# "whatever leak-scan-marker.txt sits beside it," so this relocation
# alone (no edit to either file's bytes) is enough to make it scan for
# the second marker instead of the first. The real, committed
# scripts/ci/assert-no-key-leak.sh and scripts/ci/leak-scan-marker.txt on
# disk are read-only inputs to this `cp` -- never written to.
cp "$REAL_SCANNER" "${SCRATCH_DIR}/assert-no-key-leak.sh"
cp "$SECOND_MARKER_FILE" "${SCRATCH_DIR}/leak-scan-marker.txt"
chmod +x "${SCRATCH_DIR}/assert-no-key-leak.sh"
RELOCATED_SCANNER="${SCRATCH_DIR}/assert-no-key-leak.sh"

echo "=== check 1/3: the relocated (unmodified) scanner must DETECT the second marker when planted ==="
mkdir -p "${SCRATCH_DIR}/planted"
echo "forged leak for assert-anthropic-env-key-no-leak.sh's own self-test only: ${SECOND_MARKER}" \
  > "${SCRATCH_DIR}/planted/forged.log"

# `if <cmd>; then ...` -- the command under test is the `if` condition
# itself, one of the documented exemptions from both `set -e` and the ERR
# trap (bash(1), "ERR" -- "not executed if the failed command is part of
# the test in an if statement"), so an EXPECTED non-zero exit here never
# trips this script's own trap. Same idiom scripts/ci/keyring-attempt.sh's
# `self_test_wait()` already uses for an identical "this must fail"
# assertion, not a new pattern invented for this script.
if "$RELOCATED_SCANNER" --required "${SCRATCH_DIR}/planted" >/tmp/anthropic-env-key-proof-check1.log 2>&1; then
  echo "❌ check 1/3 FAILED: the relocated scanner did NOT detect its own planted copy of the \
second marker (exit 0) -- its own detection mechanism cannot see a real positive case for THIS \
marker either. Not a check. Scanner output:" >&2
  cat /tmp/anthropic-env-key-proof-check1.log >&2
  exit 1
fi
echo "✅ check 1/3 PASSED: the relocated scanner correctly failed on the planted second marker."

echo "=== check 2/3: the relocated scanner must NOT report a hit against a clean directory ==="
mkdir -p "${SCRATCH_DIR}/clean"
echo "nothing to see here -- no marker of any kind" > "${SCRATCH_DIR}/clean/innocuous.log"
if ! "$RELOCATED_SCANNER" --required "${SCRATCH_DIR}/clean" >/tmp/anthropic-env-key-proof-check2.log 2>&1; then
  echo "❌ check 2/3 FAILED: the relocated scanner reported a hit against a directory that plants \
nothing -- a false positive here would make check 1/3's PASS meaningless. Scanner output:" >&2
  cat /tmp/anthropic-env-key-proof-check2.log >&2
  exit 1
fi
echo "✅ check 2/3 PASSED: the relocated scanner correctly reported zero hits against a clean \
directory."

echo "=== check 3/3: zero hits of the second marker across ${#real_paths[@]} real path(s) ==="
if ! "$RELOCATED_SCANNER" --required "${real_paths[@]}" >/tmp/anthropic-env-key-proof-check3.log 2>&1; then
  echo "❌ check 3/3 FAILED: the second marker (the literal value this run actually threaded \
through PANE_TEST_ANTHROPIC_KEY) was found in real CI output. anthropic_connected_key()'s own \
log line is supposed to carry only a fixed source NAME, never the key -- a hit here is exactly \
the regression that guarantee exists to prevent. Scanner output:" >&2
  cat /tmp/anthropic-env-key-proof-check3.log >&2
  exit 1
fi
echo "✅ check 3/3 PASSED: zero hits of the second marker across every given real path."

echo "✅ assert-anthropic-env-key-no-leak.sh PASS -- the scanner generalizes past the first \
marker (checks 1-2), and the real run leaked neither (check 3)."
