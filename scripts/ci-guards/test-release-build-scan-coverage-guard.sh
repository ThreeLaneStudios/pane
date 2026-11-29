#!/usr/bin/env bash
# =============================================================================
# test-release-build-scan-coverage-guard.sh — permanent regression test for
# check-release-build-scan-coverage.sh's OWN detection logic.
# (#470 §25.13 PR 487 round 5, ruling 2)
# =============================================================================
# scripts/ci-guards/check-release-build-scan-coverage.sh (the "item-4 guard")
# fails CI if a release-build invocation anywhere has no
# check-no-test-hooks-in-binary.sh call in the same job/script. Reed's audit
# found it was itself never invoked by any workflow (fixed by
# .github/workflows/release-build-scan-coverage.yml, this script's sibling
# job) — but a guard that runs is only useful if its OWN detection logic
# still works. This is that permanent check, modeled directly on
# scripts/ci-guards/test-g9-detects-test-hooks.sh (which builds its dirty/
# clean fixtures at test time instead of committing them, so the test still
# exercises the real, current detection code on every run).
#
# Mechanism: builds a throwaway, self-contained git repo in a temp dir
# (REPO_ROOT resolution in check-release-build-scan-coverage.sh walks up
# from its own path via `git rev-parse --show-toplevel`, so the copy needs
# its own `.git` to resolve to the temp dir rather than this real repo),
# copies the REAL, CURRENT check-release-build-scan-coverage.sh into it
# (not a second, separately-maintained copy of its logic — if that script's
# detection is ever weakened or reverted, this test exercises the weakened
# version and would be expected to fail), then runs it twice against two
# different single-file workflow fixtures built at test time:
#   - FAIL case: a job with a release-build line (`pnpm exec tauri build`)
#     and no check-no-test-hooks-in-binary.sh call anywhere in the job —
#     must exit non-zero AND name the job and the offending line.
#   - PASS case: the identical job, but with a check-no-test-hooks-in-
#     binary.sh call added to the same job's run block — must exit 0.
#
# A self-test that only checked exit codes would still pass if someone
# gutted the guard's output formatting (not useful, but also not the risk
# ruling 2 names) — more importantly, it would ALSO still pass if someone
# made the guard trivially permissive (e.g. hardcoded `has_scan = True`),
# because the PASS case's exit code wouldn't change... but the FAIL case's
# exit code and message WOULD, which is why both directions assert both the
# exit code and the specific message text, not just one or the other.
#
# Run by .github/workflows/release-build-scan-coverage.yml on every pull
# request, as the sibling job to the guard's own real-repo run.
# =============================================================================
set -euo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
REAL_GUARD="$REPO_ROOT/scripts/ci-guards/check-release-build-scan-coverage.sh"

if [[ ! -f "$REAL_GUARD" ]]; then
  echo "❌ test-release-build-scan-coverage-guard.sh: real guard script not found at $REAL_GUARD" >&2
  exit 1
fi

if ! command -v python3 >/dev/null 2>&1; then
  echo "❌ test-release-build-scan-coverage-guard.sh: python3 is required (the guard itself needs it)." >&2
  exit 1
fi
if ! python3 -c 'import yaml' >/dev/null 2>&1; then
  echo "❌ test-release-build-scan-coverage-guard.sh: PyYAML is required (the guard itself needs it) — pip install pyyaml." >&2
  exit 1
fi

WORKDIR="$(mktemp -d)"
trap 'rm -rf "$WORKDIR"' EXIT

mkdir -p "$WORKDIR/.github/workflows" "$WORKDIR/scripts/ci-guards"
git init -q "$WORKDIR"
cp "$REAL_GUARD" "$WORKDIR/scripts/ci-guards/check-release-build-scan-coverage.sh"
chmod +x "$WORKDIR/scripts/ci-guards/check-release-build-scan-coverage.sh"

FIXTURE="$WORKDIR/.github/workflows/fixture.yml"

OK=1

# ---------------------------------------------------------------------------
# FAIL case: a release-build line, no scan call anywhere in the job.
# ---------------------------------------------------------------------------
cat > "$FIXTURE" <<'EOF'
name: fixture
on: workflow_dispatch
jobs:
  fake-unscanned-release-build:
    runs-on: ubuntu-latest
    steps:
      - name: build
        run: pnpm exec tauri build --bundles deb
EOF

echo "::group::coverage-guard self-test: unscanned release build (expect FAIL, named job + line)"
FAIL_OUT="$(mktemp)"
if bash "$WORKDIR/scripts/ci-guards/check-release-build-scan-coverage.sh" > "$FAIL_OUT" 2>&1; then
  FAIL_RC=0
else
  FAIL_RC=$?
fi
cat "$FAIL_OUT"
echo "::endgroup::"

if [[ "$FAIL_RC" -eq 0 ]]; then
  echo "❌ expected the unscanned-release-build fixture to FAIL the guard (exit non-zero), got exit 0" >&2
  OK=0
fi
if ! grep -q '❌ G9-coverage guard FAIL' "$FAIL_OUT"; then
  echo "❌ expected the named '❌ G9-coverage guard FAIL' header in the output — not just a non-zero exit" >&2
  OK=0
fi
if ! grep -q "job 'fake-unscanned-release-build'" "$FAIL_OUT"; then
  echo "❌ expected the offending job's name ('fake-unscanned-release-build') named in the output" >&2
  OK=0
fi
if ! grep -q 'pnpm exec tauri build --bundles deb' "$FAIL_OUT"; then
  echo "❌ expected the actual offending build line quoted in the output" >&2
  OK=0
fi

# ---------------------------------------------------------------------------
# PASS case: identical job, but with a scan call added to the same job.
# ---------------------------------------------------------------------------
cat > "$FIXTURE" <<'EOF'
name: fixture
on: workflow_dispatch
jobs:
  fake-scanned-release-build:
    runs-on: ubuntu-latest
    steps:
      - name: build and scan
        run: |
          pnpm exec tauri build --bundles deb
          ./scripts/check-no-test-hooks-in-binary.sh out.deb
EOF

echo "::group::coverage-guard self-test: scanned release build (expect PASS)"
PASS_OUT="$(mktemp)"
if bash "$WORKDIR/scripts/ci-guards/check-release-build-scan-coverage.sh" > "$PASS_OUT" 2>&1; then
  PASS_RC=0
else
  PASS_RC=$?
fi
cat "$PASS_OUT"
echo "::endgroup::"

if [[ "$PASS_RC" -ne 0 ]]; then
  echo "❌ expected the scanned-release-build fixture to PASS the guard (exit 0), got exit $PASS_RC" >&2
  OK=0
fi
if ! grep -q '✅ G9-coverage guard PASS' "$PASS_OUT"; then
  echo "❌ expected the named '✅ G9-coverage guard PASS' line for the scanned fixture" >&2
  OK=0
fi

if [[ "$OK" -ne 1 ]]; then
  echo "❌ test-release-build-scan-coverage-guard.sh FAILED — see above." >&2
  exit 1
fi

echo "✅ test-release-build-scan-coverage-guard.sh: unscanned fixture failed named, scanned fixture passed."
