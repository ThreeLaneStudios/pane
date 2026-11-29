#!/usr/bin/env bash
# =============================================================================
# post-discord-webhook.sh — #470 §25.13 PR 488 round 2, changes 1/2/4
# =============================================================================
# Single shared implementation of "post one message to the CI Discord
# webhook and tell the caller, unambiguously, whether it actually landed."
#
# Reed's #488 audit (comment 7249132405) found the identical
# `if [ -z "$DISCORD_CI_WEBHOOK_URL" ]; then echo "skipping"; exit 0; fi`
# guard independently copy-pasted into three workflows
# (rust-tests.yml, release-publish.yml, journeys.yml — twice, in two
# different jobs). Every one of those turned a never-configured secret
# into a silent step SUCCESS. Per "One Function Per Operation"
# (AGENTS.md): every one of those call sites now calls THIS script
# instead of rolling its own curl — one function, one place that decides
# what "a Discord post succeeded" means.
#
# Usage:
#   post-discord-webhook.sh <payload-json-file> [screenshot-file]...
#
# <payload-json-file> is a complete Discord webhook JSON body (either
# `{"content": "..."}` or `{"embeds": [...]}`), already built by the
# caller. With zero screenshot args, this POSTs that file as a plain
# `application/json` body. With one or more screenshot args, this POSTs
# real `multipart/form-data` — the JSON as the `payload_json` field, one
# `fileN` part per screenshot — which is what makes Discord render each
# image inline in the channel. Never a JSON embed with an external image
# URL; no external image host is used or needed.
#
# --- "empty is not zero" (change 1) ---------------------------------------
# An unset/empty DISCORD_CI_WEBHOOK_URL and a real failed delivery are
# deliberately reported as two DIFFERENT named failures, not the same
# "skip":
#   - DISCORD_CI_WEBHOOK_URL unset/empty -> named failure
#     ("not configured"), exit 1. No network call is made at all.
#   - A request is made and Discord's response is NOT 2xx -> named
#     failure quoting the real HTTP status, exit 1.
#   - A request is made and the response IS 2xx -> success, the real
#     HTTP status is printed (never the URL), exit 0.
# Both failure cases are loud (a non-zero exit, a `::error::` line) —
# never a silent step success. Callers that need a RED step just let
# this script's own exit code propagate (no `continue-on-error`
# anywhere in this repo's workflows, this script included).
#
# --- the webhook URL is never printed (change 4) ---------------------------
# The URL is read from the DISCORD_CI_WEBHOOK_URL environment variable
# and used in exactly one place: as curl's own POST target, passed as a
# literal argument to the `curl` invocation below — it is never
# `echo`'d, never substituted into a string this script itself prints,
# and no `set -x`/`-v` is used anywhere this variable is in scope (`-v`
# would print the request line, URL included — this script never passes
# it). GitHub's own secret-masking is a backstop here, not the
# mechanism: this script has no code path that would emit the URL even
# without masking. The response body is written to a temp file and
# deleted on exit — it is never `cat`'d into the log either (Discord
# error bodies don't contain the webhook URL, but there's no reason to
# print them).
#
# Outputs (written to $GITHUB_OUTPUT when that variable is set, so a
# calling step can branch on the result without re-deriving it):
#   outcome=success|empty-secret|http-failure
#   status=<HTTP code>|unset|no-response
# =============================================================================
set -u

PAYLOAD_FILE="${1:-}"
shift || true
SCREENSHOTS=("$@")

if [ -z "$PAYLOAD_FILE" ] || [ ! -f "$PAYLOAD_FILE" ]; then
  echo "::error::post-discord-webhook.sh: usage: post-discord-webhook.sh <payload-json-file> [screenshot-file]..." >&2
  exit 2
fi

emit_output() {
  if [ -n "${GITHUB_OUTPUT:-}" ]; then
    echo "$1=$2" >> "$GITHUB_OUTPUT"
  fi
}

# --- empty is not zero: an unconfigured secret is its own named failure ---
if [ -z "${DISCORD_CI_WEBHOOK_URL:-}" ]; then
  echo "::error::Discord delivery failed — DISCORD_CI_WEBHOOK_URL is not configured (empty/unset). This is NOT the same as a real failed delivery: no request was attempted."
  emit_output "outcome" "empty-secret"
  emit_output "status" "unset"
  exit 1
fi

RESPONSE_BODY="$(mktemp)"
trap 'rm -f "$RESPONSE_BODY"' EXIT

CURL_ARGS=(-sS -o "$RESPONSE_BODY" -w '%{http_code}' -X POST "$DISCORD_CI_WEBHOOK_URL")

if [ "${#SCREENSHOTS[@]}" -eq 0 ]; then
  CURL_ARGS+=(-H "Content-Type: application/json" --data-binary "@${PAYLOAD_FILE}")
else
  # Real multipart/form-data: payload_json alongside one file part per
  # screenshot, all in the SAME POST — this is what makes Discord render
  # each image inline, no second request, no external host.
  # IMPORTANT: this is "<", not "@". With "@" curl sends payload_json as
  # a FILE UPLOAD part (filename = basename of PAYLOAD_FILE), which is
  # exactly what made Discord render it as an attachment named
  # discord-payload.json instead of the message text. "<" makes curl send
  # the file's contents as a plain multipart TEXT field named
  # payload_json -- the field name Discord's webhook endpoint actually
  # reads the message body from. Screenshot parts below correctly keep
  # "@" because those must be real file uploads.
  CURL_ARGS+=(-F "payload_json=<${PAYLOAD_FILE};type=application/json")
  i=0
  for shot in "${SCREENSHOTS[@]}"; do
    if [ -f "$shot" ]; then
      CURL_ARGS+=(-F "file${i}=@${shot}")
      i=$((i + 1))
    fi
  done
fi

# No `-v`: never print the request line. No `set -x` anywhere near
# CURL_ARGS. The only thing captured from this call is the numeric HTTP
# status (`-w '%{http_code}'`) — the response body goes to a temp file
# that is never printed, and is deleted by the trap above.
set +e
STATUS="$(curl "${CURL_ARGS[@]}")"
CURL_EXIT=$?
set -e

if [ "$CURL_EXIT" -ne 0 ]; then
  echo "::error::Discord delivery failed — curl could not complete the request (curl exit ${CURL_EXIT}; no HTTP status to report)."
  emit_output "outcome" "http-failure"
  emit_output "status" "no-response"
  exit 1
fi

emit_output "status" "$STATUS"

# --- check the HTTP status, not merely that curl ran -----------------------
if [ "$STATUS" -ge 200 ] 2>/dev/null && [ "$STATUS" -lt 300 ] 2>/dev/null; then
  echo "✅ Discord delivery succeeded — HTTP ${STATUS}."
  emit_output "outcome" "success"
  exit 0
fi

echo "::error::Discord delivery failed — webhook responded HTTP ${STATUS} (expected 2xx)."
emit_output "outcome" "http-failure"
exit 1
