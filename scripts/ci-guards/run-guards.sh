#!/usr/bin/env bash
# =============================================================================
# CI Guard Runner — Pane hardcoded-constant guards (G1–G6)
# =============================================================================
# Usage:
#   run-guards.sh g1            — run guard G1 only
#   run-guards.sh g2            — run guard G2 only
#   run-guards.sh all           — run all guards (G1–G6)
#   run-guards.sh test          — run unit tests against fixtures
#
# Mode (per-guard, configured via env var):
#   G1_MODE=report   (default) — log violations, never fail the build
#   G1_MODE=fail               — log violations AND exit non-zero
#   Same for G2_MODE … G6_MODE
#
# Output format per violation:
#   file:line — matched literal — GUARD_ID — mode:MODE — audit:AUDIT_REF
#
# Allowlist (per-guard, via inline comment on same line as violation):
#   G1 / G2: // CI-ALLOW: hardcoded-sampling
#   G3:       // CI-ALLOW: hardcoded-model
#   G4:       // PICKER-SEED: <description>   (annotation, not allowlist)
#   G5:       // CI-ALLOW: hardcoded-window
#   G6:       (no allowlist; constants are the only sanctioned pattern)
#   G10:      // CI-ALLOW: secret-logging
#
# Reed must approve any allowlist addition in audit.
# Do NOT add any allowlists in the initial landing PR (#1320). Same rule
# applies to G10's own initial landing PR (#616) — report-only, unfiltered,
# per #1320's own precedent.
#
# G10 (#616) is NOT G9 — G9 is already taken by the shipped-binary
# test-hook scanner (scripts/check-no-test-hooks-in-binary.sh), a different
# artifact (compiled binary vs. source) checking a different thing (test
# hooks vs. secret-derived logging). See
# ~/Shared/Pane/docs/audits/2026-12-05-scope-616-secret-logging-guard.md.
#
# Spec: docs/dev-hygiene-playbook.md — Appendix E: CI Guard Catalog (G1–G6)
# Audit: ~/Shared/ExampleApp/docs/audits/2026-05-31-hardcoded-models-audit.md §7
# Audit: ~/Shared/ExampleApp/docs/audits/2026-05-31-1336-protocol-durability-audit.md §8
# =============================================================================
set -euo pipefail

# Locate ripgrep — check PATH first, then known local-dev locations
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
  echo "❌ ripgrep (rg) not found in PATH or known locations. Install: brew install ripgrep" >&2
  exit 1
fi

REPO_ROOT="${REPO_ROOT:-$(git -C "$(dirname "$0")" rev-parse --show-toplevel)}"
AUDIT_REF="docs/dev-hygiene-playbook.md#appendix-e-ci-guard-catalog-g1g5"
AUDIT_DOC="~/Shared/ExampleApp/docs/audits/2026-05-31-hardcoded-models-audit.md §7"

# Track overall exit code — stays 0 unless a guard in fail mode has violations
OVERALL_EXIT=0

# ---------------------------------------------------------------------------
# Utility: print_header / print_pass / print_fail / print_report_only
# ---------------------------------------------------------------------------
print_header() {
  local guard_id="$1" desc="$2" mode="$3"
  echo ""
  echo "┌─────────────────────────────────────────────────────────────────"
  echo "│ ${guard_id}: ${desc}"
  echo "│ Mode: ${mode} | Spec: ${AUDIT_REF}"
  echo "├─────────────────────────────────────────────────────────────────"
}

print_footer_pass() {
  local guard_id="$1"
  echo "│ ✅ No violations found"
  echo "└─ ${guard_id} PASS"
}

print_footer_report() {
  local guard_id="$1" count="$2"
  echo "│"
  echo "│ 📋 REPORT-ONLY: ${count} violation(s) — build NOT failed (mode=report)"
  echo "│    Fix tracked in downstream issues per #536 Phase 1d sequence"
  echo "└─ ${guard_id} REPORT (${count} violation(s))"
}

print_footer_fail() {
  local guard_id="$1" count="$2"
  echo "│"
  echo "│ ❌ FAIL: ${count} violation(s) — build failed (mode=fail)"
  echo "└─ ${guard_id} FAIL (${count} violation(s))"
}

