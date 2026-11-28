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
# -----------------------------------------------------------------------
# PR 487 round 3 — four general hardening requirements (Matt's ruling on
# run 46189608932: the Linux release scan died silently on a missing
# `cpio`, and the fix has to be general, not "install cpio in that job").
# -----------------------------------------------------------------------
#
#   1. TOOL PREFLIGHT. Before touching any artifact, this script computes
#      the full set of external tools the artifacts it was actually asked
#      to scan will need, checks every one of them, and — if any are
#      missing — fails with ONE message naming every missing tool. Never
#      discovers them one at a time mid-scan (which is exactly how a
#      missing `cpio` produced a silent `exit code 1` with no verdict:
#      `rpm2cpio` was checked and confirmed present; `cpio`, the pipe's
#      second half, was not checked at all).
#
#   2. ONE PLACE INSTALLS TOOLING. This script never installs anything
#      itself — it only detects and names what's missing. The one shared
#      place that installs the tools this script's preflight requires is
#      `scripts/setup-scan-tools.sh`. Every call site (release-publish.yml's
#      `build-linux`/`build-and-publish`/`test-apple-signing` jobs,
#      updater-release-assets.yml's `build-macos-updater`,
#      scripts/build-gateway-dmg.sh, scripts/build.sh) runs that script
#      before invoking this one. No caller installs scan tooling on its
#      own — that fragmentation (one job confirming `rpm2cpio` present,
#      nothing anywhere installing `cpio`) is exactly what produced the
#      original failure.
#
#   3. COLLECT, THEN FAIL. This script accepts one or more artifact paths
#      in a single invocation and scans every one of them — one artifact
#      failing to unpack or scan clean does NOT stop the rest. A verdict
#      line is printed for every artifact, a summary is printed at the
#      end, and the script's own exit code is only non-zero if at least
#      one artifact failed. (The original bug depended on the opposite:
#      GitHub Actions' default `bash -eo pipefail` shell meant one
#      `check-no-test-hooks-in-binary.sh` call failing inside a multi-line
#      `run:` block killed every later line in that block — the AppImage
#      was never scanned at all, not because it was clean, but because
#      the step died before reaching it. Callers that used to invoke this
#      script once per artifact on separate lines now pass every artifact
#      to one invocation instead, so this guarantee holds regardless of
#      the calling shell's own `-e` behavior.)
#
#   4. NAMED EXTRACTION FAILURES, NEVER A SILENT EXIT, NEVER A PASS. If an
#      artifact can't be unpacked — a missing-but-expected tool slipping
#      past preflight, a corrupt package, an extraction command that exits
#      non-zero for any reason — that is a named failure for that one
#      artifact (artifact path + the actual error), counted in the
#      failure tally. It is never treated as "nothing found, so clean."
#
# -----------------------------------------------------------------------
# PR 487 round 4 — rpm2cpio's own capability gap, not a missing tool.
# -----------------------------------------------------------------------
#
# Round 3 fixed the missing-`cpio` failure. The next CI run (46195007890)
# hit a DIFFERENT `.rpm` failure, with `cpio` and `rpm2cpio` both present:
# `rpm2cpio` itself exited 1. Round 3's own named-failure message printed
# the tool's stderr faithfully — the stderr really was empty, from a
# `tail -1` on a file that genuinely had nothing in it that run.
#
# Reproduced the exact failure in a clean `ubuntu:22.04` container
# against a deliberately zstd-payload `.rpm` built with `rpmbuild`:
# `rpm2cpio` (4.17.0, the version `apt-get install rpm` provides on
# ubuntu-22.04) exits 1 with "files over 4GB not supported by cpio, use
# rpm2archive instead" on a zstd-compressed payload — `rpm -qp --qf
# '%{PAYLOADCOMPRESSOR}'` on that test package reports `zstd`.
# tauri-bundler's `rpm` crate dependency defaults its own payload
# compression to `rpm`'s own project-wide default, which is zstd level
# 19 on modern `rpm`/tauri-bundler releases. This is NOT a missing-tool
# problem — `cpio` and `rpm2cpio` are both genuinely present — it's
# rpm2cpio's own documented inability to represent this kind of payload
# in the classic cpio archive format at all, and its own error message
# names the tool that can: `rpm2archive`.
#
# Fix: `.rpm` extraction now uses `rpm2archive` (same `rpm` apt package
# that already provides `rpm2cpio` and that every `.rpm`-touching call
# site already installs to BUILD the bundle — no new dependency anywhere)
# to convert the `.rpm` into a plain `.tar.gz`, then unpacks that with
# the same `tar` this script already uses for the `.tar.gz` artifact
# type. Verified end to end, both locally (reproduced the production
# failure and the fix in a disposable `ubuntu:22.04` container against a
# real zstd-payload `.rpm`) and against the real Tauri-built `.rpm` in CI
# (see the report).
#
# Also general per ruling 2 ("every tool failure message must include
# the tool's own error output"): every extraction failure message below
# now prints the FULL captured stderr (collapsed to one line, truncated
# only if pathologically long), not just its last line — and prints an
# explicit "(no stderr output captured)" marker instead of a silent
# empty string when a tool genuinely emits nothing, so a future empty-
# stderr case reads as "this tool said nothing" rather than looking like
# a dropped message.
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
#   check-no-test-hooks-in-binary.sh <artifact-path> [--type TYPE] [<artifact-path> [--type TYPE] ...]
#
#   Pass one or more artifacts in a single invocation (see requirement 3
#   above). TYPE auto-detected from each artifact's own extension if its
#   `--type` is omitted. One of:
#     deb | rpm | appimage | targz | dmg | raw
#   "raw" covers a bare ELF/Mach-O executable or an app-bundle directory
#   (e.g. Pane.app) passed directly, with no packaging to unwrap.
#
# Exit code: 0 = every artifact scanned clean (no PANE_TEST_* strings, no
# playwright plugin symbols, extraction succeeded for all). 1 = at least
# one artifact failed — a disqualifying match, OR a named extraction
# failure. 2 = usage error (preflight tool failures also exit 1, not 2 —
# that's a scan failure, not a usage error).
# =============================================================================
set -uo pipefail
# No `-e`: by design. Every external command this script runs that could
# legitimately fail (extraction, mounting) is explicitly checked with
# `if ! cmd; then ...` so one artifact's failure can be recorded and the
# loop can continue to the next artifact (requirement 3). `-e` would abort
# the whole script on the first non-zero exit, which is the exact bug
# class this round exists to remove.

