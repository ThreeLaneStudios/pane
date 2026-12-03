#!/usr/bin/env bash
# =============================================================================
# assert-no-key-leak.sh -- #585 PR 1, item 2 (the leak proof)
# =============================================================================
# Permanent CI step: scans a given set of files/directories for the
# anthropic-connected seed capability's fake marker key
# (scripts/ci/leak-scan-marker.txt -- the SAME literal
# `seed_journey_fixture.rs`'s `anthropic_leak_scan_marker_key()` seeds, one
# source of truth, read by both sides) and fails if it finds even one hit.
# Zero hits passes. Never a real credential: this marker is invented, never
# sent over the network (ai_configure_and_save's "anthropic"/"openrouter"
# branch writes straight to the OS keychain, no network call -- see
# seed_journey_fixture.rs's own doc comment), and this script never needs
# nor accepts a real key as input.
#
# "A check that cannot fail is not a check" (Matt's ruling on #598,
# restated for this PR): before trusting a clean real scan, this script
# forges a throwaway file containing the SAME marker in an isolated
# scratch directory this script creates itself (never a real scanned
# output path) and requires `scan_dir_for_marker` to detect it -- the same
# forge-then-reap self-test shape `assert-keyring-autostart-disabled.sh`
# already established for a D-Bus activation file. If the self-test can't
# observe its own planted leak, this script exits 1 and refuses to run the
# real scan at all -- a passing real scan would be vacuous, not evidence.
#
# What this CAN scan: any text file, and the raw bytes of any binary file
# (PNG screenshots included) via `grep -a` -- a plain-text/ASCII copy of the
# marker anywhere in a file's bytes, at any offset, in any of the paths
# given on the command line.
#
# What this CANNOT scan, named plainly rather than implied: a screenshot
# PNG's own rendered PIXELS -- an anti-aliased glyph rendering of the
# marker string is image data, not a text copy of the string, and no
# grep-based check can read glyphs back into text. This gap is not papered
# over here; it is closed structurally instead, the same way Reed's #585
# rescope names it closed for the real key: the marker is seeded directly
# by `seed_journey_fixture.rs` (never typed into `NewProviderModal.svelte`'s
# plaintext `type="text"` API-key field by anything this repo drives), and
# the one card that renders a connected provider's key at all
# (`ai/connections.rs`'s `mask_secret`) only ever shows a masked prefix/
# suffix with the middle replaced by bullets -- never the literal marker,
# rendered or otherwise. A screenshot of that masked card is scanned by
# this script like any other PNG (catching an accidental regression in
# `mask_secret` itself, which would put the literal text back in the DOM
# and therefore in the PNG's text-scannable bytes) but this script makes
# no claim beyond that.
#
# This script does not decide WHAT gets scanned -- that is the caller's
# job (a CI workflow step, or a human running it by hand against a
# directory of logs/screenshots/a downloaded artifact). It only decides
# WHETHER the marker is present in whatever paths it's given. See
# .github/workflows/leak-scan-proof.yml for the real set of paths (every
# per-journey-equivalent log, the Playwright HTML report, every
# screenshot, and -- run a second time, after actions/download-artifact --
# the literal bytes of every uploaded artifact) and the explicit sentence
# where that workflow states what it uploads vs. what it doesn't.
#
# --required vs. --optional: a missing path means one of two different
# things, and this script tells them apart rather than treating every
# miss the same way (the bug this correction fixes -- see below).
#   --required <path> [path ...]  A path the caller expects to exist by
#     the time this script runs, because some earlier step was supposed
#     to produce it (a log file opened with `>` before a command runs, a
#     screenshot a Playwright spec is supposed to have written). Missing
#     here means that step never ran, or failed before writing it -- a
#     real failure, named, not "nothing to leak." Treating a never-ran
#     step as a pass is how a scan reports health it never actually
#     checked -- same family as #598's "empty is not zero" lesson,
#     applied to presence instead of count.
#   --optional <path> [path ...]  A path the caller already knows may
#     legitimately not exist even on a fully successful run (today, only
#     `e2e/playwright-report/`, which the workflow's own
#     `leak-scan-playwright-report` upload step already marks
#     `if-no-files-found: warn`, not `error` -- this script mirrors that
#     existing distinction rather than inventing a new one). Missing here
#     really is "nothing to leak," exactly as originally documented.
# At least one --required path is mandatory (a scan asserting nothing is
# not a scan); --optional may be omitted.
#
# Usage: assert-no-key-leak.sh --required <path> [path ...] [--optional <path> [path ...]]
#   Each path may be a file or a directory (scanned recursively). The
#   self-test above runs regardless of either list, using its own
#   isolated scratch directory, never a path given here.
# Exit: 0 if the self-test detects its own forged marker AND every
# --required path exists AND the real scan finds zero hits across every
# given path; 1 otherwise (self-test couldn't observe its own leak --
# vacuous, refuses to proceed; a --required path is missing -- named,
# with the reason; or the real scan found at least one hit -- named, with
# the offending file(s) printed).
# =============================================================================
set -euo pipefail
trap 'echo "❌ assert-no-key-leak.sh died at line ${LINENO}: ${BASH_COMMAND}" >&2' ERR

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
MARKER_FILE="${SCRIPT_DIR}/leak-scan-marker.txt"

