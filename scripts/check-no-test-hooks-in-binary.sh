#!/usr/bin/env bash
# =============================================================================
# check-no-test-hooks-in-binary.sh — shipped-build safety scan ("G9")
# =============================================================================
#
# #470 §25.13 "Shipped-build safety": proves that neither the PANE_TEST_*
# runtime-env-var switches (database.rs/install_uuid.rs/keychain.rs) nor the
# tauri-plugin-playwright debug plugin can reach a build a user actually
# receives. Inspects the FINISHED artifact — never source, never build
# flags — because that's the only thing that proves the outcome rather than
# the intent (a future PR could move the plugin's `.plugin()` call outside
# its `#[cfg(debug_assertions)]` gate, or Cargo/Tauri could stop honoring
# that cfg the way it does today; this script is what would catch it).
#
# Kept under the spec-facing name "G9" for cross-reference (docs/spec/
# testing.md §25.13, docs/dev-hygiene-playbook.md) but is deliberately NOT
# folded into scripts/ci-guards/run-guards.sh — that runner's entire design
# is `rg` over source text (G1–G6); this script operates on compiled,
# packaged artifacts via `nm`/`strings`/package-specific extraction, a
# different mechanism for a different kind of question ("what did we
# actually ship" vs. "what does the source say").
#
# What it checks, and why each is NOT a naive substring scan:
#
#   1. PANE_TEST_* literal strings (PANE_TEST_ROOT / PANE_TEST_MODE /
#      PANE_TEST_DB). Matching the *name* ("PANE_TEST_" prefix), not an
#      enumerated list of exactly three variables, so a future switch added
#      the same way is caught automatically without anyone updating this
#      script.
#
#   2. Compiled tauri_plugin_playwright symbols — via `nm -C` (works
#      identically on macOS llvm-nm and Linux GNU nm; both demangle and
#      both still expose the plain Rust crate-path substring even
#      undemangled, since Itanium/v0 mangling doesn't obscure identifier
#      characters). Deliberately NOT `strings | grep playwright`: the
#      `playwright:default` capability-ACL identifier in
#      `capabilities/default.json` is compiled unconditionally into every
#      build's ACL data section by `tauri_build::build()` — present in a
#      correct, clean release build, not a defect. A bare substring match on
#      the word "playwright" fails on clean releases (confirmed empirically,
#      asymmetric across platforms — present on macOS arm64 and Linux,
#      absent on macOS x86_64, so it reads as flaky rather than wrong). This
#      script's Playwright check only ever matches the full crate-path
#      token `tauri_plugin_playwright`, which the ACL's compiled string data
#      never contains — the capability entry carries the bare permission
#      identifier `playwright:default`/`playwright`, not the crate path.
#
# Extraction is mandatory per package type — scanning a compressed package
# file directly produces a false NEGATIVE (the worse failure mode: a real
# test-hook-containing artifact reads as clean). Confirmed on a real
# AppImage: `strings` against the raw .AppImage file found zero hits for a
# binary that, once extracted, contained all four PANE_TEST_* strings.
#
# Usage:
#   check-no-test-hooks-in-binary.sh <artifact-path> [--type TYPE]
#
#   TYPE auto-detected from the artifact's extension if omitted. One of:
#     deb | rpm | appimage | targz | dmg | raw
#   "raw" covers a bare ELF/Mach-O executable or an app-bundle directory
#   (e.g. Pane.app) passed directly, with no packaging to unwrap.
#
# Exit code: 0 = clean (no PANE_TEST_* strings, no playwright plugin
# symbols, in any artifact/architecture-slice scanned). 1 = a disqualifying
# match was found — reported with the exact artifact path and match.
# =============================================================================
set -euo pipefail

SCRIPT_NAME="$(basename "$0")"

usage() {
  cat >&2 <<EOF
Usage: $SCRIPT_NAME <artifact-path> [--type deb|rpm|appimage|targz|dmg|raw]
EOF
}

