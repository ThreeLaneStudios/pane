#!/usr/bin/env bash
# =============================================================================
# check-provider-base-url-resolver.sh — #512 regrowth guard
# =============================================================================
#
# Matt's ruling 7 (#512): "A guard so the list cannot regrow: CI fails if a
# provider's address appears anywhere in app code outside the resolver.
# General, by pattern, wired into CI, with a self-test, like the other
# guards."
#
# What this catches: a hosted-provider API host, with its request scheme
# (`https://`/`http://`), appearing as a literal in `src-tauri/src/` outside
# the resolver's own files. This is exactly the shape #512 itself fixed —
# six of the seventeen call sites it converted (`image_gen.rs`,
# `connections.rs`, `lib.rs`'s embeddings arms) had a bare literal with no
# override of any kind reachable from a compiled app. This guard is what
# stops a new call site from reintroducing one.
#
# Why the scheme prefix, not a bare hostname: this codebase's own
# user-facing error strings legitimately mention these domains with no
# scheme at all (e.g. system_files.rs: "Add credits at
# openrouter.ai/settings/credits", "console.anthropic.com/settings/plans"),
# and those are plain help text, never a request URL. A request-URL literal
# in this codebase has *always* carried its scheme (confirmed by the #512
# audit's own exhaustive grep, which found no string-concatenation
# construction of a bare hostname anywhere) — so anchoring on
# `https?://<host>` catches every real request-URL shape and leaves every
# help-text mention alone, with no need for a second, content-based
# classifier.
#
# Allowlist — BY PATH, not by a hand-maintained list of exempted strings or
# inline `// CI-ALLOW:`-style annotations (#512 Matt stop condition: a guard
# that can't be made general without a hand-maintained string list must be
# reported, not shipped disguised as one). Exactly four files are
# allowlisted, each for the same reason: it is the one file that legitimately
# calls `ai::provider::resolve_test_base_url()` (or, for `ai/provider.rs`
# itself, defines it) with the real literal as that call's own
# `production_default` argument — the one place each literal is permitted to
# live. Every Rust test file/module is separately exempted by PATH as well
# (any file under a `tests/` directory, or whose own filename contains
# "test"), mirroring the existing G1–G8 guards' own `--glob '!*test*.rs'`-
# shaped test exclusion: test fixtures intentionally point at mockito/
# loopback servers or assert the real literal as a "did the default change"
# sanity check, neither of which is a live network call.
#
# Scope is `src-tauri/src/` only — this is a backend HTTP-dispatch problem;
# the frontend's `NewProviderModal.svelte` placeholder defaults (shown as a
# hint in a custom-connection form field, never dispatched over the wire)
# are a different, UI-only concern and out of scope by directory, not by an
# exempted string.
#
# `e2e/journeys/mock-ollama.mjs` (named explicitly in the #512 scope doc as
# a file this guard must tolerate) is covered the same trivial way — it
# lives outside `src-tauri/src/` entirely, so the directory scope already
# excludes it; it also mocks Ollama, which has no fixed hosted address in
# this pattern list at all (Ollama is user-configurable, not a hardcoded
# literal — see docs/audits/2026-11-29-scope-provider-base-url-override.md §D).
#
# Usage: check-provider-base-url-resolver.sh
# Env:   REPO_ROOT — override the repo root (used by this guard's own
#        self-test, scripts/ci-guards/test-provider-base-url-resolver-guard.sh,
#        to point this script at a throwaway fixture tree instead of the
#        real repo).
# Exit:  0 — no provider address found outside the resolver's own files
#        1 — at least one violation (printed, with file:line)
# =============================================================================
set -euo pipefail

if ! command -v rg &>/dev/null; then
  for _rg_candidate in \
    /opt/homebrew/bin/rg \
    /usr/bin/rg \
    /usr/local/bin/rg \
    "/opt/homebrew/lib/node_modules/@anthropic-ai/claude-code/vendor/ripgrep/arm64-darwin/rg" \
    "/opt/homebrew/lib/node_modules/@anthropic-ai/claude-code/vendor/ripgrep/x64-darwin/rg"; do
    if [[ -x "$_rg_candidate" ]]; then
      export PATH="$(dirname "$_rg_candidate"):${PATH}"
      break
    fi
  done
fi

if ! command -v rg &>/dev/null; then
  echo "❌ check-provider-base-url-resolver.sh: ripgrep (rg) not found." >&2
  exit 2
fi

REPO_ROOT="${REPO_ROOT:-$(git -C "$(dirname "$0")" rev-parse --show-toplevel)}"
cd "$REPO_ROOT"

SCAN_ROOT="src-tauri/src"

if [[ ! -d "$SCAN_ROOT" ]]; then
  echo "❌ check-provider-base-url-resolver.sh: scan root '$SCAN_ROOT' does not exist under REPO_ROOT='$REPO_ROOT'." >&2
  exit 2
fi

# The resolver's own files — the only place each provider's production
# literal is permitted to live, as the production_default argument to its
# own ai::provider::resolve_test_base_url() call.
ALLOWLISTED_FILES=(
  "src-tauri/src/ai/provider.rs"
  "src-tauri/src/ai/openrouter.rs"
  "src-tauri/src/ai/anthropic.rs"
  "src-tauri/src/ai/web.rs"
)

# Hosted-provider API hosts in scope, with scheme required (see header
# comment for why). http and https both matched, though every real call
# site in this codebase today uses https.
PATTERN='https?://(openrouter\.ai|api\.venice\.ai|api\.anthropic\.com|api\.search\.brave\.com)'

raw_hits=$(rg --no-heading -n --type rust -e "$PATTERN" "$SCAN_ROOT" 2>/dev/null || true)

violations=""
while IFS= read -r line; do
  [[ -z "$line" ]] && continue
  filepath="${line%%:*}"

  skip=0
  for allowed in "${ALLOWLISTED_FILES[@]}"; do
    if [[ "$filepath" == "$allowed" ]]; then
      skip=1
      break
    fi
  done

  # Test-fixture exemption, by path: any file under a tests/ directory, or
  # whose own filename contains "test" (case-sensitive match on the actual
  # filename token, same spirit as run-guards.sh's `--glob '!*test*.rs'`).
  base="$(basename "$filepath")"
  if [[ "$filepath" == */tests/* ]] || [[ "$base" == *test* ]]; then
    skip=1
  fi

  [[ "$skip" -eq 1 ]] && continue

  violations="${violations}${line}"$'\n'
done <<< "$raw_hits"

violations=$(printf '%s' "$violations" | grep -v '^$' || true)

if [[ -n "$violations" ]]; then
  echo "❌ PROVIDER-BASE-URL-RESOLVER REGROWTH GUARD FAIL (#512)"
  echo ""
  echo "A hosted-provider address literal was found outside the #512 resolver's own files:"
  echo ""
  echo "$violations"
  echo ""
  echo "Every hosted-provider base URL must be read through"
  echo "ai::provider::resolve_test_base_url() — via ai/openrouter.rs's"
  echo "openrouter_api_base()/venice_api_base(), ai/anthropic.rs's"
  echo "anthropic_api_base(), or ai/web.rs's brave_api_url() — never a bare"
  echo "literal at a new call site. See docs/spec/testing.md §25.13 and"
  echo "docs/spec/ai-integration.md."
  exit 1
fi

echo "✅ check-provider-base-url-resolver.sh PASS — no hosted-provider address literal found outside the resolver's own files"
exit 0
