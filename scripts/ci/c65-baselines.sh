#!/usr/bin/env bash
# =============================================================================
# The two checks behind .github/workflows/regen-home-screenshots.yml (#1074)
# =============================================================================
#   c65-baselines.sh check-report REPORT.json
#       Reads a Playwright JSON report. Exit 0 only for exactly 6 passed,
#       0 skipped, 0 failed, 0 flaky, and no run error. A skipped comparison
#       writes no picture, so it must never pass.
#   c65-baselines.sh commit FOLDER REF
#       Run from the root of a checkout of REF. FOLDER must hold exactly the six
#       baseline PNGs. They are copied over the committed ones, committed, and
#       pushed to REF, never forced. Any other changed path refuses the run.
#
# The commit job holds contents: write, so this script runs no dependency or
# app code. Tests: scripts/tests/c65-baselines/run-tests.sh
# =============================================================================
set -euo pipefail

SNAPS="tests/e2e/c65-sidebar-overlay-visual.spec.ts-snapshots"
NAMES=()
for band in narrow medium wide; do
  for state in rest hover; do NAMES+=("c65-$band-$state-webkit-darwin.png"); done
done

die() { echo "error: $*" >&2; exit 1; }

check_report() {
  python3 -I - "$1" <<'PY'
import json
import sys

try:
    with open(sys.argv[1]) as f:
        report = json.load(f)
    stats = report["stats"]
    passed, skipped, failed, flaky = (stats[k] for k in ("expected", "skipped", "unexpected", "flaky"))
    errors = len(report.get("errors") or [])
except (OSError, ValueError, KeyError, TypeError) as e:
    sys.exit(f"error: cannot read the report: {e!r}")

summary = f"{passed} passed, {skipped} skipped, {failed} failed, {flaky} flaky, {errors} run error(s)"
if (passed, skipped, failed, flaky, errors) != (6, 0, 0, 0, 0):
    sys.exit(f"error: the six screenshot tests must all run and pass: {summary}")
print(summary)
PY
}

commit_baselines() {
  local from="$1" ref="$2" name entry line branch
  case "$ref" in
    refs/heads/main | refs/heads/prod | refs/heads/dependabot/*) die "refusing to commit to $ref" ;;
    refs/heads/?*) branch="${ref#refs/heads/}" ;;
    *) die "refusing: $ref is not a branch" ;;
  esac

  for name in "${NAMES[@]}"; do
    entry="$from/$name"
    [ -e "$entry" ] || [ -L "$entry" ] || die "missing picture: $name"
    [ -f "$entry" ] && [ ! -L "$entry" ] || die "$name is not a regular file"
    [ "$(head -c 8 "$entry" | od -An -tx1 | tr -d ' \n')" = 89504e470d0a1a0a ] || die "$name is not a PNG"
  done
  [ "$(find "$from" -mindepth 1 | wc -l)" -eq "${#NAMES[@]}" ] ||
    die "the folder must hold exactly the six pictures: $(ls -A "$from" | tr '\n' ' ')"

  # A symlink committed on the branch would send the copy somewhere else.
  for entry in tests tests/e2e "$SNAPS" "${NAMES[@]/#/$SNAPS/}"; do
    [ ! -L "$entry" ] || die "$entry is a symlink in the checkout"
  done
  mkdir -p "$SNAPS"
  for name in "${NAMES[@]}"; do cp "$from/$name" "$SNAPS/$name"; done

  local status changed=()
  status="$(git status --porcelain --untracked-files=all)" || die "git status failed"
  while IFS= read -r line; do
    [ -n "$line" ] || continue
    entry="${line:3}"
    case " ${NAMES[*]/#/$SNAPS/} " in
      *" $entry "*) changed+=("$entry") ;;
      *) die "a path outside the six changed: $line" ;;
    esac
  done <<<"$status"

  if [ "${#changed[@]}" -eq 0 ]; then
    echo "nothing changed: the six pictures already match $ref"
    return 0
  fi
  git add -- "${changed[@]}"
  local bot='github-actions[bot]' mail='41898282+github-actions[bot]@users.noreply.github.com'
  GIT_AUTHOR_NAME="$bot" GIT_AUTHOR_EMAIL="$mail" GIT_COMMITTER_NAME="$bot" GIT_COMMITTER_EMAIL="$mail" \
    git commit -q -m "test: #1074 regenerate the Home screenshots"
  git push origin "HEAD:refs/heads/$branch" ||
    die "the push was refused (did the branch move? run the workflow again)"
  echo "pushed ${#changed[@]} picture(s) to $branch"
}

case "${1:-}" in
  check-report) [ $# -eq 2 ] || die "usage: c65-baselines.sh check-report REPORT.json"; check_report "$2" ;;
  commit) [ $# -eq 3 ] || die "usage: c65-baselines.sh commit FOLDER REF"; commit_baselines "$2" "$3" ;;
  *) die "usage: c65-baselines.sh check-report|commit ..." ;;
esac
