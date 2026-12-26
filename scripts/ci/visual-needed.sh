#!/usr/bin/env bash
# =============================================================================
# visual-needed.sh (#1240)
# =============================================================================
# Decides whether a pull request needs the screen test
# (.github/workflows/visual-smoke-check.yml). A pure function of the changed
# paths (stdin, one per line, renamed-from paths included) and
# CHANGED_FILES_ERROR. No network, no git. Prints two lines on stdout, in a
# form that can be appended to $GITHUB_OUTPUT:
#   run=true|false
#   reason=<one plain sentence fragment>
#
# The default is to run. The test is skipped only when every changed path is on
# the safe list below. An empty list or an unreadable one runs.
# =============================================================================
set -uo pipefail

emit() { # <run> <reason>
  printf 'run=%s\nreason=%s\n' "$1" "$(printf '%s' "$2" | tr -d '\r\n')"
}

if [ -n "${CHANGED_FILES_ERROR:-}" ]; then
  emit true "could not read the changed file list (${CHANGED_FILES_ERROR})"
  exit 0
fi

count=0
while IFS= read -r p || [ -n "$p" ]; do
  [ -n "$p" ] || continue
  count=$((count + 1))
  # Order matters: in a case pattern "*" also matches "/".
  case "$p" in
    scripts/ci/visual-needed.sh|scripts/tests/visual-regression/*|.github/workflows/visual-smoke-check.yml)
      emit true "the screen test's own files changed (first: ${p})"
      exit 0
      ;;
    src-tauri/*|src-gateway/*|docs/*|recipes/*|.claude/*|scripts/*|.github/*) ;;
    */*)
      emit true "a path that can reach the screen changed (first: ${p})"
      exit 0
      ;;
    *.md) ;;
    *)
      emit true "a path that can reach the screen changed (first: ${p})"
      exit 0
      ;;
  esac
done

if [ "$count" -eq 0 ]; then
  emit true "the changed file list is empty"
  exit 0
fi

emit false "nothing that reaches the screen changed"