if [[ $# -lt 1 ]]; then
  usage
  exit 2
fi

ARTIFACT="$1"
shift
TYPE=""

while [[ $# -gt 0 ]]; do
  case "$1" in
    --type)
      TYPE="${2:-}"
      shift 2
      ;;
    -h|--help)
      usage
      exit 0
      ;;
    *)
      echo "❌ $SCRIPT_NAME: unknown argument: $1" >&2
      usage
      exit 2
      ;;
  esac
done

if [[ ! -e "$ARTIFACT" ]]; then
  echo "❌ $SCRIPT_NAME: artifact not found: $ARTIFACT" >&2
  exit 2
fi

# Resolve to an absolute path before any `cd` below.
case "$(uname -s)" in
  Darwin) ARTIFACT="$(cd "$(dirname "$ARTIFACT")" && pwd)/$(basename "$ARTIFACT")" ;;
  *) ARTIFACT="$(readlink -f "$ARTIFACT")" ;;
esac

if [[ -z "$TYPE" ]]; then
  case "$ARTIFACT" in
    *.deb) TYPE="deb" ;;
    *.rpm) TYPE="rpm" ;;
    *.AppImage) TYPE="appimage" ;;
    *.tar.gz|*.tgz) TYPE="targz" ;;
    *.dmg) TYPE="dmg" ;;
    *) TYPE="raw" ;;
  esac
fi

WORKDIR="$(mktemp -d)"
cleanup() {
  if mount 2>/dev/null | grep -qF "$WORKDIR/dmg-mount"; then
    hdiutil detach "$WORKDIR/dmg-mount" -quiet || true
  fi
  rm -rf "$WORKDIR"
}
trap cleanup EXIT

FOUND=0

fail_match() {
  local path="$1" kind="$2" detail="$3"
  echo "❌ G9 FAIL: $kind in $path"
  echo "   $detail"
  FOUND=1
}

# scan_binary <path-to-one-architecture-slice>
scan_binary() {
  local bin="$1"

  local test_hits
  test_hits="$(strings -a "$bin" 2>/dev/null | grep -o 'PANE_TEST_[A-Z0-9_]*' | sort -u || true)"
  if [[ -n "$test_hits" ]]; then
    fail_match "$bin" "PANE_TEST_* string" "$(echo "$test_hits" | tr '\n' ' ')"
  fi

  # Primary: symbol table (works whether or not nm demangles; the crate
  # path substring survives mangling either way — see header comment).
  local pw_hits
  pw_hits="$( { nm -C "$bin" 2>/dev/null || true; nm -D -C "$bin" 2>/dev/null || true; } | grep -F 'tauri_plugin_playwright' | sort -u || true)"
  if [[ -z "$pw_hits" ]]; then
    # Secondary net: the exact crate-path substring (with `::`, not the
    # bare word "playwright") in the raw byte strings — catches symbol
    # data `nm` doesn't enumerate (inlined constants, debug info) without
    # reintroducing the capability-ACL false positive.
    pw_hits="$(strings -a "$bin" 2>/dev/null | grep -F 'tauri_plugin_playwright' | sort -u || true)"
  fi
  if [[ -n "$pw_hits" ]]; then
    # Truncate BEFORE any further processing — this list can be huge on an
    # unstripped debug binary (thousands of generic-instantiation symbols
    # reference the plugin indirectly); doing the newline->space swap on
    # the full string first is slow and pointless when only a short
    # excerpt is ever printed.
    local pw_excerpt
    pw_excerpt="$(printf '%s' "$pw_hits" | awk 'NR<=5' )"
    pw_excerpt="${pw_excerpt//$'\n'/ | }"
    fail_match "$bin" "tauri_plugin_playwright compiled symbol" "${pw_excerpt:0:1000}"
  fi
}

# scan_file <path> — dispatches on file(1) output; thins fat Mach-O
# binaries into one slice per architecture and scans each slice
# independently (confirmed necessary: the playwright capability-ACL
# string is present on arm64 but absent on x86_64 within the SAME
# universal binary — asymmetric, not uniform).
scan_file() {
  local f="$1"
  local ftype
  ftype="$(file -b "$f" 2>/dev/null || echo "")"

  case "$ftype" in
    *"Mach-O universal binary"*|*"Mach-O"*fat*)
      local archs
      archs="$(lipo -archs "$f" 2>/dev/null || true)"
      if [[ -z "$archs" ]]; then
        echo "   ⚠️  could not list architectures for fat binary $f" >&2
        return
      fi
      local arch slice
      for arch in $archs; do
        slice="$WORKDIR/$(basename "$f").$arch.$$"
        if lipo -thin "$arch" -output "$slice" "$f" 2>/dev/null; then
          echo "   scanning $f [$arch slice]"
          scan_binary "$slice"
          rm -f "$slice"
        fi
      done
      ;;
    *"Mach-O"*|*"ELF "*)
      echo "   scanning $f"
      scan_binary "$f"
      ;;
    *)
      : # not an executable/object file — nothing to scan (text, plist,
        # image, etc.)
      ;;
  esac
}