# ---------------------------------------------------------------------------
# run_guard <GUARD_ID> <DESCRIPTION> <ALLOWLIST_TAG> <rg output>
# Processes rg output: filters allowlisted lines, formats violations,
# then applies mode (report = always exit 0, fail = exit 1 if violations).
# ---------------------------------------------------------------------------
run_guard() {
  local guard_id="$1"
  local description="$2"
  local allowlist_tag="$3"
  local rg_output="$4"

  local mode_var="G${guard_id#G}_MODE"
  local mode="${!mode_var:-report}"

  print_header "$guard_id" "$description" "$mode"

  if [[ -z "$rg_output" ]]; then
    print_footer_pass "$guard_id"
    return 0
  fi

  local count=0
  while IFS= read -r line; do
    [[ -z "$line" ]] && continue

    # Skip lines containing the allowlist tag (inline CI-ALLOW / PICKER-SEED)
    if [[ -n "$allowlist_tag" ]] && [[ "$line" == *"$allowlist_tag"* ]]; then
      echo "│ ⏭ ALLOWLISTED: $line"
      continue
    fi

    # rg output with --no-heading -n: filepath:linenum:content
    local filepath lineno content
    filepath=$(echo "$line" | cut -d: -f1)
    lineno=$(echo "$line" | cut -d: -f2)
    content=$(echo "$line" | cut -d: -f3- | sed 's/^[[:space:]]*//')

    echo "│ VIOLATION: ${filepath}:${lineno} — ${content} — ${guard_id} — mode:${mode} — audit:${AUDIT_REF}"
    ((count++)) || true
  done <<< "$rg_output"

  if [[ "$count" -eq 0 ]]; then
    print_footer_pass "$guard_id"
    return 0
  fi

  if [[ "$mode" == "fail" ]]; then
    print_footer_fail "$guard_id" "$count"
    OVERALL_EXIT=1
    return 1
  else
    print_footer_report "$guard_id" "$count"
    return 0
  fi
}

# ---------------------------------------------------------------------------
# Guard implementations
# Each function runs rg with the exact patterns from audit §7 / issue #1320,
# pipes to run_guard for formatting and mode handling.
# ---------------------------------------------------------------------------

guard_g1() {
  local description="Forbid hardcoded temperature literals in non-test Rust/TS source"

  # Rust: both JSON body key and struct field assignment
  local rust_output
  rust_output=$(rg --no-heading -n --type rust \
    -e '"temperature"\s*:\s*[0-9]' \
    -e 'temperature:\s*[0-9]' \
    --glob '!*_tests.rs' \
    --glob '!*tests*.rs' \
    --glob '!*test*.rs' \
    --glob '!target/**' \
    "${REPO_ROOT}/src-tauri/src/" 2>/dev/null || true)

  # TypeScript/Svelte: JSON body temperature literals
  local ts_output
  ts_output=$(rg --no-heading -n \
    --type-add 'frontend:*.{ts,tsx,svelte}' -t frontend \
    -e '"temperature"\s*:\s*[0-9]' \
    -e 'temperature:\s*[0-9]' \
    --glob '!node_modules/**' \
    --glob '!build/**' \
    --glob '!.svelte-kit/**' \
    --glob '!dist/**' \
    --glob '!__tests__/**' \
    --glob '!*.test.ts' \
    "${REPO_ROOT}/src/" 2>/dev/null || true)

  local combined_output
  combined_output=$(printf '%s\n%s' "$rust_output" "$ts_output" | grep -v '^$' || true)

  run_guard "G1" "$description" "CI-ALLOW: hardcoded-sampling" "$combined_output"
}

guard_g2() {
  local description="Forbid hardcoded max_tokens integer literals in streaming-path JSON bodies"

  # Pattern: "max_tokens": <integer_literal> in Rust AI source (streaming paths: stream_openrouter, stream_anthropic)
  # rg can't scope to function bodies; all AI source is scanned. Expected violations are in stream_ functions.
  # Internal sub-calls (reranker=100, extraction=1024, etc.) also flagged — fix via named constants in #1321.
  local rg_output
  rg_output=$(rg --no-heading -n --type rust \
    '"max_tokens"\s*:\s*[0-9]+' \
    --glob '!*_tests.rs' \
    --glob '!*tests*.rs' \
    --glob '!*test*.rs' \
    --glob '!target/**' \
    "${REPO_ROOT}/src-tauri/src/ai/" 2>/dev/null || true)

  run_guard "G2" "$description" "CI-ALLOW: hardcoded-sampling" "$rg_output"
}

