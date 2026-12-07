#!/usr/bin/env bash
# =============================================================================
# journeys-comment.sh (#637 PR 4)
# =============================================================================
# One sticky pull request comment, in plain English, for the journeys result.
# It is found by a hidden marker and created or updated in place, never doubled:
#   FAILED or FLAKED      create the comment, or update it, naming each journey
#                         and the step, which attempts failed, the run link, where
#                         the screenshots are, and what to do
#   clean (journeys ran)  update an existing comment to say the journeys now pass;
#                         post nothing when there is none
#   not applicable        update an existing comment to say the journeys are not
#                         needed now; post nothing when there is none
#   cancelled, no verdict post nothing (a newer run will report)
#
# This script can never fail the job. It always exits 0: a read-only token (a fork
# or Dependabot pull request), a refused write, or an API error ends in a visible
# ::notice or ::warning, and the journeys-result decision is what it was without
# this step. The workflow also marks the step continue-on-error and re-asserts the
# decision in a last step.
#
# The text is built ONLY from the gate's own verdict (journey names come from files
# in the repository's own e2e/journeys folder, step names from the journeys' own
# failure records) after it is stripped to a safe character set. The pull request
# title, branch name, and body are never read, never put in the comment, and never
# reach a shell.
#
# Inputs (environment, all passed from the workflow's env: block):
#   GH_TOKEN          github.token, used by gh
#   REPO              owner/name
#   PR_NUMBER         the pull request number (empty on a manual run: nothing to do)
#   RUN_URL           link to this workflow run
#   DECISION_OUTCOME  steps.decide.outcome of the journeys-result decision step
#   CLASSIFY_RESULT   needs.classify.result
#   RUN               needs.classify.outputs.run (true or false)
#   SMOKE_RESULT      needs.smoke.result
#   SMOKE_VERDICT     needs.smoke.outputs.verdict (the gate's one-line verdict)

MARKER="<!-- journeys-result -->"
DECISION_OUTCOME="${DECISION_OUTCOME:-}"
CLASSIFY_RESULT="${CLASSIFY_RESULT:-}"
RUN="${RUN:-}"
SMOKE_RESULT="${SMOKE_RESULT:-}"
SMOKE_VERDICT="${SMOKE_VERDICT:-}"
REPO="${REPO:-}"
PR_NUMBER="${PR_NUMBER:-}"
RUN_URL="${RUN_URL:-}"

TMP="$(mktemp -d 2>/dev/null || echo "")"
trap '[ -n "$TMP" ] && rm -rf "$TMP"' EXIT

# Keep letters, digits, space, and a few plain marks. Drops backticks, dollar signs,
# angle brackets, at signs, quotes, and newlines, so nothing here can become markup,
# a mention, or a command. Capped in length.
clean() { # <text> [max]
  printf '%s' "$1" | LC_ALL=C tr -cd 'A-Za-z0-9 _.,:()/-' | cut -c1-"${2:-100}"
}

notice_readonly() {
  echo "::notice title=Journeys comment not posted::The token for this run cannot write pull request comments (a fork or Dependabot pull request has a read-only token), so no comment was posted. The journeys-result check is unchanged."
}

warn_failed() {
  local why
  why="$(clean "$(head -1 "$TMP/err" 2>/dev/null)" 160)"
  echo "::warning title=Journeys comment not posted::posting the comment failed (${why:-no message}). The journeys-result check is unchanged."
}

# refused <errfile>: true when the failure was a refused request (HTTP 401 or 403)
refused() {
  grep -qE 'HTTP 40[13]' "$1" 2>/dev/null
}

create_comment() { # <bodyfile>
  gh api -X POST "repos/${REPO}/issues/${PR_NUMBER}/comments" -F "body=@$1" >/dev/null 2>"$TMP/err"
}

update_comment() { # <id> <bodyfile>
  gh api -X PATCH "repos/${REPO}/issues/comments/$1" -F "body=@$2" >/dev/null 2>"$TMP/err"
}

