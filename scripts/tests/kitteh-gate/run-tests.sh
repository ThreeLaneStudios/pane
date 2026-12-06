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

while IFS=$'\t' read -r name want_exit needle absent env_set env_unset; do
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
done <"$WORK/scenarios/manifest.tsv"

# ---------------------------------------------------------------------------
# core-paths.sh
# ---------------------------------------------------------------------------
echo ""
echo "core-paths.sh and config checks"
CORE_FILE="$REPO_ROOT/scripts/ci-guards/core-paths.sh"
if python3 -I - "$CORE_FILE" "$REPO_ROOT/.github/workflows/reed-gate.yml" <<'PYEOF'
import re
import sys

core_file, reed_file = sys.argv[1], sys.argv[2]
text = open(core_file).read()
# The same regex scripts/kitteh-plan.py uses in pane-tester-panel.
block = re.search(r"CORE_PATHS=\(\s*\n(.*?)\n\s*\)", text, re.S)
if not block:
    sys.exit("core-paths.sh: CORE_PATHS array not found by the kitteh-plan.py regex")
if "#" in block.group(1):
    sys.exit("core-paths.sh: the array must hold no comments")
got = re.findall(r'"([^"]+)"', block.group(1))
if not got:
    sys.exit("core-paths.sh: the array is empty")
if got[-2:] != ["CLAUDE.md$", ".claude/"]:
    sys.exit("core-paths.sh: last two entries must be CLAUDE.md$ and .claude/")
try:
    reed = open(reed_file).read()
except FileNotFoundError:
    print("reed-gate.yml is gone; skipping the comparison")
    sys.exit(0)
rb = re.search(r"CORE_PATHS=\(\s*\n(.*?)\n\s*\)", reed, re.S)
want = re.findall(r'"([^"]+)"', rb.group(1)) + ["CLAUDE.md$", ".claude/"]
if got != want:
    sys.exit(f"core-paths.sh differs from reed-gate.yml plus the two additions:\n got {got}\n want {want}")
print(f"{len(got)} entries = reed-gate.yml list ({len(got) - 2}) + 2")
PYEOF
then ok "core-paths.sh equals reed-gate.yml list plus CLAUDE.md\$ and .claude/, no comments"; else bad "core-paths.sh"; fi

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
