#!/usr/bin/env bash
# =============================================================================
# journeys-comment self-test (#637 PR 4)
# =============================================================================
# No app, no network. Proves scripts/ci/journeys-comment.sh, the one sticky pull
# request comment, with a fake `gh` (fixtures/gh) that keeps a comment list,
# records every call, and applies the script's own jq filter to it.
# Run: bash scripts/tests/journeys-comment/run-tests.sh
# Override, used to show the tests fail against a stub or a mutant:
#   COMMENT_UNDER_TEST=/path/to/journeys-comment.sh
# Mutant mode: bash scripts/tests/journeys-comment/run-tests.sh --mutants
#   breaks one rule at a time in a copy of the script and requires this suite to
#   fail for every one, in the case that names that rule.
# =============================================================================
set -uo pipefail

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
REPO_ROOT="$(cd "$SCRIPT_DIR/../../.." && pwd)"
COMMENT="${COMMENT_UNDER_TEST:-$REPO_ROOT/scripts/ci/journeys-comment.sh}"
FIXDIR="$SCRIPT_DIR/fixtures"
export PYTHONDONTWRITEBYTECODE=1

# ---- mutant mode ------------------------------------------------------------
# Same sandbox-with-control pattern as scripts/tests/journeys-readiness/run-tests.sh:
#   control  the UNMUTATED script, run through the same sandbox, must pass the whole
#            suite, or the mutant run is invalid and aborts (exit 2).
#   stale    every mutant names the case that must catch it; a name that matches no
#            existing case aborts before any mutant runs (exit 2).
#   cause    a mutant is killed only when the case it names failed; a suite failure
#            elsewhere is UNRELATED, and a passing suite is SURVIVED.
if [ "${1:-}" = "--mutants" ]; then
  MWORK="$(mktemp -d)"
  trap 'rm -rf "$MWORK"' EXIT
  killed=0; survived=0; unrelated=0; PREFLIGHT=0; stale=0
  sandbox() { # <name> <src-script>: prints the sandboxed script path
    local d="$MWORK/$1"
    mkdir -p "$d/scripts/ci"
    cp "$2" "$d/scripts/ci/$(basename "$2")"
    echo "$d/scripts/ci/$(basename "$2")"
  }
  S="$REPO_ROOT/scripts/ci/journeys-comment.sh"
  if ! cout="$(env "COMMENT_UNDER_TEST=$(sandbox control "$S")" bash "$0" 2>&1)"; then
    echo "INVALID MUTANT RUN: the unmutated script fails the suite in the mutant sandbox:"
    echo "$cout" | grep 'FAIL' | sed 's/^/    /'
    exit 2
  fi
  echo "control: the unmutated script passes the whole suite through the mutant sandbox"
  printf '%-34s %-10s %s\n' "mutant" "result" "killed by case"
  case_names="$(grep -E '^  (PASS|FAIL): ' <<<"$cout" | sed -E 's/^  (PASS|FAIL): //')"
  # mutate <name> <expected-case regex> <sed -E expression>
  mutate() {
    local name="$1" want="$2" expr="$3" mpath out fails
    if [ "$PREFLIGHT" = 1 ]; then
      if ! grep -qE -- "$want" <<<"$case_names"; then
        echo "STALE MUTANT: '$name' names an intended case /$want/ that matches no existing case name"
        stale=$((stale + 1))
      fi
      return
    fi
    mkdir -p "$MWORK/src"
    sed -E "$expr" "$S" > "$MWORK/src/journeys-comment.sh"
    if cmp -s "$S" "$MWORK/src/journeys-comment.sh"; then
      printf '%-34s %-10s %s\n' "$name" "NOT-APPLIED" "pattern did not match"; survived=$((survived + 1)); return
    fi
    mpath="$(sandbox "$name" "$MWORK/src/journeys-comment.sh")"
    out="$(env "COMMENT_UNDER_TEST=$mpath" bash "$0" 2>&1)"
    if [ $? -eq 0 ]; then
      printf '%-34s %-10s %s\n' "$name" "SURVIVED" "-"; survived=$((survived + 1)); return
    fi
    fails="$(grep -E '^  FAIL: ' <<<"$out" | sed 's/^  FAIL: //')"
    if grep -qE -- "$want" <<<"$fails"; then
      printf '%-34s %-10s %s\n' "$name" "killed" "$(grep -E -- "$want" <<<"$fails" | head -1)"; killed=$((killed + 1))
    else
      printf '%-34s %-10s %s\n' "$name" "UNRELATED" "wanted /$want/, failing: $(head -3 <<<"$fails" | tr '\n' ';')"; unrelated=$((unrelated + 1))
    fi
  }
  all_mutants() {
  mutate "never-updates"             '^existing comment \+ FAILED: updates it'            's/^( *)update_comment "/\1create_comment "/'
  mutate "ignores-existing-comment"  '^existing comment \+ FAILED: updates it'            's/^  id=.*# M:firstid$/  id=""  # M:firstid/'
  mutate "takes-the-last-comment"    '^two marker comments'                               's/^  id=.*# M:firstid$/  id="$(printf "%s\\n" "$ids" | tail -1)"  # M:firstid/'
  mutate "marker-not-in-body"        '^FAILED with no existing comment: creates one'      's/^MARKER=.*/MARKER="<!-- other -->"/'
  mutate "author-not-checked"        '^marker comment by another user'                    's/\.user\.login == "github-actions\[bot\]" and //'
  mutate "clean-posts-when-none"     '^clean with no comment'                             's/^    clean\|na\)$/    na)/'
  mutate "na-posts-when-none"        '^not applicable with no comment'                    's/^    clean\|na\)$/    clean)/'
  mutate "clean-wording-lost"        '^clean with an existing comment'                    's/The journeys now pass on this pull request/The journeys are fine/'
  mutate "flaked-wording-lost"       '^FLAKED wording'                                    's/A retry is not a fix\./Fine./g'
  mutate "attempts-dropped"          '^FAILED with no existing comment: creates one'      's/\$\{attempts_text\}//'
  mutate "run-link-dropped"          '^FAILED with no existing comment: creates one'      's/(Run: %s[^"]*)"\$RUN_URL"/\1"nothing"/'
  mutate "artifact-not-named"        '^FAILED with no existing comment: creates one'      's/pane-journey-attempt-evidence/an artifact/g'
  mutate "advice-dropped"            '^FAILED with no existing comment: creates one'      's/fix the app/look at it/'
  mutate "403-exits-nonzero"         '^read-only token'                                   's/^(  echo "::notice title=Journeys comment not posted::The token.*unchanged\.")$/\1; exit 1/'
  mutate "403-no-notice"             '^read-only token'                                   's/::notice title=Journeys comment not posted::The token/::debug title=Journeys comment not posted::The token/'
  mutate "list-failure-exits-1"      '^API failure on the list call'                      's/^( +echo "::warning title=Journeys comment not posted::could not list.*unchanged\.")$/\1; exit 1/'
  mutate "list-failure-still-posts"  '^API failure on the list call'                      's/if \[ "\$list_rc" -ne 0 \]; then/if false; then/'
  mutate "write-failure-exits-1"     '^non-403 write failure'                             's/^( +echo "::warning title=Journeys comment not posted::posting the comment failed.*unchanged\.")$/\1; exit 1/'
  mutate "title-leaks-into-body"     '^hostile pull request title'                        's/(Run: %s[^"]*"\$RUN_URL")/\1 "${PR_TITLE:-}"/'
  mutate "step-not-sanitized"        '^hostile step name'                                 's#tr -cd .A-Za-z0-9 _\.,:\(\)/-.#cat#'
  mutate "cancelled-posts"           '^cancelled smoke with no verdict'                   's/if \[ "\$SMOKE_RESULT" = "cancelled" \]/if false/'
  mutate "no-pr-number-calls-gh"     '^no pull request number'                            's/if ! \[\[ "\$PR_NUMBER" =~ \^\[0-9\]\+\$ \]\]; then/if false; then/'
  mutate "paginate-dropped"          '^list call paginates'                               's/gh api --paginate /gh api /'
  mutate "failed-wins-over-flaked"   '^FAILED and FLAKED together'                        's/state=failed  # M:mixed/state=flaked  # M:mixed/'
  mutate "no-result-claims-broke"    '^no journey result'                                 's/^( *)if \[ "\$has_failed" -eq 0 \] && \[ "\$has_flaked" -eq 0 \]; then  # M:neutral/\1if false; then  # M:neutral/'
  mutate "apostrophe-journey-dropped" '^step name with an apostrophe'                     's/^( *)if \[\[ "\$bullets" != .*# M:fallback$/\1if false; then  # M:fallback/'
  mutate "oddity-not-reported"       '^two marker comments'                               's/::warning title=Journeys comment::/::debug title=Journeys comment::/'
  }
  PREFLIGHT=1
  all_mutants
  if [ "$stale" -ne 0 ]; then
    echo "INVALID MUTANT RUN: $stale mutant(s) name an intended case that does not exist; fix the pattern in run-tests.sh"
    exit 2
  fi
  PREFLIGHT=0
  all_mutants
  echo "journeys-comment mutants: $killed killed by the intended case, $unrelated killed by an unrelated case, $survived survived"
  [ "$survived" -eq 0 ] && [ "$unrelated" -eq 0 ]
  exit $?
