#!/usr/bin/env bash
# =============================================================================
# keyring-unlock.sh — #595: ONE shared implementation of "make sure the
# Secret Service login collection is unlocked," called by every site that
# needs it instead of each rolling its own `gnome-keyring-daemon --unlock`.
# Per "One Function Per Operation" (AGENTS.md): three independent copies of
# the unlock primitive (the job-start bootstrap in e2e-linux.yml AND
# journeys.yml, and the per-attempt re-unlock in run-journeys-isolated.sh)
# is how #595 happened -- a broken primitive fixed in one copy and not the
# others.
#
# Root cause (docs/audits/2026-12-03-scope-595-keyring-locked-collection.md,
# Reed's Q2, quoting gnome-keyring-daemon(1)): `gnome-keyring-daemon
# --unlock` with neither `--replace` nor `-C <control-dir>` has NO
# documented path back to an ALREADY-RUNNING daemon -- `--unlock` is a
# daemon-STARTUP flag ("unlock the login keyring or create it"), not a live
# RPC to an existing daemon's in-memory lock state. Every bare `--unlock`
# re-run in the old per-attempt loop started its OWN new daemon process
# instead of talking to the one already running: the failing job's exactly
# 3 orphaned `gnome-keyring-daemon` processes at teardown matched exactly 3
# such invocations in that job, 1:1 (Reed's decisive evidence).
#
# The fix: this script spawns a daemon (`--daemonize`) ONLY the very first
# time it's called in a job (the `pgrep` guard below) -- from then on,
# every later call in the SAME job talks to that one already-running
# daemon directly over the real Secret Service D-Bus API
# (`org.freedesktop.Secret.Service.Unlock`, the spec method, on the
# Service's own object path `/org/freedesktop/secrets`), never spawning a
# second daemon process. No new process, no D-Bus name-ownership churn
# between competing daemons, no orphan.
#
# Usage:
#   bash scripts/ci/keyring-unlock.sh
#
# Idempotent and safe to call as many times as a job needs (once at job
# start, once per journey attempt that writes a credential, and inside the
# forced-lock permanent CI proof, docs/spec/testing.md §25.13 rule 24) --
# re-asserting Unlock() on an already-unlocked collection is a documented
# no-op per the Secret Service spec: it comes back in the `unlocked` array
# immediately, with no Prompt.
#
# Requires: dbus-send. Already present on every GitHub-hosted ubuntu-latest
# runner with no new apt dependency -- confirmed in the #595 scope doc
# (Q4: "a raw dbus-send works without adding a new apt dependency") and by
# this job's own earlier steps already needing a live D-Bus session for
# gnome-keyring itself to register against.
# =============================================================================
set -euo pipefail

SERVICE_DEST="org.freedesktop.secrets"
SERVICE_PATH="/org/freedesktop/secrets"
SERVICE_IFACE="org.freedesktop.Secret.Service"
COLLECTION_PATH="/org/freedesktop/secrets/aliases/default"

# Bootstrap: start the ONE daemon this job will ever run, the first time
# this helper is called. Every later call in the same job sees it already
# running (this guard) and skips straight to the direct D-Bus Unlock()
# below instead of spawning a second process -- this is the only place a
# new `gnome-keyring-daemon` process is ever created, and it only happens
# once per job.
# `-f` (match the full command line), not `-x` (match `comm`, exact):
# `gnome-keyring-daemon` is 20 characters and Linux truncates `comm` to
# 15 (`TASK_COMM_LEN`), so `pgrep -x gnome-keyring-daemon` matches
# nothing, ever -- the bug this guard existed to prevent (a second
# daemon spawned every call) was happening silently because the guard
# itself could never see the daemon it was guarding against. `-f`
# matches against /proc/<pid>/cmdline, which is not truncated.
if ! pgrep -f gnome-keyring-daemon >/dev/null 2>&1; then
  echo "keyring-unlock.sh: no gnome-keyring-daemon running yet -- starting it"
  gnome-keyring-daemon --components=secrets --daemonize --unlock <<< 'foobar'
fi

# Direct Secret Service Unlock() against whichever daemon actually owns
# org.freedesktop.secrets right now -- never a new `gnome-keyring-daemon`
# invocation. A non-"/" Prompt or a missing path in the `unlocked` result
# is a hard failure here, not a swallowed `|| true`: this primitive is
# supposed to be reliable now, so a failure is real signal, not noise to
# hide the way the old best-effort re-unlock did.
reply="$(dbus-send --session --print-reply \
  --dest="$SERVICE_DEST" \
  "$SERVICE_PATH" \
  "${SERVICE_IFACE}.Unlock" \
  "array:objpath:${COLLECTION_PATH}")"

# The reply is `(ao unlocked, o Prompt)`: an `array [ ... ]` block (the
# unlocked object paths) followed by exactly one trailing `object path`
# line (the Prompt -- "/" means "no prompt needed, already handled").
# Check the two halves separately rather than grepping the whole reply
# for "object path" (which would also match the valid array entries).
unlocked_section="$(printf '%s\n' "$reply" | sed '$d')"
prompt_line="$(printf '%s\n' "$reply" | tail -n 1)"
prompt_path="$(printf '%s' "$prompt_line" | sed -n 's/.*object path "\([^"]*\)".*/\1/p')"

if ! printf '%s' "$unlocked_section" | grep -qF "$COLLECTION_PATH"; then
  echo "❌ keyring-unlock.sh: Secret Service Unlock() did not report ${COLLECTION_PATH} as unlocked:" >&2
  printf '%s\n' "$reply" >&2
  exit 1
fi

if [ "$prompt_path" != "/" ]; then
  echo "❌ keyring-unlock.sh: Secret Service Unlock() returned a non-null Prompt (${prompt_path:-<unparsed>}) -- an interactive unlock was required and this is a headless CI runner:" >&2
  printf '%s\n' "$reply" >&2
  exit 1
fi

echo "✅ keyring-unlock.sh: ${COLLECTION_PATH} unlocked"