SCRIPT_NAME="$(basename "$0")"

usage() {
  cat >&2 <<EOF
Usage: $SCRIPT_NAME <artifact-path> [--type deb|rpm|appimage|targz|dmg|raw] [<artifact-path> [--type TYPE] ...]

Pass every artifact to scan in ONE invocation — this script scans all of
them, prints a verdict for each, and only then exits non-zero if any
failed (#470 §25.13 ruling 3). Do not call this script once per artifact
on separate shell lines; a caller shell with 'set -e' (GitHub Actions'
default) will kill later lines the moment an earlier one fails, silently
skipping every artifact after the first failure.
EOF
}

if [[ $# -lt 1 ]]; then
  usage
  exit 2
fi

# ---------------------------------------------------------------------------
# Parse args: one or more "<path> [--type T]" pairs.
# ---------------------------------------------------------------------------
ARTIFACTS=()
ARG_TYPES=()

while [[ $# -gt 0 ]]; do
  case "$1" in
    -h|--help)
      usage
      exit 0
      ;;
    --type)
      echo "❌ $SCRIPT_NAME: '--type' must immediately follow the artifact path it applies to" >&2
      usage
      exit 2
      ;;
    *)
      path="$1"
      shift
      t=""
      if [[ "${1:-}" == "--type" ]]; then
        t="${2:-}"
        shift 2
      fi
      ARTIFACTS+=("$path")
      ARG_TYPES+=("$t")
      ;;
  esac
done

if [[ ${#ARTIFACTS[@]} -eq 0 ]]; then
  usage
  exit 2
fi

WORKDIR="$(mktemp -d)"
MOUNTED_DMGS=()
cleanup() {
  local m
  for m in "${MOUNTED_DMGS[@]:-}"; do
    [[ -n "$m" ]] || continue
    if mount 2>/dev/null | grep -qF "$m"; then
      hdiutil detach "$m" -quiet || true
    fi
  done
  rm -rf "$WORKDIR"
}
trap cleanup EXIT

# ---------------------------------------------------------------------------
# Resolve each artifact to an absolute path + its type, up front, so the
# preflight step below (which needs to know every type involved) and the
# scan loop later both work from the same resolved list.
# ---------------------------------------------------------------------------
TYPES=()
for i in "${!ARTIFACTS[@]}"; do
  a="${ARTIFACTS[$i]}"
  if [[ ! -e "$a" ]]; then
    echo "❌ $SCRIPT_NAME: artifact not found: $a" >&2
    exit 2
  fi
  case "$(uname -s)" in
    Darwin) a="$(cd "$(dirname "$a")" && pwd)/$(basename "$a")" ;;
    *) a="$(readlink -f "$a")" ;;
  esac
  ARTIFACTS[$i]="$a"

  t="${ARG_TYPES[$i]}"
  if [[ -z "$t" ]]; then
    case "$a" in
      *.deb) t="deb" ;;
      *.rpm) t="rpm" ;;
      *.AppImage) t="appimage" ;;
      *.tar.gz|*.tgz) t="targz" ;;
      *.dmg) t="dmg" ;;
      *) t="raw" ;;
    esac
  fi
  case "$t" in
    deb|rpm|appimage|targz|dmg|raw) ;;
    *)
      echo "❌ $SCRIPT_NAME: unknown --type '$t' for $a" >&2
      exit 2
      ;;
  esac
  TYPES+=("$t")