fi

# ---- harness ----------------------------------------------------------------
PASS=0; FAIL=0
WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT

MARK='<!-- journeys-result -->'
RUN_URL='https://github.com/acme/pane/actions/runs/9001'
V_FAILED="FAILED: generate-an-image broke at step 'open-image-generation' on both attempts."
V_FLAKED="FLAKED: create-an-agent failed step 'choose-model' on attempt 1 and passed on attempt 2. A retry is not a fix."
V_CLEAN="All 10 journeys passed on the first try."
BOT_COMMENT='[{"id":555,"user":{"login":"github-actions[bot]"},"body":"<!-- journeys-result -->\nold report"}]'

CASE=""; fail=0
begin() { # <case name>: a fresh fake-gh state directory
  CASE="$1"; fail=0
  CD="$(mktemp -d -p "$WORK")"
  echo '[]' > "$CD/list.json"; : > "$CD/calls.log"; : > "$CD/raw.log"
}
seed() { echo "$1" > "$CD/list.json"; }
go() { # [VAR=value ...]: runs the script with a base environment, the arguments override it
  OUT="$(cd "$CD" && env -i PATH="$FIXDIR:$PATH" HOME="$CD" FAKE_DIR="$CD" GH_TOKEN=fake-test-token \
    REPO=acme/pane PR_NUMBER=42 RUN_URL="$RUN_URL" DECISION_OUTCOME=failure CLASSIFY_RESULT=success \
    RUN=true SMOKE_RESULT=failure SMOKE_VERDICT="$V_FAILED" "$@" bash "$COMMENT" 2>&1)"
  RC=$?
}
count() { grep -c "$1" "$CD/calls.log" || true; }
last_body() { ls "$CD"/body-*.txt 2>/dev/null | sort -V | tail -1 | xargs -r cat; }
marker_count() { jq "[.[] | select(.body | contains(\"$MARK\"))] | length" "$CD/list.json"; }
t() { # <what> <shell test>: a failed test marks the case failed and says what
  if ! eval "$2"; then fail=1; echo "    not met: $1"; fi
}
end() {
  if [ "$fail" -eq 0 ]; then echo "  PASS: $CASE"; PASS=$((PASS + 1)); else echo "  FAIL: $CASE"; echo "    output: $(echo "$OUT" | head -5 | tr '\n' '|')"; FAIL=$((FAIL + 1)); fi
}
has() { grep -qF -- "$1" <<<"$2"; }

