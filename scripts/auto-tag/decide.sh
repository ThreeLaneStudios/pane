#!/usr/bin/env bash
# =============================================================================
# decide.sh: is this push to main a version bump, and which dev tag would it
# get? (pane #713, PR 1: the dry-run.) Offline except one tag lookup.
# =============================================================================
# Judges the whole push, TIP against BASE (scope Amendment 1), never TIP
# against its first parent: on a rebase push of a feature commit then a bump
# commit, TIP's first parent is the feature commit, so a first-parent diff
# would show only the five bump files and let the feature ride into a signed
# build. For a merge-button push the two agree.
#
# TIP is tagged only if all of these hold, checked in this order:
#   1. BASE is not all zeros, is present in the checkout, the checkout is not
#      shallow, and BASE is an ancestor of TIP.
#   2. Every commit in BASE..TIP has one or two parents, and there is at
#      least one.
#   3. git diff --name-only BASE TIP is exactly the files in the checkout's
#      scripts/ci-guards/bump-allowlist.sh (sourced, never copied).
#   4. The package.json version at TIP differs from BASE.
#   5. The checkout's own scripts/check-version-parity.sh passes at TIP.
#   6. The TIP version matches ^[0-9]+\.[0-9]+\.[0-9]+$ before it is put in
#      a tag name or a command.
#   7. Tag vX.Y.Z-dev is not on REMOTE (git ls-remote).
# A failed rule in 1 to 5 is a no-op ("not a bump: <reason>", exit 0). Tag
# exists is a clean no-op (exit 0). A malformed version (6), and anything
# unexpected (bad arguments, a checkout that is not TIP, a remote that cannot
# be read), is a failing run (exit 1) with a plain reason, so it shows red.
#
# Usage: decide.sh REPO_DIR TIP BASE REMOTE
#   REPO_DIR  root of a full (not shallow) clone with TIP checked out, clean
#   TIP, BASE 40-character lowercase hex SHAs (BASE may be all zeros)
#   REMOTE    remote name, URL, or path for the tag lookup
# Output: one line on stdout, also appended to $GITHUB_STEP_SUMMARY when set.
#   On exit 0, $GITHUB_OUTPUT (when set) gets tag=true or tag=false, and on
#   true also version=X.Y.Z and tip=<sha>. On exit 1 it gets nothing.
# This script creates no tag.
#
# Every rule is a function named check_*; scripts/tests/auto-tag/run-tests.sh
# switches each off in turn to prove the tests catch its absence.
# =============================================================================
set -euo pipefail

ZERO=0000000000000000000000000000000000000000
HEX40='^[0-9a-f]{40}$'
VERSION_RE='^[0-9]+\.[0-9]+\.[0-9]+$'

TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT

log() { echo "[AUTO-TAG] $1" >&2; }
summary() {
  if [ -n "${GITHUB_STEP_SUMMARY:-}" ]; then echo "$1" >>"$GITHUB_STEP_SUMMARY"; fi
}
outputs() {
  if [ -n "${GITHUB_OUTPUT:-}" ]; then printf '%s\n' "$@" >>"$GITHUB_OUTPUT"; fi
}
# A no-op: report the reason, write the explicit tag=false, stop with success.
skip() {
  echo "$1"
  summary "$1"
  outputs "tag=false"
  exit 0
}
not_a_bump() { skip "not a bump: $1"; }
# A failure: report the reason, write no outputs, stop red.
fail() {
  echo "error: $1" >&2
  summary "error: $1"
  exit 1
}

g() { git -C "$REPO" "$@"; }

check_args() {
  [ "$#" -eq 4 ] || fail "usage: decide.sh REPO_DIR TIP BASE REMOTE (got $# arguments)"
  [[ "$2" =~ $HEX40 ]] || fail "TIP is not a 40-character lowercase hex SHA"
  [[ "$3" =~ $HEX40 ]] || fail "BASE is not a 40-character lowercase hex SHA"
  [ -n "$4" ] && [ "${4#-}" = "$4" ] || fail "REMOTE is empty or starts with '-'"
  [ -d "$1" ] || fail "REPO_DIR $1 is not a directory"
  local top
  top="$(git -C "$1" rev-parse --show-toplevel 2>/dev/null)" || fail "REPO_DIR $1 is not a git work tree"
  [ "$top" = "$(cd "$1" && pwd -P)" ] || fail "REPO_DIR $1 is not the root of its git work tree"
}

check_head_is_tip() {
  local head
  head="$(g rev-parse --verify -q HEAD)" || fail "checkout HEAD is not TIP (HEAD does not resolve)"
  [ "$head" = "$TIP" ] || fail "checkout HEAD is not TIP (HEAD is $head), so the files read would not be TIP's"
}

check_tree_clean() {
  local rc=0
  g diff --quiet HEAD -- || rc=$?
  [ "$rc" -eq 0 ] && return 0
  [ "$rc" -eq 1 ] && fail "working tree has changes against TIP, so the files read would not be TIP's"
  fail "could not compare the working tree with TIP (git diff exit $rc)"
}

check_base_not_zero() {
  [ "$BASE" != "$ZERO" ] || not_a_bump "BASE is all zeros (no previous commit to compare against)"
}

check_base_present() {
  g cat-file -e "$BASE^{commit}" 2>/dev/null || not_a_bump "BASE is not present in this checkout ($BASE); never guess"
}

