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
