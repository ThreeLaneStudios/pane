#!/usr/bin/env bash
# =============================================================================
# check-tauri-npm-version-parity.sh — #570 Tauri crate/npm parity guard
# =============================================================================
#
# The failure this fixes: the v1.0.90-dev release run (46704502917) died one
# second into "Build Linux bundles", before a single crate compiled, with
# the Tauri CLI's own pre-build check:
#
#   Found version mismatched Tauri packages. Make sure the NPM package and
#   Rust crate versions are on the same major/minor releases:
#   tauri-plugin-updater (v2.12.0) : @tauri-apps/plugin-updater (v2.11.0)
#
# `src-tauri/Cargo.lock` had tauri-plugin-updater at 2.12.0 while
# pnpm-lock.yaml had @tauri-apps/plugin-updater resolved to 2.11.0. The
# frontend build does not run this check — only `tauri build`/`tauri
# bundle` does, at bundle time — which is why a mismatch reached a release
# tag before anything caught it. This guard runs the same comparison on
# every pull request, from the real lockfiles, so a future mismatch fails
# fast and in CI instead of at tag time.
#
# Pairing rule (confirmed from the CLI's own error message shape, seen
# verbatim across multiple real tauri-apps/tauri and downstream-app issues,
# e.g. tauri-apps/tauri#14875's "tauri (v2.10.0) : @tauri-apps/api (v2.9.x)"
# and this repo's own v1.0.90-dev failure's "tauri-plugin-updater (v2.12.0)
# : @tauri-apps/plugin-updater (v2.11.0)"):
#   - crate `tauri`            <-> npm `@tauri-apps/api`
#     (the one hand-mapped pair — the JS/TS bindings for the `tauri` crate
#     ship as `@tauri-apps/api`, not `@tauri-apps/tauri`)
#   - crate `tauri-plugin-X`   <-> npm `@tauri-apps/plugin-X`
#     (the CLI's generic rule — every plugin crate pairs with the npm
#     package of the same X)
# This script derives both from the real `src-tauri/Cargo.lock` and
# `pnpm-lock.yaml` at run time — there is no hardcoded pair list to rot as
# plugins are added or removed.
#
# Unpaired crates (a `tauri-plugin-X` crate with no `@tauri-apps/plugin-X`
# entry in pnpm-lock.yaml's root `dependencies` — e.g. tauri-plugin-deep-
# link, tauri-plugin-log, tauri-plugin-playwright in this app today, which
# are Rust-side only and never called from JS) are reported but SKIPPED,
# not failed: there is nothing on the npm side to be out of sync with.
#
# devDependencies (`@tauri-apps/cli`, `@srsholmes/tauri-playwright`) are
# deliberately excluded from the npm side: the CLI's mismatch check is
# about packages that ship in the bundled app (dependencies), not the CLI
# tool itself or test tooling.
#
# Compares MAJOR and MINOR only, patch allowed to differ — matching the
# CLI's own stated rule ("same major/minor releases"). Versions are read
# from pnpm-lock.yaml's RESOLVED version (importers["."].dependencies.*.
# version), not the package.json range, because a `~`/`^` range can hide a
# real mismatch (e.g. this repo's own `@tauri-apps/plugin-dialog: ~2.7.1`
# against crate `2.7.3` resolves fine — both are 2.7.x — but the range
# alone doesn't prove that; the lockfile's resolved version does).
#
# Usage: check-tauri-npm-version-parity.sh
# Env:   REPO_ROOT — override the repo root (used by this guard's own
#        self-test, scripts/ci-guards/test-tauri-npm-version-parity-guard.sh,
#        to point this script at a throwaway fixture tree instead of the
#        real repo).
# Exit:  0 — every comparable crate/npm-package pair matches on major.minor
#        1 — at least one pair mismatches (printed, named)
#        2 — setup/parsing error (missing files, zero crates found on the
#            crate side, or zero pairs formed because the npm side found no
#            resolved @tauri-apps/* entries to match the crates it did find
#            — either empty side refuses to report a trivial pass)
# =============================================================================
set -euo pipefail