main() {
  echo "[JOURNEYS-COMMENT] decision=${DECISION_OUTCOME:-none} run=${RUN:-none} smoke=${SMOKE_RESULT:-none} pr=${PR_NUMBER:-none}"

  if ! [[ "$PR_NUMBER" =~ ^[0-9]+$ ]]; then
    echo "::notice title=Journeys comment not posted::No pull request number (a manual run), so there is nothing to comment on."
    return 0
  fi
  if ! [[ "$REPO" =~ ^[A-Za-z0-9._-]+/[A-Za-z0-9._-]+$ ]]; then
    echo "::warning title=Journeys comment not posted::The repository name is missing or malformed. The journeys-result check is unchanged."
    return 0
  fi
  if ! [[ "$RUN_URL" =~ ^https://[A-Za-z0-9./_-]+$ ]]; then
    RUN_URL="(the run link is unavailable, see the Actions tab)"
  fi
  if [ -z "$TMP" ]; then
    echo "::warning title=Journeys comment not posted::No temporary folder. The journeys-result check is unchanged."
    return 0
  fi

  # ---- what happened, from the gate's verdict only ----
  local verdict state
  verdict="$(printf '%s' "$SMOKE_VERDICT" | tr -d '\r\n')"
  has_failed=0; has_flaked=0
  [[ "$verdict" == *"FAILED: "* ]] && has_failed=1
  [[ "$verdict" == *"FLAKED: "* ]] && has_flaked=1
  if [ "$DECISION_OUTCOME" = "success" ]; then
    if [ "$RUN" = "true" ]; then state=clean
    elif [ "$RUN" = "false" ]; then state=na
    else state=unknown
    fi
  else
    if [ "$SMOKE_RESULT" = "cancelled" ] && [ "$has_failed" -eq 0 ] && [ "$has_flaked" -eq 0 ]; then
      state=cancelled
    elif [ "$has_flaked" -eq 1 ] && [ "$has_failed" -eq 0 ]; then
      state=flaked  # M:mixed
    else
      state=failed  # M:mixed
    fi
  fi
  echo "[JOURNEYS-COMMENT] state=${state}"
  case "$state" in
    cancelled|unknown)
      echo "Nothing to say: the run was cancelled or gave no usable result. A newer run will report."
      return 0 ;;
  esac

  # ---- find the one comment this script owns ----
  local ids list_rc id extra
  ids="$(gh api --paginate "repos/${REPO}/issues/${PR_NUMBER}/comments?per_page=100" \
    -q '.[] | select(.user.login == "github-actions[bot]" and ((.body // "") | contains("<!-- journeys-result -->"))) | .id' 2>"$TMP/err")"
  list_rc=$?
  if [ "$list_rc" -ne 0 ]; then
    if refused "$TMP/err"; then notice_readonly; else
      echo "::warning title=Journeys comment not posted::could not list the pull request comments ($(clean "$(head -1 "$TMP/err")" 160)). The journeys-result check is unchanged."
    fi
    return 0
  fi
  id="${ids%%$'\n'*}"  # M:firstid
  extra="$(printf '%s\n' "$ids" | sed -n '2,$p' | tr '\n' ' ')"
  if [ -n "$extra" ]; then
    echo "::warning title=Journeys comment::found more than one comment with the journeys marker (ids $(clean "$id") $(clean "$extra")). Updated the first and left the others; there should only ever be one."
  fi

  case "$state" in
    clean|na)
      if [ -z "$ids" ]; then  # M:nonenoop
        echo "No journeys comment exists and the result is ${state}: posting nothing."
        return 0
      fi ;;
  esac

  # ---- build the text ----
  local body="$TMP/body.md" bullets="" attempts_text name step how a1 a2 rest
  case "$state" in
    clean)
      printf '%s\n## Journeys: passing now\n\nThe journeys now pass on this pull request. This comment replaces the earlier failure report.\n\nRun: %s\n' "$MARKER" "$RUN_URL" > "$body" ;;
    na)
      printf '%s\n## Journeys: not needed now\n\nThe journeys are not needed for the current state of this pull request, so none ran. This comment replaces the earlier failure report.\n\nRun: %s\n' "$MARKER" "$RUN_URL" > "$body" ;;
    failed|flaked)
      local re_failed="FAILED: ([A-Za-z0-9_.-]+) broke at step '([^']*)'( on its only attempt| on both attempts| on all [0-9]+ attempts)?\\."
      local re_never="FAILED: ([A-Za-z0-9_.-]+) never started or crashed before its first step\\."
      local re_flaked="FLAKED: ([A-Za-z0-9_.-]+) failed step '([^']*)' on attempt ([0-9]+) and passed on attempt ([0-9]+|later)\\."
      rest="$verdict"
      while [[ "$rest" =~ $re_failed ]]; do
        name="${BASH_REMATCH[1]}"; step="$(clean "${BASH_REMATCH[2]}" 80)"; attempts_text="${BASH_REMATCH[3]}"
        rest="${rest#*"${BASH_REMATCH[0]}"}"
        bullets="${bullets}- \`${name}\` broke at step \`${step:-name not recorded}\`${attempts_text}."$'\n'
      done
      rest="$verdict"
      while [[ "$rest" =~ $re_never ]]; do
        name="${BASH_REMATCH[1]}"
        rest="${rest#*"${BASH_REMATCH[0]}"}"
        bullets="${bullets}- \`${name}\` never started or crashed before its first step."$'\n'
      done
      rest="$verdict"
      while [[ "$rest" =~ $re_flaked ]]; do
        name="${BASH_REMATCH[1]}"; step="$(clean "${BASH_REMATCH[2]}" 80)"; a1="${BASH_REMATCH[3]}"; a2="${BASH_REMATCH[4]}"
        rest="${rest#*"${BASH_REMATCH[0]}"}"
        bullets="${bullets}- \`${name}\` failed at step \`${step:-name not recorded}\` on attempt ${a1} and passed on attempt ${a2}. A retry is not a fix."$'\n'
      done
      # A step name the patterns above cannot read (for example one holding an
      # apostrophe) must not drop its journey: name it without the step.
      local re_name_failed="FAILED: ([A-Za-z0-9_.-]+) broke at step"
      local re_name_flaked="FLAKED: ([A-Za-z0-9_.-]+) failed step"
      rest="$verdict"
      while [[ "$rest" =~ $re_name_failed ]]; do
        name="${BASH_REMATCH[1]}"
        rest="${rest#*"${BASH_REMATCH[0]}"}"
        if [[ "$bullets" != *"- \`${name}\` "* ]]; then  # M:fallback
          bullets="${bullets}- \`${name}\` broke, but its step name could not be read."$'\n'
        fi
      done
      rest="$verdict"
      while [[ "$rest" =~ $re_name_flaked ]]; do
        name="${BASH_REMATCH[1]}"
        rest="${rest#*"${BASH_REMATCH[0]}"}"
        if [[ "$bullets" != *"- \`${name}\` "* ]]; then  # M:fallback
          bullets="${bullets}- \`${name}\` failed an attempt and passed on a retry, but its step name could not be read. A retry is not a fix."$'\n'
        fi
      done
      if [ -z "$bullets" ]; then
        if [ -n "$verdict" ]; then
          bullets="- The gate reported: $(clean "$verdict" 400)"$'\n'
        else
          bullets="- The check failed before any journey reported a result. The run log says why."$'\n'
        fi
      fi
      local headline intro
      if [ "$has_failed" -eq 0 ] && [ "$has_flaked" -eq 0 ]; then  # M:neutral
        headline="Journeys: the check did not finish"
        intro="The journeys check did not pass, and no journey reported a result, so no journey is known to be broken."
      elif [ "$state" = "flaked" ]; then
        headline="Journeys: FLAKED"
        intro="A journey failed an attempt and passed only on a retry. A retry is not a fix, so the check is red."
      else
        headline="Journeys: FAILED"
        intro="A journey broke on this pull request."
      fi
      {
        printf '%s\n## %s\n\n%s\n\n%s\n' "$MARKER" "$headline" "$intro" "$bullets"
        printf 'Run: %s\n\n' "$RUN_URL"
        printf 'Screenshots of each attempt are in the `pane-journey-attempt-evidence` artifact on that run (Artifacts, at the bottom of the run page).\n\n'
        printf 'What to do: if the app is broken, fix the app. If this change was meant to change what a journey does, update the journey to match. Do not re-run until it goes green: a retry is not a fix.\n'
      } > "$body" ;;
  esac

  # ---- write it ----
  if [ -n "$id" ]; then
    update_comment "$id" "$body" || {
      if refused "$TMP/err"; then notice_readonly; else warn_failed; fi
      return 0
    }
    echo "Updated the journeys comment (id ${id})."
  else
    create_comment "$body" || {
      if refused "$TMP/err"; then notice_readonly; else warn_failed; fi
      return 0
    }
    echo "Created the journeys comment."
  fi
}

main || true
exit 0
