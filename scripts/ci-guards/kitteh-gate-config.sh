#!/usr/bin/env bash
# =============================================================================
# kitteh-gate-config.sh -- the one place kitteh-gate's ids and names live
# =============================================================================
# Part of ThreeLaneStudios/pane-tester-panel#36 (PR 2). kitteh-gate.yml, the
# self-test workflow and the test runner all `source` this file. Nothing else
# in the repo may hold these numbers. The ids were read from repo-scoped
# GitHub API data, not typed from memory.
#
# Exports the settings gate.py reads from its environment. Also exports
# BUMP_ALLOWLIST (one path per line) built from bump-allowlist.sh, so the
# gate and bump-only-detector.yml use the same five-file list.
#
# No side effects besides exports and no `exit` call, so it is safe to source
# under `set -euo pipefail`.
# =============================================================================

# Kitteh's GitHub App bot, kitteh-pane[bot]. The only creator whose "Kitteh"
# status counts.
export KITTEH_BOT_ID=365321989
# The only person whose kitteh-reviewed label counts (matthewcarano).
export KITTEH_MATT_ID=30149603
# britfreed. With Matt, one of the two authors whose PRs Kitteh starts on
# automatically (kitteh-dispatch.yml, pane-tester-panel#36 PR 4).
export KITTEH_BRIT_ID=277487856
# Authors (numeric ids, space separated) whose PRs start a Kitteh run
# automatically. Everyone else, Dependabot and forks included, is a manual run.
export KITTEH_AUTO_AUTHOR_IDS="${KITTEH_MATT_ID} ${KITTEH_BRIT_ID}"
# dependabot[bot]. Its PRs are exempt (matched by id, never by login).
export KITTEH_DEPENDABOT_ID=49699333
# The status context Kitteh posts, and the exact label name Matt applies.
export KITTEH_STATUS_CONTEXT="Kitteh"
export KITTEH_LABEL_NAME="kitteh-reviewed"

_kitteh_cfg_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=scripts/ci-guards/bump-allowlist.sh
source "$_kitteh_cfg_dir/bump-allowlist.sh"
BUMP_ALLOWLIST="$(printf '%s\n' "${EXPECTED_FILES[@]}")"
export BUMP_ALLOWLIST
unset _kitteh_cfg_dir