if [ ! -f "$MARKER_FILE" ]; then
  echo "❌ assert-no-key-leak.sh: marker file not found at ${MARKER_FILE}" >&2
  exit 1
fi
# Strip a trailing newline the same way seed_journey_fixture.rs's
# `.trim()` does, so both sides scan/seed the exact same literal.
MARKER="$(cat "$MARKER_FILE")"
if [ -z "$MARKER" ]; then
  echo "❌ assert-no-key-leak.sh: ${MARKER_FILE} is empty -- refusing to run a scan for an empty string (would match everything)" >&2
  exit 1
fi

# Returns 0 (found) if $MARKER appears anywhere in the bytes of any file
# under $1 (file or directory, recursive). `-a`/`--binary-files=text`:
# treat every file as text for matching purposes, so a PNG's raw bytes are
# searched the same way a .log/.html file's bytes are -- see this script's
# own header for exactly what that does and does not prove for an image.
# `-l`: print only matching file names (not every match), fed to the
# caller for a named report. `-I`: skip anything git has marked binary-
# diffable-as-binary in .gitattributes, which is irrelevant here (this
# scans a working tree of CI-produced output, not a git diff) -- NOT
# passed, deliberately, so nothing is silently excluded.
#
# ALWAYS returns 0 (prints hit file names, or nothing) -- deliberately,
# per this repo's own repeated lesson about a bare assignment dying
# silently under `set -e`/`pipefail` the moment a called command's exit
# code means "nothing found" rather than "this failed"
# (`daemon_count()`'s `pgrep` miss, `docs/spec/testing.md` §25.13 rule 24's
# correction history). The real signal here is always the STRING this
# function prints (empty = no hits), never its own exit code -- every
# caller below reads it that way.
#
# Existence of $1 is NOT this function's job -- a missing path means
# different things depending on whether the caller marked it --required
# or --optional (see this script's own header), a decision this function
# has no way to make for itself. Every call site below checks existence
# first and decides what a miss means BEFORE ever calling this.
scan_dir_for_marker() {
  local target="$1"
  grep -r -a -l -F -- "$MARKER" "$target" 2>/dev/null || true
}

# ---------------------------------------------------------------------------
# Self-test: this check must be able to FAIL, not just report success.
# Isolated scratch dir -- never one of the real paths given on the command
# line, so the forge/reap below can never collide with or clobber real CI
# output.
# ---------------------------------------------------------------------------
SELF_TEST_DIR="$(mktemp -d "${TMPDIR:-/tmp}/leak-scan-self-test.XXXXXX")"
cleanup_self_test() {
  rm -rf "$SELF_TEST_DIR"
}
trap cleanup_self_test EXIT

echo "=== self-test: this check must be able to FAIL, not just report success ==="
echo "this is a forged leak for the self-test only: ${MARKER}" > "${SELF_TEST_DIR}/forged.log"

