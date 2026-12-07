#!/usr/bin/env bash
# =============================================================================
# auto-tag tests (pane #713: the decision, PR 1, and the tag step, PR 2)
# =============================================================================
# Five parts:
#   1. The decision table. scripts/auto-tag/decide.sh is run against throwaway
#      git repos built in a temp dir, each judged TIP against BASE (scope
#      Amendment 1), with a throwaway bare repo as the remote for the
#      tag-exists lookup. Each row names the exit code (0 decided, 1 error),
#      text that stdout AND the step summary must contain, and the explicit
#      signal written to GITHUB_OUTPUT (tag=true, tag=false, or nothing on an
#      error).
#   2. Proof the table can fail: it is run against an always-yes stub, an
#      always-no stub, and one copy of decide.sh per rule with that rule
#      switched off. Each run must fail.
#   3. test_workflow.py parses .github/workflows/auto-tag-dev.yml, and is
#      itself shown to fail on mutated copies of the workflow.
#   4. The tag table. scripts/auto-tag/create-tag.sh is run against a fake
#      GitHub API on 127.0.0.1 (fake_api.py), with `curl` wrapped by a shim
#      that records its arguments. Each row names the exit code, text that
#      stdout AND the step summary must contain, and the exact calls the API
#      saw (method, path, auth, body). The token must never appear in the
#      output, the summary, or curl's arguments.
#   5. Proof the tag table can fail: an always-yes stub, and one mutant of
#      create-tag.sh per rule. Each run must fail. A static check that
#      create-tag.sh has no call that could move or delete a tag is shown to
#      fail on a copy that has one.
#
# The fixture repos carry the checkout's own bump-allowlist.sh,
# check-version-parity.sh, and lib/cargo-lock-version.sh, so the table runs
# the real allowlist and the real parity check, never copies of their rules.
#
# Run: bash scripts/tests/auto-tag/run-tests.sh
# Internal: DECIDE_UNDER_TEST=/path/to/decide.sh bash run-tests.sh --table-only
#           runs part 1 only, against another script.
#           CREATE_TAG_UNDER_TEST=/path/to/create-tag.sh bash run-tests.sh
#           --tag-table-only runs part 4 only, against another script.
# =============================================================================
set -uo pipefail

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
REPO_ROOT="$(cd "$SCRIPT_DIR/../../.." && pwd)"
REAL_DECIDE="$REPO_ROOT/scripts/auto-tag/decide.sh"
DECIDE="${DECIDE_UNDER_TEST:-$REAL_DECIDE}"
WORKFLOW="$REPO_ROOT/.github/workflows/auto-tag-dev.yml"
REAL_CREATE_TAG="$REPO_ROOT/scripts/auto-tag/create-tag.sh"
CREATE_TAG="${CREATE_TAG_UNDER_TEST:-$REAL_CREATE_TAG}"
MODE="${1:-all}"

WORK="$(mktemp -d)"
API_PID=""
cleanup() {
  if [ -n "$API_PID" ]; then kill "$API_PID" 2>/dev/null; wait "$API_PID" 2>/dev/null; fi
  rm -rf "$WORK"
}
trap cleanup EXIT

PASS=0
FAIL=0
ok()  { echo "  PASS: $1"; PASS=$((PASS + 1)); }
bad() { echo "  FAIL: $1"; FAIL=$((FAIL + 1)); }

# Fixture git runs with no user or system config, so a developer's own
# settings (signing, hooks, default branch) cannot change a result.
export GIT_CONFIG_GLOBAL=/dev/null GIT_CONFIG_NOSYSTEM=1
export GIT_AUTHOR_NAME=fixture GIT_AUTHOR_EMAIL=fixture@example.invalid
export GIT_COMMITTER_NAME=fixture GIT_COMMITTER_EMAIL=fixture@example.invalid
ZERO=0000000000000000000000000000000000000000

# The fixture bumps exactly these files. If the allowlist ever changes, this
# says so plainly instead of every row failing for an unclear reason.
# shellcheck source=scripts/ci-guards/bump-allowlist.sh
source "$REPO_ROOT/scripts/ci-guards/bump-allowlist.sh"
FIXTURE_BUMPS="CHANGELOG.md package.json src-tauri/Cargo.lock src-tauri/Cargo.toml src-tauri/tauri.conf.json"
if [ "$(printf '%s\n' "${EXPECTED_FILES[@]}" | sort | tr '\n' ' ' | sed 's/ $//')" != "$FIXTURE_BUMPS" ]; then
  echo "bump-allowlist.sh no longer lists the five files this fixture bumps; update write_bump in this file"
  exit 1
fi

# ---------------------------------------------------------------------------
# Fixture helpers
# ---------------------------------------------------------------------------
g() { git -C "$R" "$@"; }