guard_g3() {
  local description="Forbid model ID literals in production Rust outside context_budget.rs"

  local rg_output
  rg_output=$(rg --no-heading -n --type rust \
    -e '"anthropic/claude-[a-z0-9._-]+"' \
    -e '"claude-[a-z0-9._-]+"' \
    -e '"openai/gpt-[a-z0-9._+.-]+"' \
    -e '"google/gemini-[a-z0-9._-]+"' \
    --glob '!*_tests.rs' \
    --glob '!*tests*.rs' \
    --glob '!*test*.rs' \
    --glob '!*context_budget*' \
    --glob '!target/**' \
    "${REPO_ROOT}/src-tauri/src/" 2>/dev/null || true)

  # Also exclude gateway test files
  rg_output=$(echo "$rg_output" | grep -v '/tests/' | grep -v '_test\.' || true)

  run_guard "G3" "$description" "CI-ALLOW: hardcoded-model" "$rg_output"
}

guard_g4() {
  local description="Forbid model IDs in frontend without // PICKER-SEED: annotation (warn)"

  local rg_output
  rg_output=$(rg --no-heading -n \
    --type-add 'frontend:*.{ts,tsx,svelte}' -t frontend \
    -e "anthropic/claude-[a-z0-9._-]+" \
    -e "openai/gpt-[0-9a-z._-]+" \
    -e "google/gemini-[0-9a-z._-]+" \
    --glob '!node_modules/**' \
    --glob '!build/**' \
    --glob '!.svelte-kit/**' \
    --glob '!dist/**' \
    "${REPO_ROOT}/src/" 2>/dev/null || true)

  # Lines with // PICKER-SEED: are intentionally annotated — filter them out
  rg_output=$(echo "$rg_output" | grep -v '// PICKER-SEED:' || true)

  run_guard "G4" "$description" "" "$rg_output"
}

guard_g5() {
  local description="Forbid context-window integer literals outside context_budget.rs (warn)"

  local rg_output
  rg_output=$(rg --no-heading -n --type rust \
    -e '\b200_000\b' -e '\b200000\b' \
    -e '\b128_000\b' -e '\b128000\b' \
    -e '\b1_000_000\b' -e '\b1000000\b' \
    -e '\b100_000\b' -e '\b100000\b' \
    --glob '!*_tests.rs' \
    --glob '!*tests*.rs' \
    --glob '!*test*.rs' \
    --glob '!target/**' \
    "${REPO_ROOT}/src-tauri/src/ai/" 2>/dev/null | grep -v 'context_budget' || true)

  run_guard "G5" "$description" "CI-ALLOW: hardcoded-window" "$rg_output"
}

guard_g7() {
  local description="Forbid window.addEventListener for Tauri-emitted pane events in .svelte files"

  # pane-note-changed is emitted exclusively from Rust via Tauri IPC (notes.rs, ai/commands.rs).
  # window.addEventListener never fires for Tauri events — this is a silent class bug (#2215).
  # Components MUST use Tauri's listen() for Tauri-emitted events (see Sidebar.svelte pattern).
  #
  # Tauri-emitted event names caught by this guard (DO NOT add DOM CustomEvent names here):
  #   pane-note-changed  → notes.rs line ~1959, ai/commands.rs
  # If additional Rust-emitted events are added, extend the -e pattern list and this comment.
  #
  # Allowlist: // CI-ALLOW: tauri-listener-exception (requires Reed approval + written rationale)
  local rg_output
  rg_output=$(rg --no-heading -n \
    --type-add 'svelte:*.svelte' -t svelte \
    -e "window\.addEventListener\('pane-note-changed'" \
    --glob '!node_modules/**' \
    --glob '!build/**' \
    --glob '!.svelte-kit/**' \
    --glob '!dist/**' \
    "${REPO_ROOT}/src/" 2>/dev/null || true)

  run_guard "G7" "$description" "CI-ALLOW: tauri-listener-exception" "$rg_output"
}