if ! command -v python3 &>/dev/null; then
  echo "❌ check-tauri-npm-version-parity.sh: python3 is required." >&2
  exit 2
fi

if ! python3 -c "import yaml" &>/dev/null; then
  echo "❌ check-tauri-npm-version-parity.sh: PyYAML is required (pip install pyyaml)." >&2
  exit 2
fi

REPO_ROOT="${REPO_ROOT:-$(git -C "$(dirname "$0")" rev-parse --show-toplevel)}"

python3 - "$REPO_ROOT" <<'PYEOF'
import os
import re
import sys

import yaml

repo_root = sys.argv[1]
os.chdir(repo_root)

CARGO_LOCK = "src-tauri/Cargo.lock"
PNPM_LOCK = "pnpm-lock.yaml"

if not os.path.isfile(CARGO_LOCK):
    print(f"❌ check-tauri-npm-version-parity.sh: '{CARGO_LOCK}' not found under REPO_ROOT='{repo_root}'.", file=sys.stderr)
    sys.exit(2)
if not os.path.isfile(PNPM_LOCK):
    print(f"❌ check-tauri-npm-version-parity.sh: '{PNPM_LOCK}' not found under REPO_ROOT='{repo_root}'.", file=sys.stderr)
    sys.exit(2)

# ---------------------------------------------------------------------------
# Parse Cargo.lock: name -> version, one entry per [[package]] block. This
# is a deliberately narrow hand-rolled reader (not a full TOML parser) —
# Cargo.lock's [[package]] shape is stable and simple enough that the repo's
# other ci-guards scripts (see check-provider-base-url-resolver.sh) already
# prefer a targeted reader over a new parsing dependency.
# ---------------------------------------------------------------------------
crate_versions = {}
cur_name = None
with open(CARGO_LOCK) as f:
    for raw_line in f:
        line = raw_line.strip()
        if line == "[[package]]":
            cur_name = None
            continue
        m = re.match(r'^name\s*=\s*"([^"]+)"$', line)
        if m:
            cur_name = m.group(1)
            continue
        m = re.match(r'^version\s*=\s*"([^"]+)"$', line)
        if m and cur_name is not None:
            # First [[package]] block wins if a name repeats at more than
            # one resolved version in the dependency graph (a pre-existing,
            # separate concern this guard does not adjudicate).
            crate_versions.setdefault(cur_name, m.group(1))
            cur_name = None

# ---------------------------------------------------------------------------
# Parse pnpm-lock.yaml: resolved top-level `dependencies` versions for the
# root importer ("."). devDependencies is deliberately NOT read — see
# header comment.
# ---------------------------------------------------------------------------
with open(PNPM_LOCK) as f:
    lock = yaml.safe_load(f) or {}

root_importer = (lock.get("importers") or {}).get(".") or {}
npm_versions = {}
for name, entry in (root_importer.get("dependencies") or {}).items():
    version = entry.get("version") if isinstance(entry, dict) else None
    if not version:
        continue
    # Strip a peer-dependency suffix in parens, e.g. "3.33.1(foo@1.0.0)".
    stripped = re.match(r'^[^(]+', version)
    if stripped:
        npm_versions[name] = stripped.group(0)


def major_minor(version):
    parts = version.split(".")
    if len(parts) < 2:
        return None
    return (parts[0], parts[1])


# ---------------------------------------------------------------------------
# Build crate <-> npm-package pairs. See header comment for the basis of
# both the `tauri` <-> `@tauri-apps/api` hand mapping and the generic
# `tauri-plugin-X` <-> `@tauri-apps/plugin-X` rule.
# ---------------------------------------------------------------------------
PAIR_PREFIX = "tauri-plugin-"

pairs = []
unpaired = []

if "tauri" in crate_versions:
    if "@tauri-apps/api" in npm_versions:
        pairs.append(("tauri", crate_versions["tauri"], "@tauri-apps/api", npm_versions["@tauri-apps/api"]))
    else:
        unpaired.append(("tauri", crate_versions["tauri"]))

