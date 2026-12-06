#!/usr/bin/env bash
# =============================================================================
# core-paths.sh -- sensitive ("core") paths, one list for Kitteh
# =============================================================================
# Part of ThreeLaneStudios/pane-tester-panel#36. This is the only copy of the
# sensitive-path list (it began as the list in the retired Reed gate workflow, plus
# CLAUDE.md and .claude/). The gate test pins the 35 entries, so changing the
# list means changing scripts/tests/kitteh-gate/run-tests.sh in the same PR.
#
# kitteh-gate does NOT use this list to decide (every PR except bump-only
# needs the gate). Kitteh's audit reads it to choose the strict model
# (scripts/kitteh-plan.py in pane-tester-panel extracts the array with a regex,
# so keep the array in this exact shape: the opening line alone, one
# double-quoted pattern per line, no comments inside, a closing bracket line
# alone, and no other text in this file that looks like the opening line).
#
# Defines CORE_PATHS only. Safe to `source` under `set -euo pipefail`.
# =============================================================================

CORE_PATHS=(
  "src-tauri/src/ai/"
  "src-tauri/src/sync/"
  "src-tauri/src/migrations.rs$"
  "src-tauri/src/agents.rs$"
  "src-tauri/src/database.rs$"
  "src-tauri/src/notes.rs$"
  "src-tauri/src/projects.rs$"
  "src-tauri/src/system_files.rs$"
  "src-tauri/src/sync_client.rs$"
  "src-tauri/src/import.rs$"
  "src-tauri/src/backup.rs$"
  "src-tauri/src/watcher.rs$"
  ".github/workflows/"
  "src-gateway/"
  "scripts/pre-build.sh$"
  "scripts/build.sh$"
  "scripts/smoke-launch.sh$"
  "scripts/check-dependency-exceptions.sh$"
  "docs/security/dependency-audit-exceptions.yml$"
  "scripts/check-version-parity.sh$"
  "scripts/check-spec-first.sh$"
  "scripts/check-gateway-version-bump.sh$"
  "scripts/build-crsqlite-universal.sh$"
  "scripts/build-gateway-dmg.sh$"
  "scripts/check-gateway-version-floor.sh$"
  "scripts/check-no-native-confirm.sh$"
  "scripts/check-release-source.sh$"
  "scripts/ci-guards/run-guards.sh$"
  "scripts/sign-dylibs.sh$"
  "scripts/smoke-grep.sh$"
  "scripts/spec-audit.sh$"
  "scripts/verify-upgrade-fixture.sh$"
  "recipes/"
  "CLAUDE.md$"
  ".claude/"
)
