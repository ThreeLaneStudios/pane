#!/usr/bin/env bash
# =============================================================================
# test-g9-detects-test-hooks.sh — permanent regression test for the G9
# shipped-build safety scan's OWN detection logic (#470 §25.13 PR 487
# round 4, ruling 5).
#
# The temporary proof workflow for this PR
# (.github/workflows/_tmp-470-safety-linux-proof.yml) proves that THIS
# BRANCH's actual gated code + Tauri's actual build pipeline behave
# correctly in both profiles. That workflow is deleted before merge (per
# the PR's own constraints) — once it's gone, nothing permanent is left
# that would catch a FUTURE regression in the scan script itself (e.g.
# someone "simplifying" scan_binary() and accidentally breaking the
# PANE_TEST_* or tauri_plugin_playwright detection).
#
# This script is that permanent regression guard. It does NOT build
# Pane or the Gateway, does NOT need Tauri/pnpm/Rust, and runs in
# seconds: it compiles two tiny, throwaway C binaries with the host's
# `cc` (clang on macOS, gcc on ubuntu-latest — both preinstalled) —
#   - a "dirty" binary containing a literal PANE_TEST_* marker string
#     and a compiled symbol whose name contains the Playwright crate
#     path, standing in for "a tiny fake package containing a test
#     switch" (ruling 5's own wording) without needing a real Tauri
#     build to produce one.
#   - a "clean" twin with neither.
# ...then runs scripts/check-no-test-hooks-in-binary.sh (type: raw)
# against each and asserts:
#   - the dirty binary FAILS, with the actual named finding text in the
#     output (not just a non-zero exit code — ruling 4's own standard,
#     applied here to this guard too).
#   - the clean binary PASSES.
#
# Run by .github/workflows/g9-scan-self-test.yml on every pull request.
# Survives the temp proof workflow's removal — this is the thing that's
# supposed to still be here next year.
# =============================================================================
set -euo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
SCAN_SCRIPT="$REPO_ROOT/scripts/check-no-test-hooks-in-binary.sh"

if ! command -v cc >/dev/null 2>&1; then
  echo "❌ test-g9-detects-test-hooks.sh: no C compiler ('cc') on this host — cannot build the throwaway test binaries." >&2
  exit 1
fi

WORKDIR="$(mktemp -d)"
trap 'rm -rf "$WORKDIR"' EXIT

DIRTY_SRC="$WORKDIR/dirty.c"
CLEAN_SRC="$WORKDIR/clean.c"
DIRTY_BIN="$WORKDIR/dirty_bin"
CLEAN_BIN="$WORKDIR/clean_bin"

# The marker string and symbol name are deliberately the real patterns
# the scan script looks for (PANE_TEST_ prefix; tauri_plugin_playwright
# substring) — this test exercises the actual detection logic, not a
# stand-in for it.
cat > "$DIRTY_SRC" <<'EOF'
const char g9_self_test_marker[] = "PANE_TEST_DB_SELFTEST";
void tauri_plugin_playwright_selftest_symbol(void) {}
int main(void) { return 0; }
EOF

cat > "$CLEAN_SRC" <<'EOF'
const char g9_self_test_marker[] = "nothing to see here";
void a_perfectly_ordinary_function(void) {}
int main(void) { return 0; }
EOF

cc -O0 -o "$DIRTY_BIN" "$DIRTY_SRC"
cc -O0 -o "$CLEAN_BIN" "$CLEAN_SRC"

OK=1

echo "::group::G9 self-test: dirty binary (expect FAIL, named findings)"
DIRTY_OUT="$(mktemp)"
if "$SCAN_SCRIPT" "$DIRTY_BIN" --type raw > "$DIRTY_OUT" 2>&1; then
  DIRTY_RC=0
else
  DIRTY_RC=$?
fi
cat "$DIRTY_OUT"
echo "::endgroup::"

if [[ "$DIRTY_RC" -eq 0 ]]; then
  echo "❌ expected the dirty binary to FAIL the scan (exit non-zero), got exit 0" >&2
  OK=0
fi
if ! grep -q '❌ G9 FAIL: PANE_TEST_\* string in' "$DIRTY_OUT"; then
  echo "❌ expected a named 'PANE_TEST_* string' finding in the dirty binary's output — not just a non-zero exit (ruling 4)" >&2
  OK=0
fi
if ! grep -q '❌ G9 FAIL: tauri_plugin_playwright compiled symbol in' "$DIRTY_OUT"; then
  echo "❌ expected a named 'tauri_plugin_playwright compiled symbol' finding in the dirty binary's output" >&2
  OK=0
fi

echo "::group::G9 self-test: clean binary (expect PASS)"
CLEAN_OUT="$(mktemp)"
if "$SCAN_SCRIPT" "$CLEAN_BIN" --type raw > "$CLEAN_OUT" 2>&1; then
  CLEAN_RC=0
else
  CLEAN_RC=$?
fi
cat "$CLEAN_OUT"
echo "::endgroup::"

if [[ "$CLEAN_RC" -ne 0 ]]; then
  echo "❌ expected the clean binary to PASS the scan (exit 0), got exit $CLEAN_RC" >&2
  OK=0
fi
if ! grep -q '✅ G9 PASS:' "$CLEAN_OUT"; then
  echo "❌ expected a '✅ G9 PASS:' verdict line for the clean binary" >&2
  OK=0
fi

if [[ "$OK" -ne 1 ]]; then
  echo "❌ test-g9-detects-test-hooks.sh FAILED — see above." >&2
  exit 1
fi

echo "✅ test-g9-detects-test-hooks.sh: dirty binary failed with named findings, clean binary passed."