for crate_name in sorted(crate_versions):
    if not crate_name.startswith(PAIR_PREFIX):
        continue
    crate_version = crate_versions[crate_name]
    suffix = crate_name[len(PAIR_PREFIX):]
    npm_name = f"@tauri-apps/plugin-{suffix}"
    if npm_name in npm_versions:
        pairs.append((crate_name, crate_version, npm_name, npm_versions[npm_name]))
    else:
        # No npm counterpart in dependencies for this crate (e.g. a
        # Rust-only plugin never called from JS) — not comparable, not a
        # failure.
        unpaired.append((crate_name, crate_version))

if not pairs and not unpaired:
    print(
        "❌ check-tauri-npm-version-parity.sh: zero pairs to compare (crate side "
        f"empty) — found zero `tauri`/`tauri-plugin-*` crates in {CARGO_LOCK} — "
        "parsing itself is broken, refusing to report a trivial pass.",
        file=sys.stderr,
    )
    sys.exit(2)

if not pairs and unpaired:
    # The crate side parsed fine — it found `tauri`/`tauri-plugin-*` entries
    # (every one of them is sitting in `unpaired`, because none matched an
    # npm counterpart) — but the npm side contributed zero successful pairs.
    # This is the vacuous-pass case: a pnpm-lock.yaml schema change, a
    # per-dependency key rename (e.g. the resolved-version field renamed out
    # from under `npm_versions`'s `entry.get("version")` read above), or the
    # root importer's `dependencies` map going missing/empty entirely would
    # all land here, whether or not `npm_versions` itself ended up empty —
    # both produce the identical "every crate falls into unpaired" shape, so
    # both are the SAME condition from this guard's point of view and both
    # must fail the same way.
    crate_names = ", ".join(f"`{name}`" for name, _ in unpaired)
    print(
        "❌ check-tauri-npm-version-parity.sh: zero pairs to compare (npm side "
        f"empty) — found {len(unpaired)} `tauri`/`tauri-plugin-*` crate(s) in "
        f"{CARGO_LOCK} ({crate_names}) but zero resolved @tauri-apps/* entries "
        f"in {PNPM_LOCK}'s root importer `dependencies` matched any of them — "
        "npm-side parsing itself is broken (lockfile schema change, a "
        "per-dependency key rename, or the root importer's `dependencies` map "
        "going missing/empty), refusing to report a trivial pass.",
        file=sys.stderr,
    )
    sys.exit(2)

print(
    f"Tauri crate/npm-package pairs found ({len(pairs)} compared, "
    f"{len(unpaired)} unpaired — skipped, no npm counterpart):"
)
print()

mismatches = []
for crate_name, crate_version, npm_name, npm_version in pairs:
    ok = major_minor(crate_version) == major_minor(npm_version)
    status = "✅" if ok else "❌"
    print(f"  {status} {crate_name} (v{crate_version}) : {npm_name} (v{npm_version})")
    if not ok:
        mismatches.append((crate_name, crate_version, npm_name, npm_version))

if unpaired:
    print()
    print("Unpaired crates (no npm counterpart in dependencies — skipped):")
    for crate_name, crate_version in unpaired:
        print(f"  ⏭ {crate_name} (v{crate_version})")

print()
if mismatches:
    print("❌ TAURI/NPM VERSION PARITY GUARD FAIL (#570)")
    print()
    print("Found version mismatched Tauri packages. Make sure the NPM package and Rust")
    print("crate versions are on the same major/minor releases:")
    for crate_name, crate_version, npm_name, npm_version in mismatches:
        print(f"{crate_name} (v{crate_version}) : {npm_name} (v{npm_version})")
    print()
    print(
        "This is the same check `tauri build`/`tauri bundle` runs at bundle time "
        "(the v1.0.90-dev release failure, run 46704502917, hit exactly this). Fix "
        "it here before it reaches a release tag."
    )
    sys.exit(1)

print(
    f"✅ check-tauri-npm-version-parity.sh PASS — all {len(pairs)} Tauri "
    "crate/npm-package pair(s) match on major.minor."
)
sys.exit(0)
PYEOF