echo "journeys-comment self-test"
echo "  script: $COMMENT"
echo ""

begin "FAILED with no existing comment: creates one"
go
BODY="$(last_body)"
t "exits 0" '[ $RC -eq 0 ]'
t "one POST, no PATCH" '[ "$(count "^POST ")" -eq 1 ] && [ "$(count "^PATCH ")" -eq 0 ]'
t "posts to the pull request's comments" 'grep -q "^POST repos/acme/pane/issues/42/comments$" "$CD/calls.log"'
t "first line is the hidden marker, and it appears once" '[ "$(head -1 <<<"$BODY")" = "$MARK" ] && [ "$(grep -cF "$MARK" <<<"$BODY")" -eq 1 ]'
t "names the journey" 'has "generate-an-image" "$BODY"'
t "names the step" 'has "open-image-generation" "$BODY"'
t "says which attempts failed" 'has "on both attempts" "$BODY"'
t "links the run" 'has "Run: $RUN_URL" "$BODY"'
t "says where the screenshots are" 'has "pane-journey-attempt-evidence" "$BODY"'
t "says to fix the app" 'has "fix the app" "$BODY"'
t "says to update the journey if the change was intended" 'has "update the journey" "$BODY"'
t "says never to re-run until green" 'has "not re-run until it goes green" "$BODY"'
end