write_versions() { # VER [LOCK_VER]
  local v="$1" lv="${2:-$1}"
  printf '{\n  "name": "pane",\n  "private": true,\n  "version": "%s"\n}\n' "$v" >"$R/package.json"
  printf '[package]\nname = "pane"\nversion = "%s"\n' "$v" >"$R/src-tauri/Cargo.toml"
  printf '{\n  "productName": "Pane",\n  "version": "%s"\n}\n' "$v" >"$R/src-tauri/tauri.conf.json"
  printf '# fixture lock\nversion = 4\n\n[[package]]\nname = "pane"\nversion = "%s"\n' "$lv" >"$R/src-tauri/Cargo.lock"
}

write_bump() { # VER: the five allowlist files, nothing else
  write_versions "$1"
  printf -- '- %s\n' "$1" >>"$R/CHANGELOG.md"
}

commit_all() { # MESSAGE -> prints the new commit
  g add -A && g commit -q -m "$1" && g rev-parse HEAD
}

# A repo with one commit at 1.0.92 holding the real guard scripts. Sets R and
# BASE. The remote is a fresh empty bare repo (REMOTE).
new_repo() { # NAME
  R="$WORK/$1"
  mkdir -p "$R/src-tauri" "$R/src" "$R/scripts/ci-guards" "$R/scripts/lib"
  git init -q -b main "$R"
  cp "$REPO_ROOT/scripts/ci-guards/bump-allowlist.sh" "$R/scripts/ci-guards/"
  cp "$REPO_ROOT/scripts/check-version-parity.sh" "$R/scripts/"
  cp "$REPO_ROOT/scripts/lib/cargo-lock-version.sh" "$R/scripts/lib/"
  write_versions 1.0.92
  printf '# Changelog\n' >"$R/CHANGELOG.md"
  printf 'export const x = 1;\n' >"$R/src/app.ts"
  BASE="$(commit_all "initial at 1.0.92")"
  REMOTE="$WORK/$1-remote.git"
  git init -q --bare "$REMOTE"
}

# ---------------------------------------------------------------------------
# Running one row
# ---------------------------------------------------------------------------
# run_case NAME WANT_EXIT WANT_TAG NEEDLE ARGS...
#   ARGS are passed to decide.sh as given (normally REPO TIP BASE REMOTE).
#   WANT_TAG: true, false, or none (an error writes no outputs)
run_case() {
  local name="$1" want_exit="$2" want_tag="$3" needle="$4"
  local out="$WORK/out.txt" gho="$WORK/gho.txt" sum="$WORK/sum.txt"
  : >"$gho"; : >"$sum"
  shift 4
  GITHUB_OUTPUT="$gho" GITHUB_STEP_SUMMARY="$sum" bash "$DECIDE" "$@" >"$out" 2>&1
  local got=$? verdict=ok
  [ "$got" -eq "$want_exit" ] || verdict="exit $got, wanted $want_exit"
  if [ "$verdict" = ok ] && ! grep -qF -- "$needle" "$out"; then verdict="output lacks '$needle'"; fi
  if [ "$verdict" = ok ] && ! grep -qF -- "$needle" "$sum"; then verdict="step summary lacks '$needle'"; fi
  local signal=none
  if grep -qxF 'tag=true' "$gho"; then signal=true; elif grep -qxF 'tag=false' "$gho"; then signal=false; fi
  if [ "$verdict" = ok ] && [ "$signal" != "$want_tag" ]; then verdict="tag signal '$signal', wanted '$want_tag'"; fi
  if [ "$verdict" = ok ] && [ "$want_tag" = none ] && [ -s "$gho" ]; then verdict="wrote step outputs on an error"; fi
  if [ "$verdict" = ok ] && [ "$want_tag" = true ] && ! grep -qxE 'version=[0-9]+\.[0-9]+\.[0-9]+' "$gho"; then
    verdict="tag=true without a version=X.Y.Z output"
  fi
  if [ "$verdict" = ok ]; then ok "$name"; else bad "$name ($verdict)"; sed 's/^/       | /' "$out" | head -6; fi
}

