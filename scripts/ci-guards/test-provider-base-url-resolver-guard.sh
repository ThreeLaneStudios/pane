#!/usr/bin/env bash
# =============================================================================
# test-provider-base-url-resolver-guard.sh — #512 regrowth guard self-test
# =============================================================================
#
# Permanent regression test for
# scripts/ci-guards/check-provider-base-url-resolver.sh's own detection
# logic — same shape as the existing ci-guards self-tests
# (test-g9-detects-test-hooks.sh, test-release-build-scan-coverage-guard.sh):
# builds throwaway fixture trees at test time (no maintained fixture files
# committed to the repo) and asserts the guard fires NAMED on a real
# violation and passes on every legitimate case named in the #512 scope doc:
#   1. A hardcoded provider literal in a non-allowlisted file -> FAIL.
#   2. The identical literal inside one of the guard's four allowlisted
#      resolver files -> PASS (the allowlist works).
#   3. The identical literal inside a tests/ directory -> PASS (test-fixture
#      exemption by path).
#   4. The identical literal inside a file whose name contains "test" -> PASS
#      (same exemption, filename-token form).
#   5. A clean tree with no provider literal anywhere -> PASS (no false
#      positive on ordinary code).
#
# Each case runs against its own throwaway REPO_ROOT (a mktemp -d tree with
# just enough of a src-tauri/src/ shape to exercise the guard), never the
# real repo — this test must prove the guard's LOGIC, not merely that
# today's already-fixed repo happens to pass.
#
# Usage: test-provider-base-url-resolver-guard.sh
# Exit:  0 if every case behaves as expected, 1 (with the first failing
#        case named) otherwise.
# =============================================================================
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
GUARD="$SCRIPT_DIR/check-provider-base-url-resolver.sh"

FAILED=0

# A literal with scheme — the exact shape the guard looks for.
VIOLATION_LINE='    fetch_openrouter_image_models_at(api_key, "https://openrouter.ai/api/v1").await'

fresh_fixture_root() {
  local dir
  dir="$(mktemp -d)"
  mkdir -p "$dir/src-tauri/src/ai"
  # The guard requires a resolve_test_base_url-shaped file to exist for its
  # own allowlist entries to be meaningful, but the allowlist is path-based
  # — it doesn't inspect file CONTENT to decide allowlisting, only path —
  # so a minimal stub body is enough for every case below.
  cat > "$dir/src-tauri/src/ai/provider.rs" <<'EOF'
pub(crate) fn resolve_test_base_url(_env_var: &'static str, production_default: &'static str) -> String {
    production_default.to_string()
}
EOF
  echo "$dir"
}

run_guard() {
  local root="$1"
  REPO_ROOT="$root" bash "$GUARD" 2>&1
}

check_case() {
  local name="$1" expect_exit="$2" root="$3"
  local output exit_code
  set +e
  output="$(run_guard "$root")"
  exit_code=$?
  set -e

  if [[ "$exit_code" -ne "$expect_exit" ]]; then
    echo "❌ FAIL [$name]: expected exit $expect_exit, got $exit_code"
    echo "--- guard output ---"
    echo "$output"
    echo "--------------------"
    FAILED=1
    return
  fi

  if [[ "$expect_exit" -eq 1 ]] && ! echo "$output" | grep -q "image_gen.rs"; then
    echo "❌ FAIL [$name]: guard exited 1 (correct) but did not name the violating file"
    echo "$output"
    FAILED=1
    return
  fi

  echo "✅ PASS [$name]"
}

# --- Case 1: real violation, non-allowlisted file -> FAIL -------------------
root1="$(fresh_fixture_root)"
echo "$VIOLATION_LINE" > "$root1/src-tauri/src/ai/image_gen.rs"
check_case "violation in non-allowlisted file fails named" 1 "$root1"
rm -rf "$root1"

# --- Case 2: identical literal inside an allowlisted resolver file -> PASS --
root2="$(fresh_fixture_root)"
echo "$VIOLATION_LINE" >> "$root2/src-tauri/src/ai/openrouter.rs"
check_case "identical literal inside allowlisted openrouter.rs passes" 0 "$root2"
rm -rf "$root2"

root2b="$(fresh_fixture_root)"
echo "$VIOLATION_LINE" >> "$root2b/src-tauri/src/ai/anthropic.rs"
check_case "identical literal inside allowlisted anthropic.rs passes" 0 "$root2b"
rm -rf "$root2b"

root2c="$(fresh_fixture_root)"
echo "$VIOLATION_LINE" >> "$root2c/src-tauri/src/ai/web.rs"
check_case "identical literal inside allowlisted web.rs passes" 0 "$root2c"
rm -rf "$root2c"

# --- Case 3: identical literal inside a tests/ directory -> PASS -----------
root3="$(fresh_fixture_root)"
mkdir -p "$root3/src-tauri/src/ai/tests"
echo "$VIOLATION_LINE" > "$root3/src-tauri/src/ai/tests/mod.rs"
check_case "identical literal inside tests/ directory passes" 0 "$root3"
rm -rf "$root3"

# --- Case 4: identical literal inside a *test*-named file -> PASS ----------
root4="$(fresh_fixture_root)"
echo "$VIOLATION_LINE" > "$root4/src-tauri/src/ai/image_gen_test.rs"
check_case "identical literal inside a *test*-named file passes" 0 "$root4"
rm -rf "$root4"

# --- Case 5: clean tree, no provider literal anywhere -> PASS --------------
root5="$(fresh_fixture_root)"
echo '    fn harmless() -> i32 { 1 + 1 }' > "$root5/src-tauri/src/ai/image_gen.rs"
check_case "clean tree with no provider literal passes" 0 "$root5"
rm -rf "$root5"

echo ""
if [[ "$FAILED" -ne 0 ]]; then
  echo "❌ test-provider-base-url-resolver-guard.sh: one or more cases FAILED (see above)"
  exit 1
fi

echo "✅ test-provider-base-url-resolver-guard.sh PASS — guard fires on a real violation and passes every legitimate case"
exit 0