self_test_hits="$(scan_dir_for_marker "$SELF_TEST_DIR")"
if [ -z "$self_test_hits" ]; then
  echo "❌ self-test: planting the marker in ${SELF_TEST_DIR}/forged.log did not get detected. This check's own detection mechanism cannot see a real positive case either -- it is not a check." >&2
  exit 1
fi
echo "✅ self-test: the forged marker WAS detected (in: ${self_test_hits}) -- this check can fail."

cleanup_self_test
trap - EXIT

# ---------------------------------------------------------------------------
# Real scan. Paths arrive in two groups, `--required`/`--optional`, so a
# missing path can be told apart as "the step that should have produced
# this never ran" (a failure, named) vs. "this one was never guaranteed
# to exist" (not a failure) -- see this script's own header.
# ---------------------------------------------------------------------------
required_paths=()
optional_paths=()
current_list="required_paths"
saw_flag=0
for arg in "$@"; do
  case "$arg" in
    --required)
      current_list="required_paths"
      saw_flag=1
      ;;
    --optional)
      current_list="optional_paths"
      saw_flag=1
      ;;
    *)
      if [ "$current_list" = "required_paths" ]; then
        required_paths+=("$arg")
      else
        optional_paths+=("$arg")
      fi
      ;;
  esac
done

if [ "$saw_flag" -eq 0 ] || [ "${#required_paths[@]}" -eq 0 ]; then
  echo "❌ assert-no-key-leak.sh: no --required path(s) given -- usage: assert-no-key-leak.sh --required <path> [path ...] [--optional <path> [path ...]]. A scan with nothing it insists on covering is not a scan." >&2
  exit 1
fi

total_paths=$(( ${#required_paths[@]} + ${#optional_paths[@]} ))
echo "=== real scan: zero hits required across ${total_paths} path(s) (${#required_paths[@]} required, ${#optional_paths[@]} optional) ==="

missing_required=()
all_hits=""

for path in "${required_paths[@]}"; do
  echo "--- scanning (required): ${path} ---"
  if [ ! -e "$path" ]; then
    missing_required+=("$path")
    continue
  fi
  hits="$(scan_dir_for_marker "$path")"
  if [ -n "$hits" ]; then
    all_hits="${all_hits}${hits}"$'\n'
  fi
done

# Guarded with a length check before expanding -- an empty array
# expanded as "${arr[@]}" under `set -u` is treated as an unbound
# variable by some shells (observed directly: bash 3.2, still macOS's
# /bin/bash), even though the array itself was declared. --optional is
# legitimately omittable, so this path must not depend on which bash
# happens to run it.
if [ "${#optional_paths[@]}" -gt 0 ]; then
  for path in "${optional_paths[@]}"; do
    echo "--- scanning (optional): ${path} ---"
    if [ ! -e "$path" ]; then
      echo "    (optional path does not exist -- nothing to scan, not a failure)"
      continue
    fi
    hits="$(scan_dir_for_marker "$path")"
    if [ -n "$hits" ]; then
      all_hits="${all_hits}${hits}"$'\n'
    fi
  done
fi

if [ "${#missing_required[@]}" -gt 0 ]; then
  echo "❌ assert-no-key-leak.sh FAIL -- required path(s) missing. A required path is missing because the step that was supposed to produce it never ran, or failed before writing it -- this scan never actually covered that content, so it cannot report zero hits as meaningful. Missing:" >&2
  printf '  %s\n' "${missing_required[@]}" >&2
  exit 1
fi

if [ -n "$all_hits" ]; then
  echo "❌ assert-no-key-leak.sh FAIL -- the anthropic-connected seed fixture's marker key was found in:" >&2
  printf '%s\n' "$all_hits" >&2
  echo "This marker is never sent over the network and is only ever seeded straight to the OS keychain -- a hit here means it leaked into rendered/logged output, which is exactly the failure this check exists to catch." >&2
  exit 1
fi
echo "✅ assert-no-key-leak.sh PASS -- zero hits across ${total_paths} path(s) (${#required_paths[@]} required, all present; ${#optional_paths[@]} optional)."