# ---------------------------------------------------------------------------
# Part 1: the decision table
# ---------------------------------------------------------------------------
run_table() {
  local TIP S1 S2 ROOT OLD FEAT BUMPED_TREE

  # Two-parent merge, BASE is the first parent, exactly the five files.
  new_repo merge-five
  g checkout -q -b bump; write_bump 1.0.93; commit_all "bump" >/dev/null
  g checkout -q main; g merge -q --no-ff -m "Merge bump" bump; TIP="$(g rev-parse HEAD)"
  run_case "two-parent merge, five files: tags" 0 true "would tag v1.0.93-dev on $TIP" "$R" "$TIP" "$BASE" "$REMOTE"

  # The same TIP, but HEAD left at BASE: the files read would not be TIP's.
  g checkout -q --detach "$BASE"
  run_case "checkout HEAD is not TIP: error" 1 none "checkout HEAD is not TIP" "$R" "$TIP" "$BASE" "$REMOTE"
  g checkout -q main

  # The same TIP with an uncommitted edit: parity would read the edit.
  printf 'dirty\n' >>"$R/src-tauri/Cargo.toml"
  run_case "working tree differs from TIP: error" 1 none "working tree has changes" "$R" "$TIP" "$BASE" "$REMOTE"
  g checkout -q -- src-tauri/Cargo.toml

  # Shallow clone of that TIP: BASE is not there.
  git clone -q --depth 1 "file://$R" "$WORK/shallow-missing"
  run_case "BASE missing in a shallow clone: no-op" 0 false "BASE is not present" "$WORK/shallow-missing" "$TIP" "$BASE" "$REMOTE"

  # The remote cannot be read: fail closed, never guess the tag is absent.
  run_case "remote unreadable: error" 1 none "could not list tags" "$R" "$TIP" "$BASE" "$WORK/no-such-remote.git"

  # Arguments that are not 40-character hex.
  run_case "TIP not hex: error" 1 none "not a 40-character" "$R" "${TIP:0:12}" "$BASE" "$REMOTE"
  run_case "BASE not hex: error" 1 none "not a 40-character" "$R" "$TIP" "main" "$REMOTE"

  # Tag already on the remote: a clean no-op.
  local TAGGED="$WORK/merge-five-tagged.git"
  git clone -q --bare "$R" "$TAGGED"
  git -C "$TAGGED" tag v1.0.93-dev "$TIP"
  run_case "tag exists: no-op" 0 false "v1.0.93-dev already exists" "$R" "$TIP" "$BASE" "$TAGGED"

  # Two-parent merge plus one extra file.
  new_repo merge-extra
  g checkout -q -b bump; write_bump 1.0.93; printf 'export const x = 2;\n' >"$R/src/app.ts"; commit_all "bump plus feature" >/dev/null
  g checkout -q main; g merge -q --no-ff -m "Merge bump" bump; TIP="$(g rev-parse HEAD)"
  run_case "two-parent merge plus one extra file: no tag" 0 false "changed files are not exactly the bump files" "$R" "$TIP" "$BASE" "$REMOTE"

  # Three parents in range (built with plumbing for exact control).
  new_repo three-parents
  write_bump 1.0.93; g add -A; BUMPED_TREE="$(g write-tree)"; g reset -q --hard "$BASE"
  S1="$(g commit-tree "$(g rev-parse "$BASE^{tree}")" -p "$BASE" -m side1)"
  S2="$(g commit-tree "$(g rev-parse "$BASE^{tree}")" -p "$BASE" -m side2)"
  TIP="$(g commit-tree "$BUMPED_TREE" -p "$BASE" -p "$S1" -p "$S2" -m octopus)"
  g checkout -q --detach "$TIP"
  run_case "three parents in range: no tag" 0 false "has 3 parents" "$R" "$TIP" "$BASE" "$REMOTE"

  # A root commit (zero parents) in range.
  new_repo root-in-range
  write_bump 1.0.93; g add -A; BUMPED_TREE="$(g write-tree)"; g reset -q --hard "$BASE"
  ROOT="$(g commit-tree "$BUMPED_TREE" -m "unrelated root")"
  TIP="$(g commit-tree "$BUMPED_TREE" -p "$BASE" -p "$ROOT" -m "merge unrelated")"
  g checkout -q --detach "$TIP"
  run_case "root commit in range: no tag" 0 false "has 0 parents" "$R" "$TIP" "$BASE" "$REMOTE"

  # Squash-style single commit, five files.
  new_repo squash-five
  write_bump 1.0.93; TIP="$(commit_all "bump (#1)")"
  run_case "squash single commit, five files: tags" 0 true "would tag v1.0.93-dev on $TIP" "$R" "$TIP" "$BASE" "$REMOTE"
  run_case "BASE all zeros: no-op" 0 false "BASE is all zeros" "$R" "$TIP" "$ZERO" "$REMOTE"
  run_case "BASE equals TIP: no-op" 0 false "no new commits" "$R" "$TIP" "$TIP" "$REMOTE"

  # Shallow clone where BASE is present: still not judged.
  git clone -q --depth 2 "file://$R" "$WORK/shallow-present"
  run_case "shallow clone with BASE present: no-op" 0 false "shallow" "$WORK/shallow-present" "$TIP" "$BASE" "$REMOTE"

  # Squash-style commit with the five files plus one more.
  new_repo squash-six
  write_bump 1.0.93; printf 'export const x = 2;\n' >"$R/src/app.ts"; TIP="$(commit_all "bump plus feature")"
  run_case "five files plus one more: no tag" 0 false "changed files are not exactly the bump files" "$R" "$TIP" "$BASE" "$REMOTE"

  # Four of the five files (no CHANGELOG line).
  new_repo four-files
  write_versions 1.0.93; TIP="$(commit_all "bump without changelog")"
  run_case "four-file mismatch: no tag" 0 false "changed files are not exactly the bump files" "$R" "$TIP" "$BASE" "$REMOTE"

  # A feature push, no bump files.
  new_repo non-bump
  printf 'export const x = 2;\n' >"$R/src/app.ts"; TIP="$(commit_all "feature")"
  run_case "non-bump push: no tag" 0 false "changed files are not exactly the bump files" "$R" "$TIP" "$BASE" "$REMOTE"

  # The five files change but the version does not.
  new_repo version-same
  printf -- '- notes\n' >>"$R/CHANGELOG.md"
  printf '{\n  "name": "pane",\n  "private": true,\n  "description": "x",\n  "version": "1.0.92"\n}\n' >"$R/package.json"
  printf '[package]\nname = "pane"\nversion = "1.0.92"\nedition = "2021"\n' >"$R/src-tauri/Cargo.toml"
  printf '{\n  "productName": "Pane",\n  "identifier": "x",\n  "version": "1.0.92"\n}\n' >"$R/src-tauri/tauri.conf.json"
  printf '\n[[package]]\nname = "other"\nversion = "0.1.0"\n' >>"$R/src-tauri/Cargo.lock"
  TIP="$(commit_all "five files, same version")"
  run_case "version unchanged: no tag" 0 false "version unchanged" "$R" "$TIP" "$BASE" "$REMOTE"

  # The five files change, the version changes, but the lock stays behind.
  new_repo parity-fails
  write_versions 1.0.93 1.0.92; printf '\n[[package]]\nname = "other"\nversion = "0.1.0"\n' >>"$R/src-tauri/Cargo.lock"
  printf -- '- 1.0.93\n' >>"$R/CHANGELOG.md"; TIP="$(commit_all "bump with stale lock")"
  run_case "version parity fails at TIP: no tag" 0 false "version parity fails at TIP" "$R" "$TIP" "$BASE" "$REMOTE"

  # Malformed versions: a failing run, never a tag.
  local bad_v i=0
  for bad_v in "1.0.93-rc" "1.0" "v1.0.93" "1.0.93;x"; do
    i=$((i + 1))
    new_repo "malformed-$i"
    write_bump "$bad_v"; TIP="$(commit_all "bump to $bad_v")"
    run_case "version '$bad_v' refused: error" 1 none "is not X.Y.Z" "$R" "$TIP" "$BASE" "$REMOTE"
  done

  # Rebase push of one bump commit made on an older base.
  new_repo rebase-one
  OLD="$BASE"
  printf 'export const x = 2;\n' >"$R/src/app.ts"; BASE="$(commit_all "feature already on main")"
  g checkout -q -b bump "$OLD"; write_bump 1.0.93; commit_all "bump" >/dev/null
  g rebase -q main; TIP="$(g rev-parse HEAD)"
  run_case "rebase push of one bump commit: tags" 0 true "would tag v1.0.93-dev on $TIP" "$R" "$TIP" "$BASE" "$REMOTE"

  # Rebase push of a feature commit then a bump commit: BASE is two back, and
  # TIP against its first parent would show only the five files.
  new_repo rebase-feature-bump
  printf 'export const x = 2;\n' >"$R/src/app.ts"; FEAT="$(commit_all "feature")"
  write_bump 1.0.93; TIP="$(commit_all "bump")"
  if [ "$(g diff --name-only "$FEAT" "$TIP" | wc -l)" -ne 5 ]; then bad "fixture: TIP against its first parent should show five files"; fi
  run_case "rebase push of feature then bump: no tag" 0 false "changed files are not exactly the bump files" "$R" "$TIP" "$BASE" "$REMOTE"

  # BASE not an ancestor of TIP (a force-push).
  new_repo not-ancestor
  g checkout -q -b old-line; printf 'export const x = 3;\n' >"$R/src/app.ts"; S1="$(commit_all "lost commit")"
  g checkout -q main; write_bump 1.0.93; TIP="$(commit_all "bump")"
  run_case "BASE not an ancestor of TIP: no-op" 0 false "BASE is not an ancestor of TIP" "$R" "$TIP" "$S1" "$REMOTE"

  # Wrong argument count.
  run_case "missing arguments: error" 1 none "usage:" "$R" "$TIP" "$BASE"
}

# ---------------------------------------------------------------------------
# Stubs and per-rule mutants of decide.sh (part 2)
# ---------------------------------------------------------------------------
write_stubs() {
  cat >"$WORK/stub-yes.sh" <<'EOF'
#!/usr/bin/env bash
# Always tags TIP with TIP's own package.json version.
v="$(git -C "$1" show "$2:package.json" | python3 -I -c 'import json,sys; print(json.load(sys.stdin)["version"])')"
line="would tag v$v-dev on $2"
echo "$line"; echo "$line" >>"$GITHUB_STEP_SUMMARY"
printf 'tag=true\nversion=%s\n' "$v" >>"$GITHUB_OUTPUT"
EOF
  cat >"$WORK/stub-no.sh" <<'EOF'
#!/usr/bin/env bash
# Never tags.
line="not a bump: stub"
echo "$line"; echo "$line" >>"$GITHUB_STEP_SUMMARY"
echo 'tag=false' >>"$GITHUB_OUTPUT"
EOF
}

# Every rule in decide.sh is a function named check_*. A mutant makes one of
# them return success at once, which switches that rule off.
RULES="check_args check_base_not_zero check_base_present check_not_shallow check_base_ancestor check_head_is_tip check_tree_clean check_parent_counts check_files_exact check_version_changed check_parity check_version_format check_tag_absent"

expect_table_fails() { # LABEL SCRIPT
  local out rc
  out="$(DECIDE_UNDER_TEST="$2" bash "$SCRIPT_DIR/run-tests.sh" --table-only 2>&1)"
  rc=$?
  if [ "$rc" -ne 0 ]; then
    ok "table rejects $1 (exit $rc, $(grep -c '  FAIL: ' <<<"$out") rows failed)"
  else
    bad "table accepts $1"
  fi
}

# ---------------------------------------------------------------------------
# Part 4: the tag table (create-tag.sh against a fake API)
# ---------------------------------------------------------------------------
# A fixture value, not a secret: it only ever reaches the fake API.
FAKE_TOKEN="ghs_fixtureTokenNotReal0123456789abcdef"
TAG_SHA="0123456789abcdef0123456789abcdef01234567"
TAG_OBJECT="89abcdef0123456789abcdef0123456789abcdef"
FAKE_REPO="ThreeLaneStudios/pane"

# Starts fake_api.py once, and puts a curl shim first on PATH that records
# every argument and then runs the real curl.
start_api() {
  local real_curl i
  real_curl="$(command -v curl)" || { bad "curl is not installed"; return 1; }
  mkdir -p "$WORK/shim"
  printf '#!/usr/bin/env bash\nprintf "%%s\\n" "$@" >>"%s"\nexec "%s" "$@"\n' "$WORK/curl-argv.txt" "$real_curl" >"$WORK/shim/curl"
  chmod +x "$WORK/shim/curl"
  printf '{"repo": "%s", "token": "%s"}\n' "$FAKE_REPO" "$FAKE_TOKEN" >"$WORK/api-scenario.json"
  python3 -I "$SCRIPT_DIR/fake_api.py" "$WORK/api-port" "$WORK/api-scenario.json" "$WORK/api-log.jsonl" &
  API_PID=$!
  # Readiness, not a fixed wait: the stub writes the port file once it listens.
  for i in $(seq 1 100); do
    [ -s "$WORK/api-port" ] && break
    kill -0 "$API_PID" 2>/dev/null || break
    sleep 0.1
  done
  [ -s "$WORK/api-port" ] || { bad "the fake API did not start"; return 1; }
  API_URL_OK="http://127.0.0.1:$(cat "$WORK/api-port")"
}

# One line per call the fake API saw: METHOD PATH auth=<ok|bad> BODY, with the
# body as compact JSON with sorted keys.
api_calls() {
  python3 -I -c '
import json, sys
path, token = sys.argv[1], sys.argv[2]
try:
    lines = open(path).read().splitlines()
except FileNotFoundError:
    lines = []
for line in lines:
    r = json.loads(line)
    auth = "ok" if r["auth"] == "Bearer " + token else "bad"
    print(r["method"], r["path"], "auth=" + auth, json.dumps(r["body"], sort_keys=True, separators=(",", ":")))
' "$WORK/api-log.jsonl" "$FAKE_TOKEN"
}

# tag_case NAME WANT_EXIT NEEDLE WANT_CALLS SCENARIO_EXTRA [VAR=VALUE ...]
#   WANT_CALLS: the exact api_calls output, lines joined by '|', or '' for none.
#   SCENARIO_EXTRA: JSON members added to the scenario (tags, refs, tag_object).
#   VAR=VALUE: overrides of API_URL, REPO, TAG, SHA, GH_TOKEN for this row.
tag_case() {
  local name="$1" want_exit="$2" needle="$3" want_calls="$4" extra="$5"
  shift 5
  local out="$WORK/tag-out.txt" sum="$WORK/tag-sum.txt" got verdict=ok calls
  : >"$sum"; : >"$WORK/api-log.jsonl"; : >"$WORK/curl-argv.txt"
  printf '{"repo": "%s", "token": "%s", "tag_object": "%s"%s}\n' \
    "$FAKE_REPO" "$FAKE_TOKEN" "$TAG_OBJECT" "${extra:+, $extra}" >"$WORK/api-scenario.json"
  env PATH="$WORK/shim:$PATH" NO_PROXY=127.0.0.1,localhost no_proxy=127.0.0.1,localhost \
    GITHUB_STEP_SUMMARY="$sum" API_URL="$API_URL_OK" REPO="$FAKE_REPO" TAG="v1.0.93-dev" \
    SHA="$TAG_SHA" GH_TOKEN="$FAKE_TOKEN" "$@" bash "$CREATE_TAG" >"$out" 2>&1
  got=$?
  calls="$(api_calls | paste -sd '|' -)"
  [ "$got" -eq "$want_exit" ] || verdict="exit $got, wanted $want_exit"
  if [ "$verdict" = ok ] && ! grep -qF -- "$needle" "$out"; then verdict="output lacks '$needle'"; fi
  if [ "$verdict" = ok ] && ! grep -qF -- "$needle" "$sum"; then verdict="step summary lacks '$needle'"; fi
  if [ "$verdict" = ok ] && [ "$calls" != "$want_calls" ]; then verdict="API calls were '$calls', wanted '$want_calls'"; fi
  if [ "$verdict" = ok ] && grep -qF -- "$FAKE_TOKEN" "$out" "$sum"; then verdict="the token appears in the output or summary"; fi
  if [ "$verdict" = ok ] && grep -qF -- "$FAKE_TOKEN" "$WORK/curl-argv.txt"; then verdict="the token appears in curl's arguments"; fi
  if [ "$verdict" = ok ]; then ok "$name"; else bad "$name ($verdict)"; sed 's/^/       | /' "$out" | head -6; fi
}

run_tag_table() {
  local P="/repos/$FAKE_REPO/git"
  local TAG_BODY="{\"message\":\"v1.0.93-dev\\n\",\"object\":\"$TAG_SHA\",\"tag\":\"v1.0.93-dev\",\"type\":\"commit\"}"
  local REF_BODY="{\"ref\":\"refs/tags/v1.0.93-dev\",\"sha\":\"$TAG_OBJECT\"}"
  local TAG_CALL="POST $P/tags auth=ok $TAG_BODY" REF_CALL="POST $P/refs auth=ok $REF_BODY"
  local AUTO='"tags": {"status": 201, "auto": true}'

  tag_case "creates the tag object, then the ref" 0 "tagged v1.0.93-dev on $TAG_SHA" "$TAG_CALL|$REF_CALL" \
    "$AUTO, \"refs\": {\"status\": 201, \"auto\": true}"
  tag_case "ref exists (422): clean no-op, nothing moved" 0 "no-op: v1.0.93-dev already exists" "$TAG_CALL|$REF_CALL" \
    "$AUTO, \"refs\": {\"status\": 422, \"body\": {\"message\": \"Reference already exists\"}}"
  tag_case "422 on the ref for another reason: error" 1 "HTTP 422" "$TAG_CALL|$REF_CALL" \
    "$AUTO, \"refs\": {\"status\": 422, \"body\": {\"message\": \"Object does not exist\"}}"
  tag_case "ref creation fails (500): error" 1 "HTTP 500" "$TAG_CALL|$REF_CALL" \
    "$AUTO, \"refs\": {\"status\": 500, \"body\": {\"message\": \"Server Error\"}}"
  tag_case "tag object fails (403): error, no ref call" 1 "HTTP 403" "$TAG_CALL" \
    '"tags": {"status": 403, "body": {"message": "Resource not accessible by integration"}}'
  tag_case "tag object fails (500): error, no ref call" 1 "HTTP 500" "$TAG_CALL" \
    '"tags": {"status": 500, "body": {"message": "Server Error"}}'
  tag_case "tag object answer has no sha: error, no ref call" 1 "no 40-character" "$TAG_CALL" \
    '"tags": {"status": 201, "body": {"tag": "v1.0.93-dev"}}'
  tag_case "tag object points at another commit: error, no ref call" 1 "does not point at" "$TAG_CALL" \
    "\"tags\": {\"status\": 201, \"body\": {\"sha\": \"$TAG_OBJECT\", \"tag\": \"v1.0.93-dev\", \"object\": {\"sha\": \"$TAG_OBJECT\", \"type\": \"commit\"}}}"
  tag_case "wrong token is refused by the API (401): error" 1 "HTTP 401" "POST $P/tags auth=bad $TAG_BODY" \
    "$AUTO" GH_TOKEN="ghs_someOtherToken"
  tag_case "API unreachable: error" 1 "could not reach the GitHub API" "" \
    "$AUTO" API_URL="http://127.0.0.1:1"

  # Refused before any call. Each value would otherwise reach the fake API.
  local bad_tag bad_sha
  for bad_tag in "v1.0.93" "1.0.93-dev" "v1.0-dev" "v1.0.93-dev;x" "v1.0.93-rc-dev" ""; do
    tag_case "tag '$bad_tag' refused before any call" 1 "TAG is not vX.Y.Z-dev" "" "$AUTO" TAG="$bad_tag"
  done
  for bad_sha in "${TAG_SHA:0:12}" "${TAG_SHA^^}" "main" "${TAG_SHA}0" ""; do
    tag_case "SHA '$bad_sha' refused before any call" 1 "SHA is not a 40-character" "" "$AUTO" SHA="$bad_sha"
  done
  tag_case "empty token refused before any call" 1 "GH_TOKEN is empty" "" "$AUTO" GH_TOKEN=""
  tag_case "token with a quote refused before any call" 1 "GH_TOKEN has characters" "" "$AUTO" GH_TOKEN='ghs_a"b'
  tag_case "repo 'pane' refused before any call" 1 "REPO is not owner/name" "" "$AUTO" REPO="pane"
  tag_case "repo with '..' refused before any call" 1 "REPO is not owner/name" "" "$AUTO" REPO="$FAKE_REPO/../.."
  tag_case "plain http to another host refused before any call" 1 "API_URL is not" "" "$AUTO" \
    API_URL="${API_URL_OK/127.0.0.1/localhost}"
  tag_case "file URL refused before any call" 1 "API_URL is not" "" "$AUTO" API_URL="file:///etc"
  tag_case "API_URL with a trailing slash refused before any call" 1 "API_URL is not" "" "$AUTO" API_URL="$API_URL_OK/"
}

# replace_once SRC OLD NEW DEST: DEST is SRC with the one occurrence of OLD
# replaced. Fails if OLD is not in SRC exactly once, so a mutant cannot go
# stale silently when create-tag.sh changes.
replace_once() {
  python3 -I -c '
import sys
src, old, new, dest = sys.argv[1:5]
text = open(src).read()
if text.count(old) != 1:
    sys.exit(f"needs exactly one {old!r} in {src}, found {text.count(old)}")
open(dest, "w").write(text.replace(old, new))
' "$@"
}

expect_tag_table_fails() { # LABEL SCRIPT
  local out rc
  out="$(CREATE_TAG_UNDER_TEST="$2" bash "$SCRIPT_DIR/run-tests.sh" --tag-table-only 2>&1)"
  rc=$?
  if [ "$rc" -ne 0 ]; then
    ok "tag table rejects $1 (exit $rc, $(grep -c '  FAIL: ' <<<"$out") rows failed)"
  else
    bad "tag table accepts $1"
  fi
}

# Lines of create-tag.sh that are not comments must not hold a method other
# than POST, or anything that forces, updates, or deletes a ref.
no_moving_calls() { # SCRIPT
  local hits
  hits="$(grep -vE '^[[:space:]]*#' "$1" | grep -nE '\b(PATCH|DELETE|PUT)\b|force|--request|-X [^P]|-X P[^O]|update-ref|git push|git tag' || true)"
  [ -z "$hits" ] || { echo "$hits"; return 1; }
}

# Each mutant: NAME|OLD|NEW (OLD is replaced once in create-tag.sh).
TAG_MUTANTS=(
  "check_api_url switched off|check_api_url() {|check_api_url() { return 0"
  "check_repo switched off|check_repo() {|check_repo() { return 0"
  "check_tag switched off|check_tag() {|check_tag() { return 0"
  "check_sha switched off|check_sha() {|check_sha() { return 0"
  "check_token switched off|check_token() {|check_token() { return 0"
  "tag object status ignored|[ \"\$STATUS\" = 201 ] || fail|true || fail"
  "tag object sha not checked|[[ \"\$TAG_OBJECT\" =~ \$SHA_RE ]] || fail|true || fail"
  "tag object target not checked|[ \"\$POINTS_AT\" = \"\$SHA\" ] || fail|true || fail"
  "ref status ignored|if [ \"\$STATUS\" = 201 ]; then|if true; then"
  "any 422 on the ref is a no-op|[ \"\$MESSAGE\" = \"Reference already exists\" ]|true"
  "422 on the ref is an error|if [ \"\$STATUS\" = 422 ]|if false"
  "lightweight tag: ref points at the commit|\"\$TAG\" \"\$TAG_OBJECT\" >|\"\$TAG\" \"\$SHA\" >"
  "tag message is not the tag name|\"\$TAG\" \"\$TAG\" \"\$SHA\"|\"\$TAG\" \"release\" \"\$SHA\""
  "token passed in curl arguments|--config - |-H \"Authorization: Bearer \$GH_TOKEN\" "
  "token printed|set -euo pipefail|set -euo pipefail; echo \"token: \$GH_TOKEN\""
)

run_tag_proofs() {
  cat >"$WORK/create-yes.sh" <<'STUB'
#!/usr/bin/env bash
# Always says it tagged, and calls nothing.
line="tagged $TAG on $SHA"
echo "$line"; echo "$line" >>"$GITHUB_STEP_SUMMARY"
STUB
  expect_tag_table_fails "an always-yes stub" "$WORK/create-yes.sh"
  if [ ! -f "$CREATE_TAG" ]; then
    bad "create-tag.sh not found at $CREATE_TAG, so no mutants can be made"
    return
  fi
  local m name old new i=0
  for m in "${TAG_MUTANTS[@]}"; do
    i=$((i + 1))
    IFS='|' read -r name old new <<<"$m"
    if replace_once "$CREATE_TAG" "$old" "$new" "$WORK/create-mutant-$i.sh" 2>"$WORK/replace-err.txt"; then
      expect_tag_table_fails "create-tag.sh with: $name" "$WORK/create-mutant-$i.sh"
    else
      bad "mutant '$name' could not be made: $(cat "$WORK/replace-err.txt")"
    fi
  done

  if no_moving_calls "$CREATE_TAG" >"$WORK/moving.txt"; then
    ok "create-tag.sh has no call that could move or delete a tag"
  else
    bad "create-tag.sh has a call that could move or delete a tag"; sed 's/^/       | /' "$WORK/moving.txt"
  fi
  local variant
  for variant in '-X PATCH' '-X DELETE' '--request PATCH' '"force": true'; do
    { cat "$CREATE_TAG"; printf 'curl %s "$API_URL"\n' "$variant"; } >"$WORK/create-moving.sh"
    if no_moving_calls "$WORK/create-moving.sh" >/dev/null; then
      bad "the no-moving-calls check accepts a copy with: $variant"
    else
      ok "the no-moving-calls check rejects a copy with: $variant"
    fi
  done
}

if [ "$MODE" = "--tag-table-only" ]; then
  start_api || exit 1
  run_tag_table
  echo "Result: $PASS passed, $FAIL failed"
  [ "$FAIL" -eq 0 ]
  exit
fi

if [ "$MODE" = "--table-only" ]; then
  run_table
  echo "Result: $PASS passed, $FAIL failed"
  [ "$FAIL" -eq 0 ]
  exit
fi

echo "Part 1: decision table against $DECIDE"
run_table

echo ""
echo "Part 2: the table can fail"
write_stubs
expect_table_fails "an always-yes stub" "$WORK/stub-yes.sh"
expect_table_fails "an always-no stub" "$WORK/stub-no.sh"
if [ -f "$DECIDE" ]; then
  for rule in $RULES; do
    if ! grep -qx "$rule() {" "$DECIDE"; then
      bad "decide.sh has no function '$rule() {' to mutate"
      continue
    fi
    sed "s/^$rule() {\$/$rule() { return 0/" "$DECIDE" >"$WORK/mutant-$rule.sh"
    expect_table_fails "decide.sh with $rule switched off" "$WORK/mutant-$rule.sh"
  done
else
  bad "decide.sh not found at $DECIDE, so no mutants can be made"
fi

echo ""
echo "Part 3: auto-tag-dev.yml static checks"
if python3 -I -c 'import yaml' 2>/dev/null; then
  if out=$(python3 -I "$SCRIPT_DIR/test_workflow.py" "$WORKFLOW" 2>&1); then
    ok "workflow passes every static check"
  else
    bad "workflow static checks"
    echo "$out" | sed 's/^/       | /' | head -20
  fi
  if out=$(python3 -I "$SCRIPT_DIR/test_workflow.py" --mutants "$WORKFLOW" 2>&1); then
    echo "$out" | sed 's/^/  /'
    ok "static test rejects every workflow mutant"
  else
    bad "static test missed a workflow mutant"
    echo "$out" | sed 's/^/       | /' | head -30
  fi
else
  bad "PyYAML is not installed (needed to parse the workflow)"
fi

echo ""
echo "Part 4: tag table against $CREATE_TAG"
if start_api; then
  run_tag_table
fi

echo ""
echo "Part 5: the tag table can fail"
run_tag_proofs

echo ""
echo "Result: $PASS passed, $FAIL failed"
[ "$FAIL" -eq 0 ]
