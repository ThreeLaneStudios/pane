#!/usr/bin/env bash
# =============================================================================
# setup-scan-tools.sh — the ONE place that installs tooling used by
# scripts/check-no-test-hooks-in-binary.sh (#470 §25.13 PR 487 round 3,
# ruling 2).
#
# check-no-test-hooks-in-binary.sh never installs anything itself — it
# only detects and names what's missing (ruling 1). Every call site runs
# THIS script first:
#   - .github/workflows/release-publish.yml: build-linux, build-and-publish,
#     test-apple-signing
#   - .github/workflows/updater-release-assets.yml: build-macos-updater
#   - scripts/build-gateway-dmg.sh
#   - scripts/build.sh
#
# No caller installs scan tooling on its own. That fragmentation — one
# job confirming `rpm2cpio` was present while nothing anywhere installed
# `cpio` — is exactly what produced run 46189608932's silent .rpm
# failure; this script is the single, auditable place that closes it.
#
# Round 4: `.rpm` extraction switched from `rpm2cpio | cpio` to
# `rpm2archive` (see check-no-test-hooks-in-binary.sh's header for why —
# rpm2cpio can't represent a zstd-compressed payload, which is what
# Tauri's rpm bundler actually produces, in the classic cpio archive
# format at all). `rpm2archive` ships in the SAME `rpm` apt package as
# `rpm2cpio` — no new dependency. `cpio` is no longer installed by this
# script for that reason (nothing else in the repo uses it for scanning).
#
# Idempotent and safe to call repeatedly / from a GH Actions job, a
# self-hosted macOS runner, or a local dev machine. Exits non-zero (named
# message) if it cannot resolve what it needs — it does not continue
# silently.
# =============================================================================
set -euo pipefail

OS="$(uname -s)"

case "$OS" in
  Linux)
    # strings/nm/file/ar/tar ship on every base Ubuntu image. dpkg-deb
    # comes from the essential `dpkg` package (always present on a
    # Debian-family image). `rpm2archive` ships in the `rpm` apt package
    # (same one most callers already install to build .rpm bundles in
    # the first place) — it is the genuinely-absent-by-default one on
    # GitHub's ubuntu-22.04/24.04 images when a job hasn't already
    # installed `rpm` for its own build step.
    MISSING_PKGS=()
    command -v rpm2archive >/dev/null 2>&1 || MISSING_PKGS+=("rpm")
    command -v dpkg-deb >/dev/null 2>&1 || MISSING_PKGS+=("dpkg")

    if [[ ${#MISSING_PKGS[@]} -gt 0 ]]; then
      echo "[setup-scan-tools] installing: ${MISSING_PKGS[*]}"
      sudo apt-get update -qq
      sudo apt-get install -y "${MISSING_PKGS[@]}"
    else
      echo "[setup-scan-tools] all scan tools already present (rpm2archive, dpkg-deb, strings, nm, file, ar, tar)."
    fi

    # Verify, don't assume — if apt reports success but the binary still
    # isn't on PATH (a differently-named package, a repo mirror issue),
    # fail named here rather than letting the scan script's own preflight
    # discover it later with a less specific message.
    STILL_MISSING=()
    command -v rpm2archive >/dev/null 2>&1 || STILL_MISSING+=("rpm2archive")
    command -v dpkg-deb >/dev/null 2>&1 || STILL_MISSING+=("dpkg-deb")
    if [[ ${#STILL_MISSING[@]} -gt 0 ]]; then
      echo "❌ [setup-scan-tools] install attempted but still missing: ${STILL_MISSING[*]}" >&2
      exit 1
    fi
    ;;

  Darwin)
    # nm/strings/file/ar/tar/lipo/hdiutil ship with Xcode Command Line
    # Tools, already required on this same runner to build and codesign
    # Tauri's macOS bundles — there is nothing for this script to
    # install. Confirm, don't assume.
    MISSING=()
    for t in nm strings file ar tar lipo hdiutil; do
      command -v "$t" >/dev/null 2>&1 || MISSING+=("$t")
    done
    if [[ ${#MISSING[@]} -gt 0 ]]; then
      echo "❌ [setup-scan-tools] missing on this macOS runner, and this script has no install path for Xcode Command Line Tools components: ${MISSING[*]}" >&2
      echo "   This runner needs to install Xcode Command Line Tools (or whatever already provides these for the Tauri build itself) before a scan can run." >&2
      exit 1
    fi
    echo "[setup-scan-tools] all scan tools already present (Xcode CLT: nm, strings, file, ar, tar, lipo, hdiutil)."
    ;;

  *)
    echo "❌ [setup-scan-tools] unsupported OS for the shipped-build safety scan: $OS" >&2
    exit 1
    ;;
esac
