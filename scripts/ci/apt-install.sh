#!/usr/bin/env bash
# =============================================================================
# apt-install.sh — CI reliability PR, piece (c): ONE shared implementation
# of "apt-get update, then apt-get install" that every workflow step
# installing a system/OS package calls, instead of each rolling its own
# update+install pair. Per "One Function Per Operation" (AGENTS.md):
# copies are how the slow-mirror pathology below drifted back in before —
# a fix applied to one call site and not the others.
#
# Traced incidents this exists to stop (CI reliability PR brief):
#   - #586: two separate apt-get installs clocked at 203 kB/s and
#     53.2 kB/s against a slow mirror — not a hang, just a mirror
#     uncomfortably far below a GitHub-hosted runner's usual throughput.
#   - The cancelled keyring-unlock-proof run: 17m18s spent inside the
#     FIRST `apt-get update` alone, inside that job's 20-minute
#     timeout-minutes budget — a single slow/unresponsive mirror
#     connection, not retried or time-boxed, ate nearly the whole job
#     before a single real step ran.
#
# What this adds, and why each is the right knob:
#   - Acquire::Retries=3 — apt's OWN retry (per acquire item, i.e. per
#     package file / index), not a shell-level "run the whole command
#     three times" loop. A shell-level retry would re-download everything
#     already fetched; apt's own retry only re-attempts the specific
#     failed acquire.
#   - Acquire::http::Timeout / Acquire::https::Timeout = 20 — a per-
#     CONNECTION timeout, not a wall-clock timeout on the whole script.
#     This is the actual fix for the cancelled job's 17m18s: a single
#     slow/stalled connection to one mirror now gives up after 20s and
#     apt moves on to retry (via Acquire::Retries above) instead of
#     idling for most of a 20-minute job budget on one socket.
#
# Usage:
#   bash scripts/ci/apt-install.sh [apt-get install flags...] <package> [<package>...]
#
# Any flags before the package list (e.g. --no-install-recommends, -qq)
# are forwarded to the `install` call only — apt-get's `update` subcommand
# does not accept install-only flags like --no-install-recommends and
# would hard-error if given one, so this script never forwards args to
# `update`. Every existing caller's own install-time flags (some use
# --no-install-recommends, some don't, one uses -qq) are preserved
# exactly as each caller already passes them; this script does not
# impose a flag no caller asked for.
#
# Requires passwordless sudo for apt-get (true on every GitHub-hosted
# ubuntu-latest runner already calling apt-get directly before this
# script existed — no new privilege is requested here).
# =============================================================================
set -euo pipefail

if [ "$#" -eq 0 ]; then
  echo "❌ apt-install.sh: no packages (or flags) given" >&2
  exit 1
fi

APT_OPTS=(
  -o Acquire::Retries=3
  -o Acquire::http::Timeout=20
  -o Acquire::https::Timeout=20
)

sudo apt-get "${APT_OPTS[@]}" update
sudo apt-get "${APT_OPTS[@]}" install -y "$@"