guard_g8() {
  local description="Forbid unguarded security-delete-generic-password / rm -rf of a real ~/Pane path in scripts/ or tests/ (#3057 follow-up — same incident class as the smoke-launch.sh Keychain wipe)"

  # Candidate dangerous lines. Anchored to the literal path shape per the
  # audit's own caution: a bare `rm -rf.*Pane` substring match would also
  # catch `Pane.app` (a DMG-mount build artifact, not user data) — the
  # trailing character class below requires the path to end exactly at
  # "Pane" (end of string/quote/slash/whitespace), not continue into
  # ".app"/"Gateway"/etc.
  local candidates
  candidates=$(rg --no-heading -n \
    -e 'security delete-generic-password' \
    -e 'rm -rf.*~/Pane($|["'"'"'[:space:]/])' \
    -e 'rm -rf.*\$HOME/Pane($|["'"'"'[:space:]/])' \
    --glob '!node_modules/**' \
    --glob '!target/**' \
    --glob '!**/ci-guards/**' \
    "${REPO_ROOT}/scripts/" "${REPO_ROOT}/tests/" 2>/dev/null || true)

  # Guard patterns: a line "textually guarding" PANE_TEST_ROOT, either the
  # bash required-var idiom or an early-exit presence check — the two
  # shapes the audit names explicitly.
  local guard_pattern='\$\{PANE_TEST_ROOT:\?|-z[[:space:]]+"?\$\{?PANE_TEST_ROOT\}?"?'

  local violations=""
  while IFS= read -r line; do
    [[ -z "$line" ]] && continue
    local filepath lineno content
    filepath=$(echo "$line" | cut -d: -f1)
    lineno=$(echo "$line" | cut -d: -f2)
    content=$(echo "$line" | cut -d: -f3-)

    # A guard earlier in the SAME file (line number <= this candidate's)
    # suppresses the violation — "behind the test-root check" per spec.
    local earliest_guard_line
    earliest_guard_line=$(rg -n -e "$guard_pattern" "$filepath" 2>/dev/null | head -1 | cut -d: -f1 || true)

    if [[ -n "$earliest_guard_line" ]] && [[ "$earliest_guard_line" -le "$lineno" ]]; then
      echo "│ ⏭ GUARDED (PANE_TEST_ROOT check at line ${earliest_guard_line}): ${filepath}:${lineno}" >&2
      continue
    fi

    violations="${violations}${filepath}:${lineno}:${content}"$'\n'
  done <<< "$candidates"

  violations=$(echo "$violations" | grep -v '^$' || true)

  run_guard "G8" "$description" "" "$violations"
}

guard_g10() {
  local description="Forbid secret-derived values (api_key/token/internal_api_key/client_secret/password/bearer/decoded — scripts/ci-guards/secret-identifiers.txt) reaching eprintln!/println!/dbg! — G10 (#616). NOT G9 — G9 is the shipped-binary test-hook scanner (check-no-test-hooks-in-binary.sh), a different artifact entirely."

  local ident_file="${REPO_ROOT}/scripts/ci-guards/secret-identifiers.txt"
  local idents
  idents=$(grep -v '^[[:space:]]*#' "$ident_file" 2>/dev/null | grep -v '^[[:space:]]*$' | paste -sd '|' -)

  if [[ -z "$idents" ]]; then
    echo "G10: ${ident_file} missing or empty — cannot run" >&2
    run_guard "G10" "$description" "CI-ALLOW: secret-logging" ""
    return $?
  fi

  # Candidate lines: any eprintln!/println!/dbg! call, whole tree, no path
  # filter and no test-file exclusion (src-tauri/src/ + src-gateway/src/,
  # INCLUDING #[cfg(test)]/*_tests.rs — same "test code is not excluded"
  # stance G6 already takes; a test that reintroduces real secret logging
  # is still a real defect). Per #637's lesson, this guard's own workflow
  # step also carries no `paths:` trigger filter — see
  # forbid-hardcoded-constants.yml's header.
  local candidates
  candidates=$(rg --no-heading -n --type rust \
    -e '(eprintln|println|dbg)!\s*\(' \
    --glob '!target/**' \
    "${REPO_ROOT}/src-tauri/src/" "${REPO_ROOT}/src-gateway/src/" 2>/dev/null || true)

  # KNOWN, STATED LIMIT: this scan is single-line, same as every G1-G8
  # pattern. A macro call split across multiple source lines (a real,
  # existing shape elsewhere in this repo — e.g. system_files.rs's
  # already-safe multi-line redact_secret_value(...) calls) is not
  # inspected past its own first line. False-negative, not silently
  # papered over — named here and in the PR body/CHANGELOG.
  local violations=""
  while IFS= read -r line; do
    [[ -z "$line" ]] && continue
    local filepath lineno content args_only
    filepath=$(echo "$line" | cut -d: -f1)
    lineno=$(echo "$line" | cut -d: -f2)
    content=$(echo "$line" | cut -d: -f3-)

    # Strip quoted format-string literals before matching an identifier —
    # the word "token"/"api_key" appearing only in human-readable log TEXT
    # (e.g. "Loaded {} token(s) from disk") derives from no secret at all;
    # only a REAL bound argument is a risk. Without this, 23 real,
    # currently-safe lines in this repo (checked directly, Step 4 of this
    # PR) would be flagged as noise on day one — the exact "cries wolf,
    # gets CI-ALLOW'd into silence" failure mode Reed's scope names.
    args_only=$(echo "$content" | sed -E 's/"([^"\\]|\\.)*"//g')

    if ! echo "$args_only" | grep -qE "\b(${idents})\b"; then
      continue
    fi

    # Exemptions, checked on the STRIPPED arguments (not the raw line, so
    # a string literal can't fake an exemption): already routed through
    # this repo's own redaction/display helpers, or already reduced to a
    # boolean before logging.
    #   redact_secret_value( — ai/chat.rs:2385, the repo's reusable redactor
    #   mask_secret(         — connections.rs:519-527, the intentional
    #                          user-facing masked-display helper
    #   .is_empty()          — "reduced to a boolean ... already" (scope Q2)
    if echo "$args_only" | grep -qE 'redact_secret_value\(|mask_secret\(|\.is_empty\(\)'; then
      continue
    fi

    violations="${violations}${filepath}:${lineno}:${content}"$'\n'
  done <<< "$candidates"

  violations=$(echo "$violations" | grep -v '^$' || true)

  run_guard "G10" "$description" "CI-ALLOW: secret-logging" "$violations"
}