begin "existing comment + FAILED: updates it and creates none"
seed "$BOT_COMMENT"
go
t "exits 0" '[ $RC -eq 0 ]'
t "one PATCH on the existing id, no POST" '[ "$(count "^PATCH ")" -eq 1 ] && [ "$(count "^POST ")" -eq 0 ] && grep -q "^PATCH repos/acme/pane/issues/comments/555$" "$CD/calls.log"'
t "the comment now holds the new report" 'has "open-image-generation" "$(jq -r ".[0].body" "$CD/list.json")"'
t "still exactly one marker comment" '[ "$(marker_count)" -eq 1 ]'
end

begin "FLAKED wording"
go DECISION_OUTCOME=failure SMOKE_VERDICT="$V_FLAKED"
BODY="$(last_body)"
t "creates one comment" '[ "$(count "^POST ")" -eq 1 ]'
t "headline says FLAKED" 'has "FLAKED" "$(head -3 <<<"$BODY")"'
t "names the journey and step" 'has "create-an-agent" "$BODY" && has "choose-model" "$BODY"'
t "says attempt 1 failed and attempt 2 passed" 'has "attempt 1" "$BODY" && has "attempt 2" "$BODY"'
t "says a retry is not a fix" 'has "A retry is not a fix." "$BODY"'
t "links the run and names the artifact" 'has "$RUN_URL" "$BODY" && has "pane-journey-attempt-evidence" "$BODY"'
end

begin "FAILED and FLAKED together"
go SMOKE_VERDICT="$V_FAILED $V_FLAKED"
BODY="$(last_body)"
t "headline says FAILED" 'has "Journeys: FAILED" "$BODY"'
t "names both journeys" 'has "generate-an-image" "$BODY" && has "create-an-agent" "$BODY"'
end

begin "clean with an existing comment: updates it to now pass"
seed "$BOT_COMMENT"
go DECISION_OUTCOME=success RUN=true SMOKE_RESULT=success SMOKE_VERDICT="$V_CLEAN"
NEWBODY="$(jq -r '.[0].body' "$CD/list.json")"
t "exits 0" '[ $RC -eq 0 ]'
t "one PATCH on the same id, no POST" '[ "$(count "^PATCH ")" -eq 1 ] && [ "$(count "^POST ")" -eq 0 ] && grep -q "comments/555$" "$CD/calls.log"'
t "says the journeys now pass" 'has "The journeys now pass on this pull request" "$NEWBODY"'
t "links the run" 'has "Run: $RUN_URL" "$NEWBODY"'
t "keeps the marker and drops the failure report" 'has "$MARK" "$NEWBODY" && ! has "old report" "$NEWBODY"'
end

begin "clean with no comment: posts nothing"
go DECISION_OUTCOME=success RUN=true SMOKE_RESULT=success SMOKE_VERDICT="$V_CLEAN"
t "exits 0" '[ $RC -eq 0 ]'
t "it looked for an existing comment (one GET)" '[ "$(count "^GET ")" -eq 1 ]'
t "no POST and no PATCH" '[ "$(count "^POST ")" -eq 0 ] && [ "$(count "^PATCH ")" -eq 0 ]'
end

begin "not applicable with no comment: posts nothing"
go DECISION_OUTCOME=success RUN=false SMOKE_RESULT=skipped SMOKE_VERDICT=""
t "exits 0" '[ $RC -eq 0 ]'
t "it looked for an existing comment (one GET)" '[ "$(count "^GET ")" -eq 1 ]'
t "no POST and no PATCH" '[ "$(count "^POST ")" -eq 0 ] && [ "$(count "^PATCH ")" -eq 0 ]'
end

begin "not applicable with an existing comment: updates it, no reason text"
seed "$BOT_COMMENT"
go DECISION_OUTCOME=success RUN=false SMOKE_RESULT=skipped SMOKE_VERDICT="" REASON="docs only (docs/x.md)"
NEWBODY="$(jq -r '.[0].body' "$CD/list.json")"
t "one PATCH, no POST" '[ "$(count "^PATCH ")" -eq 1 ] && [ "$(count "^POST ")" -eq 0 ]'
t "says the journeys are not needed" 'has "not needed" "$NEWBODY"'
t "does not carry the classifier reason (it can hold file names)" '! has "docs/x.md" "$NEWBODY"'
end