done

# =============================================================================
# REQUIREMENT 1 — tool preflight, aggregated across every artifact type
# actually requested, one message naming everything missing.
# =============================================================================
NEED_STRINGS=0 NEED_NM=0 NEED_FILE=0 NEED_LIPO=0
NEED_RPM2ARCHIVE=0 NEED_TAR=0 NEED_HDIUTIL=0 NEED_DEB_EXTRACT=0
DMG_ON_NON_DARWIN=0
HOST_OS="$(uname -s)"

for t in "${TYPES[@]}"; do
  NEED_STRINGS=1
  NEED_NM=1
  NEED_FILE=1
  [[ "$HOST_OS" == "Darwin" ]] && NEED_LIPO=1
  case "$t" in
    deb) NEED_DEB_EXTRACT=1 ;;
    # rpm2archive (not rpm2cpio|cpio — see the round-4 header note: the
    # classic cpio format can't represent what Tauri's rpm bundler
    # actually produces) writes a .tar.gz, which this script then
    # unpacks with the same `tar` the targz artifact type already needs.
    rpm) NEED_RPM2ARCHIVE=1; NEED_TAR=1 ;;
    targz) NEED_TAR=1 ;;
    dmg)
      if [[ "$HOST_OS" == "Darwin" ]]; then NEED_HDIUTIL=1; else DMG_ON_NON_DARWIN=1; fi
      ;;
    appimage|raw) ;;
  esac
done

MISSING=()

check_tool() {
  local tool="$1" reason="$2"
  command -v "$tool" >/dev/null 2>&1 || MISSING+=("$tool — $reason")
}

[[ "$NEED_STRINGS" -eq 1 ]] && check_tool strings "reads literal PANE_TEST_* strings out of every scanned binary"
[[ "$NEED_NM" -eq 1 ]] && check_tool nm "reads compiled symbol tables to detect tauri_plugin_playwright"
[[ "$NEED_FILE" -eq 1 ]] && check_tool file "classifies extracted files (ELF/Mach-O/other) before deciding how to scan them"
[[ "$NEED_LIPO" -eq 1 ]] && check_tool lipo "thins fat Mach-O binaries into per-architecture slices (macOS)"
[[ "$NEED_RPM2ARCHIVE" -eq 1 ]] && check_tool rpm2archive "unpacks .rpm artifacts into a .tar.gz (apt package 'rpm' on Debian/Ubuntu — the same package that provides rpm2cpio; rpm2cpio itself can't represent a zstd-compressed payload, which is what Tauri's rpm bundler produces, in the classic cpio format — round 4, see script header)"
[[ "$NEED_TAR" -eq 1 ]] && check_tool tar "unpacks .tar.gz artifacts"
[[ "$NEED_HDIUTIL" -eq 1 ]] && check_tool hdiutil "mounts .dmg artifacts (macOS only)"

