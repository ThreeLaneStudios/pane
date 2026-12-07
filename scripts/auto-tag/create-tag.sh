#!/usr/bin/env bash
# =============================================================================
# create-tag.sh: create the annotated dev tag vX.Y.Z-dev on one commit through
# the GitHub REST API (pane #713, PR 2).
# =============================================================================
# Two calls, in this order, both POST:
#   1. POST $API_URL/repos/$REPO/git/tags: an annotated tag object named TAG,
#      pointing at commit SHA, whose message is the tag name (as the earlier
#      hand-made dev tags). No tagger is sent, so GitHub records the owner of
#      the token (the Pane Tagger app).
#   2. POST $API_URL/repos/$REPO/git/refs: refs/tags/$TAG pointing at that
#      tag object.
# A ref that already exists (HTTP 422 "Reference already exists") is a clean
# no-op, exit 0 with a plain message. The script has no call that could move,
# update, or remove a tag. Anything else (bad input, curl failure, any other
# status) exits 1 with a plain reason.
#
# Inputs, all from the environment, all checked before any call:
#   API_URL   https://host[/path] with no trailing slash, or
#             http://127.0.0.1:PORT (the offline tests' fake API only)
#   REPO      owner/name
#   TAG       vX.Y.Z-dev
#   SHA       40-character lowercase hex commit SHA
#   GH_TOKEN  the token. It reaches curl only on stdin, as a config line, so
#             it is never in a command's arguments, and it is never printed.
# Output: one line on stdout, also appended to $GITHUB_STEP_SUMMARY when set.
#
# Tests: scripts/tests/auto-tag/run-tests.sh (parts 4 and 5) run this against
# a fake API and switch each rule off in turn to prove the tests catch it.
# =============================================================================
set -euo pipefail

TAG_RE='^v[0-9]+\.[0-9]+\.[0-9]+-dev$'
SHA_RE='^[0-9a-f]{40}$'
REPO_RE='^[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+$'
API_RE='^(https://[A-Za-z0-9.-]+(:[0-9]+)?(/[A-Za-z0-9._-]+)*|http://127\.0\.0\.1:[0-9]+)$'
TOKEN_RE='^[A-Za-z0-9_.-]+$'

TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT

log() { echo "[AUTO-TAG] $1" >&2; }
summary() {
  if [ -n "${GITHUB_STEP_SUMMARY:-}" ]; then echo "$1" >>"$GITHUB_STEP_SUMMARY"; fi
}
report() {
  echo "$1"
  summary "$1"
}
fail() {
  echo "error: $1" >&2
  summary "error: $1"
  exit 1
}

check_api_url() {
  [[ "${API_URL:-}" =~ $API_RE ]] || fail "API_URL is not https://host[/path] (no trailing slash): $(printf '%q' "${API_URL:-}")"
}

check_repo() {
  [[ "${REPO:-}" =~ $REPO_RE ]] || fail "REPO is not owner/name: $(printf '%q' "${REPO:-}")"
  local owner="${REPO%%/*}" name="${REPO#*/}"
  case "$owner/$name" in
    ./* | ../* | */. | */..) fail "REPO is not owner/name: $(printf '%q' "$REPO")" ;;
  esac
}

check_tag() {
  [[ "${TAG:-}" =~ $TAG_RE ]] || fail "TAG is not vX.Y.Z-dev: $(printf '%q' "${TAG:-}")"
}

check_sha() {
  [[ "${SHA:-}" =~ $SHA_RE ]] || fail "SHA is not a 40-character lowercase hex commit SHA: $(printf '%q' "${SHA:-}")"
}

# Never prints the value, only what is wrong with it.
check_token() {
  [ -n "${GH_TOKEN:-}" ] || fail "GH_TOKEN is empty (was the app token minted?)"
  [[ "$GH_TOKEN" =~ $TOKEN_RE ]] || fail "GH_TOKEN has characters a GitHub token never has"
}

# api ENDPOINT BODY_FILE: POST BODY_FILE to $API_URL/repos/$REPO/ENDPOINT.
# Sets STATUS to the HTTP status and leaves the answer in $TMP/answer.json.
api() {
  local rc=0
  rm -f "$TMP/answer.json"
  STATUS="$(printf 'header = "Authorization: Bearer %s"\n' "$GH_TOKEN" |
    curl --silent --show-error --max-time 30 --config - \
      -X POST \
      -H "Accept: application/vnd.github+json" \
      -H "X-GitHub-Api-Version: 2022-11-28" \
      -H "Content-Type: application/json" \
      --data-binary "@$2" \
      -o "$TMP/answer.json" -w '%{http_code}' \
      "$API_URL/repos/$REPO/$1" 2>"$TMP/curl-err.txt")" || rc=$?
  if [ "$rc" -ne 0 ]; then
    sed 's/^/[AUTO-TAG]   curl: /' "$TMP/curl-err.txt" >&2
    fail "could not reach the GitHub API for $1 (curl exit $rc)"
  fi
}

# field NAME [SUB]: a string field of the last answer, printable ASCII only,
# at most 200 characters; empty if absent.
field() {
  python3 -I -c '
import json, sys
try:
    d = json.load(open(sys.argv[1]))
except (OSError, ValueError):
    d = None
for key in sys.argv[2:]:
    d = d.get(key) if isinstance(d, dict) else None
s = d if isinstance(d, str) else ""
sys.stdout.write("".join(c for c in s if " " <= c <= "~")[:200])
' "$TMP/answer.json" "$@"
}

check_api_url
check_repo
check_tag
check_sha
check_token
log "Creating annotated tag $TAG on $SHA in $REPO"

printf '{"tag":"%s","message":"%s\\n","object":"%s","type":"commit"}' "$TAG" "$TAG" "$SHA" >"$TMP/tag.json"
api git/tags "$TMP/tag.json"
[ "$STATUS" = 201 ] || fail "creating the tag object for $TAG failed: HTTP $STATUS $(field message)"
TAG_OBJECT="$(field sha)"
[[ "$TAG_OBJECT" =~ $SHA_RE ]] || fail "the tag object answer has no 40-character sha"
POINTS_AT="$(field object sha)"
[ "$POINTS_AT" = "$SHA" ] || fail "the tag object $TAG_OBJECT does not point at $SHA"
log "Tag object $TAG_OBJECT created"

printf '{"ref":"refs/tags/%s","sha":"%s"}' "$TAG" "$TAG_OBJECT" >"$TMP/ref.json"
api git/refs "$TMP/ref.json"
if [ "$STATUS" = 201 ]; then
  report "tagged $TAG on $SHA (annotated tag object $TAG_OBJECT)"
  log "Created refs/tags/$TAG"
  exit 0
fi
MESSAGE="$(field message)"
if [ "$STATUS" = 422 ] && [ "$MESSAGE" = "Reference already exists" ]; then
  report "no-op: $TAG already exists; it was not moved"
  exit 0
fi
fail "creating refs/tags/$TAG failed: HTTP $STATUS $MESSAGE"