begin "two marker comments: updates the first and reports the oddity"
seed '[{"id":555,"user":{"login":"github-actions[bot]"},"body":"<!-- journeys-result -->\nfirst"},{"id":556,"user":{"login":"github-actions[bot]"},"body":"<!-- journeys-result -->\nsecond"}]'
go
t "exits 0" '[ $RC -eq 0 ]'
t "PATCHes the first, creates none" 'grep -q "^PATCH repos/acme/pane/issues/comments/555$" "$CD/calls.log" && [ "$(count "^POST ")" -eq 0 ] && [ "$(count "^PATCH ")" -eq 1 ]'
t "leaves the second alone" 'has "second" "$(jq -r ".[1].body" "$CD/list.json")"'
t "reports the oddity as a warning that names both ids" 'has "::warning title=Journeys comment::" "$OUT" && has "555" "$OUT" && has "556" "$OUT"'
end

begin "marker comment by another user is ignored"
seed '[{"id":777,"user":{"login":"someone-else"},"body":"<!-- journeys-result -->\nspoofed"}]'
go
t "creates its own comment instead of editing theirs" '[ "$(count "^POST ")" -eq 1 ] && [ "$(count "^PATCH ")" -eq 0 ]'
t "their comment is untouched" '[ "$(jq -r ".[0].body" "$CD/list.json" | tail -1)" = "spoofed" ]'
end

begin "read-only token: 403 ends exit 0 with a notice"
go FAKE_WRITE_FAIL=403
t "exits 0" '[ $RC -eq 0 ]'
t "prints a notice, not an error" 'has "::notice title=Journeys comment not posted" "$OUT" && ! has "::error" "$OUT"'
t "says the token is read-only and the check is unchanged" 'has "read-only" "$OUT" && has "journeys-result check is unchanged" "$OUT"'
end

begin "API failure on the list call: exit 0, a visible warning, nothing posted"
go FAKE_LIST_FAIL=500
t "exits 0" '[ $RC -eq 0 ]'
t "visible warning" 'has "::warning title=Journeys comment not posted::could not list" "$OUT"'
t "no POST and no PATCH" '[ "$(count "^POST ")" -eq 0 ] && [ "$(count "^PATCH ")" -eq 0 ]'
end

begin "non-403 write failure: exit 0 with a warning"
go FAKE_WRITE_FAIL=500
t "exits 0" '[ $RC -eq 0 ]'
t "visible warning that says the check is unchanged" 'has "::warning title=Journeys comment not posted" "$OUT" && has "journeys-result check is unchanged" "$OUT"'
end

begin "hostile pull request title, branch, and body never reach the comment"
HOSTILE='"; touch PWNED; echo $(touch PWNED2) `touch PWNED3` @everyone <script>x</script>'
go PR_TITLE="$HOSTILE" PR_BODY="$HOSTILE" HEAD_REF="$HOSTILE" GITHUB_HEAD_REF="$HOSTILE" PULL_REQUEST_TITLE="$HOSTILE"
BODY="$(last_body)"
t "a comment was created" '[ "$(count "^POST ")" -eq 1 ]'
t "no part of the hostile text is in the body" '! has "PWNED" "$BODY" && ! has "@everyone" "$BODY" && ! has "<script>" "$BODY"'
t "nothing was executed" '[ ! -e "$CD/PWNED" ] && [ ! -e "$CD/PWNED2" ] && [ ! -e "$CD/PWNED3" ]'
end

begin "hostile step name is sanitized"
go SMOKE_VERDICT="FAILED: generate-an-image broke at step 'open \`touch PWNED\` @everyone \$(touch PWNED2) <b>x</b>' on both attempts."
BODY="$(last_body)"
t "a comment was created" '[ "$(count "^POST ")" -eq 1 ]'
t "no backtick-injection, mention, or tag survives" '! has "@" "$BODY" && ! has "<b>" "$BODY" && ! has "\$(" "$BODY" && [ "$(grep -c "touch PWNED" <<<"$BODY")" -le 1 ]'
t "nothing was executed" '[ ! -e "$CD/PWNED" ] && [ ! -e "$CD/PWNED2" ]'
end

