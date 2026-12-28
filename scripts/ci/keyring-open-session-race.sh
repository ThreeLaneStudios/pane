#!/usr/bin/env bash
# =============================================================================
# keyring-open-session-race.sh -- #1120: does the Secret Service daemon survive
# many brand new connections that each start the way Pane starts them?
#
# The fault: the daemon registers a caller when that caller's first message
# arrives, but can handle the message before the registration has run. When the
# first message is OpenSession, the daemon then aborts (SIGABRT, after
# `gkd_secret_service_get_pkcs11_session: assertion 'client' failed`). Pane
# opens a new connection for every key read, so every read is exposed.
#
# What it does: starts one real, scratch daemon through keyring-attempt.sh
# (unchanged), then runs a small client built against Pane's own vendored
# `dbus-secret-service`. Two callers run in parallel. Each one, over and over,
# does what a Pane key read does: a new connection, `connect()`, one
# SearchItems, disconnect. Any error stops both callers at once.
#
# THE COUNT IS FIXED: 2 callers x 25000 connections. It was chosen from the
# #1120 capture (1 abort in 128 OpenSession calls across three profiles, and
# about 3% of CI runs) before this script had ever been run. Do not raise it to
# make a failure appear, and do not lower it to make one go away.
# There is no retry and no pause between connections.
#
# Secrets: the daemon's data directory is a scratch directory, removed at the
# end. No item is ever created or read (the search matches nothing), and no
# environment or unlock password is printed. The bus profile holds message
# headers only, never a payload.
#
# Exit codes: 0 every connection was answered and the daemon is still healthy;
# 1 the daemon died; 2 the client failed while the daemon was still healthy
# (not this fault: read the error).
#
# This script's name must not contain the daemon's own process name:
# keyring-attempt.sh counts daemons with `pgrep -f`.
#
# Requires: cargo, libdbus-1 headers, and what keyring-attempt.sh requires.
# Usage: bash scripts/ci/keyring-open-session-race.sh
# =============================================================================
set -euo pipefail
trap 'echo "❌ keyring-open-session-race.sh died at line ${LINENO}: ${BASH_COMMAND}" >&2' ERR

CONNECTIONS_PER_CALLER=25000

repo_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
attempt="${repo_root}/scripts/ci/keyring-attempt.sh"
scratch="$(mktemp -d "${RUNNER_TEMP:-${TMPDIR:-/tmp}}/open-session-race.XXXXXX")"

export KEYRING_ATTEMPT_PID_FILE="${scratch}/daemon.pid"
export KEYRING_DAEMON_LOG="${scratch}/daemon.log"
export KEYRING_DBUS_PROFILE="${scratch}/bus-profile.txt"
export KEYRING_DBUS_MONITOR_PID_FILE="${scratch}/monitor.pid"

cleanup() {
  local rc=$?
  trap - EXIT
  # `stop` does nothing when no daemon was started. A daemon it cannot stop is
  # a failure, but never hides an earlier one.
  if ! bash "$attempt" stop; then
    [ "$rc" -ne 0 ] || rc=2
  fi
  rm -rf "$scratch"
  exit "$rc"
}
trap cleanup EXIT

mkdir -p "${scratch}/client/src" "${scratch}/data"
cat > "${scratch}/client/Cargo.toml" <<TOML
[package]
name = "open-session-race"
version = "0.0.0"
edition = "2021"

[dependencies]
dbus-secret-service = { path = "${repo_root}/src-tauri/vendor/dbus-secret-service" }

[workspace]
TOML
# The same dependency versions the app is built with.
cp "${repo_root}/src-tauri/Cargo.lock" "${scratch}/client/Cargo.lock"
cat > "${scratch}/client/src/main.rs" <<'RUST'
use dbus_secret_service::{EncryptionType, SecretService};
use std::collections::HashMap;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Barrier};

fn read_once() -> Result<(), String> {
    let service =
        SecretService::connect(EncryptionType::Plain).map_err(|e| format!("connect: {e}"))?;
    let found = service
        .search_items(HashMap::from([("pane-race-harness", "matches-nothing")]))
        .map_err(|e| format!("search: {e}"))?;
    if !found.unlocked.is_empty() || !found.locked.is_empty() {
        return Err("the search matched an item, but this keyring must be empty".into());
    }
    Ok(())
}

fn main() {
    let count: u32 = std::env::args()
        .nth(1)
        .and_then(|a| a.parse().ok())
        .expect("usage: open-session-race <connections per caller>");
    let failed = Arc::new(AtomicBool::new(false));
    let start = Arc::new(Barrier::new(2));
    let callers: Vec<_> = (1..=2)
        .map(|caller| {
            let (failed, start) = (failed.clone(), start.clone());
            std::thread::spawn(move || {
                start.wait();
                let mut answered = 0;
                while answered < count && !failed.load(Ordering::SeqCst) {
                    if let Err(e) = read_once() {
                        failed.store(true, Ordering::SeqCst);
                        println!("caller {caller}: connection {} FAILED: {e}", answered + 1);
                        break;
                    }
                    answered += 1;
                }
                println!("caller {caller}: {answered} of {count} connections answered");
                answered
            })
        })
        .collect();
    let answered: u32 = callers.into_iter().map(|c| c.join().expect("caller")).sum();
    println!("total: {answered} of {} connections answered", 2 * count);
    if failed.load(Ordering::SeqCst) || answered != 2 * count {
        std::process::exit(1);
    }
}
RUST

echo "=== build the client against src-tauri/vendor/dbus-secret-service ==="
# cap-lints: cargo hides lints of crates.io packages but not of a path copy, and
# the vendored files are kept as published.
RUSTFLAGS="--cap-lints allow" CARGO_TARGET_DIR="${scratch}/target" cargo build --quiet --manifest-path "${scratch}/client/Cargo.toml"

echo "=== start a scratch Secret Service daemon ==="
XDG_DATA_HOME="${scratch}/data" bash "$attempt" start

echo "=== 2 callers in parallel, ${CONNECTIONS_PER_CALLER} new connections each ==="
began=$SECONDS
client_rc=0
"${scratch}/target/debug/open-session-race" "$CONNECTIONS_PER_CALLER" || client_rc=$?
echo "client exit code: ${client_rc}, after $((SECONDS - began))s"

echo "=== is the daemon still there? ==="
evidence="${scratch}/evidence/evidence.txt"
if bash "$attempt" check "$evidence"; then
  if [ "$client_rc" -ne 0 ]; then
    echo "❌ keyring-open-session-race.sh: a caller failed, but the daemon is still healthy. This is NOT the #1120 abort; read the caller's error above."
    exit 2
  fi
  echo "✅ keyring-open-session-race.sh: $((2 * CONNECTIONS_PER_CALLER)) new connections, 2 callers in parallel, and the daemon is still healthy."
  exit 0
fi

echo "--- the daemon's assertion, signal, and core dump lines ---"
grep -E "assertion '|signal [0-9]+/|SIG[A-Z]+|dumped core" "$evidence" | sort -u | tail -n 40 \
  || echo "(none recorded: the daemon is gone, but nothing here says why)"
echo "--- the last 12 calls to the Secret Service (headers only: type, time, serial, sender, destination, path, interface, member) ---"
grep "org.freedesktop.Secret.Service" "${scratch}/evidence/dbus-profile.txt" 2>/dev/null | tail -n 12 \
  || echo "(no bus profile was recorded)"
echo "❌ keyring-open-session-race.sh: the Secret Service daemon DIED while answering new connections (#1120)."
exit 1