guard_g6() {
  local description="Forbid minProtocol/maxProtocol/protocol integer literals outside named constants in src-gateway/src/"

  # Patterns match JSON-body key literals like "minProtocol": 3 or "protocol": 4.
  # They do NOT match Rust const definitions (pub(crate) const OC_PROTOCOL_MIN: u32 = 3)
  # because those lack the quoted JSON-key form "minProtocol":.
  # Scope: src-gateway/src/ INCLUDING test modules (no *_test*.rs exclusion).
  # Matt directive (#1336): "A test that hardcodes \"protocol\": 3 is a blind spot."
  local rg_output
  rg_output=$(rg --no-heading -n --type rust \
    -e '"minProtocol"\s*:\s*[0-9]' \
    -e '"maxProtocol"\s*:\s*[0-9]' \
    -e '"protocol"\s*:\s*[0-9]' \
    --glob '!target/**' \
    "${REPO_ROOT}/src-gateway/src/" 2>/dev/null || true)

  run_guard "G6" "$description" "" "$rg_output"
}

# ---------------------------------------------------------------------------
# Dispatch
# ---------------------------------------------------------------------------
COMMAND="${1:-all}"

case "$COMMAND" in
  g1) guard_g1 ;;
  g2) guard_g2 ;;
  g3) guard_g3 ;;
  g4) guard_g4 ;;
  g5) guard_g5 ;;
  g6) guard_g6 ;;
  g7) guard_g7 ;;
  g8) guard_g8 ;;
  g10) guard_g10 ;;
  all)
    guard_g1
    guard_g2
    guard_g3
    guard_g4
    guard_g5
    guard_g6
    guard_g7
    guard_g8
    guard_g10
    echo ""
    echo "════════════════════════════════════════════════════════════════"
    if [[ "$OVERALL_EXIT" -eq 0 ]]; then
      echo "forbid-hardcoded-constants: all guards passed"
    else
      echo "forbid-hardcoded-constants: one or more guards FAILED (see above)"
    fi
    echo "════════════════════════════════════════════════════════════════"
    ;;
  test)
    exec "$(dirname "$0")/tests/run-tests.sh"
    ;;
  *)
    echo "Usage: run-guards.sh [g1|g2|g3|g4|g5|g6|g7|g8|g10|all|test]" >&2
    exit 1
    ;;
esac

exit "$OVERALL_EXIT"
