#!/usr/bin/env bash
# =============================================================================
# kitteh-gate tests
# =============================================================================
# Part of ThreeLaneStudios/pane-tester-panel#36 (PR 2). Runs scripts/kitteh-gate/
# gate.py against scenarios served by a fake `gh` (fixtures/gh), no network.
# make_fixtures.py writes the scenarios; each case names the exit code the
# gate must give (0 pass, 1 denied, 2 error) and text its output must (or must
# not) contain. Then checks core-paths.sh and the single-definition rule for
# the ids.
#
# Run: bash scripts/tests/kitteh-gate/run-tests.sh
# Optional: GATE_UNDER_TEST=/path/to/other-gate.py to run another gate script
# (used to show the tests fail against a stub or a gate missing a feature).
# =============================================================================
set -uo pipefail

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
REPO_ROOT="$(cd "$SCRIPT_DIR/../../.." && pwd)"
GATE="${GATE_UNDER_TEST:-$REPO_ROOT/scripts/kitteh-gate/gate.py}"

# shellcheck source=scripts/ci-guards/kitteh-gate-config.sh
source "$REPO_ROOT/scripts/ci-guards/kitteh-gate-config.sh"

WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT

PASS=0
FAIL=0
ok()  { echo "  PASS: $1"; PASS=$((PASS + 1)); }
bad() { echo "  FAIL: $1"; FAIL=$((FAIL + 1)); }

echo "Running kitteh-gate test suite against: $GATE"
echo ""

python3 -I "$SCRIPT_DIR/make_fixtures.py" "$WORK/scenarios" >/dev/null || { echo "fixture build failed"; exit 1; }

while IFS='|' read -r name want_exit needle absent env_set env_unset; do
  out_file="$WORK/out.txt"
  (
    export PATH="$SCRIPT_DIR/fixtures:$PATH"
    export FAKE_SCENARIO="$WORK/scenarios/$name.json"
    export REPO="ThreeLaneStudios/pane" PR_NUMBER=4242 GH_TOKEN=test-token-not-real
    unset GITHUB_STEP_SUMMARY
    if [ -n "$env_set" ]; then export "$env_set"; fi
    if [ -n "$env_unset" ]; then unset "$env_unset"; fi
    python3 -I "$GATE"
  ) >"$out_file" 2>&1
  got=$?
  verdict=ok
  [ "$got" -eq "$want_exit" ] || verdict="exit $got, wanted $want_exit"
  if [ "$verdict" = ok ] && [ -n "$needle" ] && ! grep -qF -- "$needle" "$out_file"; then
    verdict="output lacks '$needle'"
  fi
  if [ "$verdict" = ok ] && [ -n "$absent" ] && grep -qF -- "$absent" "$out_file"; then
    verdict="output has '$absent' but must not"
  fi
  if [ "$verdict" = ok ]; then
    ok "$name"
  else
    bad "$name ($verdict)"
    sed 's/^/       | /' "$out_file" | head -8
  fi
done <"$WORK/scenarios/manifest.txt"

# ---------------------------------------------------------------------------
# core-paths.sh
# ---------------------------------------------------------------------------
echo ""
echo "core-paths.sh and config checks"
CORE_FILE="$REPO_ROOT/scripts/ci-guards/core-paths.sh"
if python3 -I - "$CORE_FILE" <<'PYEOF'
import re
import sys

core_file = sys.argv[1]
# The pinned list. core-paths.sh is the only copy of the sensitive path list
# (Kitteh's plan reads it too), so a change to it must change this list in the
# same PR; an accidental edit fails here.
EXPECTED = [
    "src-tauri/src/ai/",
    "src-tauri/src/sync/",
    "src-tauri/src/migrations.rs$",
    "src-tauri/src/agents.rs$",
    "src-tauri/src/database.rs$",
    "src-tauri/src/notes.rs$",
    "src-tauri/src/projects.rs$",
    "src-tauri/src/system_files.rs$",
    "src-tauri/src/sync_client.rs$",
    "src-tauri/src/import.rs$",
    "src-tauri/src/backup.rs$",
    "src-tauri/src/watcher.rs$",
    ".github/workflows/",
    "src-gateway/",
    "scripts/pre-build.sh$",
    "scripts/build.sh$",
    "scripts/smoke-launch.sh$",
    "scripts/check-dependency-exceptions.sh$",
    "docs/security/dependency-audit-exceptions.yml$",
    "scripts/check-version-parity.sh$",
    "scripts/check-spec-first.sh$",
    "scripts/check-gateway-version-bump.sh$",
    "scripts/build-crsqlite-universal.sh$",
    "scripts/build-gateway-dmg.sh$",
    "scripts/check-gateway-version-floor.sh$",
    "scripts/check-no-native-confirm.sh$",
    "scripts/check-release-source.sh$",
    "scripts/ci-guards/run-guards.sh$",
    "scripts/sign-dylibs.sh$",
    "scripts/smoke-grep.sh$",
    "scripts/spec-audit.sh$",
    "scripts/verify-upgrade-fixture.sh$",
    "recipes/",
    "CLAUDE.md$",
    ".claude/",
]
text = open(core_file).read()
# The same regex scripts/kitteh-plan.py uses in pane-tester-panel.
block = re.search(r"CORE_PATHS=\(\s*\n(.*?)\n\s*\)", text, re.S)
if not block:
    sys.exit("core-paths.sh: CORE_PATHS array not found by the kitteh-plan.py regex")
if "#" in block.group(1):
    sys.exit("core-paths.sh: the array must hold no comments")
