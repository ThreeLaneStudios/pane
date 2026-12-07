#!/usr/bin/env bash
# =============================================================================
# storage-paths.sh -- files that change how Pane stores data, one list
# =============================================================================
# Part of #690. A change to any file here can change what Pane writes to the
# user's Pane folder, its database, or its keychain, so a person testing such
# a change should back up their Pane folder first. Kitteh's audit reads this
# list from the PR's base commit (scripts/kitteh-plan.py in pane-tester-panel,
# which extracts the array with a regex) and adds a fixed "Changes stored
# data" line to its comment when a listed file changed. It does not decide
# anything else, and it is not the core-paths list.
#
# Keep the array in this exact shape: the opening line alone, one
# double-quoted pattern per line, no comments inside, a closing bracket line
# alone, and no other text in this file that looks like the opening line.
# Each entry is one whole file, ending in $. scripts/tests/storage-paths/
# run-tests.sh pins the entries, so changing the list means changing that
# test in the same PR.
#
# Defines STORAGE_PATHS only. Safe to `source` under `set -euo pipefail`.
# =============================================================================

STORAGE_PATHS=(
  "src-tauri/src/migrations.rs$"
  "src-tauri/src/database.rs$"
  "src-tauri/src/backup.rs$"
  "src-tauri/src/import.rs$"
  "src-tauri/src/notes.rs$"
  "src-tauri/src/projects.rs$"
  "src-tauri/src/agents.rs$"
  "src-tauri/src/system_files.rs$"
  "src-tauri/src/sync/keystore.rs$"
  "src-tauri/src/sync/keystore_migration.rs$"
  "src-tauri/src/ai/credential_migration.rs$"
)