if [[ "$NEED_DEB_EXTRACT" -eq 1 ]] && ! command -v dpkg-deb >/dev/null 2>&1; then
  fallback_missing=()
  command -v ar >/dev/null 2>&1 || fallback_missing+=("ar")
  command -v tar >/dev/null 2>&1 || fallback_missing+=("tar")
  if [[ ${#fallback_missing[@]} -gt 0 ]]; then
    MISSING+=("dpkg-deb — unpacks .deb artifacts (apt package 'dpkg'); its fallback (ar+tar) is ALSO unavailable here (missing: ${fallback_missing[*]})")
  fi
  # else: dpkg-deb absent but the ar+tar fallback is fully available —
  # not a preflight failure, scan_one_artifact below will use the fallback.
fi

if [[ "$DMG_ON_NON_DARWIN" -eq 1 ]]; then
  MISSING+=("hdiutil — .dmg scanning requires macOS; this host reports '$HOST_OS'")
fi

if [[ ${#MISSING[@]} -gt 0 ]]; then
  echo "❌ $SCRIPT_NAME: missing required tool(s) for the requested scan — refusing to scan anything:" >&2
  for m in "${MISSING[@]}"; do
    echo "   - $m" >&2
  done
  echo "" >&2
  echo "Install these first via scripts/setup-scan-tools.sh — the one shared place every call site installs scan tooling (#470 §25.13 ruling 2). This script never installs tooling itself, and does not partially scan when a dependency is missing." >&2
  exit 1
fi

# =============================================================================
# Scanning machinery (per-binary / per-file / per-tree), unchanged in
# substance from the single-artifact version of this script — now called
# from a per-artifact wrapper (scan_one_artifact) that never lets a
# failure escape as a bare `exit`.
# =============================================================================
FOUND=0

# capture_err <stderr-file> — collapses a captured stderr file into one
# line for a failure message. Ruling 2 (round 4): "every tool failure
# message must include the tool's own error output" — not just its last
# line, and never a silent empty string when the tool genuinely emitted
# nothing (that ambiguity — "did the message get dropped, or did the
# tool really say nothing?" — is exactly what made run 46195007890's
# "rpm2cpio failed (exit 1): " unreadable).
capture_err() {
  local f="$1"
  if [[ ! -s "$f" ]]; then
    echo "(no stderr output captured)"
    return
  fi
  local out
  out="$(tr '\n' ' ' < "$f" | sed -E 's/[[:space:]]+/ /g; s/^ //; s/ $//')"
  echo "${out:0:800}"
}

fail_match() {
  local path="$1" kind="$2" detail="$3"
  echo "❌ G9 FAIL: $kind in $path"
  echo "   $detail"
  FOUND=1
}

scan_binary() {
  local bin="$1"

  local test_hits
  test_hits="$(strings -a "$bin" 2>/dev/null | grep -o 'PANE_TEST_[A-Z0-9_]*' | sort -u || true)"
  if [[ -n "$test_hits" ]]; then
    fail_match "$bin" "PANE_TEST_* string" "$(echo "$test_hits" | tr '\n' ' ')"
  fi

  local pw_hits
  pw_hits="$( { nm -C "$bin" 2>/dev/null || true; nm -D -C "$bin" 2>/dev/null || true; } | grep -F 'tauri_plugin_playwright' | sort -u || true)"
  if [[ -z "$pw_hits" ]]; then
    pw_hits="$(strings -a "$bin" 2>/dev/null | grep -F 'tauri_plugin_playwright' | sort -u || true)"
  fi
  if [[ -n "$pw_hits" ]]; then
    local pw_excerpt
    pw_excerpt="$(printf '%s' "$pw_hits" | awk 'NR<=5' )"
    pw_excerpt="${pw_excerpt//$'\n'/ | }"
    fail_match "$bin" "tauri_plugin_playwright compiled symbol" "${pw_excerpt:0:1000}"
  fi
}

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

# scan_tree_safe <dir> <artifact-label> — scans every regular file under
# dir. Unlike the original single-artifact script, this NEVER calls
# `exit` — "extraction root missing" / "zero files found" are both
# returned as a named failure (ruling 4) so the caller's per-artifact loop
# can record it and move on to the next artifact (ruling 3).
scan_tree_safe() {
  local root="$1" label="$2"
  if [[ ! -d "$root" ]]; then
    echo "❌ G9 FAIL: $label — extraction root does not exist after unpacking ($root)"
    return 1
  fi
  local saw_any=0
  while IFS= read -r -d '' f; do
    saw_any=1
    scan_file "$f"
  done < <(find "$root" -type f -print0)
  if [[ "$saw_any" -eq 0 ]]; then
    echo "❌ G9 FAIL: $label — extraction produced zero files (extraction likely failed silently; refusing to treat an empty result as clean)"
    return 1
  fi
  return 0
}

# scan_one_artifact <artifact> <type> <index> — the per-artifact driver.
# Returns 0 (clean) or 1 (failed — content match OR named extraction
# failure). Never calls `exit`; every risky command is guarded with
# `if ! cmd`.
scan_one_artifact() {
  local artifact="$1" type="$2" idx="$3"
  local exdir_base="$WORKDIR/artifact-$idx"
  mkdir -p "$exdir_base"
  FOUND=0

  echo "G9 — shipped-build safety scan: $artifact (type: $type)"

  case "$type" in
    deb)
      local EXDIR="$exdir_base/deb-extract"
      mkdir -p "$EXDIR"
      if command -v dpkg-deb >/dev/null 2>&1; then
        if ! dpkg-deb -x "$artifact" "$EXDIR" 2>"$exdir_base/extract.err"; then
          echo "❌ G9 FAIL: $artifact — dpkg-deb -x failed: $(capture_err "$exdir_base/extract.err")"
          return 1
        fi
      else
        if ! ( cd "$EXDIR" && ar x "$artifact" && data_member="$(ls data.tar.* 2>/dev/null | head -1)" && [[ -n "$data_member" ]] && tar -xf "$data_member" ) 2>"$exdir_base/extract.err"; then
          echo "❌ G9 FAIL: $artifact — ar/tar fallback .deb extraction failed: $(capture_err "$exdir_base/extract.err")"
          return 1
        fi
      fi
      scan_tree_safe "$EXDIR" "$artifact" || return 1
      ;;

    rpm)
      # Round 4: rpm2cpio itself can exit 1 on a Tauri-built .rpm even
      # with cpio present — it refuses to represent a zstd-compressed
      # payload (Tauri's rpm bundler's own default) in the classic cpio
      # archive format at all ("files over 4GB not supported by cpio,
      # use rpm2archive instead" — not a real 4GB file, rpm2cpio's own
      # generic bail-out for this case). Use rpm2archive (same `rpm`
      # package) to produce a .tar.gz instead, then unpack that with
      # plain tar. See the script header for the full diagnosis.
      local EXDIR="$exdir_base/rpm-extract"
      mkdir -p "$EXDIR"
      local rpm_basename
      rpm_basename="$(basename "$artifact")"
      local RPM_COPY="$exdir_base/$rpm_basename"
      local step_rc=0

      # rpm2archive writes its output next to its INPUT file
      # (<input>.tgz), not relative to cwd — work on a copy inside our
      # own writable exdir so this never depends on the original
      # artifact's directory being writable.
      if ! cp "$artifact" "$RPM_COPY" 2>"$exdir_base/cp.err"; then
        echo "❌ G9 FAIL: $artifact — copying artifact into scan workdir failed: $(capture_err "$exdir_base/cp.err")"
        return 1
      fi

      # Diagnostic, non-fatal: name the payload compressor every time,
      # not just on failure — this is the exact piece of the artifact's
      # own metadata that took a manual re-derivation to find this round
      # (ruling 1: "including how its payload is compressed").
      if command -v rpm >/dev/null 2>&1; then
        local payload_info
        payload_info="$(rpm -qp --nosignature --queryformat 'payload compressor=%{PAYLOADCOMPRESSOR} format=%{PAYLOADFORMAT} flags=%{PAYLOADFLAGS}' "$RPM_COPY" 2>/dev/null || true)"
        [[ -n "$payload_info" ]] && echo "   $artifact: $payload_info"
      fi

      rpm2archive "$RPM_COPY" >"$exdir_base/rpm2archive.out" 2>"$exdir_base/rpm2archive.err"
      step_rc=$?
      local TGZ_FILE="$RPM_COPY.tgz"
      if [[ "$step_rc" -ne 0 ]]; then
        echo "❌ G9 FAIL: $artifact — rpm2archive failed (exit $step_rc): $(capture_err "$exdir_base/rpm2archive.err")"
        return 1
      fi
      if [[ ! -s "$TGZ_FILE" ]]; then
        echo "❌ G9 FAIL: $artifact — rpm2archive exited 0 but produced no (or empty) .tar.gz output"
        return 1
      fi

      if ! tar -xzf "$TGZ_FILE" -C "$EXDIR" 2>"$exdir_base/tar.err"; then
        echo "❌ G9 FAIL: $artifact — tar -xzf (unpacking rpm2archive's output) failed: $(capture_err "$exdir_base/tar.err")"
        return 1
      fi
      scan_tree_safe "$EXDIR" "$artifact" || return 1
      ;;

    appimage)
      local EXDIR="$exdir_base/appimage-extract"
      mkdir -p "$EXDIR"
      chmod +x "$artifact" 2>/dev/null || true
      if ! ( cd "$EXDIR" && "$artifact" --appimage-extract >/dev/null 2>"$exdir_base/extract.err" ); then
        echo "❌ G9 FAIL: $artifact — --appimage-extract failed: $(capture_err "$exdir_base/extract.err")"
        return 1
      fi
      scan_tree_safe "$EXDIR/squashfs-root" "$artifact" || return 1
      ;;

    targz)
      local EXDIR="$exdir_base/targz-extract"
      mkdir -p "$EXDIR"
      if ! tar -xzf "$artifact" -C "$EXDIR" 2>"$exdir_base/extract.err"; then
        echo "❌ G9 FAIL: $artifact — tar -xzf failed: $(capture_err "$exdir_base/extract.err")"
        return 1
      fi
      scan_tree_safe "$EXDIR" "$artifact" || return 1
      ;;

    dmg)
      local MOUNT="$exdir_base/dmg-mount"
      mkdir -p "$MOUNT"
      if ! hdiutil attach "$artifact" -mountpoint "$MOUNT" -nobrowse -readonly -noautoopen -quiet 2>"$exdir_base/extract.err"; then
        echo "❌ G9 FAIL: $artifact — hdiutil attach failed: $(capture_err "$exdir_base/extract.err")"
        return 1
      fi
      MOUNTED_DMGS+=("$MOUNT")
      local tree_rc=0
      scan_tree_safe "$MOUNT" "$artifact" || tree_rc=1
      hdiutil detach "$MOUNT" -quiet || true
      [[ "$tree_rc" -eq 0 ]] || return 1
      ;;

    raw)
      if [[ -d "$artifact" ]]; then
        scan_tree_safe "$artifact" "$artifact" || return 1
      else
        scan_file "$artifact"
      fi
      ;;
  esac

  if [[ "$FOUND" -ne 0 ]]; then
    echo "❌ G9 FAIL: $artifact contains test-hook material that must not reach a shipped build."
    return 1
  fi

  echo "✅ G9 PASS: $artifact — no PANE_TEST_* strings, no tauri_plugin_playwright symbols."
  return 0
}

# =============================================================================
# REQUIREMENTS 3 & 4 — scan every artifact, verdict for each, exit
# non-zero at the end if any failed. No early exit on any single
# artifact's failure.
# =============================================================================
TOTAL=${#ARTIFACTS[@]}
FAIL_COUNT=0
SUMMARY=()

for i in "${!ARTIFACTS[@]}"; do
  if scan_one_artifact "${ARTIFACTS[$i]}" "${TYPES[$i]}" "$i"; then
    SUMMARY+=("✅ PASS: ${ARTIFACTS[$i]}")
  else
    FAIL_COUNT=$((FAIL_COUNT + 1))
    SUMMARY+=("❌ FAIL: ${ARTIFACTS[$i]}")
  fi
done

echo ""
echo "=== G9 summary: $TOTAL artifact(s) scanned, $FAIL_COUNT failed ==="
for line in "${SUMMARY[@]}"; do
  echo "  $line"
done

if [[ "$FAIL_COUNT" -gt 0 ]]; then
  exit 1
fi
exit 0
