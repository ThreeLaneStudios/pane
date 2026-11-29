#!/usr/bin/env bash
# =============================================================================
# bump-allowlist.sh — #470 §25.13 PR 488 round 2, change 5
# =============================================================================
# Single source of truth for the five-file bump-only allowlist.
#
# Before this file existed, `bump-only-detector.yml` and `journeys.yml`'s
# `classify-bump` job each hardcoded the SAME five-file `EXPECTED_FILES`
# array independently. They matched verbatim today, but nothing kept them
# aligned -- a future edit to one (say, a sixth bump file) with no
# corresponding edit to the other would silently desync the two gates
# (Reed's #488 audit, comment 7249132405). Both workflows now `source`
# THIS file instead of defining their own copy, so there is exactly one
# place this list is written. This does not change either workflow's
# observable behaviour -- the array's contents and the equality check
# built on top of it are unchanged, only where the array comes from.
#
# Defines EXPECTED_FILES only. No side effects, no `exit` call anywhere in
# this file -- safe to `source` from a caller running under `set -e`/
# `set -u` without altering the caller's own exit behaviour.
#
# Usage (from a workflow step, repo root as cwd):
#   source scripts/ci-guards/bump-allowlist.sh
# =============================================================================

EXPECTED_FILES=(
  "CHANGELOG.md"
  "package.json"
  "src-tauri/Cargo.lock"
  "src-tauri/Cargo.toml"
  "src-tauri/tauri.conf.json"
)