check_not_shallow() {
  local shallow
  shallow="$(g rev-parse --is-shallow-repository)" || fail "could not tell whether the checkout is shallow"
  [ "$shallow" = "false" ] || not_a_bump "the checkout is shallow, so BASE..TIP cannot be judged whole"
}

check_base_ancestor() {
  local rc=0
  g merge-base --is-ancestor "$BASE" "$TIP" || rc=$?
  [ "$rc" -eq 0 ] && return 0
  [ "$rc" -eq 1 ] && not_a_bump "BASE is not an ancestor of TIP (a force-push?); never guess"
  fail "could not check whether BASE is an ancestor of TIP (git exit $rc)"
}

check_parent_counts() {
  g rev-list --parents "$BASE..$TIP" >"$TMP/revs" || fail "could not list the commits in BASE..TIP"
  [ -s "$TMP/revs" ] || not_a_bump "the push has no new commits (BASE equals TIP)"
  local -a parts
  local n
  while read -r -a parts; do
    n=$((${#parts[@]} - 1))
    if [ "$n" -lt 1 ] || [ "$n" -gt 2 ]; then
      not_a_bump "commit ${parts[0]} has $n parents (only one or two are allowed)"
    fi
  done <"$TMP/revs"
}

check_files_exact() {
  local allow="$REPO/scripts/ci-guards/bump-allowlist.sh"
  [ -f "$allow" ] || fail "scripts/ci-guards/bump-allowlist.sh is missing at TIP"
  EXPECTED_FILES=()
  # shellcheck source=scripts/ci-guards/bump-allowlist.sh
  source "$allow"
  [ "${#EXPECTED_FILES[@]}" -gt 0 ] || fail "bump-allowlist.sh defines no EXPECTED_FILES"
  # NUL-separated and no rename detection: a rename shows both paths, and an
  # odd file name cannot pose as several allowlist lines.
  g diff --name-only --no-renames -z "$BASE" "$TIP" >"$TMP/changed" || fail "could not diff BASE against TIP"
  local -a changed=()
  mapfile -d '' -t changed <"$TMP/changed"
  local f e found outside=0
  for f in "${changed[@]}"; do
    found=no
    for e in "${EXPECTED_FILES[@]}"; do [ "$f" = "$e" ] && found=yes; done
    [ "$found" = yes ] || outside=$((outside + 1))
  done
  if [ "$outside" -ne 0 ] || [ "${#changed[@]}" -ne "${#EXPECTED_FILES[@]}" ]; then
    not_a_bump "changed files are not exactly the bump files (${#changed[@]} changed, $outside outside the ${#EXPECTED_FILES[@]}-file bump allowlist)"
  fi
}

# Prints the package.json "version" at a commit followed by '|', so command
# substitution cannot strip a trailing newline from a hostile value.
version_at() {
  g show "$1:package.json" 2>/dev/null | python3 -I -c '
import json, sys
d = json.load(sys.stdin)
v = d.get("version") if isinstance(d, dict) else None
if not isinstance(v, str):
    sys.exit(1)
sys.stdout.write(v + "|")
'
}

check_version_changed() {
  local raw
  raw="$(version_at "$TIP")" || fail "could not read a string version from package.json at TIP"
  TIP_VERSION="${raw%|}"
  raw="$(version_at "$BASE")" || fail "could not read a string version from package.json at BASE"
  [ "$TIP_VERSION" != "${raw%|}" ] || not_a_bump "package.json version unchanged between BASE and TIP"
}

check_parity() {
  local parity="$REPO/scripts/check-version-parity.sh"
  [ -f "$parity" ] || fail "scripts/check-version-parity.sh is missing at TIP"
  if ! (cd "$REPO" && bash scripts/check-version-parity.sh) >"$TMP/parity" 2>&1; then
    sed 's/^/[AUTO-TAG]   parity: /' "$TMP/parity" >&2
    not_a_bump "version parity fails at TIP (scripts/check-version-parity.sh)"
  fi
}

check_version_format() {
  [[ "$TIP_VERSION" =~ $VERSION_RE ]] || fail "package.json version at TIP $(printf '%q' "$TIP_VERSION") is not X.Y.Z"
}

check_tag_absent() {
  local rc=0
  g ls-remote --exit-code --tags "$REMOTE" "refs/tags/$TAG" >/dev/null 2>"$TMP/lsremote" || rc=$?
  [ "$rc" -eq 2 ] && return 0
  [ "$rc" -eq 0 ] && skip "no-op: $TAG already exists on the remote, nothing to tag"
  sed 's/^/[AUTO-TAG]   ls-remote: /' "$TMP/lsremote" >&2
  fail "could not list tags on the remote (git ls-remote exit $rc)"
}

check_args "$@"
REPO="$1"
TIP="$2"
BASE="$3"
REMOTE="$4"
TIP_VERSION=""
log "Deciding: TIP=$TIP BASE=$BASE"

check_head_is_tip
check_tree_clean
check_base_not_zero
check_base_present
check_not_shallow
check_base_ancestor
check_parent_counts
check_files_exact
check_version_changed
check_parity
check_version_format
TAG="v${TIP_VERSION}-dev"
check_tag_absent

echo "would tag $TAG on $TIP"
summary "would tag $TAG on $TIP"
outputs "tag=true" "version=$TIP_VERSION" "tip=$TIP"
log "Decided: would tag $TAG on $TIP (dry-run, no tag created)"
