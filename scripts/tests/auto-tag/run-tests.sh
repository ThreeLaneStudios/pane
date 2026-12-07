#!/usr/bin/env bash
# =============================================================================
# auto-tag tests (pane #713, PR 1: the dry-run)
# =============================================================================
# Three parts:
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
#
# The fixture repos carry the checkout's own bump-allowlist.sh,
# check-version-parity.sh, and lib/cargo-lock-version.sh, so the table runs
# the real allowlist and the real parity check, never copies of their rules.
#
# Run: bash scripts/tests/auto-tag/run-tests.sh
# Internal: DECIDE_UNDER_TEST=/path/to/decide.sh bash run-tests.sh --table-only
#           runs part 1 only, against another script.
# =============================================================================
set -uo pipefail

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
REPO_ROOT="$(cd "$SCRIPT_DIR/../../.." && pwd)"
REAL_DECIDE="$REPO_ROOT/scripts/auto-tag/decide.sh"
DECIDE="${DECIDE_UNDER_TEST:-$REAL_DECIDE}"
WORKFLOW="$REPO_ROOT/.github/workflows/auto-tag-dev.yml"
MODE="${1:-all}"

WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT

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
echo "Result: $PASS passed, $FAIL failed"
[ "$FAIL" -eq 0 ]