# scan_tree <dir> — scans every regular file under dir.
scan_tree() {
  local root="$1"
  if [[ ! -d "$root" ]]; then
    echo "❌ $SCRIPT_NAME: extraction root does not exist: $root" >&2
    exit 1
  fi
  local saw_any=0
  while IFS= read -r -d '' f; do
    saw_any=1
    scan_file "$f"
  done < <(find "$root" -type f -print0)
  if [[ "$saw_any" -eq 0 ]]; then
    echo "❌ $SCRIPT_NAME: extraction of $ARTIFACT produced zero files — extraction likely failed" >&2
    exit 1
  fi
}

echo "G9 — shipped-build safety scan: $ARTIFACT (type: $TYPE)"

case "$TYPE" in
  deb)
    EXDIR="$WORKDIR/deb-extract"
    mkdir -p "$EXDIR"
    if command -v dpkg-deb >/dev/null 2>&1; then
      dpkg-deb -x "$ARTIFACT" "$EXDIR"
    else
      # Portable fallback for hosts without dpkg-deb (e.g. local macOS dev
      # runs of this script) — a .deb is an `ar` archive containing a
      # data.tar.{gz,xz,zst} member.
      ( cd "$EXDIR" && ar x "$ARTIFACT" && \
        data_member="$(ls data.tar.* | head -1)" && \
        tar -xf "$data_member" )
    fi
    scan_tree "$EXDIR"
    ;;

  rpm)
    if ! command -v rpm2cpio >/dev/null 2>&1; then
      echo "❌ $SCRIPT_NAME: rpm2cpio not found — cannot extract .rpm. Refusing to pass an unscanned artifact; install rpm2cpio (the 'rpm' package) instead of skipping this check." >&2
      exit 1
    fi
    EXDIR="$WORKDIR/rpm-extract"
    mkdir -p "$EXDIR"
    ( cd "$EXDIR" && rpm2cpio "$ARTIFACT" | cpio -idm --quiet )
    scan_tree "$EXDIR"
    ;;

  appimage)
    EXDIR="$WORKDIR/appimage-extract"
    mkdir -p "$EXDIR"
    chmod +x "$ARTIFACT"
    ( cd "$EXDIR" && "$ARTIFACT" --appimage-extract >/dev/null )
    scan_tree "$EXDIR/squashfs-root"
    ;;

  targz)
    EXDIR="$WORKDIR/targz-extract"
    mkdir -p "$EXDIR"
    tar -xzf "$ARTIFACT" -C "$EXDIR"
    scan_tree "$EXDIR"
    ;;

  dmg)
    if [[ "$(uname -s)" != "Darwin" ]]; then
      echo "❌ $SCRIPT_NAME: .dmg scanning requires macOS (hdiutil)." >&2
      exit 1
    fi
    MOUNT="$WORKDIR/dmg-mount"
    mkdir -p "$MOUNT"
    hdiutil attach "$ARTIFACT" -mountpoint "$MOUNT" -nobrowse -readonly -noautoopen -quiet
    scan_tree "$MOUNT"
    hdiutil detach "$MOUNT" -quiet
    ;;

  raw)
    if [[ -d "$ARTIFACT" ]]; then
      scan_tree "$ARTIFACT"
    else
      scan_file "$ARTIFACT"
    fi
    ;;

  *)
    echo "❌ $SCRIPT_NAME: unknown --type '$TYPE'" >&2
    exit 2
    ;;
esac

if [[ "$FOUND" -ne 0 ]]; then
  echo ""
  echo "❌ G9 FAIL: $ARTIFACT contains test-hook material that must not reach a shipped build."
  exit 1
fi

echo "✅ G9 PASS: $ARTIFACT — no PANE_TEST_* strings, no tauri_plugin_playwright symbols."
exit 0