got = re.findall(r'"([^"]+)"', block.group(1))
if got != EXPECTED:
    sys.exit(f"core-paths.sh differs from the pinned list:\n got  {got}\n want {EXPECTED}")
if len(got) != 35:
    sys.exit(f"core-paths.sh: expected 35 entries, found {len(got)}")
print(f"{len(got)} entries equal the pinned list")
PYEOF
then ok "core-paths.sh equals the pinned list of 35 entries, no comments"; else bad "core-paths.sh"; fi

# ---------------------------------------------------------------------------
# The auto pull request rule (#1404)
# ---------------------------------------------------------------------------
echo ""
echo "auto rule checks"
if python3 -I - "$GATE" "$REPO_ROOT/.github/workflows/kitteh-gate.yml" <<'PYEOF'
import importlib.util
import re
import sys

sys.dont_write_bytecode = True
spec = importlib.util.spec_from_file_location("gate_under_test", sys.argv[1])
gate = importlib.util.module_from_spec(spec)
spec.loader.exec_module(gate)

pinned = {
    "AUTO_LABEL": "auto-build",
    "AUTO_BRANCH_PREFIX": "auto/",
    "AUTO_ALLOWED_ROOTS": r"^src/|^src-tauri/src/|^CHANGELOG\.md\Z",
    "AUTO_REFUSED_NAMES": (r"keychain|secret|consent|oauth|credential|auth(?!or)|security|migrat"
                           r"|(?<!a)sync|backup|import|database|filesystem_policy|updater|updatebar"
                           r"|updatingscreen|capabilit|entitle"),
    "AUTO_TEST_FILES": r"^src-tauri/src/(.*/)?tests/|\.test\.(ts|js)$|_tests?\.rs$",
    "AUTO_MAX_FILES": 15,
    "AUTO_MAX_LINES": 750,
    "AUTO_MAX_ALL_LINES": 2000,
}
for name, want in pinned.items():
    got = getattr(gate, name, None)
    if got != want:
        sys.exit(f"{name} is {got!r}, pinned {want!r}")
# Callable with no environment and no API.
if gate.auto_file_refusals([{"filename": "src/a.ts", "additions": 1, "deletions": 0}]) != []:
    sys.exit("auto_file_refusals refused an allowed file")
types = re.search(r"pull_request_target:.*?types: \[([^\]]*)\]", open(sys.argv[2]).read(), re.S)
if not types or "edited" not in [t.strip() for t in types.group(1).split(",")]:
    sys.exit("kitteh-gate.yml does not run on 'edited'")
print("pinned values and workflow types ok")
PYEOF
then ok "auto rule values are pinned and the gate runs on edited"; else bad "auto rule pinned values"; fi

# The path lists are read from files next to the gate. One it cannot read is an
# error, never a pass. Each case runs a copy of the gate with one list broken:
# an empty sed script means that list is left out of the copy.
unreadable() { # name, broken list (core or spec), sed script
  local root="$WORK/copy-$1"
  local core="$root/scripts/ci-guards/core-paths.sh" spec="$root/scripts/check-spec-first.sh"
  mkdir -p "$root/scripts/kitteh-gate" "$root/scripts/ci-guards"
  cp "$GATE" "$root/scripts/kitteh-gate/gate.py"
  if [ "$2" != core ]; then cp "$CORE_FILE" "$core"
  elif [ -n "$3" ]; then sed "$3" "$CORE_FILE" >"$core"; fi
  if [ "$2" != spec ]; then cp "$REPO_ROOT/scripts/check-spec-first.sh" "$spec"
  elif [ -n "$3" ]; then sed "$3" "$REPO_ROOT/scripts/check-spec-first.sh" >"$spec"; fi
  (
    export PATH="$SCRIPT_DIR/fixtures:$PATH"
    export FAKE_SCENARIO="$WORK/scenarios/auto_branch_src_only_GREEN.json"
    export REPO="ThreeLaneStudios/pane" PR_NUMBER=4242 GH_TOKEN=test-token-not-real
    unset GITHUB_STEP_SUMMARY
    python3 -I "$root/scripts/kitteh-gate/gate.py"
  ) >"$WORK/out.txt" 2>&1
  local got=$?
  if [ "$got" -eq 2 ] && grep -qF "path list" "$WORK/out.txt"; then
    ok "$1"
  else
    bad "$1 (exit $got, wanted 2 naming the path list)"
    sed 's/^/       | /' "$WORK/out.txt" | head -8
  fi
}
unreadable core_list_missing core ""
unreadable core_list_array_not_found core 's/^CORE_PATHS=(/OTHER=(/'
unreadable core_list_bad_line core 's/^  "recipes\/"/  recipes\//'
unreadable behavioral_list_missing spec ""
unreadable behavioral_pattern_not_found spec 's/^CORE_BEHAVIORAL_PATTERN=/OTHER=/'

# The ids live only in kitteh-gate-config.sh.
for id in "$KITTEH_BOT_ID" "$KITTEH_MATT_ID" "$KITTEH_DEPENDABOT_ID"; do
  if (cd "$REPO_ROOT" && git grep -l -w -- "$id" -- scripts .github ':!scripts/ci-guards/kitteh-gate-config.sh' | grep -q .); then
    bad "an id is written outside kitteh-gate-config.sh"
  else
    ok "id defined once (only in kitteh-gate-config.sh)"
  fi
done

echo ""
echo "Result: $PASS passed, $FAIL failed"
[ "$FAIL" -eq 0 ]