begin "cancelled smoke with no verdict: posts nothing"
seed "$BOT_COMMENT"
go DECISION_OUTCOME=failure SMOKE_RESULT=cancelled SMOKE_VERDICT=""
t "exits 0" '[ $RC -eq 0 ]'
t "no POST and no PATCH (a newer run will report)" '[ "$(count "^POST ")" -eq 0 ] && [ "$(count "^PATCH ")" -eq 0 ]'
go DECISION_OUTCOME=failure SMOKE_RESULT=failure SMOKE_VERDICT=""
t "the same inputs with smoke failed (not cancelled) do update the comment" '[ "$(count "^PATCH ")" -eq 1 ]'
end

begin "failure with no per-journey verdict (wording): posts a plain generic report"
go DECISION_OUTCOME=failure SMOKE_RESULT=failure SMOKE_VERDICT=""
BODY="$(last_body)"
t "one POST" '[ "$(count "^POST ")" -eq 1 ]'
t "says the check failed before any journey reported and links the run" 'has "The check failed before any journey reported a result. The run log says why." "$BODY" && has "$RUN_URL" "$BODY" && ! has "for example" "$BODY"'
end

begin "no journey result (no FAILED or FLAKED item): neutral headline, never claims a journey broke"
go DECISION_OUTCOME=failure SMOKE_RESULT=failure SMOKE_VERDICT=""
BODY="$(last_body)"
t "headline says the check did not finish" 'has "## Journeys: the check did not finish" "$BODY"'
t "does not say FAILED or that a journey broke" '! has "Journeys: FAILED" "$BODY" && ! has "A journey broke" "$BODY"'
t "still says the check failed before any journey reported" 'has "The check failed before any journey reported a result." "$BODY"'
go DECISION_OUTCOME=failure SMOKE_RESULT=failure SMOKE_VERDICT="UNVERIFIED: the journeys could not be confirmed."
BODY="$(last_body)"
t "an UNVERIFIED verdict is neutral too" 'has "## Journeys: the check did not finish" "$BODY" && ! has "A journey broke" "$BODY" && has "UNVERIFIED" "$BODY"'
end

begin "step name with an apostrophe: no failed or flaked journey is dropped"
go SMOKE_VERDICT="FAILED: open-settings broke at step 'user's menu' on both attempts. $V_FAILED"
BODY="$(last_body)"
t "the journey with the apostrophe step is named" 'has "open-settings" "$BODY"'
t "the other journey is still named, with its step" 'has "generate-an-image" "$BODY" && has "open-image-generation" "$BODY"'
t "the headline still says FAILED" 'has "Journeys: FAILED" "$BODY"'
go SMOKE_VERDICT="FLAKED: pick-theme failed step 'dark's toggle' on attempt 1 and passed on attempt 2. A retry is not a fix."
BODY="$(last_body)"
t "a flaked journey with an apostrophe step is the only item and is still named" 'has "pick-theme" "$BODY" && has "Journeys: FLAKED" "$BODY"'
go SMOKE_VERDICT="FAILED: open-settings broke at step 'user's menu' on both attempts."
BODY="$(last_body)"
t "a failed journey with an apostrophe step is the only item and is still named" 'has "open-settings" "$BODY" && has "Journeys: FAILED" "$BODY" && ! has "Journeys: the check did not finish" "$BODY"'
end

begin "no pull request number: no gh call, a notice"
go PR_NUMBER=""
t "exits 0" '[ $RC -eq 0 ]'
t "gh was never called" '[ ! -s "$CD/calls.log" ]'
t "prints a notice" 'has "::notice" "$OUT"'
end

begin "list call paginates"
go
t "the list call carries --paginate" 'grep -q -- "--paginate" "$CD/raw.log"'
end

begin "three runs in a row leave exactly one comment"
go
go SMOKE_VERDICT="$V_FLAKED"
go DECISION_OUTCOME=success RUN=true SMOKE_RESULT=success SMOKE_VERDICT="$V_CLEAN"
t "one POST in total, two PATCHes" '[ "$(count "^POST ")" -eq 1 ] && [ "$(count "^PATCH ")" -eq 2 ]'
t "exactly one marker comment" '[ "$(marker_count)" -eq 1 ] && [ "$(jq length "$CD/list.json")" -eq 1 ]'
t "it ends saying the journeys now pass" 'has "now pass" "$(jq -r ".[0].body" "$CD/list.json")"'
end

echo ""
echo "Results: $PASS passed, $FAIL failed"
[ "$FAIL" -eq 0 ]
