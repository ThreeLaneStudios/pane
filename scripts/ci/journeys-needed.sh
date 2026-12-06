#!/usr/bin/env bash
# =============================================================================
# journeys-needed.sh (#637 PR 2)
# =============================================================================
# Decides whether a pull request needs the journeys run. A pure function of the
# list of changed paths (stdin, one per line, renamed-from paths included) and a
# few environment values. No network, no git. Prints three lines on stdout, in
# a form that can be appended to $GITHUB_OUTPUT:
#   run=true|false      true: the smoke job must run the journeys
#   harness=true|false  true: the journey harness itself changed
#   reason=<one plain sentence fragment>
# Exits non-zero (and prints no decision) when it cannot decide: an empty list.
#
# The default is "run the journeys". Skipping needs an explicit reason from the
# rules below. Rules, first match wins:
#   1. EVENT_NAME is workflow_dispatch: run (no changed-file list exists).
#   2. The author is Dependabot (numeric id): not applicable. Matt's ruling 3.
#   3. CHANGED_FILES_ERROR is set (the workflow could not read the list): run.
#   4. The list is empty: error, exit 1.
#   5. The changed set is exactly the bump set: not applicable. bump-journeys
#      already runs the journeys on those pull requests, report-only.
#   6. Any path in the journey harness (e2e/, scripts/ci/, the workflow's own
#      file): run, and say the harness changed.
#   7. Every path is on the skip list (docs, root documents, workflows,
#      scripts, src-gateway): not applicable, naming the groups.
#   8. Anything else: run, naming the first such path.
#
# Inputs (environment):
#   EVENT_NAME           github.event_name
#   PR_AUTHOR_ID         the pull request author's numeric account id
#   CHANGED_FILES_ERROR  non-empty when the workflow could not get the list
# The bump set and the Dependabot id are read from the shared config, never
# written out here.

_here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
_shared_config="$_here/../ci-guards/kitteh-gate-config.sh"
# shellcheck source=scripts/ci-guards/kitteh-gate-config.sh
if ! source "$_shared_config"; then
  # Fail safe: with no bump set and no Dependabot id nothing can be skipped for
  # those two reasons, so the journeys run. Say so where a person will see it.
  echo "journeys-needed.sh: WARNING: could not read the shared config ${_shared_config}; the bump set and the Dependabot id are unknown, so the journeys will run unless the paths are all docs or scripts" >&2
  EXPECTED_FILES=()
  KITTEH_DEPENDABOT_ID=""
fi

emit() { # <run> <harness> <reason>
  printf 'run=%s\nharness=%s\nreason=%s\n' "$1" "$2" "$(printf '%s' "$3" | tr -d '\r\n')"
}

# Rule 1
if [ "${EVENT_NAME:-}" = "workflow_dispatch" ]; then
  emit true true "started by hand (workflow_dispatch), so the journeys run"
  exit 0
fi

# Rule 2: match by numeric id, never by login.
if [ -n "${PR_AUTHOR_ID:-}" ] && [ "${PR_AUTHOR_ID}" = "${KITTEH_DEPENDABOT_ID}" ]; then
  emit false false "Dependabot pull request: the journeys do not run, it has its own audit"
  exit 0
fi

# Rule 3
if [ -n "${CHANGED_FILES_ERROR:-}" ]; then
  emit true true "could not read the changed file list (${CHANGED_FILES_ERROR}), so the journeys run"
  exit 0
fi

paths=()
while IFS= read -r line || [ -n "$line" ]; do
  line="${line%$'\r'}"
  [ -n "$line" ] && paths+=("$line")
done

# Rule 4
if [ "${#paths[@]}" -eq 0 ]; then
  echo "journeys-needed.sh: the changed file list is empty, cannot decide" >&2
  exit 1
fi

# Rule 5: the same exact-set rule the gate uses (scripts/kitteh-gate/gate.py
# is_bump_only): the changed names equal the bump set, nothing more, nothing less.
paths_sorted="$(printf '%s\n' "${paths[@]}" | sort -u)"
bump_sorted="$(printf '%s\n' "${EXPECTED_FILES[@]}" | sort -u)"
if [ "$bump_sorted" = "$paths_sorted" ]; then
  emit false false "bump-only: bump-journeys already runs the journeys, report-only"
  exit 0
fi

# Rule 6
for p in "${paths[@]}"; do
  case "$p" in
    e2e/*|scripts/ci/*|.github/workflows/e2e-linux.yml)
      emit true true "journey harness changed (first: ${p})"
      exit 0
      ;;
  esac
done

# Rules 7 and 8
run_default=true
groups=()
first_other=""
add_group() { # <name>: keep each group once, in first-seen order
  local g
  for g in "${groups[@]:-}"; do [ "$g" = "$1" ] && return 0; done
  groups+=("$1")
}
for p in "${paths[@]}"; do
  case "$p" in
    docs/*) add_group "docs" ;;
    LICENSE|NOTICE|.gitignore) add_group "root files" ;;
    */*) ;;
    *.md) add_group "root files" ;;
  esac
  case "$p" in
    docs/*|LICENSE|NOTICE|.gitignore) continue ;;
    .github/*) add_group "workflows"; continue ;;
    scripts/*) add_group "scripts"; continue ;;
    src-gateway/*) add_group "gateway"; continue ;;
    */*) ;;
    *.md) continue ;;
  esac
  [ -z "$first_other" ] && first_other="$p"
done

if [ -n "$first_other" ]; then
  emit "$run_default" false "app or unclassified files changed (first: ${first_other})"
  exit 0
fi

# Every path was on the skip list.
n="${#groups[@]}"
if [ "$n" -eq 1 ]; then
  label="${groups[0]} only"
elif [ "$n" -eq 2 ]; then
  label="${groups[0]} and ${groups[1]} only"
else
  label="$(printf '%s, ' "${groups[@]:0:$((n - 1))}")and ${groups[$((n - 1))]} only"
fi
emit false false "$label"
