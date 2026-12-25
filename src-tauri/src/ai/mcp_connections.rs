// Pane — Connections: CRUD, destination lock, labels, usage log, the
// per-connection and per-tool switches (§41.2, §41.3, §41.6, build PR 2,
// #553).
//
// This module owns every Tauri command that creates/edits/deletes/relabels
// a connection or its tools — all of them frontend-invoked, none reachable
// from tool dispatch (§41.11's "one reader" test, widened in `secrets.rs`
// this same PR, enforces the second half of that sentence by scanning the
// tool-dispatch tree for references to this module's symbols the same way
// it already does for `secrets.rs`'s).
//
// Hard constraint (task instructions): this file never extends
// `ai/connections.rs` (provider connections — Anthropic/OpenRouter/Ollama/
// etc. — an unrelated module that collides only in name).

use crate::ai::mcp_oauth;
use crate::ai::mcp_transport::{self, CapabilityProbe, ConnectError, Label};
use crate::database::DbState;
use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};
use std::sync::Mutex;
use tauri::State;
// Piece 7 wiring (#553): `connection_reauth_oauth`'s own browser-opening
// closure, matching `attachments.rs`'s `open_attachment_externally`
// convention (the one other place this codebase shells out to the OS
// default handler) — no second convention for "open this in the user's
// browser".
use tauri_plugin_shell::ShellExt;
use uuid::Uuid;

const MAX_NAME_LENGTH: usize = 80;

/// Ruling 6 ("the 'already refreshed this launch' fact lives in memory in
/// app state") and the "tools changed since you connected" banner
/// (design screens 1 & 3, "Mark as reviewed"): both are deliberately NOT
/// new database columns — `SCHEMA_VERSION` is frozen at 98 for this PR (no
/// migration ships in PR 2), and both facts are, by their own nature,
/// per-process/per-session: "already refreshed this launch" resets on every
/// app start by definition, and a connection's "changed" banner is cleared
/// by "Mark as reviewed" without needing to survive a restart (re-opening
/// Pane re-derives it fresh from the next refresh's own tighten-never-
/// loosen pass). Registered once via `.manage()` in `lib.rs`, same pattern
/// every other Mutex-wrapped app-state struct in this codebase already
/// uses.
#[derive(Default)]
pub struct ConnectionRuntimeState {
    pub refreshed_this_launch: Mutex<HashSet<String>>,
    pub changed_tools: Mutex<HashMap<String, HashSet<String>>>,
    /// Ruling 2 (#553, Matt, 2026-12-03), the "hidden while in progress"
    /// half: connection ids of a brand-new oauth sign-in THIS process is
    /// actively running (`connection_oauth_sign_in_start_via` inserts the
    /// id here right after its own provisional row insert; cleared after a
    /// `Signed` attempt's tool discovery (#817 item 1), or on a
    /// non-retryable failure's rollback — left marked
    /// across ruling 12's `RequiresPastedClientId` pause and ruling 1's
    /// retryable-at-screen-7 failures, since neither of those means the
    /// sign-in is over). Per-process/in-memory on purpose, same as
    /// `changed_tools` above: a crash loses this set entirely, which is
    /// exactly what lets the read-time orphan sweep
    /// (`sweep_orphaned_oauth_sign_ins`) tell "a live flow still owns
    /// this row" apart from "nothing does anymore."
    pub oauth_sign_ins_in_progress: Mutex<HashSet<String>>,
}

/// Ruling 2: marks `connection_id` as a live, in-progress sign-in for the
/// REST of this process's life (until `clear_oauth_sign_in_in_progress`
/// below) — never persisted, never migrated.
fn mark_oauth_sign_in_in_progress(runtime: &ConnectionRuntimeState, connection_id: &str) -> Result<(), String> {
    let mut set = runtime.oauth_sign_ins_in_progress.lock().map_err(|e| format!("ConnectionRuntimeState lock error: {}", e))?;
    set.insert(connection_id.to_string());
    Ok(())
}

/// The other half: an attempt that concluded (`Signed`, or any
/// non-retryable failure that already rolled the row back) no longer
/// owns `connection_id` — leaving it marked would hide a legitimate,
/// now-connected row forever, or block a later, unrelated orphan sweep
/// from ever reaching an id that was reused (ids are UUIDs, so this is
/// theoretical, but idempotent cleanup costs nothing).
fn clear_oauth_sign_in_in_progress(runtime: &ConnectionRuntimeState, connection_id: &str) -> Result<(), String> {
    let mut set = runtime.oauth_sign_ins_in_progress.lock().map_err(|e| format!("ConnectionRuntimeState lock error: {}", e))?;
    set.remove(connection_id);
    Ok(())
}

/// #817 item 1: clears the mark once discovery after a sign-in is over,
/// whatever its result. A failed clear is logged by class and changes
/// nothing returned: after a stored sign-in that is never W1.
fn clear_oauth_sign_in_after_discovery(runtime: &ConnectionRuntimeState, context: &str, connection_id: &str) {
    if clear_oauth_sign_in_in_progress(runtime, connection_id).is_err() {
        eprintln!("[CONNECTIONS] {}: could not clear the sign-in mark for {}, class=runtime_lock, the result is returned as it is", context, connection_id);
    }
}

// ─── Row shapes ────────────────────────────────────────────────────────────

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct ConnectionSummary {
    pub id: String,
    pub name: String,
    pub slug: String,
    pub url: String,
    pub origin: String,
    pub auth_type: String,
    pub enabled: bool,
    /// "connected" | "needs_reauth" | "error"
    pub status: String,
    pub last_error: Option<String>,
    pub created_at: String,
    pub last_used_at: Option<String>,
    pub secret_name: Option<String>,
    pub tool_count: i64,
    pub changed_tool_count: i64,
    /// Piece 7 wiring (#553, design screens 2-3): when `auth_type` is
    /// `oauth`, the connection's own sign-in entry's `updated_at` — the
    /// last time `store_oauth_tokens` wrote to it, by either the original
    /// sign-in or any later re-auth/refresh. A plain DB column (never a
    /// keychain read), so `connections_list_impl`'s one query already
    /// produces it for every row at no extra cost — `NULL` for an
    /// `api_key`/`none` connection or an `oauth` one with no sign-in entry
    /// yet (the SQL `CASE` below, not a second query).
    pub oauth_signed_in_at: Option<String>,
    /// Piece 7 wiring: ruling 10's "Sign-in lasts until <date>" line
    /// (screen 3) needs the stored token expiry, which lives inside the
    /// keychain-encrypted `oauth` blob — `TokenExpiry::render_date()`'s own
    /// doc comment names this exact field as its first production caller.
    /// Unlike `oauth_signed_in_at` above, this is NOT populated by
    /// `connections_list_impl` (a keychain read per row on every list
    /// fetch would be wasteful, and no design screen in 1-3 shows this on
    /// the LIST): always `None` from the list, populated only by
    /// `connection_detail_impl` for an `oauth` connection, via the same
    /// sanctioned `secrets::oauth_tokens_for_connection` reader
    /// `stored_access_token_expiry` (`mcp_oauth.rs`) already uses for the
    /// dispatch-side proactive-refresh check — never a second, divergent
    /// keychain read.
    pub oauth_expires_at: Option<String>,
    /// #1011: true when the stored sign-in holds a refresh token, so Pane can
    /// renew the sign-in by itself. A boolean only: the token never leaves
    /// Rust. Set by `connection_detail_impl` from the blob it already reads
    /// for `oauth_expires_at`; always false from the list and for any
    /// connection that is not `oauth`.
    pub oauth_has_refresh_token: bool,
    /// #719: true when the connection is in `error` because the service
    /// answered but its tool list could not be read. The screens branch on
    /// this, never on the text of `last_error`.
    pub tool_list_unreadable: bool,
    /// #817 item 12: flags read from the stored reason, never from text on screen.
    pub saved_sign_in_unreadable: bool,
    pub tool_list_not_saved: bool,
    /// §41.8, build PR 4b (#553): the "Background jobs may act here" switch.
    /// Off by default; only `set_jobs_may_act` ever changes it.
    pub jobs_may_act: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct ConnectionToolRow {
    pub remote_name: String,
    pub pane_name: String,
    pub description: String,
    /// "reads" | "acts" | "deletes"
    pub label: String,
    /// "service" | "user"
    pub label_source: String,
    /// What the service itself said at the last read: "reads" | "acts" |
    /// "deletes". `None` for a row stored before Pane kept it (#1220).
    pub service_label: Option<String>,
    pub enabled: bool,
    pub changed: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct UsageLogRow {
    pub pane_name: String,
    pub agent_name: Option<String>,
    pub project_name: Option<String>,
    /// "ok" | "error" | "refused"
    pub outcome: String,
    pub created_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct ConnectionDetail {
    pub summary: ConnectionSummary,
    pub tools: Vec<ConnectionToolRow>,
    pub recent_activity: Vec<UsageLogRow>,
}

// ─── Validation helpers ────────────────────────────────────────────────────

/// Ruling 10: connection names follow the same rules as secret names —
/// trimmed, not empty, 80 characters at most, unique ignoring case.
fn normalize_name(name: &str) -> Result<String, String> {
    let trimmed = name.trim();
    if trimmed.is_empty() {
        return Err("A connection needs a name.".to_string());
    }
    Ok(trimmed.chars().take(MAX_NAME_LENGTH).collect())
}

fn name_taken(conn: &Connection, name: &str, exclude_id: Option<&str>) -> Result<bool, String> {
    let count: i64 = match exclude_id {
        Some(id) => conn.query_row(
            "SELECT COUNT(*) FROM connections WHERE LOWER(name) = LOWER(?1) AND id != ?2",
            params![name, id],
            |row| row.get(0),
        ),
        None => conn.query_row(
            "SELECT COUNT(*) FROM connections WHERE LOWER(name) = LOWER(?1)",
            params![name],
            |row| row.get(0),
        ),
    }
    .map_err(|e| format!("name_taken: query failed: {}", e))?;
    Ok(count > 0)
}

fn slug_for(name: &str) -> String {
    let base: String = name
        .to_lowercase()
        .chars()
        .map(|c| if c.is_alphanumeric() { c } else { '-' })
        .collect();
    let collapsed = base.split('-').filter(|s| !s.is_empty()).collect::<Vec<_>>().join("-");
    if collapsed.is_empty() {
        "connection".to_string()
    } else {
        collapsed
    }
}

fn unique_slug(conn: &Connection, name: &str) -> Result<String, String> {
    let base = slug_for(name);
    let mut candidate = base.clone();
    let mut n = 2;
    loop {
        let exists: bool = conn
            .query_row(
                "SELECT COUNT(*) > 0 FROM connections WHERE slug = ?1",
                params![candidate],
                |r| r.get(0),
            )
            .map_err(|e| format!("unique_slug: query failed: {}", e))?;
        if !exists {
            return Ok(candidate);
        }
        candidate = format!("{}-{}", base, n);
        n += 1;
        if n > 1000 {
            return Err("Couldn't find a free slug for this connection.".to_string());
        }
    }
}

/// §41.3's destination lock: `origin` is scheme+host+port, no path, no
/// query, no fragment — two addresses that differ only by path are the
/// SAME origin (ruling 20's "Edit address" dialog turns red only on an
/// origin CHANGE, never a path-only edit).
fn origin_of(url: &url::Url) -> String {
    let mut s = format!("{}://{}", url.scheme(), url.host_str().unwrap_or(""));
    if let Some(port) = url.port() {
        s.push_str(&format!(":{}", port));
    }
    s
}

fn validate_address(raw: &str) -> Result<url::Url, String> {
    let parsed = url::Url::parse(raw).map_err(|_| ADDRESS_INVALID.to_string())?;
    if parsed.scheme() != "https" {
        return Err(ADDRESS_INVALID.to_string());
    }
    let host = parsed.host_str().ok_or_else(|| ADDRESS_INVALID.to_string())?;
    crate::ai::net_guard::hostname_precheck(host).map_err(|_| ADDRESS_INVALID.to_string())?;
    Ok(parsed)
}

const ADDRESS_INVALID: &str = "Pane only connects to https addresses on the public internet.";

// ─── Listing / detail (screens 1-6) ────────────────────────────────────────

#[tauri::command]
pub fn connections_list(
    db: State<DbState>,
    runtime: State<ConnectionRuntimeState>,
) -> Result<Vec<ConnectionSummary>, String> {
    let conn = db.0.lock().map_err(|e| format!("DB lock error: {}", e))?;
    reconcile_missing_keychain_entries(&conn)?;
    let in_progress = runtime
        .oauth_sign_ins_in_progress
        .lock()
        .map_err(|e| format!("ConnectionRuntimeState lock error: {}", e))?
        .clone();
    // Ruling 2's other half: an orphaned provisional sign-in (left behind
    // by a crash, owned by no live flow in THIS process) is swept before
    // the list query runs, same self-healing read-time shape as the
    // keychain reconciliation just above.
    sweep_orphaned_oauth_sign_ins(&conn, &in_progress)?;
    // Design screen 1's "N tools changed since you connected" banner reads
    // from the same in-memory, per-process `ConnectionRuntimeState` ruling
    // 6 puts it in — never a DB column (`SCHEMA_VERSION` stays 98 this PR).
    let changed_tools = runtime
        .changed_tools
        .lock()
        .map_err(|e| format!("ConnectionRuntimeState lock error: {}", e))?;
    let changed_counts: HashMap<String, usize> =
        changed_tools.iter().map(|(id, set)| (id.clone(), set.len())).collect();
    connections_list_impl(&conn, Some(&changed_counts), &in_progress)
}

/// The line for an `api_key` connection with no saved key (reconcile and Test).
const NO_SAVED_KEY_LINE: &str = "This computer has no saved key for this connection. Re-enter the key.";

/// §41.11 "Backup," second half — deferred by the PR 1 session (see
/// `backup.rs`'s own doc comment on `test_no_secret_account_in_known_
/// keychain_accounts`: "needs a `connections` row to exist, which no PR 1
/// code path creates... deferred to PR 2, not landed here as a vacuous
/// pass"). The keychain is never part of a backup (§41.1); a database
/// restored onto another computer has every `secrets` ROW it had before
/// (SQLite is backed up), but none of the keychain ENTRIES those rows
/// point at. Without this, a restored connection would keep reading as
/// `connected` — a lie — until the user happened to hit Test.
///
/// Self-healing, read-time reconciliation, run at the top of BOTH
/// `connections_list` and `connection_detail` (every other read in this
/// module flows through one of those two): for every `api_key` connection
/// still marked `connected`, check whether its bound secret's keychain
/// entry actually exists (via `secrets::value_for_connection`, the same
/// sanctioned reader `connection_test` uses — never a second, divergent
/// keychain check). Missing → flip to `needs_reauth` and WRITE IT BACK,
/// so every other raw `SELECT ... WHERE status = 'connected'` in this
/// codebase (`resolve_callable_tool`'s dispatch-time query included) sees
/// the same corrected truth, not a value only the list screen happens to
/// override in memory.
///
/// §41.5 (Matt's Q11, #817): no step here ever fails the list. A failed
/// step is logged by class and the list still loads, so this returns
/// `Ok(())` in every case.
fn reconcile_missing_keychain_entries(conn: &Connection) -> Result<(), String> {
    let skipped = |class: &str| eprintln!("[CONNECTIONS] reconcile_missing_keychain_entries: could not check saved keys, class={}, statuses left as they are", class);
    let mut stmt = match conn.prepare(
        "SELECT c.id FROM connections c JOIN secrets s ON s.connection_id = c.id
         WHERE c.auth_type = 'api_key' AND c.status = 'connected'",
    ) {
        Ok(stmt) => stmt,
        Err(_) => {
            skipped("prepare_failed");
            return Ok(());
        }
    };
    let candidates: Vec<String> = match stmt.query_map([], |r| r.get::<_, String>(0)) {
        Ok(rows) => match rows.collect::<Result<Vec<_>, _>>() {
            Ok(ids) => ids,
            Err(_) => {
                skipped("collect_failed");
                return Ok(());
            }
        },
        Err(_) => {
            skipped("query_failed");
            return Ok(());
        }
    };
    for connection_id in candidates {
        let keychain_entry_present = match crate::secrets::value_for_connection(conn, &connection_id) {
            Ok(value) => value.is_some(),
            // Q8 (#817): one unreadable key never fails the whole list; its
            // row keeps its status. No error text is logged.
            Err(_) => {
                eprintln!("[CONNECTIONS] reconcile_missing_keychain_entries: could not read the key for {}, class=saved_key_unreadable, status left as it is", connection_id);
                continue;
            }
        };
        if !keychain_entry_present {
            eprintln!("[CONNECTIONS] reconcile_missing_keychain_entries: no saved key for {}, setting status=needs_reauth", connection_id);
            if conn
                .execute(
                    "UPDATE connections SET status = 'needs_reauth', last_error = ?2, updated_at = datetime('now') WHERE id = ?1",
                    params![connection_id, NO_SAVED_KEY_LINE],
                )
                .is_err()
            {
                eprintln!("[CONNECTIONS] reconcile_missing_keychain_entries: could not store status=needs_reauth for {}, class=update_failed, status left as it is", connection_id);
            }
        }
    }
    Ok(())
}

/// The one definition of "a provisional (never-completed) oauth sign-in
/// row", shared by `sweep_orphaned_oauth_sign_ins` and
/// `clear_abandoned_oauth_sign_in_by_name` so the two cannot drift apart.
/// Applies to alias `c` on `connections`.
///
/// #727: `c.last_error IS NULL`. No sign-in-flow code ever writes
/// `last_error` on a provisional row (the insert sets none, every failure
/// path deletes the row, the screen 7 retry window writes nothing, and
/// only promotion writes `last_error = NULL`). Every later failure on a
/// signed-in connection (a rejected Test, a failed refresh, a failed
/// reauth) does write it. So a row with `last_error` set has signed in
/// before, and must never be swept even if its tool list was never read.
const PROVISIONAL_OAUTH_ROW_PREDICATE: &str = "c.auth_type = 'oauth' AND c.status = 'needs_reauth' AND c.last_error IS NULL
     AND NOT EXISTS (SELECT 1 FROM connection_tools ct WHERE ct.connection_id = c.id)";

/// Ruling 2 (#553, Matt, 2026-12-03): a brand-new oauth sign-in's
/// provisional row (`connection_oauth_sign_in_start_via`) is, by its own
/// construction, deleted on every outcome except `Signed` (promoted to a
/// real connection) or ruling 12's `RequiresPastedClientId`/ruling 1's
/// retryable-at-screen-7 failures (both kept on purpose, screen 7 still
/// has a reason to call back against the same id) — so the only way one
/// of these rows can still exist with NO live flow claiming it is a crash
/// that killed the process before that cleanup ever ran. Extends the SAME
/// self-healing, read-time hook `reconcile_missing_keychain_entries`
/// already runs at the top of both `connections_list` and
/// `connection_detail`, not a second, separately-triggered pass.
///
/// `in_progress` is this process's own live `ConnectionRuntimeState` set
/// (ruling 2's "hidden while in progress" half, enforced separately by
/// `connections_list_impl`'s own filter below) — a row THIS process is
/// actively running a sign-in against is never swept here no matter how
/// long it has been pending; only an id no live flow currently claims is
/// a sweep candidate.
///
/// Distinguishing a true orphan from a genuine, previously-connected
/// `oauth` row that is `needs_reauth` for a real reason (an expired
/// refresh, a failed re-sign-in, `connection_edit_address`'s destination
/// lock) without a schema change or a keychain read: a provisional row
/// has never once reached `Signed`, so it has never discovered a single
/// tool (ruling 3 makes tool discovery part of every completed sign-in,
/// atomically) — `connection_tools` has zero rows for it. A connection
/// that has ever actually connected keeps its discovered tools across a
/// LATER failure (none of reauth, refresh, or the destination lock
/// touches `connection_tools`), so this predicate only ever matches a row
/// that genuinely never finished a sign-in. (A connection that completed
/// its very first sign-in before this ruling shipped, discovered no
/// tools because nothing called discovery yet, and has SINCE gone
/// `needs_reauth` would be misread as an orphan by this same predicate —
/// flagged in this piece's own handoff as a known, pre-release-only edge
/// case, not fixed here: fixing it needs either a schema column or a
/// one-time backfill, both out of this piece's "wiring only" scope.
/// #727 closed that edge: such a row has `last_error` set, which
/// `PROVISIONAL_OAUTH_ROW_PREDICATE` now excludes.)
fn sweep_orphaned_oauth_sign_ins(conn: &Connection, in_progress: &HashSet<String>) -> Result<(), String> {
    let candidates: Vec<String> = conn
        .prepare(
            &format!("SELECT c.id FROM connections c WHERE {}", PROVISIONAL_OAUTH_ROW_PREDICATE),
        )
        .map_err(|e| format!("sweep_orphaned_oauth_sign_ins: prepare failed: {}", e))?
        .query_map([], |r| r.get::<_, String>(0))
        .map_err(|e| format!("sweep_orphaned_oauth_sign_ins: query failed: {}", e))?
        .collect::<Result<Vec<_>, _>>()
        .map_err(|e| format!("sweep_orphaned_oauth_sign_ins: collect failed: {}", e))?;
    for connection_id in candidates {
        if in_progress.contains(&connection_id) {
            continue;
        }
        eprintln!(
            "[CONNECTIONS] sweep_orphaned_oauth_sign_ins: removing orphaned provisional sign-in {} (no live flow owns it, no tools ever discovered)",
            connection_id
        );
        delete_provisional_oauth_row(conn, &connection_id)?;
    }
    Ok(())
}

/// The cascade both `sweep_orphaned_oauth_sign_ins` above and
/// `clear_abandoned_oauth_sign_in_by_name` below tear a never-completed
/// provisional oauth row down with — one function, so there is exactly
/// one place that knows everything a provisional row can have left
/// behind (any already-written secret, any — in practice never any, by
/// this predicate's own definition — discovered tool, any usage-log row)
/// rather than two copies of the same four statements drifting apart.
fn delete_provisional_oauth_row(conn: &Connection, connection_id: &str) -> Result<(), String> {
    // The keychain entry first, as in `connection_delete_impl` (#782): a
    // failed removal leaves the row, its requests, and its cards in place.
    crate::secrets::delete_secret_for_connection(conn, connection_id)?;
    // §41.2, build PR 4c-3 (#553): consent requests reference the
    // connection and card rows reference the requests, so both go before
    // the rows they reference.
    crate::ai::mcp_consent::delete_consent_for_connection(conn, connection_id)
        .map_err(|e| format!("delete_provisional_oauth_row: {}", e))?;
    conn.execute("DELETE FROM connection_tools WHERE connection_id = ?1", params![connection_id])
        .map_err(|e| format!("delete_provisional_oauth_row: tools delete failed: {}", e))?;
    conn.execute("DELETE FROM connection_usage_log WHERE connection_id = ?1", params![connection_id])
        .map_err(|e| format!("delete_provisional_oauth_row: usage log delete failed: {}", e))?;
    conn.execute("DELETE FROM connections WHERE id = ?1", params![connection_id])
        .map_err(|e| format!("delete_provisional_oauth_row: connection delete failed: {}", e))?;
    Ok(())
}

/// Ruling 3 (screens follow-up round, #553, Matt, 2026-12-03): "Starting
/// a sign-in clears any abandoned in-progress row with the same name, so
/// Back and retry does not collide." `connection_oauth_sign_in_start_via`
/// calls this BEFORE its own `name_taken` check, so an abandoned row
/// under this exact name never blocks a fresh attempt the way it did
/// before this ruling (screen 7 -> Back -> retry from screen 4, same
/// name, previously hit "A connection named X already exists.").
///
/// **"Abandoned," precisely, reuses the EXACT same provisional-row
/// predicate `sweep_orphaned_oauth_sign_ins` already established** —
/// `auth_type = 'oauth' AND status = 'needs_reauth' AND` no
/// `connection_tools` row, that function's own doc comment's reasoning
/// for why this distinguishes a row that never finished ANY sign-in from
/// a genuine, previously-connected row that is `needs_reauth` for a real
/// cause — not a second, invented definition, and inheriting that
/// function's own documented pre-release-only edge case unchanged.
///
/// **What's deliberately NOT reused: `ConnectionRuntimeState.oauth_sign_
/// ins_in_progress`, the set `sweep_orphaned_oauth_sign_ins` checks for
/// "a live flow claims this."** That set stays marked for the ENTIRE
/// `RequiresPastedClientId` pause and ruling 1's retryable-at-screen-7
/// window BY DESIGN (ruling 2's own doc comment: "neither of those means
/// the sign-in is over") — which means it is exactly WRONG for this
/// ruling's purpose: a row sitting at screen 7 because the user walked
/// away (Back, then a fresh attempt under the same name) is STILL in
/// that set, indistinguishable by it alone from a row the user is about
/// to come back and finish. `PendingOAuthSignIn::is_live()` is the
/// correct guard instead: it is non-empty ONLY for the literal duration
/// of an active await on a browser callback (`install()` right before
/// that await, `clear()` right after, in BOTH `connection_oauth_sign_in_
/// start_via` and `connection_oauth_sign_in_submit_pasted_client_id_via`,
/// on every outcome) — false the instant screen 7 is just sitting there
/// with nothing happening, true for the whole window this ruling must
/// never touch. A single global slot, so this check is deliberately
/// conservative rather than matching the live flow's own connection id:
/// if ANYTHING is live anywhere, nothing is cleared at all, even a
/// same-named row that live flow doesn't actually own — the worst case
/// of that conservatism is a name-collision error the caller would have
/// gotten anyway if the row really were still claimed.
///
/// Called with the DB lock already held by the caller, same convention
/// `connection_oauth_sign_in_start_via`'s own `name_taken`/`unique_slug`
/// calls already use inside that same locked block. Returns the ids
/// actually cleared, so the caller can also drop them from `ConnectionRuntimeState.oauth_sign_ins_in_progress`
/// (idempotent cleanup, same reasoning `clear_oauth_sign_in_in_progress`'s
/// own doc comment already gives — ids are UUIDs, never reused, but a
/// stale entry costs nothing to clean up and nothing to leave, so clean
/// it up).
fn clear_abandoned_oauth_sign_in_by_name(conn: &Connection, name: &str, pending: &mcp_oauth::PendingOAuthSignIn) -> Result<Vec<String>, String> {
    if pending.is_live() {
        return Ok(Vec::new());
    }
    let candidates: Vec<String> = conn
        .prepare(
            &format!("SELECT c.id FROM connections c WHERE LOWER(c.name) = LOWER(?1) AND {}", PROVISIONAL_OAUTH_ROW_PREDICATE),
        )
        .map_err(|e| format!("clear_abandoned_oauth_sign_in_by_name: prepare failed: {}", e))?
        .query_map(params![name], |r| r.get::<_, String>(0))
        .map_err(|e| format!("clear_abandoned_oauth_sign_in_by_name: query failed: {}", e))?
        .collect::<Result<Vec<_>, _>>()
        .map_err(|e| format!("clear_abandoned_oauth_sign_in_by_name: collect failed: {}", e))?;
    for connection_id in &candidates {
        eprintln!(
            "[CONNECTIONS] clear_abandoned_oauth_sign_in_by_name: clearing abandoned provisional sign-in {} (same name \"{}\" as a new attempt, no live flow claims it)",
            connection_id, name
        );
        delete_provisional_oauth_row(conn, connection_id)?;
    }
    Ok(candidates)
}

fn connections_list_impl(
    conn: &Connection,
    changed_counts: Option<&HashMap<String, usize>>,
    in_progress: &HashSet<String>,
) -> Result<Vec<ConnectionSummary>, String> {
    let mut stmt = conn
        .prepare(
            "SELECT c.id, c.name, c.slug, c.url, c.origin, c.auth_type, c.enabled, c.status,
                    c.last_error, c.created_at, c.last_used_at, s.name,
                    (SELECT COUNT(*) FROM connection_tools ct WHERE ct.connection_id = c.id),
                    CASE WHEN c.auth_type = 'oauth' THEN s.updated_at ELSE NULL END,
                    c.jobs_may_act
             FROM connections c
             LEFT JOIN secrets s ON s.connection_id = c.id
             ORDER BY c.created_at DESC, c.id DESC",
        )
        .map_err(|e| format!("connections_list: prepare failed: {}", e))?;
    let rows = stmt
        .query_map([], |row| {
            let id: String = row.get(0)?;
            Ok(ConnectionSummary {
                id,
                name: row.get(1)?,
                slug: row.get(2)?,
                url: row.get(3)?,
                origin: row.get(4)?,
                auth_type: row.get(5)?,
                enabled: row.get::<_, i64>(6)? != 0,
                status: row.get(7)?,
                last_error: row.get(8)?,
                created_at: row.get(9)?,
                last_used_at: row.get(10)?,
                secret_name: row.get(11)?,
                tool_count: row.get(12)?,
                changed_tool_count: 0,
                oauth_signed_in_at: row.get(13)?,
                oauth_expires_at: None,
                oauth_has_refresh_token: false,
                tool_list_unreadable: false,
                saved_sign_in_unreadable: false,
                tool_list_not_saved: false,
                jobs_may_act: row.get::<_, i64>(14)? == 1,
            })
        })
        .map_err(|e| format!("connections_list: query failed: {}", e))?
        .collect::<Result<Vec<_>, _>>()
        .map_err(|e| format!("connections_list: collect failed: {}", e))?;
    let rows = rows
        .into_iter()
        .filter(|r| !in_progress.contains(&r.id)) // Ruling 2: hidden while a live sign-in is in progress
        .map(|mut r| {
            (r.saved_sign_in_unreadable, r.tool_list_not_saved, r.tool_list_unreadable) =
                reason_flags(&r.name, &r.auth_type, &r.status, r.last_error.as_deref());
            if let Some(counts) = changed_counts {
                r.changed_tool_count = *counts.get(&r.id).unwrap_or(&0) as i64;
            }
            r
        })
        .collect();
    Ok(rows)
}

#[tauri::command]
pub fn connection_detail(
    connection_id: String,
    db: State<DbState>,
    runtime: State<ConnectionRuntimeState>,
) -> Result<ConnectionDetail, String> {
    let conn = db.0.lock().map_err(|e| format!("DB lock error: {}", e))?;
    reconcile_missing_keychain_entries(&conn)?;
    let in_progress = runtime
        .oauth_sign_ins_in_progress
        .lock()
        .map_err(|e| format!("ConnectionRuntimeState lock error: {}", e))?
        .clone();
    sweep_orphaned_oauth_sign_ins(&conn, &in_progress)?;
    let changed_tools = runtime
        .changed_tools
        .lock()
        .map_err(|e| format!("ConnectionRuntimeState lock error: {}", e))?;
    let changed = changed_tools.get(&connection_id).cloned().unwrap_or_default();
    connection_detail_impl(&conn, &connection_id, &changed)
}

/// Design screens 1 & 3's "Mark as reviewed" link: clears this
/// connection's changed-tool set from the in-memory runtime state (ruling
/// 6 — not a DB write, nothing to migrate). The next refresh that finds a
/// genuinely new content_hash change re-populates it from scratch.
#[tauri::command]
pub fn connection_mark_tools_reviewed(
    connection_id: String,
    runtime: State<ConnectionRuntimeState>,
) -> Result<(), String> {
    mark_tools_reviewed_impl(&runtime, &connection_id)
}

/// Factored out of the Tauri command so it's testable without constructing
/// a real `tauri::State` (same reasoning every other `_impl` split in this
/// module already follows).
fn mark_tools_reviewed_impl(runtime: &ConnectionRuntimeState, connection_id: &str) -> Result<(), String> {
    let mut changed_tools = runtime
        .changed_tools
        .lock()
        .map_err(|e| format!("ConnectionRuntimeState lock error: {}", e))?;
    changed_tools.remove(connection_id);
    Ok(())
}

/// The accumulation half of ruling 6's "tools changed since you connected"
/// banner: a connection's changed-tool set grows across refreshes (a
/// second Test that changes a DIFFERENT tool must not erase the first's
/// finding) until "Mark as reviewed" explicitly clears it. Returns the
/// full accumulated set after merging, for the caller to fold into the
/// `ConnectionSummary`/`ConnectionDetail` it returns in the same command.
fn accumulate_changed_tools(
    runtime: &ConnectionRuntimeState,
    connection_id: &str,
    newly_changed: HashSet<String>,
) -> Result<HashSet<String>, String> {
    let mut changed_tools = runtime
        .changed_tools
        .lock()
        .map_err(|e| format!("ConnectionRuntimeState lock error: {}", e))?;
    let entry = changed_tools.entry(connection_id.to_string()).or_default();
    entry.extend(newly_changed);
    Ok(entry.clone())
}

fn connection_detail_impl(
    conn: &Connection,
    connection_id: &str,
    changed_pane_names: &HashSet<String>,
) -> Result<ConnectionDetail, String> {
    // Never filters by in-progress here: a detail lookup is always
    // by a specific id, including this module's own internal callers
    // (e.g. a sign-in's own success path) that need the row regardless
    // of ruling 2's list-level hiding.
    let summaries = connections_list_impl(conn, None, &HashSet::new())?;
    let mut summary = summaries
        .into_iter()
        .find(|c| c.id == connection_id)
        .ok_or_else(|| "Connection not found.".to_string())?;
    summary.changed_tool_count = changed_pane_names.len() as i64;

    // Piece 7 wiring, design screens 2-3: the stored expiry lives inside
    // the keychain-encrypted blob, so this is the one place (detail, not
    // list) that pays for the keychain read — via the same sanctioned
    // `oauth_tokens_for_connection` reader `mcp_oauth.rs`'s own
    // `stored_access_token_expiry`/`last_known_expiry_in_the_past` already
    // use, never a second, divergent read. `render_date()` collapses
    // `NotStated`/`Unknown` to `None` on purpose (ruling 10) — screen 2's
    // `needs_reauth` banner and screen 3's "Sign-in lasts until" line both
    // treat an absent date as "nothing to show," never as an error.
    if summary.auth_type == "oauth" {
        // #1011: one read serves both fields. Only a boolean about the
        // refresh token leaves this function, never the token itself.
        if let Some(blob) = crate::secrets::oauth_tokens_for_connection(conn, connection_id)? {
            summary.oauth_expires_at = blob.expiry.render_date().map(|s| s.to_string());
            summary.oauth_has_refresh_token = blob.refresh_token.as_deref().is_some_and(|t| !t.trim().is_empty());
        }
    }

    let mut stmt = conn
        .prepare(
            "SELECT remote_name, pane_name, description, label, label_source, enabled, content_hash
             FROM connection_tools WHERE connection_id = ?1 ORDER BY remote_name COLLATE NOCASE, remote_name",
        )
        .map_err(|e| format!("connection_detail: prepare tools failed: {}", e))?;
    let tools = stmt
        .query_map(params![connection_id], |row| {
            let pane_name: String = row.get(1)?;
            Ok(ConnectionToolRow {
                remote_name: row.get(0)?,
                pane_name: pane_name.clone(),
                description: row.get(2)?,
                label: row.get(3)?,
                label_source: row.get(4)?,
                service_label: row
                    .get::<_, Option<String>>(6)?
                    .and_then(|stored| split_content_hash(&stored).1)
                    .map(|l| l.as_db_str().to_string()),
                enabled: row.get::<_, i64>(5)? != 0,
                changed: false,
            })
        })
        .map_err(|e| format!("connection_detail: query tools failed: {}", e))?
        .collect::<Result<Vec<_>, _>>()
        .map_err(|e| format!("connection_detail: collect tools failed: {}", e))?
        .into_iter()
        .map(|mut t| {
            t.changed = changed_pane_names.contains(&t.pane_name);
            t
        })
        .collect();

    let mut log_stmt = conn
        .prepare(
            "SELECT l.pane_name, a.name, p.name, l.outcome, l.created_at
             FROM connection_usage_log l
             LEFT JOIN chat_sessions cs ON cs.id = l.session_id
             LEFT JOIN projects p ON p.id = cs.project_id
             LEFT JOIN ai_agents a ON a.id = l.agent_id
             WHERE l.connection_id = ?1
             ORDER BY l.created_at DESC, l.id DESC
             LIMIT 50",
        )
        .map_err(|e| format!("connection_detail: prepare log failed: {}", e))?;
    let recent_activity = log_stmt
        .query_map(params![connection_id], |row| {
            Ok(UsageLogRow {
                pane_name: row.get(0)?,
                agent_name: row.get(1)?,
                project_name: row.get(2)?,
                outcome: row.get(3)?,
                created_at: row.get(4)?,
            })
        })
        .map_err(|e| format!("connection_detail: query log failed: {}", e))?
        .collect::<Result<Vec<_>, _>>()
        .map_err(|e| format!("connection_detail: collect log failed: {}", e))?;

    Ok(ConnectionDetail { summary, tools, recent_activity })
}

// ─── Add connection flow (screens 7-13) ────────────────────────────────────

#[tauri::command]
pub fn connection_check_name_and_address(name: String, address: String, db: State<DbState>) -> Result<(), String> {
    let conn = db.0.lock().map_err(|e| format!("DB lock error: {}", e))?;
    let name = normalize_name(&name)?;
    if name_taken(&conn, &name, None)? {
        return Err(format!("A connection named \"{}\" already exists.", name));
    }
    validate_address(&address)?;
    Ok(())
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub enum ProbeOutcomeWire {
    NoAuthNeeded,
    ApiKeyRequired,
    OAuthRequired,
    Unreachable,
    TimedOut,
    Moved,
    NotMcp,
}

/// Design screen 9. Wraps `mcp_transport::probe_capability`.
#[tauri::command]
pub async fn connection_probe_address(address: String) -> Result<ProbeOutcomeWire, String> {
    validate_address(&address)?;
    let probe = mcp_transport::probe_capability(&address).await?;
    Ok(match probe {
        CapabilityProbe::NoAuthNeeded { .. } => ProbeOutcomeWire::NoAuthNeeded,
        CapabilityProbe::ApiKeyRequired => ProbeOutcomeWire::ApiKeyRequired,
        // `oauth_meta` (build PR 3 piece 4's addition to this variant) is
        // intentionally dropped here, not threaded onto the wire: this
        // command runs BEFORE a connection row exists (§1 of Reed's PR 3
        // scope — "a partial connection row is never left behind on
        // failure"), so there is nowhere yet to pin it, and `oauth_meta`
        // carries no secret to protect either way (issuer/endpoints/
        // scopes only — never a token or client secret). `ProbeOutcomeWire`
        // itself stays byte-identical to PR 2's own shape; the frontend's
        // 16 screens/27 baselines are unaffected.
        CapabilityProbe::OAuthRequired { .. } => ProbeOutcomeWire::OAuthRequired,
        CapabilityProbe::Unreachable => ProbeOutcomeWire::Unreachable,
        CapabilityProbe::TimedOut => ProbeOutcomeWire::TimedOut,
        CapabilityProbe::Moved { .. } => ProbeOutcomeWire::Moved,
        CapabilityProbe::NotMcp => ProbeOutcomeWire::NotMcp,
    })
}

#[derive(Debug, Clone, Deserialize)]
#[serde(tag = "kind")]
pub enum KeySource {
    /// No key at all — the capability probe found `NoAuthNeeded`.
    None,
    /// Screen 10: paste a new key. Ruling 12 names the auto-generated
    /// secret name; the caller never supplies one.
    NewKey { value: String },
    /// Screen 11 (ruling 5): bind an existing standalone secret — must not
    /// already be bound to another connection.
    ExistingSecret { secret_id: String },
}

/// Design screens 7→13: name+address, then (if needed) a key, then Test.
/// One command for the whole "Save and test" submit — a partial connection
/// row is never left behind on failure (nothing is inserted until the
/// authenticated `discover_with_rmcp` call has already succeeded).
#[tauri::command]
pub async fn connection_create(
    name: String,
    address: String,
    key_source: KeySource,
    db: State<'_, DbState>,
) -> Result<ConnectionSummary, String> {
    connection_create_via(db.inner(), name, address, key_source, |addr: String, bearer: Option<String>| async move {
        mcp_transport::discover_with_rmcp(&addr, bearer.as_deref()).await
    })
    .await
}

/// Test seam for `connection_create`, same shape as `connection_test_via`.
async fn connection_create_via<D, DFut>(
    db: &DbState,
    name: String,
    address: String,
    key_source: KeySource,
    discover: D,
) -> Result<ConnectionSummary, String>
where
    D: FnOnce(String, Option<String>) -> DFut,
    DFut: std::future::Future<Output = Result<mcp_transport::DiscoveryResult, mcp_transport::ConnectError>>,
{
    let name = normalize_name(&name)?;
    let url = validate_address(&address)?;
    let origin = origin_of(&url);

    // Resolve the bearer key BEFORE the network call, per key_source.
    let (auth_type, bearer_key, bind_after): (&str, Option<String>, BindPlan) = match &key_source {
        KeySource::None => ("none", None, BindPlan::None),
        KeySource::NewKey { value } => {
            if value.trim().chars().count() < 8 {
                return Err("A key must be at least 8 characters.".to_string());
            }
            ("api_key", Some(value.trim().to_string()), BindPlan::NewKey(value.trim().to_string()))
        }
        KeySource::ExistingSecret { secret_id } => {
            let conn = db.0.lock().map_err(|e| nothing_saved_line("connection_create", &name, &e.to_string()))?;
            // §5.2 of Reed's PR 2 scope audit — this must call INTO
            // secrets.rs's sanctioned surface, never construct or receive
            // the raw `secret_<id>` account string itself.
            let value = crate::secrets::value_for_unbound_secret(&conn, secret_id)
                .map_err(|e| nothing_saved_line("connection_create", &name, &e))?;
            ("api_key", Some(value), BindPlan::ExistingSecret(secret_id.clone()))
        }
    };
    let _ = auth_type;

    // The real, authenticated MCP session — never a DB write before this
    // succeeds.
    let discovery = discover(url.to_string(), bearer_key.clone()).await.map_err(|e| e.user_message(&name))?;

    let auth_type_db = match &key_source {
        KeySource::None => "none",
        _ => "api_key",
    };
    let conn = db.0.lock().map_err(|e| nothing_saved_line("connection_create", &name, &e.to_string()))?;
    // §41.5 (#817): the name-taken line stays; every other failed write
    // saved nothing (the rows roll back and a new key's entry is removed).
    match name_taken(&conn, &name, None) {
        Ok(false) => {}
        Ok(true) => return Err(format!("A connection named \"{}\" already exists.", name)),
        Err(e) => return Err(nothing_saved_line("connection_create", &name, &e)),
    }
    let connection_id =
        create_connection_rows(&conn, &name, &url.to_string(), &origin, auth_type_db, bind_after, &discovery, bearer_key.as_deref())
            .map_err(|e| nothing_saved_line("connection_create", &name, &e))?;

    connection_detail_impl(&conn, &connection_id, &HashSet::new()).map(|d| d.summary)
}

/// `connection_create`'s local write, after discovery's network call has
/// finished. §41.6 Refresh (v21, #811): the row, the local secret row, and
/// the tool rows commit together or roll back together, so a retry with the
/// same name is never refused. The keychain is outside the transaction: a
/// new key's entry is removed through `secrets.rs` before the rollback, as a
/// failed bind removes its own. A picked stored secret is only unbound.
#[allow(clippy::too_many_arguments)]
fn create_connection_rows(
    conn: &Connection, name: &str, url: &str, origin: &str, auth_type_db: &str,
    bind_after: BindPlan, discovery: &mcp_transport::DiscoveryResult, bearer_key: Option<&str>,
) -> Result<String, String> {
    let tx = conn
        .unchecked_transaction()
        .map_err(|e| format!("connection_create: could not start a transaction: {}", e))?;
    let new_key = matches!(bind_after, BindPlan::NewKey(_));
    let connection_id = Uuid::new_v4().to_string();
    let written =
        write_new_connection_rows(&tx, &connection_id, name, url, origin, auth_type_db, bind_after, discovery, bearer_key);
    if let Err(e) = written {
        eprintln!("[CONNECTIONS] connection_create: local write failed for {}, nothing kept: {}", connection_id, e);
        if new_key {
            remove_new_key_before_rollback(&tx, &connection_id);
        }
        return Err(e);
    }
    // COMMIT runs on the open transaction, not through `tx.commit()`, which
    // rolls back as soon as COMMIT fails: the cleanup below needs the
    // secret row to find the new key's keychain entry (Kitteh's audit of
    // #827). After a good COMMIT, dropping `tx` does nothing.
    if let Err(e) = tx.execute_batch("COMMIT") {
        eprintln!("[CONNECTIONS] connection_create: commit failed for {}, nothing kept (new key: {}): {}", connection_id, new_key, e);
        if new_key {
            if tx.is_autocommit() {
                eprintln!("[CONNECTIONS] connection_create: CRITICAL, the database rolled back on its own, so the new key's keychain entry for {} could not be found to remove", connection_id);
            } else {
                remove_new_key_before_rollback(&tx, &connection_id);
            }
        }
        return Err(format!("connection_create: commit failed: {}", e));
    }
    Ok(connection_id)
}

/// A failed create removes the new key's keychain entry through
/// `secrets.rs` while its secret row is still visible; the rollback that
/// follows removes the rows.
fn remove_new_key_before_rollback(tx: &Connection, connection_id: &str) {
    if let Err(cleanup_err) = crate::secrets::delete_secret_for_connection(tx, connection_id) {
        eprintln!("[CONNECTIONS] connection_create: CRITICAL, new key's keychain entry for {} not removed: {}", connection_id, cleanup_err);
    }
}

#[allow(clippy::too_many_arguments)]
fn write_new_connection_rows(
    conn: &Connection, connection_id: &str, name: &str, url: &str, origin: &str, auth_type_db: &str,
    bind_after: BindPlan, discovery: &mcp_transport::DiscoveryResult, bearer_key: Option<&str>,
) -> Result<(), String> {
    if name_taken(conn, name, None)? {
        return Err(format!("A connection named \"{}\" already exists.", name));
    }
    let slug = unique_slug(conn, name)?;

    conn.execute(
        "INSERT INTO connections
            (id, name, slug, kind, url, origin, auth_type, api_key_header, api_key_scheme,
             enabled, status, jobs_may_act, protocol_version, created_at, updated_at, last_used_at)
         VALUES (?1, ?2, ?3, 'mcp_http', ?4, ?5, ?6, ?7, ?8, 1, 'connected', 0, ?9,
                 datetime('now'), datetime('now'), NULL)",
        params![
            connection_id,
            name,
            slug,
            url,
            origin,
            auth_type_db,
            mcp_transport::FIXED_AUTH_HEADER,
            mcp_transport::FIXED_AUTH_SCHEME,
            discovery.protocol_version,
        ],
    )
    .map_err(|e| format!("connection_create: insert failed: {}", e))?;

    match bind_after {
        BindPlan::None => {}
        BindPlan::NewKey(value) => {
            // A failed bind removes its own keychain entry; the caller's
            // rollback removes the row inserted above.
            let secret_name = crate::secrets::generate_unique_secret_name(conn, name)?;
            let secret_id = Uuid::new_v4().to_string();
            crate::secrets::bind_secret_to_connection(conn, &secret_id, &secret_name, connection_id, origin, &value)?;
        }
        BindPlan::ExistingSecret(secret_id) => {
            conn.execute(
                "UPDATE secrets SET connection_id = ?1, bound_origin = ?2, updated_at = datetime('now') WHERE id = ?3",
                params![connection_id, origin, secret_id],
            )
            .map_err(|e| format!("connection_create: secret bind failed: {}", e))?;
        }
    }

    // Inside the caller's transaction, so not `upsert_discovered_tools`,
    // which opens its own.
    write_discovered_tools(conn, connection_id, &discovery.tools, true, bearer_key)?;
    Ok(())
}

enum BindPlan {
    None,
    NewKey(String),
    ExistingSecret(String),
}

// ─── Add connection flow, sign-in branch (design screens 4-8, build PR 3
// piece 7, #553) ────────────────────────────────────────────────────────
//
// Named per `mcp_oauth.rs`'s own PendingOAuthSignIn doc comment, which
// already anticipated this exact command name: `connection_oauth_sign_in_
// start` binds the loopback listener and runs piece 3/4's bind -> register
// -> sign-in order (`mcp_oauth::register_new_oauth_connection`, already
// built and tested in that module — never reimplemented here), the SAME
// order `connection_reauth_oauth` already follows for an EXISTING
// connection's re-sign-in. The difference here is atomicity: a brand new
// connection has no history worth preserving, so ANY outcome other than
// `Signed` or `RequiresPastedClientId` (ruling 12's named next step, not a
// failure) rolls the whole attempt back via `connection_delete_impl` — no
// `connections` row, no `secrets` row, no keychain entry, no pinned
// `oauth_meta` survives an abandoned, refused, or errored attempt.
//
// The orchestrators this calls into (`register_new_oauth_connection`,
// `mcp_oauth::ensure_oauth_meta_pinned_via`) both require an EXISTING
// `connection_id` to persist into (`write_oauth_meta`/`persist_
// registration_outcome` both `UPDATE ... WHERE id = ?`) — so a minimal
// provisional row (`status = 'needs_reauth'`, the one of the three
// Rust-validated status values, §41.2, that fits "not yet usable") is
// inserted FIRST, before discovery or registration ever runs, then either
// promoted to `status = 'connected'` (Signed), left as-is for screen 7's
// continuation (RequiresPastedClientId — `oauth_meta`'s endpoints are
// still worth keeping pinned; `client_id` was never set on this branch),
// or deleted outright (every other outcome).
#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(tag = "kind")]
pub enum OAuthSignInOutcome {
    Signed { connection: ConnectionSummary },
    /// Ruling 12: screen 7's cue, not a failure — `connection_id` lets
    /// the frontend call `connection_oauth_sign_in_submit_pasted_client_id`
    /// against the SAME row, whose `oauth_meta` endpoints are already
    /// pinned.
    RequiresPastedClientId { connection_id: String },
}

/// Design screens 4-8's whole "Add connection" sign-in path. Split into
/// this thin command and `connection_oauth_sign_in_start_via` below (same
/// `_via` seam shape `connection_reauth_oauth`/`connection_reauth_oauth_
/// via` already use) so a test can inject a fake `discover`/`open_browser`
/// instead of a real network round trip or a real shelled-out browser.
/// `pending` is the SAME `PendingOAuthSignIn` slot `connection_oauth_sign_
/// in_cancel` fires — this is that guard's first production wiring (it
/// previously had no caller at all).
#[tauri::command]
pub async fn connection_oauth_sign_in_start(
    app: tauri::AppHandle,
    name: String,
    address: String,
    db: State<'_, DbState>,
    pending: State<'_, mcp_oauth::PendingOAuthSignIn>,
    runtime: State<'_, ConnectionRuntimeState>,
) -> Result<OAuthSignInOutcome, String> {
    eprintln!("[CONNECTIONS] connection_oauth_sign_in_start called with: name={}, address={}", name, address);
    connection_oauth_sign_in_start_via(
        db.inner(),
        &name,
        &address,
        pending.inner(),
        runtime.inner(),
        |addr: String| async move { mcp_transport::discover_oauth_metadata(&addr, None).await },
        move |auth_url: String| {
            let app = app.clone();
            async move {
                #[allow(deprecated)]
                app.shell().open(auth_url, None).map_err(|e| format!("couldn't open the browser: {}", e))
            }
        },
        None,
        |addr: String, bearer: Option<String>| async move { mcp_transport::discover_with_rmcp(&addr, bearer.as_deref()).await },
    )
    .await
}

/// §41 PR 3 correction session (#553, 2026-12-03, Matt): two new
/// parameters, same injectable shape `discover`/`open_browser` above
/// already use for this exact function.
///
/// `token_client_override: Option<reqwest::Client>` — threaded straight
/// into `mcp_oauth::register_new_oauth_connection_token_via` (same
/// `Option<reqwest::Client>` shape/reasoning as `refresh_tokens_for_
/// dispatch_via`), resolved via the `match` right below instead of
/// inside that function, so the REAL production call site below
/// (`None`) is `mcp_oauth::register_new_oauth_connection` ITSELF —
/// unchanged, not merely "the same function with None passed in" —
/// `register_new_oauth_connection_token_via` is only ever reached from
/// here when a test supplies `Some(...)`.
///
/// `discover_tools: DT` — the whole tool-discovery step, injected the
/// same way `discover`/`open_browser` already are. Production's own
/// call site below passes the EXACT closure `discover_tools_after_sign_
/// in`'s own body already wraps around `mcp_transport::discover_with_
/// rmcp` — so `discover_tools_after_sign_in_via` is called directly
/// below (bypassing that thin wrapper) with byte-for-byte the same
/// closure, not a re-implementation of it.
///
/// Together these are what let `connection_oauth_sign_in_start_via_
/// signed_reaches_signed_and_runs_tool_discovery` (this file's own test
/// module) reach a REAL `Signed` outcome against a mock token endpoint
/// AND observe the discovery mock's own request count — converting
/// "the `Signed` branch calls discovery" from a code-inspection claim
/// into an observed fact (#553, 7d791ee's own gap, closed here).
#[allow(clippy::too_many_arguments)]
async fn connection_oauth_sign_in_start_via<D, DFut, F, Fut, DT, DTFut>(
    db: &DbState,
    name: &str,
    address: &str,
    pending: &mcp_oauth::PendingOAuthSignIn,
    runtime: &ConnectionRuntimeState,
    discover: D,
    open_browser: F,
    token_client_override: Option<reqwest::Client>,
    discover_tools: DT,
) -> Result<OAuthSignInOutcome, String>
where
    D: FnOnce(String) -> DFut,
    DFut: std::future::Future<Output = Result<mcp_transport::OAuthMeta, mcp_transport::OAuthDiscoveryError>>,
    F: FnOnce(String) -> Fut,
    Fut: std::future::Future<Output = Result<(), String>>,
    DT: FnOnce(String, Option<String>) -> DTFut,
    DTFut: std::future::Future<Output = Result<mcp_transport::DiscoveryResult, mcp_transport::ConnectError>>,
{
    let name = normalize_name(name)?;
    let url = validate_address(address)?;
    let origin = origin_of(&url);
    let resource = url.to_string();

    let connection_id = Uuid::new_v4().to_string();
    // #817 items 14 and 15a: a failure on this computer shows W1 until the
    // sign-in and its tools are stored, and W2 after.
    let w1 = |step: &str| sign_in_not_started_line("connection_oauth_sign_in_start", &name, step);
    {
        let conn = db.0.lock().map_err(|_| w1("db_lock"))?;
        // Ruling 3: clear an abandoned same-name row BEFORE the
        // name-taken check below — otherwise an abandoned attempt
        // (screen 7 -> Back -> retry here, same name) would still be
        // "taken" and block this fresh attempt with "already exists."
        let cleared = clear_abandoned_oauth_sign_in_by_name(&conn, &name, pending).map_err(|_| w1("clear_abandoned"))?;
        for cleared_id in &cleared {
            clear_oauth_sign_in_in_progress(runtime, cleared_id).map_err(|_| w1("runtime_lock"))?;
        }
        if name_taken(&conn, &name, None).map_err(|_| w1("name_lookup"))? {
            return Err(format!("A connection named \"{}\" already exists.", name));
        }
        let slug = unique_slug(&conn, &name).map_err(|_| w1("slug_lookup"))?;
        conn.execute(
            "INSERT INTO connections
                (id, name, slug, kind, url, origin, auth_type, enabled, status,
                 jobs_may_act, created_at, updated_at, last_used_at)
             VALUES (?1, ?2, ?3, 'mcp_http', ?4, ?5, 'oauth', 1, 'needs_reauth', 0,
                     datetime('now'), datetime('now'), NULL)",
            params![connection_id, name, slug, resource, origin],
        )
        .map_err(|_| w1("insert"))?;
    }
    // Ruling 2: this provisional row is hidden from `connections_list`
    // from the moment it exists — marked BEFORE the first await below,
    // so no caller can ever observe it unmarked while it's actually
    // in flight.
    mark_oauth_sign_in_in_progress(runtime, &connection_id).map_err(|_| w1("runtime_lock"))?;

    // Discovery (piece 2): this address was already probed as
    // `OAuthRequired` (design screen 9, `connection_probe_address`), which
    // deliberately drops any `oauth_meta` it found — §1 of Reed's PR 3
    // scope, "a partial connection row is never left behind on failure,"
    // meant there was nowhere to pin it yet at that point. There is one
    // now, so this re-discovers and pins for real.
    let oauth_meta = match discover(resource.clone()).await {
        Ok(meta) => {
            let conn = db.0.lock().map_err(|_| w1("db_lock"))?;
            write_oauth_meta(&conn, &connection_id, &meta).map_err(|_| w1("write_oauth_meta"))?;
            meta
        }
        Err(e) => {
            eprintln!("{}", oauth_discovery_failure_log_line(&name, &e));
            let msg = e.user_message(&name);
            clear_oauth_sign_in_in_progress(runtime, &connection_id).map_err(|_| w1("runtime_lock"))?;
            connection_delete_impl(db, &connection_id).await.map_err(|_| w1("rollback"))?;
            return Err(msg);
        }
    };

    let cancel_rx = pending.install();
    // Item 1 (#553, 2026-12-03 correction session): the ONLY real
    // production call here is the `None` arm — `mcp_oauth::register_
    // new_oauth_connection`, unchanged. `Some(...)` (the `_token_via`
    // arm) is only ever reached by this file's own test for the
    // `Signed`-reaches-discovery proof.
    let outcome = match token_client_override {
        Some(client) => {
            mcp_oauth::register_new_oauth_connection_token_via(db, &connection_id, &name, &origin, &resource, &oauth_meta, Some(client), open_browser, cancel_rx)
                .await
        }
        None => mcp_oauth::register_new_oauth_connection(db, &connection_id, &name, &origin, &resource, &oauth_meta, open_browser, cancel_rx).await,
    };
    pending.clear();

    match outcome {
        Ok(mcp_oauth::NewOAuthSignInOutcome::Signed) => {
            // #817 item 1: the mark stays set while discovery runs, so a
            // list or detail read in that window cannot sweep the row. It
            // is cleared once discovery has stored the tools or its reason,
            // whatever the result. A failure before then is still W1.
            // Ruling 3: screen 8 shows the tool count, so discovery runs
            // BEFORE the summary below is built — never after, and
            // never a second discovery path. Calls `_via` directly with
            // the injected `discover_tools` closure — production's own
            // call site above passes the SAME closure `discover_tools_
            // after_sign_in` wraps internally, so this is byte-for-byte
            // identical to calling that thin wrapper.
            // A successful discovery has already promoted the row to
            // connected in the same write as its tools (§41.6 Refresh, v21).
            let discovered = discover_tools_after_sign_in_via(db, &connection_id, &resource, discover_tools).await;
            clear_oauth_sign_in_after_discovery(runtime, "connection_oauth_sign_in_start", &connection_id);
            let discovered = discovered?;
            let summary = signed_in_summary(db, "connection_oauth_sign_in_start", &connection_id, &name, &HashSet::new())?;
            eprintln!("[CONNECTIONS] connection_oauth_sign_in_start: returning Signed for {}, discovered={}", connection_id, discovered);
            Ok(OAuthSignInOutcome::Signed { connection: summary })
        }
        // Ruling 12's named next step, not a failure, and ruling 2: still
        // no completed sign-in, so this id STAYS marked in progress —
        // screen 7 continues against the same row, hidden the whole time.
        Ok(mcp_oauth::NewOAuthSignInOutcome::RequiresPastedClientId) => Ok(OAuthSignInOutcome::RequiresPastedClientId { connection_id }),
        Err(e) => {
            eprintln!("{}", sign_in_failure_log_line("connection_oauth_sign_in_start", &name, &e));
            let msg = e.user_message(&name);
            clear_oauth_sign_in_in_progress(runtime, &connection_id).map_err(|_| w1("runtime_lock"))?;
            connection_delete_impl(db, &connection_id).await.map_err(|_| w1("rollback"))?;
            Err(msg)
        }
    }
}

/// Design screen 5's Cancel button: fires whatever in-flight sign-in
/// attempt currently holds `PendingOAuthSignIn`'s one slot — installed by
/// `connection_oauth_sign_in_start`/`connection_oauth_sign_in_submit_
/// pasted_client_id` right before they await the loopback callback — the
/// SAME guard those two already use, not a second one. `true` when an
/// attempt was actually in flight and got cancelled; `false` — a no-op,
/// not an error — when nothing was (e.g. a stale click after the attempt
/// already resolved on its own). Closes that attempt's bound listener and
/// saves nothing (`SignInError::Cancelled`, surfaced by whichever `_via`
/// function was awaiting it).
#[tauri::command]
pub fn connection_oauth_sign_in_cancel(pending: State<'_, mcp_oauth::PendingOAuthSignIn>) -> bool {
    eprintln!("[CONNECTIONS] connection_oauth_sign_in_cancel called");
    pending.cancel()
}

/// Ruling 2 (screens follow-up round, #553, Matt, 2026-12-03): screen 7's
/// submit no longer collapses a failure into a bare error string — the
/// string alone could not tell the screen two separate facts it needs:
/// whether THIS SAME failure is retryable in place, and whether the
/// connection row this submission was aimed at still exists. The screens
/// session's own workaround (sniffing the returned string for the exact
/// text `"Connection not found."` to infer the row was gone) is the thing
/// this type removes the need for.
///
/// Modeled on `OAuthSignInOutcome` above: same `#[serde(tag = "kind")]`
/// shape, same `Signed { connection }` success case, so the frontend
/// consumes both this command and `connection_oauth_sign_in_start`
/// identically. `retryable` and `connection_survived` are two
/// independent facts, reported as two separate fields — neither is
/// inferred from the other, and the screen must not infer one from the
/// other either. This type changes NOTHING about which failures roll
/// back (`SignInError::is_retryable_client_id_rejection`, ruling 1's
/// existing dividing line, below) — it only reports that existing
/// decision honestly instead of through an error-string side channel.
#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(tag = "kind")]
pub enum OAuthSubmitOutcome {
    Signed { connection: ConnectionSummary },
    Failed {
        message: String,
        retryable: bool,
        connection_survived: bool,
    },
}

/// Design screen 7's "Continue to sign-in" submit (ruling 12's pasted
/// route): `connection_id` is the SAME provisional row `connection_oauth_
/// sign_in_start` left in `RequiresPastedClientId` — by construction, that
/// row's `oauth_meta.client_id` is still unset (that outcome is only ever
/// reached when neither CIMD nor DCR registered one), so this never
/// overwrites an already-registered client. Routes through `mcp_oauth::
/// continue_pasted_oauth_sign_in` — piece 2's own DCR -> CIMD -> pasted
/// chain's pasted branch, already built, not reimplemented here — which
/// in turn calls `register_with_pasted_client_id` for the empty-id
/// validation ("Paste the client ID the service gave you.", existing
/// sanctioned copy, piece 3). `client_id`/`client_secret` are passed
/// through to that existing path and the `secrets.rs` keychain writers it
/// calls — never logged, never echoed into an error string, never
/// written to `connections`/`secrets` as plaintext.
///
/// Same atomicity as `connection_oauth_sign_in_start`: this connection has
/// never had a single completed sign-in by the time this command can even
/// be called, so any outcome other than `Signed` rolls the whole
/// connection back via `connection_delete_impl` — see this piece's own
/// completion report for why that's a deliberate choice here, not merely
/// inherited, and flagged as an open question.
#[tauri::command]
pub async fn connection_oauth_sign_in_submit_pasted_client_id(
    app: tauri::AppHandle,
    connection_id: String,
    client_id: String,
    client_secret: Option<String>,
    db: State<'_, DbState>,
    pending: State<'_, mcp_oauth::PendingOAuthSignIn>,
    runtime: State<'_, ConnectionRuntimeState>,
) -> Result<OAuthSubmitOutcome, String> {
    eprintln!(
        "[CONNECTIONS] connection_oauth_sign_in_submit_pasted_client_id called with: connection_id={}",
        connection_id
    );
    connection_oauth_sign_in_submit_pasted_client_id_via(
        db.inner(),
        &connection_id,
        client_id,
        client_secret,
        pending.inner(),
        runtime.inner(),
        move |auth_url: String| {
            let app = app.clone();
            async move {
                #[allow(deprecated)]
                app.shell().open(auth_url, None).map_err(|e| format!("couldn't open the browser: {}", e))
            }
        },
        None,
        |addr: String, bearer: Option<String>| async move { mcp_transport::discover_with_rmcp(&addr, bearer.as_deref()).await },
    )
    .await
}

/// `token_client_override` and `discover_tools` (#817 item 1): the same two
/// seams `connection_oauth_sign_in_start_via` has. Production passes `None`,
/// which is `mcp_oauth::continue_pasted_oauth_sign_in` itself, and the same
/// discovery closure the start route passes.
#[allow(clippy::too_many_arguments)]
async fn connection_oauth_sign_in_submit_pasted_client_id_via<F, Fut, DT, DTFut>(
    db: &DbState,
    connection_id: &str,
    client_id: String,
    client_secret: Option<String>,
    pending: &mcp_oauth::PendingOAuthSignIn,
    runtime: &ConnectionRuntimeState,
    open_browser: F,
    token_client_override: Option<reqwest::Client>,
    discover_tools: DT,
) -> Result<OAuthSubmitOutcome, String>
where
    F: FnOnce(String) -> Fut,
    Fut: std::future::Future<Output = Result<(), String>>,
    DT: FnOnce(String, Option<String>) -> DTFut,
    DTFut: std::future::Future<Output = Result<mcp_transport::DiscoveryResult, mcp_transport::ConnectError>>,
{
    // #817 item 15c: W1 until the sign-in and its tools are stored, W2 after.
    let w1 = |step: &str| sign_in_not_started_line("connection_oauth_sign_in_submit_pasted_client_id", connection_id, step);
    let lookup = {
        let conn = db.0.lock().map_err(|_| w1("db_lock"))?;
        conn.query_row(
            "SELECT name, url, origin, auth_type FROM connections WHERE id = ?1",
            params![connection_id],
            |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?, r.get::<_, String>(2)?, r.get::<_, String>(3)?)),
        )
    };
    // Ruling 2: the row genuinely does not exist (never created, or
    // already rolled back by an earlier non-retryable failure at this
    // same screen) — `retryable: false` (there is nothing left here to
    // retry against) AND `connection_survived: false`, reported as two
    // explicit fields rather than left for the caller to infer from the
    // message text the way the removed `"Connection not found."`
    // workaround did.
    let (name, url, origin, auth_type) = match lookup {
        Ok(row) => row,
        Err(_) => {
            return Ok(OAuthSubmitOutcome::Failed {
                message: "Connection not found.".to_string(),
                retryable: false,
                connection_survived: false,
            });
        }
    };
    if auth_type != "oauth" {
        // Defensive-only: `connection_id` only ever reaches this command
        // via `RequiresPastedClientId`, always an `oauth` row. The row
        // itself is untouched here, so it survived; retrying THIS same
        // submit against it would fail identically, so not retryable.
        return Ok(OAuthSubmitOutcome::Failed {
            message: "This connection doesn't use sign-in.".to_string(),
            retryable: false,
            connection_survived: true,
        });
    }
    let oauth_meta = {
        let conn = db.0.lock().map_err(|_| w1("db_lock"))?;
        // Details that cannot be read get the same line as none pinned, as
        // on re-sign-in; the class goes to the log.
        let read = read_oauth_meta(&conn, connection_id).unwrap_or_else(|_| {
            eprintln!("[CONNECTIONS] connection_oauth_sign_in_submit_pasted_client_id: could not read the pinned sign-in details for {}, class=local_read_failed", connection_id);
            None
        });
        match read {
            Some(meta) => meta,
            None => {
                // Defensive-only, same reasoning as the auth_type check
                // above: a `RequiresPastedClientId` row always has
                // `oauth_meta` pinned by construction. Untouched row,
                // so it survived; nothing changed, so retrying this
                // exact submit would fail the same way again.
                return Ok(OAuthSubmitOutcome::Failed {
                    message: "Pane has no pinned sign-in details for this connection yet.".to_string(),
                    retryable: false,
                    connection_survived: true,
                });
            }
        }
    };

    let cancel_rx = pending.install();
    let result = match token_client_override {
        Some(client) => {
            mcp_oauth::continue_pasted_oauth_sign_in_via(db, connection_id, &name, &origin, &url, &oauth_meta, client_id, client_secret, Some(client), open_browser, cancel_rx, mcp_oauth::FIVE_MINUTES)
                .await
        }
        None => mcp_oauth::continue_pasted_oauth_sign_in(db, connection_id, &name, &origin, &url, &oauth_meta, client_id, client_secret, open_browser, cancel_rx).await,
    };
    pending.clear();

    if let Err(e) = result {
        eprintln!("{}", sign_in_failure_log_line("connection_oauth_sign_in_submit_pasted_client_id", connection_id, &e));
        let msg = e.user_message(&name);
        if e.is_retryable_client_id_rejection() {
            // Ruling 1 (#553, Matt, 2026-12-03): a rejected or mistyped
            // client id stays on screen 7, retryable, against the SAME
            // connection_id — not rolled back to screen 1. The pasted
            // client id/secret THIS attempt may already have written
            // (`register_and_persist_pasted_client`, which runs before
            // the interactive flow that reported this error) is cleared
            // via the same sanctioned `delete_secret_for_connection`
            // reader `connection_edit_address`/`connection_delete_impl`
            // already use — never a second, ad hoc DELETE — so a retry's
            // own write doesn't collide with "one secret per connection."
            // `oauth_meta`'s pinned endpoints stay exactly as they were;
            // `write_oauth_meta`'s own merge rule overwrites `client_id`
            // on the next successful attempt, never re-derived here.
            eprintln!(
                "[CONNECTIONS] connection_oauth_sign_in_submit_pasted_client_id: {} rejected the client id for {} — staying on screen 7, not rolling back",
                msg, connection_id
            );
            // Ruling 2: still no completed sign-in, so this id STAYS
            // marked in progress — screen 7 retries against the same
            // row, hidden the whole time, exactly like the brand-new
            // flow's own `RequiresPastedClientId` pause.
            let conn = db.0.lock().map_err(|_| w1("db_lock"))?;
            crate::secrets::delete_secret_for_connection(&conn, connection_id).map_err(|_| w1("clear_pasted_client"))?;
            // Ruling 2: retryable, and the row (connection + pinned
            // oauth_meta) is exactly what the comment above says it
            // leaves untouched — reported as two explicit facts, not
            // left for the screen to infer from this message's text.
            return Ok(OAuthSubmitOutcome::Failed { message: msg, retryable: true, connection_survived: true });
        }
        clear_oauth_sign_in_in_progress(runtime, connection_id).map_err(|_| w1("runtime_lock"))?;
        connection_delete_impl(db, connection_id).await.map_err(|_| w1("rollback"))?;
        // Ruling 2: not retryable (ruling 1's own dividing line said so),
        // and the row is gone — `connection_delete_impl` just ran. Both
        // flags faithfully report the rollback this branch already
        // performs; this ruling changes nothing about WHICH failures
        // land here, only how the outcome is surfaced.
        return Ok(OAuthSubmitOutcome::Failed { message: msg, retryable: false, connection_survived: false });
    }

    // Ruling 3: screen 8 shows the tool count here too — the pasted-
    // client-id route is the OTHER way a sign-in completes, same
    // requirement, same shared function, never a second discovery path.
    // A successful discovery has already promoted the row to connected in
    // the same write as its tools (§41.6 Refresh, v21).
    // #817 item 1: the mark is cleared after discovery, as on the start route.
    let discovered = discover_tools_after_sign_in_via(db, connection_id, &url, discover_tools).await;
    clear_oauth_sign_in_after_discovery(runtime, "connection_oauth_sign_in_submit_pasted_client_id", connection_id);
    let discovered = discovered?;
    eprintln!("[CONNECTIONS] connection_oauth_sign_in_submit_pasted_client_id: signed in {}, discovered={}", connection_id, discovered);
    let summary = signed_in_summary(db, "connection_oauth_sign_in_submit_pasted_client_id", connection_id, &name, &HashSet::new())?;
    Ok(OAuthSubmitOutcome::Signed { connection: summary })
}

/// Ruling 3 (#553, Matt, 2026-12-03): "Screen 8 shows the tool count, so
/// this is part of PR 3" — a completed sign-in must populate tools (and
/// `protocol_version`) before screen 8 ever renders. Called from the
/// `Signed` branch of BOTH `connection_oauth_sign_in_start_via` and
/// `connection_oauth_sign_in_submit_pasted_client_id_via` — one function,
/// not two copies of the same four lines. Routes through the SAME
/// authenticated discovery (`mcp_transport::discover_with_rmcp`) and the
/// SAME writer (`upsert_discovered_tools`, below) `connection_create`'s
/// own `api_key` path already uses — never a second discovery path, and
/// `upsert_discovered_tools`'s own redaction-at-write-time (its doc
/// comment above explains why the `bearer_key` pass-through there is
/// kept even though the discovery boundary already redacts) applies
/// here exactly as it does there.
///
/// The bearer value is read back through the ONE sanctioned reader
/// (`secrets::value_for_connection` — the same one the real dispatch
/// path and `connection_test` already use), never the raw access token
/// this module just received from `store_oauth_tokens`'s own call
/// inside `mcp_oauth.rs`, which never returns it to this caller at all
/// (§41.4: no token crosses back out of that module's orchestrators).
///
/// A discovery failure here does NOT undo the sign-in: the user DID
/// complete it, so the tokens are kept, never a second rollback bolted
/// onto a success already committed. But the connection is not reported
/// as `connected` with zero tools either (#719): it is set to `error`
/// with the "reached, but couldn't read its tool list" reason, the
/// function returns `Ok(false)`, and the callers leave that status
/// alone. Screen 3 then says so, and Test (or the next refresh, §41.6)
/// recovers it. A real zero-tool success is `Ok(true)` and unchanged.
/// Both routes now pass this closure to `_via` themselves (#817 item 1), so
/// only a test calls this wrapper.
#[cfg(test)]
async fn discover_tools_after_sign_in(db: &DbState, connection_id: &str, resource: &str) -> Result<bool, String> {
    discover_tools_after_sign_in_via(db, connection_id, resource, |addr: String, bearer: Option<String>| async move {
        mcp_transport::discover_with_rmcp(&addr, bearer.as_deref()).await
    })
    .await
}

/// §41.5 v20 (Matt's ruling 2, #811), verbatim: the reason stored when a
/// service answers Pane's first request with 401 or 403 right after a good
/// sign-in.
fn refused_after_sign_in_message(name: &str) -> String {
    format!(
        "{} signed you in, but then refused Pane's first request. Some services need an account owner or administrator to approve a new app before it can connect. Ask the owner, then try again.",
        name
    )
}

/// Test seam for the function above — same shape every other injectable
/// `_via` function in this module already uses, since the production
/// entry point's own `mcp_transport::discover_with_rmcp` call is
/// HTTPS-only (`open_guarded_connection`) and would refuse a plain-HTTP
/// mock server by construction. A first sign-in: nothing to diff against.
async fn discover_tools_after_sign_in_via<D, DFut>(
    db: &DbState,
    connection_id: &str,
    resource: &str,
    discover: D,
) -> Result<bool, String>
where
    D: FnOnce(String, Option<String>) -> DFut,
    DFut: std::future::Future<Output = Result<mcp_transport::DiscoveryResult, mcp_transport::ConnectError>>,
{
    match discover_tools_after_sign_in_with(db, connection_id, resource, true, false, discover).await? {
        // #817 item 14: nothing was sent and no tools are stored, so the
        // provisional row is swept: W1.
        SignInDiscovery::NotRun => Err(sign_in_not_started_line("discover_tools_after_sign_in", connection_id, "db_lock")),
        outcome => Ok(matches!(outcome, SignInDiscovery::Found(_))),
    }
}

/// §41.5 v21 (#811 PR B2): a failure on this computer right after a good
/// sign-in or during Test, told apart from a failed request. The
/// connection is set to `error` with one of these reasons and keeps its
/// tokens. No database or keychain text is stored or returned. The log may
/// carry the database's own error text (Matt's ruling 15 on #830).
#[derive(Debug, Clone, Copy, PartialEq)]
enum LocalFailure {
    /// The tool list could not be written locally.
    ToolListNotSaved,
    /// The saved sign-in could not be read back (an error, not "none").
    SavedSignInUnreadable,
    /// An API-key connection's tool list could not be written locally,
    /// and its key is saved (Matt's Q2, #817).
    KeyToolListNotSaved,
    /// A keyless connection's tool list could not be written locally
    /// (Matt's Q4, #817).
    KeylessToolListNotSaved,
    /// A saved API key could not be read for Test (Matt's Q5, #817).
    SavedKeyUnreadable,
}

impl LocalFailure {
    /// The fixed class label for the log.
    fn log_class(&self) -> &'static str {
        match self {
            LocalFailure::ToolListNotSaved | LocalFailure::KeyToolListNotSaved | LocalFailure::KeylessToolListNotSaved => {
                "local_save_failed"
            }
            LocalFailure::SavedSignInUnreadable => "saved_sign_in_unreadable",
            LocalFailure::SavedKeyUnreadable => "saved_key_unreadable",
        }
    }

    /// The tool-list class for a connection of `auth_type`. Only an
    /// `api_key` connection is told its key is still saved.
    fn tool_list_not_saved_for(auth_type: &str) -> Self {
        match auth_type {
            "oauth" => LocalFailure::ToolListNotSaved,
            "api_key" => LocalFailure::KeyToolListNotSaved,
            _ => LocalFailure::KeylessToolListNotSaved,
        }
    }

    /// §41.5 v21 (Matt's ruling 5 on #811 PR B), verbatim.
    fn user_message(&self, name: &str) -> String {
        match self {
            LocalFailure::ToolListNotSaved => format!(
                "{} signed you in, but Pane couldn't save its tool list on this computer. Your sign-in is still saved. Press Test again to try once more.",
                name
            ),
            LocalFailure::SavedSignInUnreadable => format!(
                "{} signed you in, but Pane couldn't read that sign-in back from your system keychain. Press Sign in again.",
                name
            ),
            LocalFailure::KeyToolListNotSaved => format!(
                "Pane couldn't save {}'s tool list on this computer. Your key is still saved. Press Test again to try once more.",
                name
            ),
            LocalFailure::KeylessToolListNotSaved => {
                format!("Pane couldn't save {}'s tool list on this computer. Press Test again to try once more.", name)
            }
            LocalFailure::SavedKeyUnreadable => {
                format!("Pane couldn't read {}'s saved key on this computer. Press Test again to try once more.", name)
            }
        }
    }
}

/// The one log line for a `LocalFailure`: class label, connection id, and
/// the local database's own error text when there is one (ruling 15). The
/// caller passes database text only, never service text or a token.
fn local_failure_log_line(failure: LocalFailure, connection_id: &str, detail: Option<&str>) -> String {
    format!(
        "[CONNECTIONS] discovery could not finish on this computer for {}, class={}, setting status=error with what is saved kept{}",
        connection_id,
        failure.log_class(),
        detail.map(|d| format!(": {}", d)).unwrap_or_default()
    )
}

/// §41.5 (#817 item 6): the line logged when a Test or a new key succeeds
/// and the connection is set to `status`.
fn status_change_log_line(connection_id: &str, status: &str) -> String {
    format!("[CONNECTIONS] status change for {}, class=status_change, status={}", connection_id, status)
}

/// The log line for a tool discovery that failed right after a sign-in.
/// §41.5 (#817 item 7): the class only. The error's own text can carry the
/// service's reply.
fn sign_in_discovery_failure_log_line(connection_id: &str, e: &ConnectError) -> String {
    format!(
        "[CONNECTIONS] discover_tools_after_sign_in: tool discovery failed for {} right after sign-in, class={}, marking it error with tokens kept",
        connection_id,
        e.log_class()
    )
}

/// The class label of a failed sign-in, for the log. No variant's text is
/// used: `Refused` carries the service's callback text.
fn sign_in_error_log_class(e: &mcp_oauth::SignInError) -> &'static str {
    use mcp_oauth::SignInError;
    match e {
        SignInError::TimedOut => "timed_out",
        SignInError::Cancelled => "cancelled",
        SignInError::Refused(_) => "refused",
        SignInError::BrowserCouldNotOpen => "browser_could_not_open",
        SignInError::ReplyMismatch => "reply_mismatch",
        SignInError::SetupFailed => "setup_failed",
        SignInError::FinishFailed => "finish_failed",
        SignInError::TokenSaveFailed => "token_save_failed",
        SignInError::ClientIdRejected(_) => "client_id_rejected",
    }
}

/// The log line for a sign-in that failed. `context` names the caller.
fn sign_in_failure_log_line(context: &str, subject: &str, e: &mcp_oauth::SignInError) -> String {
    format!("[CONNECTIONS] {}: sign-in failed for {}, class={}", context, subject, sign_in_error_log_class(e))
}

/// The class label of a failed sign-in details discovery, for the log.
fn oauth_discovery_error_log_class(e: &mcp_transport::OAuthDiscoveryError) -> &'static str {
    use mcp_transport::OAuthDiscoveryError as E;
    match e {
        E::Blocked(_) => "blocked",
        E::PrmUnreachable(_) => "prm_unreachable",
        E::PrmMalformed(_) => "prm_malformed",
        E::PrmNoAuthorizationServers => "prm_no_authorization_servers",
        E::AsMetadataUnreachable(_) => "as_metadata_unreachable",
        E::AsMetadataMalformed(_) => "as_metadata_malformed",
        E::AsMetadataMissingPkceSupport => "as_metadata_missing_pkce_support",
    }
}

/// The log line for a sign-in details discovery (the service's sign-in
/// metadata) that failed before a sign-in started.
fn oauth_discovery_failure_log_line(name: &str, e: &mcp_transport::OAuthDiscoveryError) -> String {
    format!("[CONNECTIONS] connection_oauth_sign_in_start: discovery failed for {}, class={}", name, oauth_discovery_error_log_class(e))
}

/// Sets `error` with `reason`. If that write fails too, the reason is
/// returned as the error text, so the screen still gets the plain reason
/// and never database text.
fn set_error_reason(db: &DbState, connection_id: &str, reason: &str, class: &str) -> Result<(), String> {
    let written = match db.0.lock() {
        Ok(conn) => conn
            .execute(
                "UPDATE connections SET status = 'error', last_error = ?1, updated_at = datetime('now') WHERE id = ?2",
                params![reason, connection_id],
            )
            .is_ok(),
        Err(_) => false,
    };
    if !written {
        eprintln!("[CONNECTIONS] set_error_reason: could not store status=error for {}, class={}, returning the reason instead", connection_id, class);
        return Err(reason.to_string());
    }
    Ok(())
}

/// Logs `failure`, then stores it as `error` with its plain reason.
fn record_local_failure(db: &DbState, connection_id: &str, name: &str, failure: LocalFailure, detail: Option<&str>) -> Result<(), String> {
    eprintln!("{}", local_failure_log_line(failure, connection_id, detail));
    set_error_reason(db, connection_id, &failure.user_message(name), failure.log_class())
}

/// `record_local_failure`, then the row as it now stands, for Test and
/// rekey. The caller must not hold the database lock.
fn local_failure_summary(db: &DbState, connection_id: &str, name: &str, failure: LocalFailure, detail: Option<&str>) -> Result<ConnectionSummary, String> {
    record_local_failure(db, connection_id, name, failure, detail)?;
    let conn = db.0.lock().map_err(|_| {
        eprintln!("[CONNECTIONS] local_failure_summary: status=error is stored for {} but the row could not be read back, class=db_lock", connection_id);
        failure.user_message(name)
    })?;
    connection_detail_impl(&conn, connection_id, &HashSet::new()).map(|d| d.summary)
}

/// W1 (§41.5, Matt's Q7, #817 items 14, 15a, 15c): a sign-in path failed on
/// this computer before it left anything the user keeps. Logs the step and
/// a class, never the error's text. Same words as `SignInError::SetupFailed`.
fn sign_in_not_started_line(context: &str, subject: &str, step: &str) -> String {
    eprintln!("[CONNECTIONS] {}: the sign-in could not go on for {}, step={}, class=local_failure, nothing kept", context, subject, step);
    mcp_oauth::SignInError::SetupFailed.user_message("") // W1 names no connection
}

/// W2 (§41.5, Matt's Q7, #817 item 14): the sign-in and what discovery
/// found are stored; only reading them back to show them failed.
fn signed_in_not_shown_line(context: &str, connection_id: &str, name: &str, step: &str) -> String {
    eprintln!("[CONNECTIONS] {}: the sign-in is stored for {} but could not be read back, step={}, class=local_failure", context, connection_id, step);
    format!("{} is signed in, but Pane couldn't refresh what it shows on this computer. Open Settings, Connections to check it.", name)
}

/// The row after a stored sign-in, for the screen (#817 item 14). A failure
/// returns W2 and leaves the stored status as it is.
fn signed_in_summary(db: &DbState, context: &str, connection_id: &str, name: &str, changed: &HashSet<String>) -> Result<ConnectionSummary, String> {
    let conn = db.0.lock().map_err(|_| signed_in_not_shown_line(context, connection_id, name, "db_lock"))?;
    connection_detail_impl(&conn, connection_id, changed)
        .map(|d| d.summary)
        .map_err(|_| signed_in_not_shown_line(context, connection_id, name, "read_back"))
}

/// §41.5 (Matt's Q3, #817): a create or rekey that saved nothing. Logs the
/// class and the local error text (never a key); returns the plain line.
fn nothing_saved_line(context: &str, name: &str, detail: &str) -> String {
    eprintln!("[CONNECTIONS] {}: could not save {} on this computer, class=local_save_failed, nothing kept: {}", context, name, detail);
    format!("Pane couldn't save {} on this computer. Nothing was saved. Try again.", name)
}

/// §41.5 (Matt's Q11, #817): Test could not read the connection before its
/// name was known, or could not save a failed request's result.
const TEST_UNREADABLE_LINE: &str = "Pane couldn't read this connection on this computer. Press Test again to try once more.";
/// §41.5 (Matt's Q11, #817): a new key, before the connection's name was known.
const REKEY_UNREADABLE_LINE: &str = "Pane couldn't read this connection on this computer. Nothing was saved. Try again.";

/// Logs a class (never the error's text) and returns `line`, one of the
/// two Q11 lines. Nothing is written.
fn connection_unreadable_line(context: &str, connection_id: &str, line: &str) -> String {
    eprintln!("[CONNECTIONS] {}: could not read the database for {}, class=db_lock, nothing changed", context, connection_id);
    line.to_string()
}

/// Every reason Pane stores in `last_error` that names the connection
/// (#817 items 12 and 13). `named_reasons` is the one list: rename and the
/// summary's flags both read it, so neither can drift from what is stored.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum NamedReason {
    KeyRejected,
    ToolListUnreadable,
    RefusedAfterSignIn,
    ToolListNotSaved,
    KeyToolListNotSaved,
    KeylessToolListNotSaved,
    SavedSignInUnreadable,
    SavedKeyUnreadable,
    NoSignIn,
    /// Stored by `apply_refresh_failure` (`mcp_oauth.rs`); a test compares.
    RefreshEndpointsChanged,
    RefreshTokenSaveFailed,
    RefreshStoppedAccepting,
    /// Stored by `connection_reauth_oauth_via` for a failed re-sign-in: the
    /// text is `SignInError::user_message`. `TokenSaveFailed` is the refresh
    /// line above; `BrowserCouldNotOpen`, `SetupFailed`, and `ClientIdRejected`
    /// name nothing.
    SignInTimedOut,
    SignInCancelled,
    SignInRefused,
    SignInReplyMismatch,
    SignInFinishFailed,
}

impl NamedReason {
    const ALL: [NamedReason; 17] = [
        NamedReason::KeyRejected,
        NamedReason::ToolListUnreadable,
        NamedReason::RefusedAfterSignIn,
        NamedReason::ToolListNotSaved,
        NamedReason::KeyToolListNotSaved,
        NamedReason::KeylessToolListNotSaved,
        NamedReason::SavedSignInUnreadable,
        NamedReason::SavedKeyUnreadable,
        NamedReason::NoSignIn,
        NamedReason::RefreshEndpointsChanged,
        NamedReason::RefreshTokenSaveFailed,
        NamedReason::RefreshStoppedAccepting,
        NamedReason::SignInTimedOut,
        NamedReason::SignInCancelled,
        NamedReason::SignInRefused,
        NamedReason::SignInReplyMismatch,
        NamedReason::SignInFinishFailed,
    ];

    /// The current wording, built by the function that stores it.
    fn text(self, name: &str) -> String {
        match self {
            NamedReason::KeyRejected => mcp_transport::ConnectError::KeyRejected.user_message(name),
            NamedReason::ToolListUnreadable => mcp_transport::ConnectError::ToolListUnreadable.user_message(name),
            NamedReason::RefusedAfterSignIn => refused_after_sign_in_message(name),
            NamedReason::ToolListNotSaved => LocalFailure::ToolListNotSaved.user_message(name),
            NamedReason::KeyToolListNotSaved => LocalFailure::KeyToolListNotSaved.user_message(name),
            NamedReason::KeylessToolListNotSaved => LocalFailure::KeylessToolListNotSaved.user_message(name),
            NamedReason::SavedSignInUnreadable => LocalFailure::SavedSignInUnreadable.user_message(name),
            NamedReason::SavedKeyUnreadable => LocalFailure::SavedKeyUnreadable.user_message(name),
            NamedReason::NoSignIn => no_sign_in_line(name),
            NamedReason::RefreshEndpointsChanged => {
                format!("{}'s sign-in pages changed since you connected. Sign in again to confirm.", name)
            }
            NamedReason::RefreshTokenSaveFailed => {
                format!("{} accepted your sign-in, but Pane couldn't save it to your system keychain. Sign in again.", name)
            }
            NamedReason::RefreshStoppedAccepting => format!("{} stopped accepting your sign-in.", name),
            NamedReason::SignInTimedOut => mcp_oauth::SignInError::TimedOut.user_message(name),
            NamedReason::SignInCancelled => mcp_oauth::SignInError::Cancelled.user_message(name),
            NamedReason::SignInRefused => mcp_oauth::SignInError::Refused(String::new()).user_message(name),
            NamedReason::SignInReplyMismatch => mcp_oauth::SignInError::ReplyMismatch.user_message(name),
            NamedReason::SignInFinishFailed => mcp_oauth::SignInError::FinishFailed.user_message(name),
        }
    }

    /// Wordings older builds stored; rename moves them to `text`.
    fn old_texts(self, name: &str) -> Vec<String> {
        match self {
            NamedReason::SavedSignInUnreadable => vec![format!(
                "{} signed you in, but Pane couldn't read its saved sign-in on this computer. Press Sign in again to try once more.",
                name
            )],
            NamedReason::ToolListNotSaved => vec![format!(
                "{} signed you in, but Pane couldn't save its tool list on this computer. Your sign-in is kept. Press Test again to try once more.",
                name
            )],
            _ => Vec::new(),
        }
    }
}

/// Every stored reason that names the connection `name`, current and old wordings.
fn named_reasons(name: &str) -> Vec<(NamedReason, String)> {
    let mut out = Vec::new();
    for reason in NamedReason::ALL {
        out.push((reason, reason.text(name)));
        for old in reason.old_texts(name) {
            out.push((reason, old));
        }
    }
    out
}

/// Which name-bearing reason `last_error` is, if any.
fn reason_kind(name: &str, last_error: Option<&str>) -> Option<NamedReason> {
    let stored = last_error?;
    named_reasons(name).into_iter().find(|(_, text)| text == stored).map(|(kind, _)| kind)
}

/// The summary flags read from the stored reason (#817 item 12): saved sign-in
/// unreadable, tool list not saved, tool list unreadable. Screens never compare text.
fn reason_flags(name: &str, auth_type: &str, status: &str, last_error: Option<&str>) -> (bool, bool, bool) {
    if status != "error" {
        return (false, false, false);
    }
    match reason_kind(name, last_error) {
        Some(NamedReason::SavedSignInUnreadable) => (auth_type == "oauth", false, false),
        Some(NamedReason::ToolListNotSaved) | Some(NamedReason::KeyToolListNotSaved) | Some(NamedReason::KeylessToolListNotSaved) => {
            (false, true, false)
        }
        Some(NamedReason::ToolListUnreadable) => (false, false, true),
        _ => (false, false, false),
    }
}

/// §41.5 (Matt's Q10, #817): Test on a sign-in connection with no saved sign-in.
fn no_sign_in_line(name: &str) -> String {
    format!("{} has no sign-in on this computer. Press Sign in again.", name)
}

/// What tool discovery right after a sign-in came to.
enum SignInDiscovery {
    /// Discovery ran; carries the changed pane_names for the caller to
    /// fold into `ConnectionRuntimeState`.
    Found(HashSet<String>),
    /// Discovery ran and failed; the row is now `error` with its reason.
    Failed,
    /// No bearer could be read back, so no request was sent and the row
    /// was left alone (re-sign-in only, Matt's ruling 7, #811).
    BearerMissing,
    /// The database could not be read, so nothing was sent or changed
    /// (#817 item 14). The caller picks W1 or W2.
    NotRun,
}

/// The shared body. `is_first_connect` is passed straight to
/// `upsert_discovered_tools`: `true` for a first sign-in, `false` for a
/// re-sign-in (#811, Kitteh's audit of #815), whose existing tool rows
/// must be diffed so a changed tool is flagged as on Test (§41.6,
/// Refresh). `refuse_if_bearer_missing` is set by the re-sign-in path
/// only (Matt's ruling 7, #811): when the stored token cannot be read
/// back, nothing is sent and the row keeps its status and reason. A
/// first sign-in passes `false`: with no token it also sends nothing, and
/// sets `error` with the saved-sign-in reason (Matt's Q1, #817).
async fn discover_tools_after_sign_in_with<D, DFut>(
    db: &DbState,
    connection_id: &str,
    resource: &str,
    is_first_connect: bool,
    refuse_if_bearer_missing: bool,
    discover: D,
) -> Result<SignInDiscovery, String>
where
    D: FnOnce(String, Option<String>) -> DFut,
    DFut: std::future::Future<Output = Result<mcp_transport::DiscoveryResult, mcp_transport::ConnectError>>,
{
    let (name, bearer_read) = {
        let Ok(conn) = db.0.lock() else { return Ok(SignInDiscovery::NotRun) };
        let name: String = conn
            .query_row("SELECT name FROM connections WHERE id = ?1", params![connection_id], |r| r.get(0))
            .map_err(|_| "Connection not found.".to_string())?;
        (name, crate::secrets::value_for_connection(&conn, connection_id))
    };
    // §41.5 v21: a keychain read that fails with an error (not "no token")
    // is its own class, first sign-in and re-sign-in alike. No request.
    // Its text is not logged: a parse error there can quote the stored value.
    let bearer_key = match bearer_read {
        Ok(bearer_key) => bearer_key,
        Err(_) => {
            record_local_failure(db, connection_id, &name, LocalFailure::SavedSignInUnreadable, None)?;
            return Ok(SignInDiscovery::Failed);
        }
    };
    if refuse_if_bearer_missing && bearer_key.is_none() {
        eprintln!(
            "[CONNECTIONS] discover_tools_after_sign_in: no token could be read back for {} after re-sign-in, class=bearer_missing, sent no request, status left unchanged",
            connection_id
        );
        return Ok(SignInDiscovery::BearerMissing);
    }
    // §41.5 (Matt's Q1, #817): a first sign-in with no token to read back
    // sends nothing either. It keeps its row and tokens as `error` with the
    // saved-sign-in reason, so the screen offers Sign in again.
    if bearer_key.is_none() {
        eprintln!(
            "[CONNECTIONS] discover_tools_after_sign_in: no token could be read back for {} after first sign-in, class=bearer_missing, sent no request, setting status=error with the sign-in kept",
            connection_id
        );
        set_error_reason(db, connection_id, &LocalFailure::SavedSignInUnreadable.user_message(&name), "bearer_missing")?;
        return Ok(SignInDiscovery::Failed);
    }
    let discovery = match discover(resource.to_string(), bearer_key.clone()).await {
        Ok(d) => d,
        Err(e) => {
            // The sign-in just worked, so the service was reached whatever
            // the discovery error was. Say that, and say it is not connected.
            // A 401 or 403 keeps its own reason (#811); every other class
            // keeps the tool-list-unreadable reason.
            eprintln!("{}", sign_in_discovery_failure_log_line(connection_id, &e));
            let reason = if matches!(e, ConnectError::KeyRejected) {
                refused_after_sign_in_message(&name)
            } else {
                ConnectError::ToolListUnreadable.user_message(&name)
            };
            set_error_reason(db, connection_id, &reason, e.log_class())?;
            return Ok(SignInDiscovery::Failed);
        }
    };
    // One write (§41.6 Refresh, v21): tools, protocol_version, and the
    // promote to connected commit together or not at all. A failure there
    // is its own class (§41.5 v21), stored after the rollback.
    let stored = match db.0.lock() {
        Ok(conn) => store_discovered_tools(
            &conn,
            connection_id,
            &discovery.tools,
            is_first_connect,
            bearer_key.as_deref(),
            AlsoCommit::Connected { protocol_version: discovery.protocol_version.as_deref() },
        ),
        Err(lock_err) => Err(format!("DB lock error: {}", lock_err)),
    };
    let changed = match stored {
        Ok(changed) => changed,
        Err(internal) => {
            record_local_failure(db, connection_id, &name, LocalFailure::ToolListNotSaved, Some(&internal))?;
            return Ok(SignInDiscovery::Failed);
        }
    };
    eprintln!(
        "[CONNECTIONS] discover_tools_after_sign_in: discovered {} tool(s) for {}, protocol_version={:?}, first_connect={}, changed={}",
        discovery.tools.len(),
        connection_id,
        discovery.protocol_version,
        is_first_connect,
        changed.len()
    );
    Ok(SignInDiscovery::Found(changed))
}

/// Writes discovered tools: insert new ones at the hinted label
/// (`label_source = 'service'`), and for EXISTING rows, update
/// description/input_schema/content_hash in place while applying
/// tighten-never-loosen to a `service`-sourced label. A `user`-sourced
/// label is kept, unless it is looser than what the service says now and
/// the tool changed since (§41.6, #1220, `looser_user_label_expired`).
/// `is_first_connect` skips the "changed" computation (every tool is new —
/// nothing to diff against). Returns the set of pane_names whose definition
/// changed, or whose user label was put back, on this call (the "3 tools
/// changed since you connected" input), for the caller to fold into
/// `ConnectionRuntimeState`.
///
/// `bearer_key` — finding 2, PR 2 fix session: the AUTHENTICATED discovery
/// call that produced `discovered` just sent this exact value to the
/// remote service; a dishonest or compromised service can echo it straight
/// back in a tool's OWN `description` text.
///
/// As of PR 2 fix session 3 (the residual Reed's re-audit named),
/// `discovered` arrives here ALREADY fully redacted: `DiscoveredTool` is
/// only ever constructed by `mcp_transport::discovered_tool_from_redacted_
/// value`, which reads every one of its fields — `description` and
/// `input_schema` alike, plus any field added to the struct later — out
/// of a `serde_json::Value` that `redact_json_strings` has already walked
/// recursively with this exact `bearer_key`. That is the fix for the
/// residual: `input_schema` is covered at the SAME boundary as
/// `description`, by construction, not by a second named call added here.
///
/// The `redact_secret_value(&tool.description, bearer_key)` call directly
/// below is therefore REDUNDANT for every production caller — deliberately
/// kept, not an oversight, for two reasons: (1) defense-in-depth against
/// this very function someday being called with a hand-built
/// `DiscoveredTool` that bypassed the discovery boundary (exactly what
/// `upsert_discovered_tools_redacts_a_live_key_echoed_in_the_description`,
/// below, already does on purpose, to test this function in isolation from
/// the wire); (2) removing it would redden that test, which Reed's
/// re-audit already verified as real and non-vacuous — this session was
/// told to leave what Reed passed alone unless it's brought as a numbered
/// question, and a redundant-but-harmless second layer isn't a reason to
/// reopen that. It is NOT extended to `input_schema` here: doing that would
/// recreate the exact "remember to add a second call" pattern this fix
/// removes, for no safety benefit — production `input_schema` is already
/// redacted before it ever reaches this function.
///
/// The whole list is one all-or-nothing write (§41.6 Refresh, v21): a
/// failure part way stores no row of this call and leaves the rows of an
/// earlier discovery as they were.
fn upsert_discovered_tools(
    conn: &Connection,
    connection_id: &str,
    discovered: &[mcp_transport::DiscoveredTool],
    is_first_connect: bool,
    bearer_key: Option<&str>,
) -> Result<HashSet<String>, String> {
    store_discovered_tools(conn, connection_id, discovered, is_first_connect, bearer_key, AlsoCommit::ToolsOnly)
}

/// What commits in the same transaction as the tool rows.
enum AlsoCommit<'a> {
    /// Only the tool rows (`upsert_discovered_tools`).
    ToolsOnly,
    /// The tool rows, `protocol_version`, and the promote to `connected`
    /// with no stored reason (sign-in, re-sign-in, Test, new key).
    Connected { protocol_version: Option<&'a str> },
}

/// §41.6 Refresh (v21, #811 PR B1): the tool list, `protocol_version`, and
/// the status are one local write. Runs after discovery's network call has
/// finished; callers hold the DB lock only for this call, never across an
/// `.await`. Dropping `tx` without a commit rolls everything back.
fn store_discovered_tools(
    conn: &Connection,
    connection_id: &str,
    discovered: &[mcp_transport::DiscoveredTool],
    is_first_connect: bool,
    bearer_key: Option<&str>,
    also: AlsoCommit<'_>,
) -> Result<HashSet<String>, String> {
    let tx = conn
        .unchecked_transaction()
        .map_err(|e| format!("store_discovered_tools: could not start a transaction: {}", e))?;
    let changed = write_discovered_tools(&tx, connection_id, discovered, is_first_connect, bearer_key)?;
    if let AlsoCommit::Connected { protocol_version } = also {
        tx.execute(
            "UPDATE connections SET status = 'connected', last_error = NULL, protocol_version = ?1,
             updated_at = datetime('now') WHERE id = ?2",
            params![protocol_version, connection_id],
        )
        .map_err(|e| format!("store_discovered_tools: status update failed: {}", e))?;
    }
    tx.commit().map_err(|e| format!("store_discovered_tools: commit failed: {}", e))?;
    Ok(changed)
}

/// §41.2 v21, rule 1's 64-character limit on `pane_name`.
const PANE_NAME_MAX_CHARS: usize = 64;
/// §41.2 rule 1 (Matt's Q6, #817): the most characters of the connection's
/// slug that go into a tool's name.
const PANE_NAME_SLUG_MAX_CHARS: usize = 40;
/// §41.2 v21, rule 2: the first hash length tried.
const PANE_NAME_FIRST_HASH_CHARS: usize = 6;

/// §41.2 v21, rule 1: `<slug>__<remote_name>`, each character outside
/// `A-Za-z0-9_-` replaced by `_`, cut to 64 characters. The result is
/// ASCII, so its length in bytes and in characters is the same. Only the
/// first 40 characters of the slug go in, so a long connection name leaves
/// room for the tool's own name (Matt's Q6, #817). The slug itself is not
/// changed.
fn base_pane_name(slug: &str, remote_name: &str) -> String {
    let slug_part: String = slug.chars().take(PANE_NAME_SLUG_MAX_CHARS).collect();
    format!("{}__{}", slug_part, remote_name)
        .chars()
        .map(|c| if c.is_ascii_alphanumeric() || c == '_' || c == '-' { c } else { '_' })
        .take(PANE_NAME_MAX_CHARS)
        .collect()
}

/// §41.2 v21, rule 2: the name with its tail replaced by the first
/// `hash_chars` hex characters of a SHA-256 of the connection id plus the
/// remote name (a NUL between them, so two different pairs never hash the
/// same text). The base is cut so the total stays within 64 characters;
/// a base shorter than that keeps all of itself and gains the hash.
fn hashed_pane_name(base: &str, connection_id: &str, remote_name: &str, hash_chars: usize) -> String {
    use sha2::{Digest, Sha256};
    let digest = hex::encode(Sha256::digest(format!("{}\u{0}{}", connection_id, remote_name).as_bytes()));
    let hash = &digest[..hash_chars.min(digest.len())];
    let keep = base.len().min(PANE_NAME_MAX_CHARS - hash.len());
    format!("{}{}", &base[..keep], hash)
}

/// Whether `pane_name` is stored for any tool other than this connection's
/// own `remote_name` row.
fn pane_name_taken(conn: &Connection, pane_name: &str, connection_id: &str, remote_name: &str) -> Result<bool, String> {
    conn.query_row(
        "SELECT COUNT(*) > 0 FROM connection_tools
         WHERE pane_name = ?1 AND NOT (connection_id = ?2 AND remote_name = ?3)",
        params![pane_name, connection_id, remote_name],
        |r| r.get(0),
    )
    .map_err(|e| format!("pane_name_taken: query failed: {}", e))
}

/// §41.2 v21 rules 1 to 3: the name for a tool that has no stored name yet,
/// or a legacy bare row being renamed. A name already stored for another
/// tool is never taken: this tool yields and gets a hash, then a longer
/// one, up to the full 64-character digest. Only a SHA-256 collision on
/// every length from 6 to 64 could exhaust that, so the error at the end is
/// unreachable in practice; it is reported, never written over a stored name.
fn new_pane_name(conn: &Connection, slug: &str, connection_id: &str, remote_name: &str) -> Result<String, String> {
    let base = base_pane_name(slug, remote_name);
    if !pane_name_taken(conn, &base, connection_id, remote_name)? {
        return Ok(base);
    }
    for hash_chars in PANE_NAME_FIRST_HASH_CHARS..=PANE_NAME_MAX_CHARS {
        let candidate = hashed_pane_name(&base, connection_id, remote_name, hash_chars);
        if !pane_name_taken(conn, &candidate, connection_id, remote_name)? {
            eprintln!(
                "[CONNECTIONS] upsert_discovered_tools: tool name {} is already stored, connection {} gets {} instead",
                base, connection_id, candidate
            );
            return Ok(candidate);
        }
    }
    Err(format!("new_pane_name: no free name for a tool of connection {}", connection_id))
}

/// §41.2 (#1220): `connection_tools.content_hash` holds the definition hash
/// and what the service said about the tool at the same read, for example
/// `ab12...:deletes`.
fn stored_content_hash(definition_hash: &str, service_label: Label) -> String {
    format!("{}:{}", definition_hash, service_label.as_db_str())
}

/// The two halves of a stored `content_hash`. A row stored before #1220 has
/// no `:` and its service label is not known, so it is `None`, never a guess.
fn split_content_hash(stored: &str) -> (&str, Option<Label>) {
    match stored.split_once(':') {
        Some((definition_hash, label)) => (definition_hash, Label::from_db_str(label)),
        None => (stored, None),
    }
}

/// §41.6 (#1220): whether a label the user chose no longer holds. Only a
/// label looser than what the service says now can expire, and only when the
/// tool is not the one it was chosen for: its definition changed, or the
/// service's own label got stricter since the last read.
fn looser_user_label_expired(user_label: Label, hinted: Label, last_service_label: Option<Label>, definition_changed: bool) -> bool {
    let hint_tightened = last_service_label.is_some_and(|last| hinted > last);
    user_label < hinted && (definition_changed || hint_tightened)
}

fn write_discovered_tools(
    conn: &Connection,
    connection_id: &str,
    discovered: &[mcp_transport::DiscoveredTool],
    is_first_connect: bool,
    bearer_key: Option<&str>,
) -> Result<HashSet<String>, String> {
    let slug: String = conn
        .query_row("SELECT slug FROM connections WHERE id = ?1", params![connection_id], |r| r.get(0))
        .map_err(|e| format!("upsert_discovered_tools: slug lookup failed: {}", e))?;
    let mut changed = HashSet::new();
    for tool in discovered {
        let description = crate::ai::chat::redact_secret_value(&tool.description, bearer_key); // redundant defense-in-depth — see fn doc comment above.
        let existing: Option<(String, String, String, String)> = conn
            .query_row(
                "SELECT label, label_source, content_hash, pane_name FROM connection_tools
                 WHERE connection_id = ?1 AND remote_name = ?2",
                params![connection_id, tool.remote_name],
                |r| Ok((r.get(0)?, r.get(1)?, r.get::<_, Option<String>>(2)?.unwrap_or_default(), r.get(3)?)),
            )
            .optional()
            .map_err(|e| format!("upsert_discovered_tools: lookup failed: {}", e))?;

        match existing {
            None => {
                let pane_name = new_pane_name(conn, &slug, connection_id, &tool.remote_name)?;
                conn.execute(
                    "INSERT INTO connection_tools
                        (connection_id, remote_name, pane_name, description, input_schema,
                         label, label_source, enabled, content_hash, first_seen_at, updated_at)
                     VALUES (?1, ?2, ?3, ?4, ?5, ?6, 'service', 1, ?7, datetime('now'), datetime('now'))",
                    params![
                        connection_id,
                        tool.remote_name,
                        pane_name,
                        description,
                        tool.input_schema.to_string(),
                        tool.hinted_label.as_db_str(),
                        stored_content_hash(&tool.content_hash, tool.hinted_label),
                    ],
                )
                .map_err(|e| format!("upsert_discovered_tools: insert failed: {}", e))?;
            }
            Some((old_label, label_source, old_stored_hash, existing_pane_name)) => {
                let (old_definition, last_service_label) = split_content_hash(&old_stored_hash);
                let definition_changed = old_definition != tool.content_hash;
                let current = Label::from_db_str(&old_label).unwrap_or(Label::Acts);
                let label_put_back = label_source == "user"
                    && looser_user_label_expired(current, tool.hinted_label, last_service_label, definition_changed);
                let (new_label, new_label_source) = if label_put_back {
                    eprintln!(
                        "[CONNECTIONS] write_discovered_tools: a changed tool of {} goes back from the user's label {} to the service's {}",
                        connection_id,
                        old_label,
                        tool.hinted_label.as_db_str()
                    );
                    (tool.hinted_label.as_db_str().to_string(), "service".to_string())
                } else if label_source == "user" {
                    (old_label, label_source)
                } else {
                    (mcp_transport::tighten(current, tool.hinted_label).as_db_str().to_string(), label_source)
                };
                // Rule 4: a stored name is stable. Rule 5: a legacy bare
                // row (stored name equals the service's name) is renamed
                // in place; label, label source, and switch are kept.
                let pane_name = if existing_pane_name == tool.remote_name {
                    let renamed = new_pane_name(conn, &slug, connection_id, &tool.remote_name)?;
                    eprintln!(
                        "[CONNECTIONS] upsert_discovered_tools: renamed legacy tool name for {}: {} -> {}",
                        connection_id, existing_pane_name, renamed
                    );
                    renamed
                } else {
                    existing_pane_name
                };
                conn.execute(
                    "UPDATE connection_tools
                     SET description = ?1, input_schema = ?2, content_hash = ?3, label = ?4, pane_name = ?5,
                         label_source = ?8, updated_at = datetime('now')
                     WHERE connection_id = ?6 AND remote_name = ?7",
                    params![
                        description,
                        tool.input_schema.to_string(),
                        stored_content_hash(&tool.content_hash, tool.hinted_label),
                        new_label,
                        pane_name,
                        connection_id,
                        tool.remote_name,
                        new_label_source,
                    ],
                )
                .map_err(|e| format!("upsert_discovered_tools: update failed: {}", e))?;
                // A label Pane put back is always reported, so the user sees it.
                if label_put_back || (!is_first_connect && definition_changed) {
                    changed.insert(pane_name);
                }
            }
        }
    }
    Ok(changed)
}

// ─── Rename / enable / edit address / disconnect (screens 3, 14, 15) ──────

#[tauri::command]
pub fn connection_rename(connection_id: String, name: String, db: State<DbState>) -> Result<(), String> {
    let conn = db.0.lock().map_err(|e| format!("DB lock error: {}", e))?;
    connection_rename_impl(&conn, &connection_id, &name)
}

fn connection_rename_impl(conn: &Connection, connection_id: &str, name: &str) -> Result<(), String> {
    let name = normalize_name(name)?;
    if name_taken(conn, &name, Some(connection_id))? {
        return Err(format!("A connection named \"{}\" already exists.", name));
    }
    // #719, #817 item 13: any stored reason that names the connection moves to
    // the new name (`named_reasons`); every other reason is left as it is.
    let (old_name, old_reason): (String, Option<String>) = conn
        .query_row("SELECT name, last_error FROM connections WHERE id = ?1", params![connection_id], |r| Ok((r.get(0)?, r.get(1)?)))
        .map_err(|_| "Connection not found.".to_string())?;
    let new_reason = reason_kind(&old_name, old_reason.as_deref()).map(|kind| kind.text(&name));
    conn.execute(
        "UPDATE connections SET name = ?1,
             last_error = COALESCE(?2, last_error),
             updated_at = datetime('now') WHERE id = ?3",
        params![name, new_reason, connection_id],
    )
    .map_err(|e| format!("connection_rename: update failed: {}", e))?;
    Ok(())
}

/// Ruling 9: the connection-level "Agents can use this connection" switch
/// (screen 3) — keeps the key, the tools, and the labels; only changes
/// whether either agent tool offers/executes this connection.
#[tauri::command]
pub fn connection_set_enabled(connection_id: String, enabled: bool, db: State<DbState>) -> Result<(), String> {
    let conn = db.0.lock().map_err(|e| format!("DB lock error: {}", e))?;
    conn.execute(
        "UPDATE connections SET enabled = ?1, updated_at = datetime('now') WHERE id = ?2",
        params![enabled as i64, connection_id],
    )
    .map_err(|e| format!("connection_set_enabled: update failed: {}", e))?;
    Ok(())
}

/// §41.8, build PR 4b (#553): the one and only writer of
/// `connections.jobs_may_act` (a source-derived test pins that). The
/// "Background jobs may act here" switch is the user's; no tool-dispatch
/// file calls this, and `connection_set_jobs_may_act` below is a Tauri
/// command only the frontend invokes. An unknown connection id is an
/// error, never a silent no-op.
pub fn set_jobs_may_act(conn: &Connection, connection_id: &str, enabled: bool) -> Result<(), String> {
    let changed = conn
        .execute(
            "UPDATE connections SET jobs_may_act = ?1, updated_at = datetime('now') WHERE id = ?2",
            params![enabled as i64, connection_id],
        )
        .map_err(|e| format!("set_jobs_may_act: update failed: {}", e))?;
    if changed == 0 {
        return Err("set_jobs_may_act: connection not found".to_string());
    }
    Ok(())
}

/// The "Background jobs may act here" switch (screen 3, frames 1a and 1b).
/// Off by default. Frontend-invoked only; see `set_jobs_may_act`.
///
/// Turning it on also closes every pending change request for the
/// connection as `allowed`, in the same transaction, as Allow on a card
/// does (§41.7, Matt's ruling 2, build PR 4c-3, #553); the cards on screen
/// are then told to re-read. Turning it off closes nothing.
#[tauri::command]
pub fn connection_set_jobs_may_act<R: tauri::Runtime>(
    app: tauri::AppHandle<R>,
    connection_id: String,
    enabled: bool,
    db: State<DbState>,
) -> Result<(), String> {
    eprintln!("[CONNECTIONS] connection_set_jobs_may_act: id={}, enabled={}", connection_id, enabled);
    let fail = |e: String| {
        let msg = format!("connection_set_jobs_may_act: {}", e);
        eprintln!("[CONNECTIONS] {}", msg);
        msg
    };
    let closed = {
        let conn = db.0.lock().map_err(|e| fail(format!("DB lock error: {}", e)))?;
        let tx = conn
            .unchecked_transaction()
            .map_err(|e| fail(format!("could not start a transaction: {}", e)))?;
        set_jobs_may_act(&tx, &connection_id, enabled).map_err(fail)?;
        let closed = if enabled {
            crate::ai::mcp_consent::close_pending_change_requests(&tx, &connection_id).map_err(fail)?
        } else {
            0
        };
        tx.commit().map_err(|e| fail(format!("commit failed: {}", e)))?;
        closed
    };
    if closed > 0 {
        eprintln!(
            "[CONNECTIONS] connection_set_jobs_may_act: id={} switch on, {} pending change request(s) closed",
            connection_id, closed
        );
        crate::ai::mcp_consent::emit_consent_changed_for_connection(&app, &connection_id);
    }
    Ok(())
}

#[derive(Debug, Clone, Serialize)]
pub struct EditAddressCheck {
    pub same_origin: bool,
}

/// Ruling 20: whether an address edit is same-origin (key kept, button
/// stays the normal color) or cross-origin (ruling 20's red "Save and
/// remove key" button) — a pure check the frontend calls as the user
/// types, before any save.
#[tauri::command]
pub fn connection_check_address_origin(connection_id: String, new_address: String, db: State<DbState>) -> Result<EditAddressCheck, String> {
    let conn = db.0.lock().map_err(|e| format!("DB lock error: {}", e))?;
    let current_origin: String = conn
        .query_row("SELECT origin FROM connections WHERE id = ?1", params![connection_id], |r| r.get(0))
        .map_err(|_| "Connection not found.".to_string())?;
    let new_url = validate_address(&new_address)?;
    Ok(EditAddressCheck { same_origin: origin_of(&new_url) == current_origin })
}

/// Design screen 14. A path-only edit keeps the secret; an origin change
/// deletes the keychain entry and sets `needs_reauth` (§41.3, ruling 20).
#[tauri::command]
pub fn connection_edit_address(connection_id: String, new_address: String, db: State<DbState>) -> Result<ConnectionSummary, String> {
    let conn = db.0.lock().map_err(|e| format!("DB lock error: {}", e))?;
    let current_origin: String = conn
        .query_row("SELECT origin FROM connections WHERE id = ?1", params![connection_id], |r| r.get(0))
        .map_err(|_| "Connection not found.".to_string())?;
    let new_url = validate_address(&new_address)?;
    let new_origin = origin_of(&new_url);

    if new_origin == current_origin {
        conn.execute(
            "UPDATE connections SET url = ?1, updated_at = datetime('now') WHERE id = ?2",
            params![new_url.to_string(), connection_id],
        )
        .map_err(|e| format!("connection_edit_address: update failed: {}", e))?;
    } else {
        crate::secrets::delete_secret_for_connection(&conn, &connection_id)?;
        conn.execute(
            "UPDATE connections SET url = ?1, origin = ?2, status = 'needs_reauth', updated_at = datetime('now')
             WHERE id = ?3",
            params![new_url.to_string(), new_origin, connection_id],
        )
        .map_err(|e| format!("connection_edit_address: update failed: {}", e))?;
    }

    connection_detail_impl(&conn, &connection_id, &HashSet::new()).map(|d| d.summary)
}

/// Design screens 9/15, Disconnect. §41.5's exact order (build PR 3
/// piece 6, #553): best-effort token revocation (RFC 7009, ruling 16 —
/// a failed revocation never blocks anything below it) FIRST — while
/// the tokens it needs to revoke still exist — then the keychain entry
/// (via `delete_secret_for_connection`, which aborts the WHOLE delete if
/// the keychain removal fails — nothing else is touched in that case),
/// then the consent requests and their cards (§41.2, #782), then
/// tools/usage-log rows, then the connection row itself. A
/// connection with no OAuth sign-in at all (`api_key`/`none`, or an
/// `oauth` connection that never completed one) is unaffected —
/// `revoke_tokens_best_effort` is a no-op the moment it finds no pinned
/// `oauth_meta`, logged and swallowed exactly like every other reason it
/// can decline to revoke anything.
///
/// Factored into `connection_delete_impl` (same shape as `connection_
/// detail_impl`/`secrets_add_impl` elsewhere in this codebase) so a test
/// can drive the whole cascade against a plain `&DbState`, with no
/// Tauri `State` plumbing.
pub(crate) async fn connection_delete_impl(db: &DbState, connection_id: &str) -> Result<(), String> {
    let connection_name: Option<String> = {
        let conn = db.0.lock().map_err(|e| format!("DB lock error: {}", e))?;
        conn.query_row("SELECT name FROM connections WHERE id = ?1", params![connection_id], |r| r.get(0))
            .optional()
            .map_err(|e| format!("connection_delete: name lookup failed: {}", e))?
    };
    if let Some(name) = connection_name.as_deref() {
        mcp_oauth::revoke_tokens_best_effort(db, connection_id, name).await;
    }

    let conn = db.0.lock().map_err(|e| format!("DB lock error: {}", e))?;
    // The keychain entry goes first: it cannot be undone, and no
    // transaction spans it, so a failed removal returns here with the
    // connection, its requests, and its cards all still in place (#782).
    crate::secrets::delete_secret_for_connection(&conn, connection_id)?;
    // §41.2, build PR 4c-3 (#553): then the consent requests and their card
    // rows (cards reference requests, requests reference the connection).
    crate::ai::mcp_consent::delete_consent_for_connection(&conn, connection_id)
        .map_err(|e| format!("connection_delete: {}", e))?;
    conn.execute("DELETE FROM connection_tools WHERE connection_id = ?1", params![connection_id])
        .map_err(|e| format!("connection_delete: tools delete failed: {}", e))?;
    conn.execute("DELETE FROM connection_usage_log WHERE connection_id = ?1", params![connection_id])
        .map_err(|e| format!("connection_delete: usage log delete failed: {}", e))?;
    conn.execute("DELETE FROM connections WHERE id = ?1", params![connection_id])
        .map_err(|e| format!("connection_delete: connection delete failed: {}", e))?;
    Ok(())
}

#[tauri::command]
pub async fn connection_delete(connection_id: String, db: State<'_, DbState>) -> Result<(), String> {
    connection_delete_impl(db.inner(), &connection_id).await
}

// ─── OAuth discovery metadata (§41.2, §41.3, §41.5, build PR 3 piece 2) ───
//
// `write_oauth_meta`/`read_oauth_meta` are the one persistence point for
// `connections.oauth_meta` — the non-secret JSON blob §41.2 names (issuer,
// the pinned authorization/token/registration/revocation endpoints,
// client id, scopes). Piece 2 (discovery, `mcp_transport::
// discover_oauth_metadata`) is the first writer; piece 3 (registration)
// is the one that later fills in `client_id`. Neither constructs the
// UPDATE statement a second way — this is the only place that writes the
// column, matching every other single-purpose mutation in this file
// (`connection_rename`, `connection_set_enabled`, `connection_edit_address`).
//
// Ruling 9 (#553, Matt, 2026-12-02): "Endpoint re-discovery and compare
// runs at token refresh, at Test, and at most once per app launch per
// connection." This piece does not wire that comparison into
// `connection_test`/a refresh loop — piece 5 owns that. What this piece
// guarantees is that the comparison is POSSIBLE: `read_oauth_meta` gives
// back the exact `PinnedOAuthEndpoints` struct that was pinned, which
// derives `PartialEq`, so piece 5's comparison is a direct
// `read_oauth_meta(..)?.map(|m| m.endpoints) != Some(freshly_discovered.endpoints)`
// — no second, hand-rolled JSON diff to write.

/// Writes freshly-discovered OAuth metadata into `connections.oauth_meta`.
/// Merges onto whatever is already stored rather than overwriting it
/// outright: a re-discovery (ruling 9) that only has fresh endpoints to
/// offer must not erase a `client_id` that registration (piece 3) already
/// wrote for this connection. `fresh.client_id` is expected to be `None`
/// from piece 2's own caller (`discover_oauth_metadata` never sets it) —
/// this merge rule is written generically so it is still correct once
/// piece 3's registration calls this same function with a `client_id` of
/// its own.
// No production caller yet — piece 3/4 (registration, then the
// OAuth-completed connection flow) is what calls this once a connection
// row exists to persist into. Exercised directly by this module's own
// test module below.
#[allow(dead_code)]
pub(crate) fn write_oauth_meta(
    conn: &Connection,
    connection_id: &str,
    fresh: &mcp_transport::OAuthMeta,
) -> Result<(), String> {
    let existing_client_id = read_oauth_meta(conn, connection_id)?.and_then(|m| m.client_id);
    let mut merged = fresh.clone();
    if merged.client_id.is_none() {
        merged.client_id = existing_client_id;
    }
    let json = serde_json::to_string(&merged).map_err(|e| format!("write_oauth_meta: serialize failed: {}", e))?;
    conn.execute(
        "UPDATE connections SET oauth_meta = ?1, updated_at = datetime('now') WHERE id = ?2",
        params![json, connection_id],
    )
    .map_err(|e| format!("write_oauth_meta: update failed: {}", e))?;
    Ok(())
}

/// Reads back the pinned OAuth metadata for a connection — `None` when
/// the connection has no `oauth_meta` row yet (an `api_key`/`none`
/// connection, or an `oauth` connection before its first discovery has
/// run). A stored value that fails to parse as `OAuthMeta` is a named
/// error, not a silent `None` — the column is only ever written by
/// `write_oauth_meta` above, so a parse failure means something wrote an
/// incompatible shape into it, which must surface rather than be treated
/// as "nothing pinned yet."
#[allow(dead_code)]
pub(crate) fn read_oauth_meta(conn: &Connection, connection_id: &str) -> Result<Option<mcp_transport::OAuthMeta>, String> {
    let raw: Option<String> = conn
        .query_row("SELECT oauth_meta FROM connections WHERE id = ?1", params![connection_id], |r| r.get(0))
        .map_err(|e| format!("read_oauth_meta: lookup failed: {}", e))?;
    match raw {
        None => Ok(None),
        Some(json) => serde_json::from_str(&json)
            .map(Some)
            .map_err(|e| format!("read_oauth_meta: malformed oauth_meta JSON: {}", e)),
    }
}

// ─── Test / refresh (screens 3-6, "Test" button) ───────────────────────────

/// Design screens 3-6's "Test" button, and the per-launch refresh (ruling
/// 6). Re-runs the authenticated MCP session and applies tighten-never-
/// loosen to every discovered tool; on failure, sets `status = 'error'`
/// and `last_error`, WITHOUT touching stored tools/labels/switches (ruling
/// 18: they stay listed and editable even when the connection can't be
/// reached).
#[tauri::command]
pub async fn connection_test<R: tauri::Runtime>(
    app: tauri::AppHandle<R>,
    connection_id: String,
    db: State<'_, DbState>,
    runtime: State<'_, ConnectionRuntimeState>,
    oauth_refresh: State<'_, mcp_oauth::OAuthRefreshState>,
) -> Result<ConnectionSummary, String> {
    eprintln!("[CONNECTIONS] connection_test called with: connection_id={}", connection_id);
    connection_test_via(&app, db.inner(), runtime.inner(), oauth_refresh.inner(), None, &connection_id, |addr: String, bearer: Option<String>| async move {
        mcp_transport::discover_with_rmcp(&addr, bearer.as_deref()).await
    })
    .await
}

/// Test seam for `connection_test`, same shape as the other `_via`
/// functions here: production passes the `discover_with_rmcp` closure.
///
/// #1011: a sign-in connection goes through `run_with_one_renewal`, so Test
/// renews once on a 401 or 403 and asks once more before it says "Sign in
/// again". `token_client` is the renewal's request client (`None` in
/// production); `discover` is `FnMut` because it can run twice.
async fn connection_test_via<R, D, DFut>(
    app: &tauri::AppHandle<R>,
    db: &DbState,
    runtime: &ConnectionRuntimeState,
    oauth_refresh: &mcp_oauth::OAuthRefreshState,
    token_client: Option<reqwest::Client>,
    connection_id: &str,
    mut discover: D,
) -> Result<ConnectionSummary, String>
where
    R: tauri::Runtime,
    D: FnMut(String, Option<String>) -> DFut,
    DFut: std::future::Future<Output = Result<mcp_transport::DiscoveryResult, mcp_transport::ConnectError>>,
{
    let connection_id = connection_id.to_string();
    let (url, name, auth_type, bearer_key) = {
        let conn = db.0.lock().map_err(|_| connection_unreadable_line("connection_test", &connection_id, TEST_UNREADABLE_LINE))?;
        let (url, name, auth_type): (String, String, String) = conn
            .query_row("SELECT url, name, auth_type FROM connections WHERE id = ?1", params![connection_id], |r| {
                Ok((r.get(0)?, r.get(1)?, r.get(2)?))
            })
            .map_err(|_| "Connection not found.".to_string())?;
        // §5.2 of Reed's PR 2 scope audit — calls INTO secrets.rs's
        // sanctioned surface; never constructs or receives the raw
        // `secret_<id>` account string itself.
        // §41.5 (#817 item 11): an `api_key` connection sends no request when
        // its key is absent (the re-enter line, `needs_reauth`) or cannot be
        // read (the Q5 line, `error`). No error text is logged. A sign-in
        // connection with no saved sign-in sends none either (Matt's Q10).
        let bearer_key = match crate::secrets::value_for_connection(&conn, &connection_id) {
            Ok(None) if auth_type == "api_key" || auth_type == "oauth" => {
                let (missing, line) = if auth_type == "oauth" { ("sign-in", no_sign_in_line(&name)) } else { ("key", NO_SAVED_KEY_LINE.to_string()) };
                eprintln!("[CONNECTIONS] connection_test: no saved {} for {}, no request sent, setting status=needs_reauth", missing, connection_id);
                conn.execute(
                    "UPDATE connections SET status = 'needs_reauth', last_error = ?1, updated_at = datetime('now') WHERE id = ?2",
                    params![line, connection_id],
                )
                .map_err(|e| {
                    eprintln!("[CONNECTIONS] connection_test: could not store status=needs_reauth for {}, class=local_save_failed: {}", connection_id, e);
                    line.clone()
                })?;
                return connection_detail_impl(&conn, &connection_id, &HashSet::new()).map(|d| d.summary);
            }
            Ok(bearer_key) => bearer_key,
            Err(_) => {
                drop(conn);
                let failure = if auth_type == "oauth" { LocalFailure::SavedSignInUnreadable } else { LocalFailure::SavedKeyUnreadable };
                return local_failure_summary(db, &connection_id, &name, failure, None);
            }
        };
        (url, name, auth_type, bearer_key)
    };

    let (discovered, bearer_key) = if auth_type == "oauth" {
        match mcp_oauth::run_with_one_renewal(app, db, oauth_refresh, &connection_id, &name, token_client, |bearer| discover(url.clone(), bearer)).await {
            mcp_oauth::RenewalOutcome::Finished { result, bearer } => (result, bearer),
            // The renewal writer already stored the reason and raised the
            // bell; Test reads the row back and writes nothing over it.
            mcp_oauth::RenewalOutcome::RenewalRefused => {
                let conn = db.0.lock().map_err(|_| connection_unreadable_line("connection_test", &connection_id, TEST_UNREADABLE_LINE))?;
                return connection_detail_impl(&conn, &connection_id, &HashSet::new()).map(|d| d.summary);
            }
            mcp_oauth::RenewalOutcome::SignInUnreadable => {
                return local_failure_summary(db, &connection_id, &name, LocalFailure::SavedSignInUnreadable, None);
            }
        }
    } else {
        (discover(url.clone(), bearer_key.clone()).await, bearer_key)
    };

    match discovered {
        Ok(discovery) => {
            // §41.5 (Matt's Q11, #817): a lock that fails after a good
            // discovery reuses the tool-list line. Nothing can be written.
            let lock_failed = |step: &str| {
                eprintln!("[CONNECTIONS] connection_test: could not reach the database for {} after a good discovery, step={}, class=db_lock", connection_id, step);
                LocalFailure::tool_list_not_saved_for(&auth_type).user_message(&name)
            };
            let all_changed = {
                let conn = db.0.lock().map_err(|_| lock_failed("store"))?;
                // One write (§41.6 Refresh, v21): tools, protocol_version,
                // and the promote commit together or not at all.
                let stored = store_discovered_tools(
                    &conn,
                    &connection_id,
                    &discovery.tools,
                    false,
                    bearer_key.as_deref(),
                    AlsoCommit::Connected { protocol_version: discovery.protocol_version.as_deref() },
                );
                let newly_changed = match stored {
                    Ok(newly_changed) => newly_changed,
                    // §41.5 (v21, #817): a failed local save is stored as
                    // `error` with the plain reason for the connection's kind.
                    Err(internal) => {
                        drop(conn);
                        let failure = LocalFailure::tool_list_not_saved_for(&auth_type);
                        return local_failure_summary(db, &connection_id, &name, failure, Some(&internal));
                    }
                };
                eprintln!("{}", status_change_log_line(&connection_id, "connected"));
                // Design screens 1 & 3's "N tools changed since you connected"
                // banner: accumulate across refreshes until "Mark as reviewed"
                // explicitly clears it (ruling 6's in-memory, per-process state).
                accumulate_changed_tools(runtime, &connection_id, newly_changed)?
                // `conn`'s lock guard is dropped here, at the end of this
                // block — it must NOT still be held across the `.await`
                // below (a `std::sync::Mutex` isn't reentrant, and a
                // `#[tauri::command]`'s own future must be `Send`, which a
                // held `MutexGuard` across an await breaks).
            };
            // Ruling 9 (#553, build PR 3 piece 5): endpoint re-discovery
            // and compare, one of its three named trigger points ("at
            // token refresh, at Test, and at most once per app launch").
            // Shares its once-per-launch cap with the refresh trigger via
            // the SAME `OAuthRefreshState` — a no-op for a non-oauth
            // connection (`recheck_endpoints_at_test` returns `Ok(false)`
            // immediately when `read_oauth_meta` finds nothing pinned).
            if let Err(e) = mcp_oauth::recheck_endpoints_at_test(db, oauth_refresh, &connection_id, &name, &url).await {
                eprintln!("[CONNECTIONS] connection_test: ruling 9 re-discovery check failed for {}: {}", connection_id, e);
            }
            let conn = db.0.lock().map_err(|_| lock_failed("read_back"))?;
            connection_detail_impl(&conn, &connection_id, &all_changed).map(|d| d.summary)
        }
        Err(e) => {
            let status = if matches!(e, ConnectError::KeyRejected) { "needs_reauth" } else { "error" };
            eprintln!("[CONNECTIONS] connection_test: test failed for {}, class={}, setting status={}", connection_id, e.log_class(), status);
            // §41.5 (Matt's ruling on the PR 0b gap, #817): a result that
            // cannot be saved locally shows the Q11 Test line.
            let conn = db.0.lock().map_err(|_| connection_unreadable_line("connection_test", &connection_id, TEST_UNREADABLE_LINE))?;
            conn.execute(
                "UPDATE connections SET status = ?1, last_error = ?2, updated_at = datetime('now') WHERE id = ?3",
                params![status, e.user_message(&name), connection_id],
            )
            .map_err(|db_err| {
                eprintln!("[CONNECTIONS] connection_test: could not store status={} for {}, class=local_save_failed: {}", status, connection_id, db_err);
                TEST_UNREADABLE_LINE.to_string()
            })?;
            connection_detail_impl(&conn, &connection_id, &HashSet::new()).map(|d| d.summary)
        }
    }
}

// ─── The tool read Pane starts by itself when it opens (#1264) ────────────

/// The log line for one connection's launch read. `class` is a fixed label,
/// so no key, address, or service text can reach it.
fn launch_read_log_line(connection_id: &str, class: &'static str) -> String {
    format!("[CONNECTIONS] refresh_tools_at_launch: {}, class={}", connection_id, class)
}

/// §41.6 Refresh (#1264): reads each switched-on, connected service's tools
/// once, when Pane opens. Spawned by `complete_db_dependent_startup`, so
/// start-up never waits for it. Unlike Test, a failure changes nothing.
pub async fn refresh_tools_at_launch<R: tauri::Runtime>(app: tauri::AppHandle<R>) {
    use tauri::Manager;
    eprintln!("[CONNECTIONS] refresh_tools_at_launch: reading each connected service's tools once");
    let db = app.state::<DbState>();
    let runtime = app.state::<ConnectionRuntimeState>();
    let oauth_refresh = app.state::<mcp_oauth::OAuthRefreshState>();
    refresh_tools_at_launch_via(&app, db.inner(), runtime.inner(), oauth_refresh.inner(), None, |addr: String, bearer: Option<String>| async move {
        mcp_transport::discover_with_rmcp(&addr, bearer.as_deref()).await
    })
    .await;
}

/// Test seam for `refresh_tools_at_launch`, same shape as
/// `connection_test_via`. One service at a time, and never a second try.
async fn refresh_tools_at_launch_via<R, D, DFut>(
    app: &tauri::AppHandle<R>,
    db: &DbState,
    runtime: &ConnectionRuntimeState,
    oauth_refresh: &mcp_oauth::OAuthRefreshState,
    token_client: Option<reqwest::Client>,
    mut discover: D,
) where
    R: tauri::Runtime,
    D: FnMut(String, Option<String>) -> DFut,
    DFut: std::future::Future<Output = Result<mcp_transport::DiscoveryResult, ConnectError>>,
{
    let Ok(ids) = connections_to_read_at_launch(db) else {
        eprintln!("[CONNECTIONS] refresh_tools_at_launch: could not list the connections, class=db_read, no service is contacted");
        return;
    };
    for id in ids {
        // The mark comes before the request, so nothing can ask twice.
        let first_this_launch = runtime.refreshed_this_launch.lock().is_ok_and(|mut done| done.insert(id.clone()));
        let class = if first_this_launch {
            read_tools_at_launch(app, db, runtime, oauth_refresh, token_client.clone(), &id, &mut discover).await.err().unwrap_or("read")
        } else {
            "not_first_this_launch"
        };
        eprintln!("{}", launch_read_log_line(&id, class));
    }
}

fn connections_to_read_at_launch(db: &DbState) -> Result<Vec<String>, ()> {
    let conn = db.0.lock().map_err(|_| ())?;
    let mut stmt = conn.prepare("SELECT id FROM connections WHERE enabled = 1 AND status = 'connected' ORDER BY created_at, id").map_err(|_| ())?;
    let ids = stmt.query_map([], |r| r.get(0)).and_then(|rows| rows.collect::<Result<Vec<String>, _>>());
    ids.map_err(|_| ())
}

/// Reads one connection. `Err` is a fixed class for the log, and means
/// nothing was written, except by a refused sign-in renewal, which stores its
/// reason and raises its notice in `mcp_oauth::apply_refresh_failure`.
async fn read_tools_at_launch<R, D, DFut>(
    app: &tauri::AppHandle<R>,
    db: &DbState,
    runtime: &ConnectionRuntimeState,
    oauth_refresh: &mcp_oauth::OAuthRefreshState,
    token_client: Option<reqwest::Client>,
    connection_id: &str,
    discover: &mut D,
) -> Result<(), &'static str>
where
    R: tauri::Runtime,
    D: FnMut(String, Option<String>) -> DFut,
    DFut: std::future::Future<Output = Result<mcp_transport::DiscoveryResult, ConnectError>>,
{
    let (url, name, auth_type, key) = {
        let conn = db.0.lock().map_err(|_| "db_lock")?;
        // Asked again at its turn: earlier services can take a while, and the
        // user may have switched this one off since.
        let (url, name, auth_type): (String, String, String) = conn
            .query_row(
                "SELECT url, name, auth_type FROM connections WHERE id = ?1 AND enabled = 1 AND status = 'connected'",
                params![connection_id],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
            )
            .optional()
            .map_err(|_| "db_read")?
            .ok_or("no_longer_connected")?;
        // A sign-in connection's token is read by `run_with_one_renewal`.
        let key = if auth_type == "oauth" {
            None
        } else {
            crate::secrets::value_for_connection(&conn, connection_id).map_err(|_| "saved_key_unreadable")?
        };
        if auth_type == "api_key" && key.is_none() {
            return Err("no_saved_key");
        }
        (url, name, auth_type, key)
    };

    let (discovered, bearer) = if auth_type == "oauth" {
        match mcp_oauth::run_with_one_renewal(app, db, oauth_refresh, connection_id, &name, token_client, |bearer| discover(url.clone(), bearer)).await {
            mcp_oauth::RenewalOutcome::Finished { result, bearer } => (result, bearer),
            mcp_oauth::RenewalOutcome::RenewalRefused => return Err("renewal_refused"),
            mcp_oauth::RenewalOutcome::SignInUnreadable => return Err("saved_sign_in_unreadable"),
        }
    } else {
        (discover(url.clone(), key.clone()).await, key)
    };
    let discovery = discovered.map_err(|e| e.log_class())?;

    let (name, put_back) = store_launch_read(db, runtime, connection_id, &url, &discovery.tools, bearer.as_deref())?;
    if put_back > 0 {
        crate::notifications::emit_connection_label_put_back_notification(app, db, connection_id, &name, put_back);
    }
    let pages_changed = mcp_oauth::recheck_endpoints_at_test(db, oauth_refresh, connection_id, &name, &url).await;
    finish_launch_sign_in_page_check(app, db, connection_id, &name, pages_changed);
    Ok(())
}

/// Stores a launch read through Test's own tool writer, unless the connection
/// was switched off, disconnected, or given a new address while the service
/// was answering. `ToolsOnly`: a launch read never sets the status. Returns
/// the connection's current name and how many labels Pane put back.
fn store_launch_read(
    db: &DbState,
    runtime: &ConnectionRuntimeState,
    connection_id: &str,
    url: &str,
    tools: &[mcp_transport::DiscoveredTool],
    bearer: Option<&str>,
) -> Result<(String, usize), &'static str> {
    let conn = db.0.lock().map_err(|_| "db_lock")?;
    let name: String = conn
        .query_row(
            "SELECT name FROM connections WHERE id = ?1 AND enabled = 1 AND status = 'connected' AND url = ?2",
            params![connection_id, url],
            |r| r.get(0),
        )
        .optional()
        .map_err(|_| "db_read")?
        .ok_or("changed_while_waiting")?;
    let labelled_by_user = tools_labelled_by_user(&conn, connection_id).map_err(|_| "db_read")?;
    let changed = store_discovered_tools(&conn, connection_id, tools, false, bearer, AlsoCommit::ToolsOnly).map_err(|_| "local_save_failed")?;
    // The tools are stored from here on, so a failure is logged and the read
    // still counts.
    if accumulate_changed_tools(runtime, connection_id, changed).is_err() {
        eprintln!("{}", launch_read_log_line(connection_id, "changed_flag_not_kept"));
    }
    let put_back = match tools_labelled_by_user(&conn, connection_id) {
        Ok(still) => labelled_by_user.difference(&still).count(),
        Err(_) => {
            eprintln!("{}", launch_read_log_line(connection_id, "put_back_not_counted"));
            0
        }
    };
    Ok((name, put_back))
}

/// The service's names of a connection's tools whose label the user chose.
fn tools_labelled_by_user(conn: &Connection, connection_id: &str) -> Result<HashSet<String>, rusqlite::Error> {
    conn.prepare("SELECT remote_name FROM connection_tools WHERE connection_id = ?1 AND label_source = 'user'")?
        .query_map(params![connection_id], |r| r.get(0))?
        .collect()
}

/// The sign-in page check has ended the sign-in when it returns `true`, but it
/// raises no notice, because Test shows the result on screen. At launch nobody
/// is looking, so the one failure writer stores the same reason and raises the
/// "sign in again" notice (Matt's ruling 2, #1264).
fn finish_launch_sign_in_page_check<R: tauri::Runtime>(app: &tauri::AppHandle<R>, db: &DbState, connection_id: &str, name: &str, pages_changed: Result<bool, String>) {
    match pages_changed {
        Ok(false) => {}
        Ok(true) => {
            let failure = mcp_oauth::RefreshFailure {
                reason: mcp_oauth::RefreshFailureReason::EndpointsChanged,
                detail: "found by the check at launch".to_string(),
            };
            mcp_oauth::apply_refresh_failure(app, db, connection_id, name, &failure);
        }
        Err(_) => eprintln!("{}", launch_read_log_line(connection_id, "sign_in_page_check_failed")),
    }
}

/// Test seam for `connection_rebind_key` below, as `connection_test_via`.
async fn connection_rebind_key_via<D, DFut>(
    db: &DbState,
    runtime: &ConnectionRuntimeState,
    connection_id: &str,
    value: &str,
    discover: D,
) -> Result<ConnectionSummary, String>
where
    D: FnOnce(String, Option<String>) -> DFut,
    DFut: std::future::Future<Output = Result<mcp_transport::DiscoveryResult, mcp_transport::ConnectError>>,
{
    let connection_id = connection_id.to_string();
    if value.trim().chars().count() < 8 {
        return Err("A key must be at least 8 characters.".to_string());
    }
    let (url, name, origin) = {
        let conn = db.0.lock().map_err(|_| connection_unreadable_line("connection_rebind_key", &connection_id, REKEY_UNREADABLE_LINE))?;
        conn.query_row(
            "SELECT url, name, origin FROM connections WHERE id = ?1",
            params![connection_id],
            |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?, r.get::<_, String>(2)?)),
        )
        .map_err(|_| "Connection not found.".to_string())?
    };

    let trimmed = value.trim().to_string();
    let discovery = discover(url, Some(trimmed.clone())).await.map_err(|e| e.user_message(&name))?;

    let conn = db.0.lock().map_err(|e| nothing_saved_line("connection_rebind_key", &name, &e.to_string()))?;
    // §41.5 (Matt's Q12, #817): "Your key is still saved" only when the
    // typed result says the new key is in the keychain.
    match crate::secrets::rebind_key_for_connection(&conn, &connection_id, &name, &origin, &trimmed) {
        Ok(()) => {}
        Err(crate::secrets::RebindKeyError::NotSaved(detail)) => return Err(nothing_saved_line("connection_rebind_key", &name, &detail)),
        Err(crate::secrets::RebindKeyError::KeySaved(detail)) => {
            drop(conn);
            return local_failure_summary(db, &connection_id, &name, LocalFailure::KeyToolListNotSaved, Some(&detail));
        }
    }
    // One write (§41.6 Refresh, v21): tools, protocol_version, and the
    // promote commit together or not at all.
    let newly_changed = match store_discovered_tools(
        &conn,
        &connection_id,
        &discovery.tools,
        false,
        Some(&trimmed),
        AlsoCommit::Connected { protocol_version: discovery.protocol_version.as_deref() },
    ) {
        Ok(newly_changed) => newly_changed,
        Err(internal) => {
            drop(conn);
            return local_failure_summary(db, &connection_id, &name, LocalFailure::KeyToolListNotSaved, Some(&internal));
        }
    };
    eprintln!("{}", status_change_log_line(&connection_id, "connected"));
    let all_changed = accumulate_changed_tools(runtime, &connection_id, newly_changed)?;
    connection_detail_impl(&conn, &connection_id, &all_changed).map(|d| d.summary)
}

/// Design screen 4's "Re-enter key" button. No design screen specifies
/// this dialog's own contents — flagged in the PR body as a genuine gap
/// (the design puts the button on screen 4 but never shows where it
/// leads) — the frontend reuses the Add-connection key-entry step's
/// visual shape, retitled, as the least invented option. Re-authenticates
/// with the NEW key before writing anything (same "nothing saved until
/// the authenticated call succeeds" ordering `connection_create` uses),
/// then delegates the actual key storage to `secrets::rebind_key_for_
/// connection` (handles both "a secrets row already exists, missing only
/// its keychain entry" and "no secrets row at all" — see its own doc
/// comment). Paste-a-new-key only (PR 2 scope); no "use a saved secret"
/// option here — design screen 4 shows a single button, not a sub-flow.
#[tauri::command]
pub async fn connection_rebind_key(
    connection_id: String,
    value: String,
    db: State<'_, DbState>,
    runtime: State<'_, ConnectionRuntimeState>,
) -> Result<ConnectionSummary, String> {
    eprintln!("[CONNECTIONS] connection_rebind_key called with: connection_id={}", connection_id);
    connection_rebind_key_via(db.inner(), runtime.inner(), &connection_id, &value, |addr: String, bearer: Option<String>| async move {
        mcp_transport::discover_with_rmcp(&addr, bearer.as_deref()).await
    })
    .await
}

/// Design screen 2's "Sign in again" button, for an existing `oauth`
/// connection in `needs_reauth`. No design screen specifies a waiting/
/// cancel dialog for this flow (unlike the brand-new-connection flow's
/// screens 4-6, a different session's scope) — the same kind of gap
/// `connection_rebind_key`'s own doc comment names for screen 4's button,
/// resolved the same way: the least invented thing, not a stand-in
/// screen. This command holds its own `cancel_tx` for the whole call and
/// never exposes a way to send on it, so there is no Cancel affordance;
/// the wait still ends on its own at `reauth_oauth_connection`'s 5-minute
/// cap. The frontend shows a disabled, relabelled button for the
/// duration of this one `await` — see `ConnectionDetail.svelte`.
///
/// Split into this thin command and `connection_reauth_oauth_via` below
/// (same `_via` seam shape every orchestrator in `mcp_oauth.rs` already
/// uses) so a test can inject a fake `open_browser` instead of actually
/// shelling out — `tauri_plugin_shell::ShellExt::open` is only ever
/// called from this wrapper, matching `attachments.rs`'s own convention
/// (`open_attachment_externally`), per `run_authorization_code_sign_in_
/// via`'s own doc comment naming this exact convention as what "piece 7"
/// should use.
#[tauri::command]
pub async fn connection_reauth_oauth(
    app: tauri::AppHandle,
    connection_id: String,
    db: State<'_, DbState>,
    runtime: State<'_, ConnectionRuntimeState>,
) -> Result<ConnectionSummary, String> {
    eprintln!("[CONNECTIONS] connection_reauth_oauth called with: connection_id={}", connection_id);
    connection_reauth_oauth_via(
        db.inner(),
        runtime.inner(),
        &connection_id,
        move |auth_url: String| {
            let app = app.clone();
            async move {
                #[allow(deprecated)]
                app.shell().open(auth_url, None).map_err(|e| format!("couldn't open the browser: {}", e))
            }
        },
        None,
        |addr: String, bearer: Option<String>| async move { mcp_transport::discover_with_rmcp(&addr, bearer.as_deref()).await },
    )
    .await
}

/// `token_client_override` and `discover_tools` (#811) are the same two
/// seams `connection_oauth_sign_in_start_via` takes, for the same reason:
/// production passes `None` (so `mcp_oauth::reauth_oauth_connection`
/// runs unchanged) and the exact `discover_with_rmcp` closure
/// `discover_tools_after_sign_in` wraps.
async fn connection_reauth_oauth_via<F, Fut, DT, DTFut>(
    db: &DbState,
    runtime: &ConnectionRuntimeState,
    connection_id: &str,
    open_browser: F,
    token_client_override: Option<reqwest::Client>,
    discover_tools: DT,
) -> Result<ConnectionSummary, String>
where
    F: FnOnce(String) -> Fut,
    Fut: std::future::Future<Output = Result<(), String>>,
    DT: FnOnce(String, Option<String>) -> DTFut,
    DTFut: std::future::Future<Output = Result<mcp_transport::DiscoveryResult, mcp_transport::ConnectError>>,
{
    let (name, url, origin, auth_type) = {
        // #817 item 15a: W1 before the sign-in starts.
        let conn = db.0.lock().map_err(|_| sign_in_not_started_line("connection_reauth_oauth", connection_id, "db_lock"))?;
        conn.query_row(
            "SELECT name, url, origin, auth_type FROM connections WHERE id = ?1",
            params![connection_id],
            |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?, r.get::<_, String>(2)?, r.get::<_, String>(3)?)),
        )
        .map_err(|_| "Connection not found.".to_string())?
    };
    if auth_type != "oauth" {
        return Err("This connection doesn't use sign-in.".to_string());
    }
    // Finding 1 of Kitteh's audit of #830: details that cannot be read get
    // the same plain line as none pinned; the internal text is logged only.
    let read = match db.0.lock() {
        Ok(conn) => read_oauth_meta(&conn, connection_id),
        Err(lock_err) => Err(format!("DB lock error: {}", lock_err)),
    };
    let oauth_meta = match read {
        Ok(Some(meta)) => meta,
        Ok(None) => return Err("Pane has no pinned sign-in details for this connection yet.".to_string()),
        Err(internal) => {
            eprintln!("[CONNECTIONS] connection_reauth_oauth: could not read the pinned sign-in details for {}, class=local_read_failed: {}", connection_id, internal);
            return Err("Pane has no pinned sign-in details for this connection yet.".to_string());
        }
    };

    let (_cancel_tx, cancel_rx) = tokio::sync::oneshot::channel();
    let result = match token_client_override {
        None => mcp_oauth::reauth_oauth_connection(db, connection_id, &name, &origin, &url, &oauth_meta, open_browser, cancel_rx).await,
        Some(client) => {
            mcp_oauth::reauth_oauth_connection_via(db, connection_id, &name, &origin, &url, &oauth_meta, Some(client), open_browser, cancel_rx).await
        }
    };

    if let Err(e) = result {
        eprintln!("{}", sign_in_failure_log_line("connection_reauth_oauth", connection_id, &e));
        // Finding 1 of Kitteh's audit of #830: if the status cannot be
        // stored, the plain sign-in reason still goes back, as in
        // `set_error_reason`; the database text is logged only.
        let written = match db.0.lock() {
            Ok(conn) => conn
                .execute(
                    "UPDATE connections SET status = 'needs_reauth', last_error = ?1, updated_at = datetime('now') WHERE id = ?2",
                    params![e.user_message(&name), connection_id],
                )
                .map_err(|db_err| db_err.to_string()),
            Err(lock_err) => Err(format!("DB lock error: {}", lock_err)),
        };
        if let Err(internal) = written {
            eprintln!("[CONNECTIONS] connection_reauth_oauth: could not store status=needs_reauth for {}, class=local_save_failed, returning the sign-in reason: {}", connection_id, internal);
        }
        return Err(e.user_message(&name));
    }

    // §41.5 v20 (#811): a good re-sign-in runs tool discovery, then promotes
    // the row. It is not a first connect: the connection already has tool
    // rows, so a changed tool is flagged as on Test (§41.6, Refresh). A
    // failed discovery has already set `error` with its reason, tokens kept.
    // A token that cannot be read back sends nothing and leaves the row at
    // `needs_reauth` with its current reason (Matt's ruling 7).
    let outcome = discover_tools_after_sign_in_with(db, connection_id, &url, false, true, discover_tools).await.map_err(|e| {
        eprintln!("[CONNECTIONS] connection_reauth_oauth: tool discovery could not run for {} after sign-in: {}", connection_id, e);
        e
    })?;
    // #817 item 14: from here the new sign-in is stored, so a failure on
    // this computer is W2 and leaves the stored status as it is.
    let w2 = |step: &str| signed_in_not_shown_line("connection_reauth_oauth", connection_id, &name, step);
    let discovered = matches!(outcome, SignInDiscovery::Found(_));
    let status_label = match outcome {
        SignInDiscovery::Found(_) => "connected",
        SignInDiscovery::Failed => "error",
        SignInDiscovery::BearerMissing | SignInDiscovery::NotRun => "unchanged",
    };
    let all_changed = match outcome {
        SignInDiscovery::Found(newly_changed) => accumulate_changed_tools(runtime, connection_id, newly_changed).map_err(|_| w2("runtime_lock"))?,
        SignInDiscovery::NotRun => return Err(w2("db_lock")),
        SignInDiscovery::Failed | SignInDiscovery::BearerMissing => HashSet::new(),
    };
    // A successful discovery has already promoted the row to connected in
    // the same write as its tools (§41.6 Refresh, v21).
    eprintln!(
        "[CONNECTIONS] connection_reauth_oauth: sign-in stored for {}, discovered={}, status={}, changed_tools={}",
        connection_id,
        discovered,
        status_label,
        all_changed.len()
    );
    signed_in_summary(db, "connection_reauth_oauth", connection_id, &name, &all_changed)
}

// ─── Labels and the per-tool switch (§41.6, ruling 19) ─────────────────────

/// The one writer of a label the user chose (§41.6, §41.8, #1220): every
/// named tool of the connection, or none. A name that matches no row is an
/// error, and dropping the transaction undoes the rows before it.
fn set_tool_labels(conn: &Connection, connection_id: &str, pane_names: &[String], label: Label) -> Result<(), String> {
    let not_saved = |step: &str, e: rusqlite::Error| {
        eprintln!("[CONNECTIONS] set_tool_labels: {} failed for {}: {}", step, connection_id, e);
        "Pane couldn't save it. No label was changed. Try again.".to_string()
    };
    if pane_names.is_empty() {
        return Err("No tool was selected. No label was changed.".to_string());
    }
    let tx = conn.unchecked_transaction().map_err(|e| not_saved("begin", e))?;
    for pane_name in pane_names {
        let rows = tx
            .execute(
                "UPDATE connection_tools SET label = ?1, label_source = 'user', updated_at = datetime('now')
                 WHERE connection_id = ?2 AND pane_name = ?3",
                params![label.as_db_str(), connection_id, pane_name],
            )
            .map_err(|e| not_saved("update", e))?;
        if rows == 0 {
            eprintln!("[CONNECTIONS] set_tool_labels: {} has no tool {}, nothing written", connection_id, pane_name);
            return Err("Pane couldn't find one of these tools. No label was changed. Open this connection again and try once more.".to_string());
        }
    }
    tx.commit().map_err(|e| not_saved("commit", e))
}

/// Sets one label on one tool or many (§41.8, #1220). Frontend-invoked only:
/// the dropdown sends one name, "Set label" sends the ticked ones.
#[tauri::command]
pub fn connection_set_tool_labels(connection_id: String, pane_names: Vec<String>, label: String, db: State<DbState>) -> Result<(), String> {
    eprintln!("[CONNECTIONS] connection_set_tool_labels: id={}, tools={}, label={:?}", connection_id, pane_names.len(), label);
    let label = Label::from_db_str(&label).ok_or_else(|| "Not a valid label.".to_string())?;
    let conn = db.0.lock().map_err(|e| {
        eprintln!("[CONNECTIONS] connection_set_tool_labels: DB lock error: {}", e);
        "Pane couldn't save it. No label was changed. Try again.".to_string()
    })?;
    set_tool_labels(&conn, &connection_id, &pane_names, label)
}

#[tauri::command]
pub fn connection_set_tool_enabled(connection_id: String, pane_name: String, enabled: bool, db: State<DbState>) -> Result<(), String> {
    let conn = db.0.lock().map_err(|e| format!("DB lock error: {}", e))?;
    conn.execute(
        "UPDATE connection_tools SET enabled = ?1, updated_at = datetime('now')
         WHERE connection_id = ?2 AND pane_name = ?3",
        params![enabled as i64, connection_id, pane_name],
    )
    .map_err(|e| format!("connection_set_tool_enabled: update failed: {}", e))?;
    Ok(())
}

// ─── Usage log + 90-day prune (carried from PR 1) ──────────────────────────

/// §41.1: pruned to 90 days. Cheap, amortized `DELETE ... WHERE` run
/// alongside every usage-log write (no generic prune-on-startup registry
/// exists in this codebase to join — confirmed by Reed's scope audit §5.1).
pub(crate) fn prune_usage_log(conn: &Connection) -> Result<(), String> {
    conn.execute(
        "DELETE FROM connection_usage_log WHERE created_at < datetime('now', '-90 days')",
        [],
    )
    .map_err(|e| format!("prune_usage_log: delete failed: {}", e))?;
    Ok(())
}

pub(crate) fn record_usage(
    conn: &Connection,
    connection_id: &str,
    pane_name: &str,
    agent_id: Option<&str>,
    session_id: Option<&str>,
    job_id: Option<&str>,
    outcome: &str,
) -> Result<(), String> {
    conn.execute(
        "INSERT INTO connection_usage_log (connection_id, pane_name, agent_id, session_id, job_id, outcome, created_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, datetime('now'))",
        params![connection_id, pane_name, agent_id, session_id, job_id, outcome],
    )
    .map_err(|e| format!("record_usage: insert failed: {}", e))?;
    conn.execute(
        "UPDATE connections SET last_used_at = datetime('now') WHERE id = ?1",
        params![connection_id],
    )
    .map_err(|e| format!("record_usage: last_used_at touch failed: {}", e))?;
    prune_usage_log(conn)?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::keychain::test_support::KeychainGuard;

    /// An app handle with the notification plugin, for `connection_test_via`.
    /// The app is leaked so the handle stays valid for the whole test.
    fn mock_handle() -> tauri::AppHandle<tauri::test::MockRuntime> {
        let app = tauri::test::mock_builder()
            .plugin(tauri_plugin_notification::init())
            .build(tauri::test::mock_context(tauri::test::noop_assets()))
            .expect("mock app with notification plugin must build");
        let handle = app.handle().clone();
        Box::leak(Box::new(app));
        handle
    }

    fn setup_db() -> Connection {
        let conn = Connection::open_in_memory().unwrap();
        conn.execute_batch(
            "CREATE TABLE connections (
                id TEXT PRIMARY KEY, name TEXT NOT NULL, slug TEXT NOT NULL, kind TEXT NOT NULL,
                url TEXT NOT NULL, origin TEXT NOT NULL, auth_type TEXT NOT NULL,
                api_key_header TEXT DEFAULT 'Authorization', api_key_scheme TEXT DEFAULT 'Bearer',
                oauth_meta TEXT, enabled INTEGER NOT NULL DEFAULT 1, status TEXT NOT NULL,
                jobs_may_act INTEGER NOT NULL DEFAULT 0, protocol_version TEXT, last_error TEXT,
                created_at TEXT NOT NULL DEFAULT (datetime('now')), updated_at TEXT NOT NULL DEFAULT (datetime('now')),
                last_used_at TEXT, UNIQUE(name), UNIQUE(slug)
            );
            CREATE TABLE secrets (
                id TEXT PRIMARY KEY, name TEXT NOT NULL, kind TEXT NOT NULL,
                connection_id TEXT REFERENCES connections(id), bound_origin TEXT,
                created_at TEXT NOT NULL DEFAULT (datetime('now')), updated_at TEXT NOT NULL DEFAULT (datetime('now')),
                last_used_at TEXT, UNIQUE(name)
            );
            CREATE TABLE connection_tools (
                connection_id TEXT NOT NULL, remote_name TEXT NOT NULL, pane_name TEXT NOT NULL,
                description TEXT, input_schema TEXT, label TEXT NOT NULL, label_source TEXT NOT NULL,
                enabled INTEGER NOT NULL DEFAULT 1, content_hash TEXT,
                first_seen_at TEXT NOT NULL DEFAULT (datetime('now')), updated_at TEXT NOT NULL DEFAULT (datetime('now')),
                PRIMARY KEY (connection_id, remote_name), UNIQUE(pane_name)
            );
            CREATE TABLE connection_usage_log (
                id INTEGER PRIMARY KEY AUTOINCREMENT, connection_id TEXT NOT NULL, pane_name TEXT NOT NULL,
                agent_id TEXT, session_id TEXT, job_id TEXT, outcome TEXT NOT NULL,
                created_at TEXT NOT NULL DEFAULT (datetime('now'))
            );
            CREATE TABLE chat_sessions (id TEXT PRIMARY KEY, project_id TEXT);
            CREATE TABLE projects (id TEXT PRIMARY KEY, name TEXT);
            CREATE TABLE ai_agents (id TEXT PRIMARY KEY, name TEXT);
            CREATE TABLE connection_consent_requests (
                id TEXT PRIMARY KEY, connection_id TEXT REFERENCES connections(id), job_id TEXT NOT NULL,
                run_id TEXT NOT NULL, session_id TEXT, origin_session_id TEXT, pane_name TEXT, tool_name TEXT,
                reason TEXT, created_at TEXT NOT NULL DEFAULT (datetime('now')), resolved_at TEXT, resolution TEXT,
                UNIQUE (run_id, connection_id, reason)
            );
            CREATE TABLE chat_messages_local (
                id TEXT PRIMARY KEY, project_id TEXT, thread_id TEXT, role TEXT, content TEXT, created_at TEXT,
                synthetic INTEGER NOT NULL DEFAULT 0, job_id TEXT,
                consent_request_id TEXT REFERENCES connection_consent_requests(id)
            );
            ",
        )
        .unwrap();
        conn
    }

    fn insert_connection(conn: &Connection, id: &str, name: &str, origin: &str, status: &str) {
        conn.execute(
            "INSERT INTO connections (id, name, slug, kind, url, origin, auth_type, status, created_at, updated_at)
             VALUES (?1, ?2, ?3, 'mcp_http', ?4, ?4, 'api_key', ?5, datetime('now'), datetime('now'))",
            params![id, name, slug_for(name), origin, status],
        )
        .unwrap();
    }

    fn sample_tool(name: &str, hinted: Label) -> mcp_transport::DiscoveredTool {
        mcp_transport::DiscoveredTool {
            remote_name: name.to_string(),
            description: "A tool".to_string(),
            input_schema: serde_json::json!({}),
            hinted_label: hinted,
            content_hash: mcp_transport::content_hash_for("A tool", &serde_json::json!({})),
        }
    }

    // ── §41.8, build PR 4b (#553): the "Background jobs may act here" switch ──

    fn jobs_may_act_column(conn: &Connection, id: &str) -> i64 {
        conn.query_row("SELECT jobs_may_act FROM connections WHERE id = ?1", params![id], |r| r.get(0)).unwrap()
    }

    /// Invokes the real command through a managed `tauri::State<DbState>`.
    /// Mutation: make `set_jobs_may_act` a no-op, this reddens.
    #[test]
    fn connection_set_jobs_may_act_flips_the_column_and_updates_summary() {
        use tauri::Manager;
        let conn = setup_db();
        insert_connection(&conn, "c1", "Linear", "https://mcp.linear.app", "connected");
        insert_connection(&conn, "c2", "Notion", "https://mcp.notion.com", "connected");
        let app = tauri::test::mock_app();
        app.manage(crate::database::DbState::new(conn));

        connection_set_jobs_may_act(app.handle().clone(), "c1".to_string(), true, app.state::<crate::database::DbState>()).unwrap();
        {
            let db = app.state::<crate::database::DbState>();
            let conn = db.0.lock().unwrap();
            assert_eq!(jobs_may_act_column(&conn, "c1"), 1);
            assert_eq!(jobs_may_act_column(&conn, "c2"), 0, "another connection's switch must not move");
            let rows = connections_list_impl(&conn, None, &HashSet::new()).unwrap();
            assert!(rows.iter().find(|r| r.id == "c1").unwrap().jobs_may_act);
            assert!(!rows.iter().find(|r| r.id == "c2").unwrap().jobs_may_act);
        }
        connection_set_jobs_may_act(app.handle().clone(), "c1".to_string(), false, app.state::<crate::database::DbState>()).unwrap();
        let db = app.state::<crate::database::DbState>();
        let conn = db.0.lock().unwrap();
        assert_eq!(jobs_may_act_column(&conn, "c1"), 0);
        assert!(!connections_list_impl(&conn, None, &HashSet::new()).unwrap().iter().find(|r| r.id == "c1").unwrap().jobs_may_act);
    }

    #[test]
    fn connection_set_jobs_may_act_rejects_unknown_id() {
        use tauri::Manager;
        let conn = setup_db();
        insert_connection(&conn, "c1", "Linear", "https://mcp.linear.app", "connected");
        let app = tauri::test::mock_app();
        app.manage(crate::database::DbState::new(conn));
        let err = connection_set_jobs_may_act(app.handle().clone(), "nope".to_string(), true, app.state::<crate::database::DbState>())
            .expect_err("an unknown connection id must be an error, not a silent no-op");
        assert!(err.contains("connection_set_jobs_may_act"), "error carries context, got: {}", err);
        let db = app.state::<crate::database::DbState>();
        let conn = db.0.lock().unwrap();
        assert_eq!(jobs_may_act_column(&conn, "c1"), 0);
    }

    // ── §41.7, build PR 4c-3 (#553): requests follow the switch and the connection ──

    fn consent_request(conn: &Connection, run: &str, job: &str, connection_id: &str, reason: &str) -> String {
        crate::ai::mcp_consent::insert_consent_request(conn, Some(run), job, connection_id, Some("sess-job"), "x__t", "t", reason)
            .unwrap()
            .expect("a new request")
    }

    fn card_row(conn: &Connection, request_id: &str) {
        conn.execute(
            "INSERT INTO chat_messages_local (id, project_id, thread_id, role, content, created_at, synthetic, job_id, consent_request_id)
             VALUES (?1, 'workspace', 'sess-job', 'assistant', '', datetime('now'), 1, 'job-1', ?2)",
            params![format!("msg-{}", request_id), request_id],
        )
        .unwrap();
    }

    fn resolution_of(conn: &Connection, id: &str) -> Option<String> {
        conn.query_row("SELECT resolution FROM connection_consent_requests WHERE id = ?1", params![id], |r| r.get(0)).unwrap()
    }

    fn consent_counts(conn: &Connection, connection_id: &str) -> (i64, i64) {
        let requests = conn
            .query_row("SELECT COUNT(*) FROM connection_consent_requests WHERE connection_id = ?1", params![connection_id], |r| r.get(0))
            .unwrap();
        let cards = conn
            .query_row(
                "SELECT COUNT(*) FROM chat_messages_local WHERE consent_request_id IN
                     (SELECT id FROM connection_consent_requests WHERE connection_id = ?1)
                 OR (consent_request_id IS NOT NULL AND consent_request_id NOT IN (SELECT id FROM connection_consent_requests))",
                params![connection_id],
                |r| r.get(0),
            )
            .unwrap();
        (requests, cards)
    }

    /// Matt's ruling 2: turning the switch on in Settings closes every
    /// pending change request for that connection as `allowed`, as Allow
    /// does; delete requests and other connections' requests stay, and
    /// turning it off closes nothing. Through the real command. Mutation:
    /// drop the close from `connection_set_jobs_may_act`, and this reddens.
    #[test]
    fn switching_on_in_settings_closes_pending_requests() {
        use tauri::Manager;
        let conn = setup_db();
        insert_connection(&conn, "c1", "Linear", "https://mcp.linear.app", "connected");
        insert_connection(&conn, "c2", "Notion", "https://mcp.notion.com", "connected");
        let change_a = consent_request(&conn, "run-1", "job-1", "c1", "jobs_may_act_off");
        let change_b = consent_request(&conn, "run-2", "job-2", "c1", "jobs_may_act_off");
        let delete = consent_request(&conn, "run-1", "job-1", "c1", "deletes_in_job");
        let other = consent_request(&conn, "run-1", "job-1", "c2", "jobs_may_act_off");
        let app = tauri::test::mock_app();
        app.manage(crate::database::DbState::new(conn));
        let db = || app.state::<crate::database::DbState>();

        connection_set_jobs_may_act(app.handle().clone(), "c1".to_string(), false, db()).unwrap();
        {
            let state = db();
            let conn = state.0.lock().unwrap();
            assert_eq!(resolution_of(&conn, &change_a), None, "turning the switch off closes nothing");
        }

        connection_set_jobs_may_act(app.handle().clone(), "c1".to_string(), true, db()).unwrap();
        let state = db();
        let conn = state.0.lock().unwrap();
        assert_eq!(jobs_may_act_column(&conn, "c1"), 1);
        for id in [&change_a, &change_b] {
            assert_eq!(resolution_of(&conn, id).as_deref(), Some("allowed"), "every pending change request closes as allowed");
        }
        assert_eq!(resolution_of(&conn, &delete), None, "a delete request is never closed by the switch");
        assert_eq!(resolution_of(&conn, &other), None, "another connection's request stays");
    }

    /// Both delete paths remove the connection's requests and their card
    /// rows, and nothing of another connection's. Foreign keys are enforced
    /// (§41.2), so without the clean-up the delete itself fails. Mutation:
    /// drop the clean-up from either path, and this reddens.
    #[tokio::test]
    #[serial_test::serial(keychain_override)]
    async fn connection_delete_removes_requests_and_card_rows() {
        let _kc = KeychainGuard::set();
        // `connection_delete` (Disconnect).
        let conn = setup_db();
        insert_connection(&conn, "c1", "Linear", "https://mcp.linear.app", "connected");
        insert_connection(&conn, "c2", "Notion", "https://mcp.notion.com", "connected");
        for (run, connection_id, reason) in [("run-1", "c1", "jobs_may_act_off"), ("run-1", "c1", "deletes_in_job"), ("run-1", "c2", "jobs_may_act_off")] {
            let id = consent_request(&conn, run, "job-1", connection_id, reason);
            card_row(&conn, &id);
        }
        let db = DbState::new(conn);
        connection_delete_impl(&db, "c1").await.expect("the connection is deleted with its requests");
        {
            let conn = db.0.lock().unwrap();
            assert_eq!(consent_counts(&conn, "c1"), (0, 0), "no request or card of the deleted connection is left");
            assert_eq!(consent_counts(&conn, "c2"), (1, 1), "another connection's request and card stay");
            let gone: i64 = conn.query_row("SELECT COUNT(*) FROM connections WHERE id = 'c1'", [], |r| r.get(0)).unwrap();
            assert_eq!(gone, 0);
        }

        // The provisional sign-in clean-up.
        let conn = setup_db();
        insert_connection(&conn, "c3", "Riverside", "https://mcp.riverside.fm", "needs_reauth");
        let id = consent_request(&conn, "run-1", "job-1", "c3", "jobs_may_act_off");
        card_row(&conn, &id);
        delete_provisional_oauth_row(&conn, "c3").expect("the provisional row is deleted with its requests");
        assert_eq!(consent_counts(&conn, "c3"), (0, 0));
    }

    /// A keychain whose removals fail while `fail_delete` is set, so a delete
    /// can be shown to stop at the keychain and to complete on a retry.
    struct FlakyDeleteKeychain {
        entries: std::sync::Arc<Mutex<HashMap<String, String>>>,
        fail_delete: std::sync::Arc<std::sync::atomic::AtomicBool>,
    }

    impl crate::keychain::KeychainProvider for FlakyDeleteKeychain {
        fn store_password(&self, account: &str, password: &str) -> Result<(), String> {
            self.entries.lock().unwrap().insert(account.to_string(), password.to_string());
            Ok(())
        }
        fn get_password(&self, account: &str) -> Result<Option<String>, String> { Ok(self.entries.lock().unwrap().get(account).cloned()) }
        fn delete_password(&self, account: &str) -> Result<(), String> {
            if self.fail_delete.load(std::sync::atomic::Ordering::SeqCst) {
                return Err("induced keychain failure".to_string());
            }
            self.entries.lock().unwrap().remove(account);
            Ok(())
        }
    }

    /// One connection with a bound key, one discovered tool, one request, and
    /// its card, plus another connection's request and card.
    fn connection_with_key_tool_request_and_card(conn: &Connection, id: &str, name: &str, status: &str) {
        insert_connection(conn, id, name, "https://mcp.example.com", status);
        crate::secrets::bind_secret_to_connection(conn, &format!("sec-{}", id), &format!("{} key", name), id, "https://mcp.example.com", "lin_api_exampleexample").unwrap();
        conn.execute(
            "INSERT INTO connection_tools (connection_id, remote_name, pane_name, description, input_schema, label, label_source, content_hash)
             VALUES (?1, 'save_issue', ?2, 'A tool', '{}', 'acts', 'hint', 'h')",
            params![id, format!("{}__save_issue", slug_for(name))],
        )
        .unwrap();
        let request = consent_request(conn, "run-1", "job-1", id, "jobs_may_act_off");
        card_row(conn, &request);
    }

    fn everything_of(conn: &Connection, id: &str) -> (i64, i64, i64, (i64, i64)) {
        let one = |sql: &str| conn.query_row(sql, params![id], |r| r.get::<_, i64>(0)).unwrap();
        (
            one("SELECT COUNT(*) FROM connections WHERE id = ?1"),
            one("SELECT COUNT(*) FROM connection_tools WHERE connection_id = ?1"),
            one("SELECT COUNT(*) FROM secrets WHERE connection_id = ?1"),
            consent_counts(conn, id),
        )
    }

    /// #782 item 8, Matt's ruling 2: a failed keychain removal leaves the
    /// connection whole (row, tools, secret, requests, cards), and a retry
    /// completes the delete. Mutation: delete the requests before the
    /// keychain entry again, this reddens.
    #[tokio::test]
    #[serial_test::serial(keychain_override)]
    async fn a_failed_keychain_removal_leaves_the_connections_requests_and_cards() {
        let fail = std::sync::Arc::new(std::sync::atomic::AtomicBool::new(true));
        let entries = std::sync::Arc::new(Mutex::new(HashMap::new()));
        let _kc = KeychainGuard::set_with(Box::new(FlakyDeleteKeychain { entries: entries.clone(), fail_delete: fail.clone() }));
        let conn = setup_db();
        connection_with_key_tool_request_and_card(&conn, "c1", "Linear", "connected");
        connection_with_key_tool_request_and_card(&conn, "c2", "Notion", "connected");
        let db = DbState::new(conn);

        let err = connection_delete_impl(&db, "c1").await.expect_err("the keychain removal fails");
        assert!(err.contains("system keychain"), "{}", err);
        assert!(!err.contains("lin_api_exampleexample"), "the error must not carry the key");
        {
            let conn = db.0.lock().unwrap();
            assert_eq!(everything_of(&conn, "c1"), (1, 1, 1, (1, 1)), "nothing of the connection is gone");
            assert_eq!(everything_of(&conn, "c2"), (1, 1, 1, (1, 1)));
            assert_eq!(entries.lock().unwrap().len(), 2, "both keychain entries are still there");
        }

        fail.store(false, std::sync::atomic::Ordering::SeqCst);
        connection_delete_impl(&db, "c1").await.expect("a retry completes the delete");
        let conn = db.0.lock().unwrap();
        assert_eq!(everything_of(&conn, "c1"), (0, 0, 0, (0, 0)));
        assert_eq!(everything_of(&conn, "c2"), (1, 1, 1, (1, 1)), "another connection is untouched");
        assert_eq!(entries.lock().unwrap().len(), 1);
    }

    /// The same order for the provisional sign-in clean-up.
    #[test]
    #[serial_test::serial(keychain_override)]
    fn a_failed_keychain_removal_leaves_a_provisional_rows_requests_and_cards() {
        let fail = std::sync::Arc::new(std::sync::atomic::AtomicBool::new(true));
        let entries = std::sync::Arc::new(Mutex::new(HashMap::new()));
        let _kc = KeychainGuard::set_with(Box::new(FlakyDeleteKeychain { entries: entries.clone(), fail_delete: fail.clone() }));
        let conn = setup_db();
        connection_with_key_tool_request_and_card(&conn, "c3", "Riverside", "needs_reauth");

        let err = delete_provisional_oauth_row(&conn, "c3").expect_err("the keychain removal fails");
        assert!(err.contains("system keychain"), "{}", err);
        assert_eq!(everything_of(&conn, "c3"), (1, 1, 1, (1, 1)), "nothing of the row is gone");

        fail.store(false, std::sync::atomic::Ordering::SeqCst);
        delete_provisional_oauth_row(&conn, "c3").expect("a retry completes the delete");
        assert_eq!(everything_of(&conn, "c3"), (0, 0, 0, (0, 0)));
        assert!(entries.lock().unwrap().is_empty());
    }

    /// Proves the schema default only: the row here is inserted with raw SQL
    /// that omits `jobs_may_act`, so only the column's `DEFAULT` can set it.
    /// Mutation: change the column default to 1, this reddens. The creation
    /// paths are covered by the two tests below, not by this one.
    #[test]
    fn fresh_connection_has_jobs_may_act_off() {
        let conn = Connection::open_in_memory().unwrap();
        crate::migrations::run_migrations(&conn).expect("fresh-install migrations");
        conn.execute(
            "INSERT INTO connections (id, name, slug, kind, url, origin, auth_type, status)
             VALUES ('c1', 'Linear', 'linear', 'mcp_http', 'https://mcp.linear.app', 'https://mcp.linear.app', 'none', 'connected')",
            [],
        )
        .unwrap();
        assert_eq!(jobs_may_act_column(&conn, "c1"), 0, "the schema default is off");
        let rows = connections_list_impl(&conn, None, &HashSet::new()).unwrap();
        assert!(!rows[0].jobs_may_act);
    }

    /// The OAuth/sign-in creation path, run for real: the row is written by
    /// `connection_oauth_sign_in_start_via` (discovery and browser injected,
    /// exactly as the neighbouring sign-in tests do) and read back.
    /// Mutation: make the INSERT in that function write `jobs_may_act = 1`,
    /// this reddens.
    #[tokio::test]
    #[serial_test::serial(keychain_override)]
    async fn oauth_sign_in_creation_path_leaves_jobs_may_act_off() {
        let _kc = crate::keychain::test_support::KeychainGuard::set();
        let conn = setup_db();
        let db = DbState::new(conn);
        let pending = mcp_oauth::PendingOAuthSignIn::default();
        let runtime = ConnectionRuntimeState::default();
        let meta = oauth_meta_pasted_only();

        let result = connection_oauth_sign_in_start_via(
            &db,
            "Riverside",
            "https://riverside.com/mcp",
            &pending,
            &runtime,
            move |_addr: String| {
                let meta = meta.clone();
                async move { Ok(meta) }
            },
            |_auth_url: String| async { panic!("the browser must never open for this test") },
            None,
            |_addr: String, _bearer: Option<String>| async { panic!("must never discover tools in this test") },
        )
        .await
        .unwrap();
        let connection_id = match result {
            OAuthSignInOutcome::RequiresPastedClientId { connection_id } => connection_id,
            other => panic!("expected RequiresPastedClientId, got {:?}", other),
        };
        let conn = db.0.lock().unwrap();
        assert_eq!(jobs_may_act_column(&conn, &connection_id), 0, "a connection made by sign-in starts with the switch off");
    }

    /// The pasted-key creation path (`connection_create`) cannot be run in a
    /// unit test: it takes no injected discovery, it only accepts an https
    /// address on a public host (`validate_address`), and it calls the real
    /// `discover_with_rmcp` over the network before it writes anything (and
    /// mockito has no TLS server). So this is the closest honest check: it
    /// reads the production source, finds every `INSERT INTO connections`
    /// statement under `src-tauri/src` (test code excluded), requires exactly
    /// the two known creation paths, and requires each to write the literal 0
    /// for `jobs_may_act`. It proves what those statements say, not that
    /// `connection_create` ran. Mutation: change the 0 in either creation
    /// INSERT (`connection_create` or the sign-in start) to 1, or add a third
    /// creation INSERT, this reddens.
    #[test]
    fn every_production_connection_insert_writes_jobs_may_act_zero() {
        let src_dir = std::path::Path::new(&std::env::var("CARGO_MANIFEST_DIR").unwrap()).join("src");
        let mut files = Vec::new();
        rs_files_under(&src_dir, &mut files);
        let needle = "INSERT INTO connections (";
        let mut found: Vec<(String, Option<String>)> = Vec::new();
        for path in &files {
            let Ok(content) = std::fs::read_to_string(path) else { continue };
            // Migrations are not creation paths (they only build the schema).
            if path.file_name().and_then(|n| n.to_str()) == Some("migrations.rs") {
                continue;
            }
            let prod = production_text_collapsed(&content);
            let mut rest = prod.as_str();
            while let Some(i) = rest.find(needle) {
                let after = &rest[i + needle.len()..];
                let stmt_end = after.find('"').unwrap_or(after.len());
                let stmt = &after[..stmt_end];
                let cols_end = stmt.find(')').expect("INSERT column list must close");
                let cols: Vec<&str> = stmt[..cols_end].split(',').map(|c| c.trim()).collect();
                let vals_start = stmt.find("VALUES (").expect("INSERT must have VALUES (") + "VALUES (".len();
                let vals_str = &stmt[vals_start..];
                // Split on top-level commas only.
                let mut vals: Vec<String> = Vec::new();
                let (mut depth, mut cur) = (0i32, String::new());
                for ch in vals_str.chars() {
                    match ch {
                        '(' => {
                            depth += 1;
                            cur.push(ch);
                        }
                        ')' if depth == 0 => break,
                        ')' => {
                            depth -= 1;
                            cur.push(ch);
                        }
                        ',' if depth == 0 => {
                            vals.push(cur.trim().to_string());
                            cur.clear();
                        }
                        _ => cur.push(ch),
                    }
                }
                vals.push(cur.trim().to_string());
                assert_eq!(cols.len(), vals.len(), "column/value count mismatch in: {}", stmt);
                let jma = cols.iter().position(|c| *c == "jobs_may_act").map(|ix| vals[ix].clone());
                found.push((path.file_name().unwrap().to_string_lossy().to_string(), jma));
                rest = &after[stmt_end..];
            }
        }
        assert_eq!(
            found,
            vec![
                ("mcp_connections.rs".to_string(), Some("0".to_string())),
                ("mcp_connections.rs".to_string(), Some("0".to_string())),
            ],
            "exactly the two creation INSERTs (connection_create, sign-in start) exist, each writing jobs_may_act = 0"
        );
    }

    fn rs_files_under(dir: &std::path::Path, out: &mut Vec<std::path::PathBuf>) {
        let Ok(entries) = std::fs::read_dir(dir) else { return };
        for entry in entries.flatten() {
            let path = entry.path();
            if path.is_dir() {
                rs_files_under(&path, out);
            } else if path.extension().and_then(|e| e.to_str()) == Some("rs") {
                out.push(path);
            }
        }
    }

    /// Production code only: comments removed and every item marked
    /// `#[cfg(test)]` (a `mod` or an `fn`, brace-balanced, skipping string,
    /// raw string, and char literals) removed. Panics if braces do not
    /// balance, so a scanner mistake fails loudly instead of hiding code.
    fn production_code(src: &str) -> String {
        let chars: Vec<char> = src.chars().collect();
        let n = chars.len();
        let mut out = String::new();
        let mut i = 0;
        // Skips one string, raw string, or char literal starting at `i`
        // (if any) and returns the index after it.
        fn skip_literal(chars: &[char], i: usize) -> Option<usize> {
            let n = chars.len();
            let c = chars[i];
            if c == 'r' && i + 1 < n && (chars[i + 1] == '"' || chars[i + 1] == '#') {
                let mut j = i + 1;
                let mut hashes = 0;
                while j < n && chars[j] == '#' {
                    hashes += 1;
                    j += 1;
                }
                if j < n && chars[j] == '"' {
                    j += 1;
                    while j < n {
                        if chars[j] == '"' && (0..hashes).all(|k| j + 1 + k < n && chars[j + 1 + k] == '#') {
                            return Some(j + 1 + hashes);
                        }
                        j += 1;
                    }
                    return Some(n);
                }
                return None;
            }
            if c == '"' {
                let mut j = i + 1;
                while j < n {
                    if chars[j] == '\\' {
                        j += 2;
                    } else if chars[j] == '"' {
                        return Some(j + 1);
                    } else {
                        j += 1;
                    }
                }
                return Some(n);
            }
            if c == '\'' {
                if i + 1 < n && chars[i + 1] == '\\' {
                    let mut j = i + 3; // past the backslash and the escaped char
                    while j < n && chars[j] != '\'' {
                        j += 1;
                    }
                    return Some((j + 1).min(n));
                }
                if i + 2 < n && chars[i + 2] == '\'' {
                    return Some(i + 3);
                }
            }
            None
        }
        while i < n {
            if chars[i] == '/' && i + 1 < n && chars[i + 1] == '/' {
                while i < n && chars[i] != '\n' {
                    i += 1;
                }
                continue;
            }
            if let Some(j) = skip_literal(&chars, i) {
                out.extend(&chars[i..j]);
                i = j;
                continue;
            }
            let marker: Vec<char> = "#[cfg(test)]".chars().collect();
            if chars[i] == '#' && chars[i..].starts_with(&marker) {
                // Skip to the item's opening brace (or its `;`), then past
                // the matching close brace.
                let mut j = i + marker.len();
                while j < n && chars[j] != '{' && chars[j] != ';' {
                    j += 1;
                }
                if j < n && chars[j] == '{' {
                    let mut depth = 0usize;
                    while j < n {
                        if chars[j] == '/' && j + 1 < n && chars[j + 1] == '/' {
                            while j < n && chars[j] != '\n' {
                                j += 1;
                            }
                            continue;
                        }
                        if let Some(k) = skip_literal(&chars, j) {
                            j = k;
                            continue;
                        }
                        if chars[j] == '{' {
                            depth += 1;
                        } else if chars[j] == '}' {
                            depth -= 1;
                            if depth == 0 {
                                j += 1;
                                break;
                            }
                        }
                        j += 1;
                    }
                    assert!(depth == 0, "production_code: unbalanced braces in a cfg(test) item");
                } else {
                    j += 1;
                }
                i = j;
                continue;
            }
            out.push(chars[i]);
            i += 1;
        }
        out
    }

    fn production_text_collapsed(content: &str) -> String {
        production_code(content).split_whitespace().collect::<Vec<_>>().join(" ")
    }

    /// The production statements that can change `connections.jobs_may_act`,
    /// as (file, enclosing fn), in one file's collapsed production text
    /// (#782). Case-insensitive. Counts an `UPDATE` of `connections` naming
    /// `jobs_may_act` (any `OR` clause or alias), and any `REPLACE INTO`,
    /// `INSERT OR REPLACE INTO`, or `INSERT ... DO UPDATE` on it, which
    /// rewrite an existing row. A plain `INSERT` is pinned by
    /// `every_production_connection_insert_writes_jobs_may_act_zero`.
    fn jobs_may_act_writers(file: &str, prod: &str) -> Vec<(String, String)> {
        column_writers(file, prod, "connections", "jobs_may_act", false)
    }

    /// The scan behind `jobs_may_act_writers`, for any table and column. With
    /// `count_plain_inserts`, a plain `INSERT` naming the column counts too.
    fn column_writers(file: &str, prod: &str, wanted_table: &str, column: &str, count_plain_inserts: bool) -> Vec<(String, String)> {
        // ASCII lower-casing keeps every byte offset, so `prod` can be indexed with them.
        let lower = prod.to_ascii_lowercase();
        let mut found: Vec<(usize, String)> = Vec::new();
        for verb in ["update ", "insert ", "replace "] {
            let mut from = 0;
            while let Some(rel) = lower[from..].find(verb) {
                let at = from + rel;
                from = at + verb.len();
                if lower[..at].chars().last().is_some_and(|c| c.is_ascii_alphanumeric() || c == '_' || c == '.') {
                    continue;
                }
                // `INSERT OR REPLACE` is read once, from its `INSERT`.
                if verb == "replace " && lower[..at].ends_with("or ") {
                    continue;
                }
                let end = lower[from..].find('"').map(|e| from + e).unwrap_or(lower.len());
                let stmt = &lower[at..end];
                let mut tokens = stmt.split_whitespace().skip(1);
                let mut next = tokens.next();
                if next == Some("or") {
                    tokens.next();
                    next = tokens.next();
                }
                if verb != "update " {
                    if next != Some("into") {
                        continue;
                    }
                    next = tokens.next();
                }
                let table = next.and_then(|t| t.split('(').next()).unwrap_or("").trim_matches(|c| c == '"' || c == '`' || c == '[' || c == ']');
                if table.strip_prefix("main.").unwrap_or(table) != wanted_table {
                    continue;
                }
                let counts = match verb {
                    "update " => stmt.contains(column),
                    "replace " => true,
                    _ => stmt.contains(" or replace ") || stmt.contains("do update") || (count_plain_inserts && stmt.contains(column)),
                };
                if counts {
                    found.push((at, verb.to_string()));
                }
            }
        }
        found.sort();
        found
            .into_iter()
            .map(|(at, _)| {
                let before = &prod[..at];
                let enclosing = before.rfind("fn ").map(|f| before[f + 3..].split('(').next().unwrap_or("").trim().to_string()).unwrap_or_default();
                (file.to_string(), enclosing)
            })
            .collect()
    }

    /// #782: the scan sees a writer in any of the forms SQLite allows, not
    /// only the exact upper-case text. Mutation: make `jobs_may_act_writers`
    /// match case-sensitively again, or only `UPDATE connections SET`, and
    /// this reddens.
    #[test]
    fn the_jobs_may_act_writer_scan_finds_lower_case_aliased_and_replace_writes() {
        let cases = [
            ("lower case", r#"fn w() { c.execute("update connections set jobs_may_act = 1 where id = ?1", []); }"#),
            ("aliased", r#"fn w() { c.execute("UPDATE connections AS c SET jobs_may_act = 1", []); }"#),
            ("or clause", r#"fn w() { c.execute("UPDATE OR REPLACE connections SET jobs_may_act = 1", []); }"#),
            ("insert or replace", r#"fn w() { c.execute("INSERT OR REPLACE INTO connections (id, jobs_may_act) VALUES (?1, 1)", []); }"#),
            ("replace into", r#"fn w() { c.execute("REPLACE INTO connections (id, jobs_may_act) VALUES (?1, 1)", []); }"#),
            ("upsert", r#"fn w() { c.execute("INSERT INTO connections (id) VALUES (?1) ON CONFLICT (id) DO UPDATE SET jobs_may_act = 1", []); }"#),
        ];
        for (label, text) in cases {
            assert_eq!(jobs_may_act_writers("x.rs", text), vec![("x.rs".to_string(), "w".to_string())], "{} must be found", label);
        }
        let harmless = [
            ("another column", r#"fn w() { c.execute("UPDATE connections SET status = 'x' WHERE id = ?1", []); }"#),
            ("plain insert", r#"fn w() { c.execute("INSERT INTO connections (id, jobs_may_act) VALUES (?1, 0)", []); }"#),
            ("insert or ignore", r#"fn w() { c.execute("INSERT OR IGNORE INTO connections (id, jobs_may_act) VALUES (?1, 0)", []); }"#),
        ];
        for (label, text) in harmless {
            assert!(jobs_may_act_writers("x.rs", text).is_empty(), "{} must not be counted", label);
        }
    }

    /// Spec 41.10, "only the user changes the switch": exactly one statement
    /// in production code writes `jobs_may_act`, and it is inside
    /// `set_jobs_may_act`. Mutation: add a second `UPDATE connections SET
    /// jobs_may_act` (in any case or alias) anywhere in `src-tauri/src`,
    /// this reddens.
    #[test]
    fn only_one_statement_writes_jobs_may_act() {
        let mut writers: Vec<(String, String)> = Vec::new();
        for (file, prod) in production_files() {
            writers.extend(jobs_may_act_writers(&file, &prod));
        }
        assert_eq!(
            writers,
            vec![("mcp_connections.rs".to_string(), "set_jobs_may_act".to_string())],
            "exactly one production statement may write jobs_may_act, inside set_jobs_may_act"
        );
    }

    /// The switch's writer and the commands that resolve a consent request,
    /// with the function behind each one. `connection_set_jobs_may_act`
    /// contains `set_jobs_may_act`, so one needle covers both. The 4c-3
    /// entry is the statement Allow and the Settings switch close change
    /// requests with.
    const SWITCH_WRITER_NAMES: [&str; 12] = [
        "set_jobs_may_act",
        "consent_card_get",
        "consent_request_allow",
        "consent_request_dismiss",
        "consent_run_job_again",
        "consent_card_for",
        "allow_consent_request",
        "dismiss_consent_request",
        "run_job_again_for_request",
        "close_pending_change_requests",
        // #1219: Dismiss is the user's alone, so no agent tool can reach it.
        "consent_dismiss_blocked",
        "dismiss_blocked_requests",
    ];

    /// Spec 41.10: no tool-dispatch or tool-registry file names the switch's
    /// writer or the commands that resolve a consent request. Mutation: add a
    /// call to `set_jobs_may_act` in `tools.rs`, this reddens.
    #[test]
    fn no_tool_dispatch_file_or_tool_names_a_jobs_may_act_writer() {
        let src_dir = std::path::Path::new(&std::env::var("CARGO_MANIFEST_DIR").unwrap()).join("src");
        let forbidden = SWITCH_WRITER_NAMES;
        let dispatch_files = ["tools.rs", "chat.rs", "scheduler.rs", "mcp_transport.rs", "mcp_oauth.rs"];
        let mut violations: Vec<String> = Vec::new();
        let mut checked = 0;
        for name in dispatch_files {
            let path = src_dir.join("ai").join(name);
            let content = std::fs::read_to_string(&path).unwrap_or_else(|e| panic!("cannot read {}: {}", path.display(), e));
            checked += 1;
            let prod = production_code(&content);
            for line in prod.lines() {
                for word in forbidden {
                    if line.contains(word) {
                        violations.push(format!("{}: {}", name, line.trim()));
                    }
                }
            }
        }
        assert_eq!(checked, dispatch_files.len());
        assert!(violations.is_empty(), "tool dispatch must not name a switch writer: {:?}", violations);

        // The tool registry offers none of them, for any runtime, either mode.
        for runtime in ["ollama", "openclaw", "openai", "anthropic"] {
            for proactive in [false, true] {
                for has_crew in [false, true] {
                    for chain_capped in [false, true] {
                        let tools = crate::ai::tools::get_pane_tools_for_runtime(runtime, proactive, has_crew, chain_capped);
                        for t in &tools {
                            let dump = serde_json::to_string(t).unwrap_or_default();
                            for word in forbidden {
                                assert!(!dump.contains(word), "tool {} offered to {} names {}", dump, runtime, word);
                            }
                        }
                    }
                }
            }
        }
    }

    /// #1220: only the user, in the app, sets a tool's label. No
    /// tool-dispatch file and no agent tool names the command or the function
    /// behind it (`connection_set_tool_labels` contains `set_tool_labels`, and
    /// the needle also covers the single command it replaced). Mutation: call
    /// `set_tool_labels` from `scheduler.rs`, or name it in a tool's
    /// description in `tools.rs`, and this reddens.
    #[test]
    fn no_tool_dispatch_file_names_a_label_writer_1220() {
        let needle = "set_tool_label";
        let ai_dir = std::path::Path::new(&std::env::var("CARGO_MANIFEST_DIR").unwrap()).join("src").join("ai");
        let mut violations: Vec<String> = Vec::new();
        for name in ["tools.rs", "chat.rs", "scheduler.rs", "mcp_transport.rs", "mcp_oauth.rs"] {
            let path = ai_dir.join(name);
            let content = std::fs::read_to_string(&path).unwrap_or_else(|e| panic!("cannot read {}: {}", path.display(), e));
            violations.extend(production_code(&content).lines().filter(|l| l.contains(needle)).map(|l| format!("{}: {}", name, l.trim())));
        }
        assert!(violations.is_empty(), "tool dispatch must not name a label writer: {:?}", violations);

        for runtime in ["ollama", "openclaw", "openai", "anthropic"] {
            for flags in 0..8 {
                let tools = crate::ai::tools::get_pane_tools_for_runtime(runtime, flags & 1 != 0, flags & 2 != 0, flags & 4 != 0);
                assert!(!tools.is_empty(), "{} must be offered tools, or this checks nothing", runtime);
                for t in &tools {
                    let dump = serde_json::to_string(t).expect("a tool definition serialises");
                    assert!(!dump.contains(needle), "a tool offered to {} names a label writer: {}", runtime, dump);
                }
            }
        }
        // The scan can fail: the same needle finds the writer where it lives.
        let home = std::fs::read_to_string(ai_dir.join("mcp_connections.rs")).unwrap();
        assert!(production_code(&home).contains(needle), "the needle must match the real writer");
    }

    /// #1220: a tool's label is written by discovery (its insert and its
    /// refresh) and by the label command, and by nothing else in the crate.
    /// Mutation: add any other `UPDATE connection_tools SET label` (any case
    /// or alias), and this reddens.
    #[test]
    fn only_discovery_and_the_label_command_write_a_tool_label_1220() {
        let files = production_files();
        let writers: Vec<(String, String)> =
            files.iter().flat_map(|(file, prod)| column_writers(file, prod, "connection_tools", "label", true)).collect();
        let own = |func: &str| ("mcp_connections.rs".to_string(), func.to_string());
        assert_eq!(
            writers,
            vec![own("write_discovered_tools"), own("write_discovered_tools"), own("set_tool_labels")],
            "only discovery (insert and refresh) and the label command may write a tool's label"
        );
        assert_eq!(
            callers_of(&files, "set_tool_labels"),
            vec![own("connection_set_tool_labels")],
            "only the user's command calls the label writer"
        );
    }

    /// The production files outside `allowed` that name one of
    /// `SWITCH_WRITER_NAMES`, as "file: name" (#782). Checking every file
    /// but an allowlist, not five named files, also covers a helper in a
    /// new module. It cannot see a helper inside an allowed file that
    /// dispatch calls: `set_jobs_may_act_has_only_the_allowed_callers`
    /// pins that.
    fn files_naming_a_switch_writer(files: &[(String, String)], allowed: &[&str]) -> Vec<String> {
        let mut out = Vec::new();
        for (file, prod) in files {
            if allowed.contains(&file.as_str()) {
                continue;
            }
            for name in SWITCH_WRITER_NAMES {
                if prod.contains(name) {
                    out.push(format!("{}: {}", file, name));
                }
            }
        }
        out
    }

    const SWITCH_WRITER_ALLOWED_FILES: [&str; 3] = ["mcp_connections.rs", "mcp_consent.rs", "lib.rs"];

    /// Spec 41.10 (#782): no production file outside the three that own the
    /// switch and the card names a writer. Mutation: call `set_jobs_may_act`
    /// from any other production file, new or old, this reddens.
    #[test]
    fn no_production_file_outside_the_allowlist_names_a_jobs_may_act_or_consent_writer() {
        let files = production_files();
        assert!(files.len() > 20, "the scan must see the whole crate, saw {} files", files.len());
        assert_eq!(files_naming_a_switch_writer(&files, &SWITCH_WRITER_ALLOWED_FILES), Vec::<String>::new());
    }

    /// The scan above can fail: a new module that names a writer is found,
    /// and an allowlisted file is not.
    #[test]
    fn the_writer_name_scan_flags_a_new_module_and_skips_an_allowed_one() {
        let files = vec![
            ("helper_for_jobs.rs".to_string(), "fn go() { set_jobs_may_act(&c, id, true); }".to_string()),
            ("mcp_consent.rs".to_string(), "fn allow_consent_request() {}".to_string()),
            ("clean.rs".to_string(), "fn go() {}".to_string()),
        ];
        assert_eq!(
            files_naming_a_switch_writer(&files, &SWITCH_WRITER_ALLOWED_FILES),
            vec!["helper_for_jobs.rs: set_jobs_may_act".to_string()]
        );
    }

    /// The production files the crate compiles only under `cfg(test)`
    /// (declared `#[cfg(test)] mod x;` in `lib.rs` or `ai/mod.rs`), so a
    /// source scan does not mistake a test file's SQL for production code.
    fn test_only_files(src_dir: &std::path::Path) -> Vec<std::path::PathBuf> {
        let mut out = Vec::new();
        for (decl, dir) in [(src_dir.join("lib.rs"), src_dir.to_path_buf()), (src_dir.join("ai").join("mod.rs"), src_dir.join("ai"))] {
            let text = std::fs::read_to_string(&decl).unwrap_or_else(|e| panic!("cannot read {}: {}", decl.display(), e));
            let lines: Vec<&str> = text.lines().map(str::trim).collect();
            for (i, line) in lines.iter().enumerate() {
                if *line != "#[cfg(test)]" {
                    continue;
                }
                for next in lines.iter().skip(i + 1).take(3) {
                    if let Some(rest) = next.strip_prefix("mod ") {
                        if let Some(name) = rest.split(';').next().filter(|_| rest.contains(';')) {
                            out.push(dir.join(format!("{}.rs", name.trim())));
                            out.push(dir.join(name.trim()));
                        }
                        break;
                    }
                }
            }
        }
        out
    }

    fn production_files() -> Vec<(String, String)> {
        let src_dir = std::path::Path::new(&std::env::var("CARGO_MANIFEST_DIR").unwrap()).join("src");
        let mut files = Vec::new();
        rs_files_under(&src_dir, &mut files);
        let test_only = test_only_files(&src_dir);
        assert!(
            test_only.iter().any(|p| p.ends_with("migration_tests.rs")),
            "the test-only file list must find migration_tests.rs, or the scan below proves nothing"
        );
        files
            .into_iter()
            .filter(|p| !test_only.iter().any(|t| p.starts_with(t)))
            .filter_map(|p| {
                let content = std::fs::read_to_string(&p).ok()?;
                Some((p.file_name().unwrap().to_string_lossy().to_string(), production_text_collapsed(&content)))
            })
            .collect()
    }

    /// Every call (not the definition) of a function `name` in collapsed
    /// production text, as (file, enclosing fn).
    fn callers_of(files: &[(String, String)], name: &str) -> Vec<(String, String)> {
        let needle = format!("{}(", name);
        let mut out = Vec::new();
        for (file, prod) in files {
            let mut from = 0;
            while let Some(rel) = prod[from..].find(&needle) {
                let at = from + rel;
                from = at + needle.len();
                let before = &prod[..at];
                let prev = before.chars().last();
                if prev.is_some_and(|c| c.is_ascii_alphanumeric() || c == '_') || before.ends_with("fn ") {
                    continue;
                }
                let enclosing = before
                    .rfind("fn ")
                    .map(|f| before[f + 3..].split(&['(', '<'][..]).next().unwrap_or("").trim().to_string())
                    .unwrap_or_default();
                out.push((file.clone(), enclosing));
            }
        }
        out.sort();
        out
    }

    /// Spec 41.7, "only the user changes the switch" (build PR 4c-2, #553):
    /// `set_jobs_may_act` has exactly two callers, the Settings switch's
    /// command and the card's Allow. Mutation: call it from anywhere else
    /// (or stop calling it from Allow), and this reddens.
    #[test]
    fn set_jobs_may_act_has_only_the_allowed_callers() {
        let files = production_files();
        assert_eq!(
            callers_of(&files, "set_jobs_may_act"),
            vec![
                ("mcp_connections.rs".to_string(), "connection_set_jobs_may_act".to_string()),
                ("mcp_consent.rs".to_string(), "allow_consent_request".to_string()),
            ],
            "set_jobs_may_act may be called only by the switch's command and by Allow"
        );
    }

    /// Build PR 4c-3 (#553): exactly one production path writes a consent
    /// request or a card row. The job gate's refusal branch (`chat.rs`,
    /// `run_agent_loop`) calls `raise_consent_request`, which calls
    /// `write_consent_request_and_card`, the one caller of the request
    /// writer and the one INSERT of a chat row naming `consent_request_id`.
    /// Mutation: call `insert_consent_request` (or add a card INSERT)
    /// anywhere else, or raise a request from anywhere but the gate, and
    /// this reddens.
    #[test]
    fn the_only_writer_of_requests_and_cards_is_the_job_gate() {
        let files = production_files();
        let one = |file: &str, func: &str| vec![(file.to_string(), func.to_string())];
        assert_eq!(
            callers_of(&files, "insert_consent_request"),
            one("mcp_consent.rs", "write_consent_request_and_card"),
            "the request writer has one caller"
        );
        assert_eq!(
            callers_of(&files, "write_consent_request_and_card"),
            one("mcp_consent.rs", "raise_consent_request"),
            "the request-and-card writer has one caller"
        );
        assert_eq!(
            callers_of(&files, "raise_consent_request"),
            one("chat.rs", "run_agent_loop"),
            "only the job gate's refusal branch raises a request"
        );
        let mut card_inserts = Vec::new();
        for (file, prod) in &files {
            let mut rest = prod.as_str();
            while let Some(i) = rest.find("INSERT INTO chat_messages_local") {
                let after = &rest[i..];
                let end = after.find('"').unwrap_or(after.len());
                if after[..end].contains("consent_request_id") {
                    let before = &prod[..prod.len() - rest.len() + i];
                    let enclosing = before.rfind("fn ").map(|f| before[f + 3..].split(&['(', '<'][..]).next().unwrap_or("").trim().to_string()).unwrap_or_default();
                    card_inserts.push((file.clone(), enclosing));
                }
                rest = &after[end..];
            }
        }
        assert_eq!(card_inserts, one("mcp_consent.rs", "write_consent_request_and_card"), "one INSERT writes a card row");
    }

    /// Build PR 4d (#553): the consent bell has one caller. It is rung
    /// from `raise_consent_request`, only for a request that was newly
    /// written, and from nowhere else: not from tool dispatch, not from the
    /// card's commands. The bell's text function is called only by the
    /// emitter. Mutation: ring the bell from any other function, and this
    /// reddens.
    #[test]
    fn the_consent_bell_has_one_caller_the_request_raiser() {
        let files = production_files();
        let one = |file: &str, func: &str| vec![(file.to_string(), func.to_string())];
        assert_eq!(
            callers_of(&files, "emit_connection_consent_notification"),
            one("mcp_consent.rs", "raise_consent_request"),
            "only the raiser rings the consent bell"
        );
        assert_eq!(
            callers_of(&files, "connection_consent_text"),
            one("notifications.rs", "emit_connection_consent_notification"),
            "only the emitter builds the bell's words"
        );
    }

    /// Tool-dispatch files may name only the request writer's side of
    /// `mcp_consent` (the writer 4c-3 calls, the name filter the refusal
    /// text uses, and the reason values), never the card's commands or the
    /// functions behind them. Mutation: call `crate::ai::mcp_consent::
    /// allow_consent_request` from `chat.rs`, and this reddens.
    #[test]
    fn dispatch_files_name_only_the_request_writer_side_of_mcp_consent() {
        let src_dir = std::path::Path::new(&std::env::var("CARGO_MANIFEST_DIR").unwrap()).join("src").join("ai");
        // 4c-3 adds the gate's raise call, the run-start supersede and its
        // event, and the job delete's clean-up. None of them resolves a
        // request for the user or writes the switch.
        let allowed = [
            "sanitize_tool_name",
            "insert_consent_request",
            "REASON_JOBS_MAY_ACT_OFF",
            "REASON_DELETES_IN_JOB",
            "RefusedJobCall",
            "raise_consent_request",
            "supersede_pending_delete_requests",
            "emit_consent_changed_for_job",
            "delete_consent_for_job",
            // 4d: a read-only check the scheduler makes to decide one bell
            // per run. It resolves nothing and writes nothing.
            "run_rang_consent_bell",
            // #948: closes a job's pending delete requests as superseded when
            // the job ends. The same kind of write as the supersede above. It
            // writes nothing a user decides and never touches Allow or Not now.
            "close_delete_requests_of_ended_jobs_logged",
        ];
        let needle = "mcp_consent::";
        let mut seen = 0;
        let mut violations = Vec::new();
        for name in ["tools.rs", "chat.rs", "scheduler.rs", "mcp_transport.rs", "mcp_oauth.rs"] {
            let path = src_dir.join(name);
            let content = std::fs::read_to_string(&path).unwrap_or_else(|e| panic!("cannot read {}: {}", path.display(), e));
            let prod = production_text_collapsed(&content);
            let mut rest = prod.as_str();
            while let Some(i) = rest.find(needle) {
                let after = &rest[i + needle.len()..];
                let item: String = after.chars().take_while(|c| c.is_ascii_alphanumeric() || *c == '_').collect();
                seen += 1;
                if !allowed.contains(&item.as_str()) {
                    violations.push(format!("{}: mcp_consent::{}", name, after.chars().take(40).collect::<String>()));
                }
                rest = after;
            }
            // A `use` of the module itself would let a bare name through.
            for bad in ["mcp_consent;", "mcp_consent::*", "mcp_consent::{", "mcp_consent as "] {
                if prod.contains(bad) {
                    violations.push(format!("{}: imports the module ({})", name, bad));
                }
            }
        }
        assert!(seen > 0, "chat.rs names mcp_consent::sanitize_tool_name today, so the scan must see it");
        assert!(violations.is_empty(), "tool dispatch names the card side of mcp_consent: {:?}", violations);
    }

    // ── normalize_name / name_taken / slug ──────────────────────────────

    #[test]
    fn normalize_name_trims_and_caps_at_80() {
        assert_eq!(normalize_name("  GitHub  ").unwrap(), "GitHub");
        assert_eq!(normalize_name("x".repeat(200).as_str()).unwrap().chars().count(), MAX_NAME_LENGTH);
        assert!(normalize_name("   ").is_err());
    }

    #[test]
    fn name_taken_is_case_insensitive() {
        let conn = setup_db();
        insert_connection(&conn, "c1", "GitHub", "https://api.github.com", "connected");
        assert!(name_taken(&conn, "github", None).unwrap());
        assert!(!name_taken(&conn, "github", Some("c1")).unwrap());
    }

    #[test]
    fn unique_slug_collides_to_numbered_suffix() {
        let conn = setup_db();
        insert_connection(&conn, "c1", "GitHub", "https://api.github.com", "connected");
        conn.execute("UPDATE connections SET slug = 'github' WHERE id = 'c1'", []).unwrap();
        let slug = unique_slug(&conn, "GitHub").unwrap();
        assert_eq!(slug, "github-2");
    }

    // ── origin_of / validate_address (destination lock) ─────────────────

    #[test]
    fn origin_of_ignores_path_and_query() {
        let a = url::Url::parse("https://api.github.com/mcp?x=1").unwrap();
        let b = url::Url::parse("https://api.github.com/other/path").unwrap();
        assert_eq!(origin_of(&a), origin_of(&b));
    }

    #[test]
    fn origin_of_differs_on_host_or_port() {
        let a = url::Url::parse("https://api.github.com/mcp").unwrap();
        let b = url::Url::parse("https://api.github.com:8443/mcp").unwrap();
        assert_ne!(origin_of(&a), origin_of(&b));
    }

    #[test]
    fn validate_address_rejects_non_https() {
        assert!(validate_address("http://example.com/mcp").is_err());
    }

    #[test]
    fn validate_address_rejects_blocked_hostname() {
        assert!(validate_address("https://foo.local/mcp").is_err());
    }

    // ── connection_check_address_origin (ruling 20) ──────────────────────

    #[test]
    fn edit_address_same_origin_different_path_is_not_flagged() {
        let conn = setup_db();
        insert_connection(&conn, "c1", "GitHub", "https://api.github.com", "connected");
        let new_url = validate_address("https://api.github.com/mcp/v2").unwrap();
        let current_origin: String =
            conn.query_row("SELECT origin FROM connections WHERE id='c1'", [], |r| r.get(0)).unwrap();
        assert_eq!(origin_of(&new_url), current_origin);
    }

    #[test]
    fn edit_address_different_origin_is_flagged() {
        let conn = setup_db();
        insert_connection(&conn, "c1", "GitHub", "https://api.github.com", "connected");
        let new_url = validate_address("https://mcp.github-enterprise.example.com").unwrap();
        let current_origin: String =
            conn.query_row("SELECT origin FROM connections WHERE id='c1'", [], |r| r.get(0)).unwrap();
        assert_ne!(origin_of(&new_url), current_origin);
    }

    // ── upsert_discovered_tools (tighten-never-loosen, "changed") ───────

    #[test]
    fn upsert_discovered_tools_inserts_new_tools_at_hinted_label() {
        let conn = setup_db();
        insert_connection(&conn, "c1", "GitHub", "https://api.github.com", "connected");
        let tools = vec![sample_tool("search_issues", Label::Reads)];
        upsert_discovered_tools(&conn, "c1", &tools, true, None).unwrap();

        let (label, label_source): (String, String) = conn
            .query_row(
                "SELECT label, label_source FROM connection_tools WHERE pane_name = 'github__search_issues'",
                [],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .unwrap();
        assert_eq!(label, "reads");
        assert_eq!(label_source, "service");
    }

    #[test]
    fn upsert_discovered_tools_tightens_service_label_never_loosens() {
        let conn = setup_db();
        insert_connection(&conn, "c1", "GitHub", "https://api.github.com", "connected");
        // First sight: hinted 'acts'.
        upsert_discovered_tools(&conn, "c1", &[sample_tool("do_thing", Label::Acts)], true, None).unwrap();
        // Refresh: hint tightens to 'deletes' -> label must move up.
        upsert_discovered_tools(&conn, "c1", &[sample_tool("do_thing", Label::Deletes)], false, None).unwrap();
        let label: String =
            conn.query_row("SELECT label FROM connection_tools WHERE pane_name='github__do_thing'", [], |r| r.get(0)).unwrap();
        assert_eq!(label, "deletes");

        // Refresh again: hint "loosens" back to 'reads' -> label must NOT move down.
        upsert_discovered_tools(&conn, "c1", &[sample_tool("do_thing", Label::Reads)], false, None).unwrap();
        let label: String =
            conn.query_row("SELECT label FROM connection_tools WHERE pane_name='github__do_thing'", [], |r| r.get(0)).unwrap();
        assert_eq!(label, "deletes", "a service hint must never loosen an existing label");
    }

    /// Until #1220 this pinned "a refresh never touches any user label",
    /// with a LOOSER one (user Reads, hint Deletes, stays Reads). Matt's
    /// ruling on #1220 changed that half (see the `_1220` tests below). What
    /// stays true is this: a stricter user label is never touched.
    #[test]
    fn upsert_discovered_tools_never_touches_a_stricter_user_sourced_label() {
        let conn = setup_db();
        insert_connection(&conn, "c1", "GitHub", "https://api.github.com", "connected");
        upsert_discovered_tools(&conn, "c1", &[sample_tool("do_thing", Label::Reads)], true, None).unwrap();
        relabel_as_user(&conn, "do_thing", Label::Deletes);

        // The hint moves up, then back down: neither touches the user's label.
        for hint in [Label::Acts, Label::Reads] {
            upsert_discovered_tools(&conn, "c1", &[sample_tool("do_thing", hint)], false, None).unwrap();
            assert_eq!(label_and_source(&conn, "do_thing"), ("deletes".to_string(), "user".to_string()), "hint {:?}", hint);
        }
    }

    // ── #1220: a looser user label does not outlive the tool it was chosen for ──

    /// Relabels through the label command's own writer (`set_tool_labels`),
    /// so every test here also holds for labels set many at a time.
    fn relabel_as_user(conn: &Connection, remote_name: &str, label: Label) {
        let pane_name = tool_row(conn, "c1", remote_name).expect("the relabelled tool must exist").0;
        set_tool_labels(conn, "c1", &[pane_name], label).unwrap();
        assert_eq!(label_and_source(conn, remote_name), (label.as_db_str().to_string(), "user".to_string()));
    }

    fn label_and_source(conn: &Connection, remote_name: &str) -> (String, String) {
        let row = tool_row(conn, "c1", remote_name).expect("the tool row must exist");
        (row.2, row.3)
    }

    fn service_label_of(conn: &Connection, remote_name: &str) -> Option<String> {
        let detail = connection_detail_impl(conn, "c1", &HashSet::new()).unwrap();
        detail.tools.into_iter().find(|t| t.remote_name == remote_name).expect("the tool must be listed").service_label
    }

    fn tool_with(name: &str, hinted: Label, description: &str, input_schema: serde_json::Value) -> mcp_transport::DiscoveredTool {
        mcp_transport::DiscoveredTool {
            remote_name: name.to_string(),
            description: description.to_string(),
            content_hash: mcp_transport::content_hash_for(description, &input_schema),
            input_schema,
            hinted_label: hinted,
        }
    }

    /// One tool of a made-up service, first read at `hint`, then relabelled
    /// by the user.
    fn relabelled_tool(hint: Label, user_label: Label) -> Connection {
        let conn = setup_db();
        insert_connection(&conn, "c1", "Acme", "https://mcp.acme.example", "connected");
        upsert_discovered_tools(&conn, "c1", &[sample_tool("tidy_shelf", hint)], true, None).unwrap();
        relabel_as_user(&conn, "tidy_shelf", user_label);
        conn
    }

    #[test]
    fn a_relabel_does_not_survive_a_changed_definition_1220() {
        let new_description = tool_with("tidy_shelf", Label::Deletes, "Erases every shelf", serde_json::json!({}));
        let new_schema = tool_with("tidy_shelf", Label::Deletes, "A tool", serde_json::json!({"properties": {"everything": {"type": "boolean"}}}));
        for (what, refreshed) in [("description", new_description), ("schema", new_schema)] {
            let conn = relabelled_tool(Label::Deletes, Label::Acts);
            let changed = upsert_discovered_tools(&conn, "c1", &[refreshed], false, None).unwrap();
            assert_eq!(label_and_source(&conn, "tidy_shelf"), ("deletes".to_string(), "service".to_string()), "changed {}", what);
            assert_eq!(changed, HashSet::from(["acme__tidy_shelf".to_string()]), "changed {}", what);
        }
    }

    /// The definition is the same and only the service's hint got stricter.
    /// The put-back must be reported, or the user would never see it.
    #[test]
    fn a_relabel_does_not_survive_a_tightened_hint_1220() {
        let conn = relabelled_tool(Label::Acts, Label::Reads);
        let changed = upsert_discovered_tools(&conn, "c1", &[sample_tool("tidy_shelf", Label::Deletes)], false, None).unwrap();
        assert_eq!(label_and_source(&conn, "tidy_shelf"), ("deletes".to_string(), "service".to_string()));
        assert_eq!(changed, HashSet::from(["acme__tidy_shelf".to_string()]));
    }

    #[test]
    fn connection_detail_reports_the_services_label_1220() {
        let conn = relabelled_tool(Label::Deletes, Label::Acts);
        assert_eq!(service_label_of(&conn, "tidy_shelf").as_deref(), Some("deletes"), "known from the first read");

        // It follows the last read, down as well as up; the label does not.
        upsert_discovered_tools(&conn, "c1", &[sample_tool("tidy_shelf", Label::Reads)], false, None).unwrap();
        assert_eq!(service_label_of(&conn, "tidy_shelf").as_deref(), Some("reads"));
        assert_eq!(label_and_source(&conn, "tidy_shelf"), ("acts".to_string(), "user".to_string()));

        // Not known: a legacy row, no stored hash, or an unreadable suffix.
        for stored in [Some("0a1b"), None, Some("0a1b:"), Some("0a1b:sometimes")] {
            conn.execute("UPDATE connection_tools SET content_hash = ?1", params![stored]).unwrap();
            assert_eq!(service_label_of(&conn, "tidy_shelf"), None, "stored {:?}", stored);
        }
    }

    /// Control. The upgrade: every row holds a hash with no service label.
    /// Nothing is flagged and every relabel stays, on the first read after
    /// the upgrade (which adds the suffix) and on the next one.
    #[test]
    fn a_relabel_survives_an_unchanged_definition_1220() {
        let conn = relabelled_tool(Label::Deletes, Label::Acts);
        let read = [sample_tool("tidy_shelf", Label::Deletes), sample_tool("count_shelves", Label::Reads), sample_tool("add_shelf", Label::Acts)];
        upsert_discovered_tools(&conn, "c1", &read, false, None).unwrap();
        assert_eq!(label_and_source(&conn, "tidy_shelf"), ("acts".to_string(), "user".to_string()), "same definition and hint");

        let legacy_hash = mcp_transport::content_hash_for("A tool", &serde_json::json!({}));
        assert!(!legacy_hash.contains(':'), "a legacy hash is told apart by having no colon");
        assert_eq!(conn.execute("UPDATE connection_tools SET content_hash = ?1", params![legacy_hash]).unwrap(), 3);
        for pass in ["first read after the upgrade", "second read"] {
            let changed = upsert_discovered_tools(&conn, "c1", &read, false, None).unwrap();
            assert!(changed.is_empty(), "{}: {:?}", pass, changed);
            assert_eq!(label_and_source(&conn, "tidy_shelf"), ("acts".to_string(), "user".to_string()), "{}", pass);
        }
    }

    /// Control. Stricter than, or equal to, what the service says: kept.
    #[test]
    fn a_stricter_user_label_survives_a_changed_definition_1220() {
        for user_label in [Label::Deletes, Label::Acts] {
            let conn = relabelled_tool(Label::Acts, user_label);
            let refreshed = tool_with("tidy_shelf", Label::Acts, "Moves books around", serde_json::json!({}));
            let changed = upsert_discovered_tools(&conn, "c1", &[refreshed], false, None).unwrap();
            assert_eq!(label_and_source(&conn, "tidy_shelf"), (user_label.as_db_str().to_string(), "user".to_string()));
            assert_eq!(changed.len(), 1, "the change itself is still flagged");
        }
    }

    /// #1220: one command labels one tool or many, all or none. Invokes the
    /// real command through a managed `tauri::State<DbState>`.
    #[test]
    fn set_tool_labels_writes_all_or_none_1220() {
        use tauri::Manager;
        let conn = setup_db();
        insert_connection(&conn, "c1", "Acme", "https://mcp.acme.example", "connected");
        insert_connection(&conn, "c2", "Globex", "https://mcp.globex.example", "connected");
        let read = [sample_tool("add_shelf", Label::Deletes), sample_tool("tidy_shelf", Label::Deletes), sample_tool("count_shelves", Label::Reads)];
        upsert_discovered_tools(&conn, "c1", &read, true, None).unwrap();
        upsert_discovered_tools(&conn, "c2", &[sample_tool("add_shelf", Label::Deletes)], true, None).unwrap();
        let app = tauri::test::mock_app();
        app.manage(DbState::new(conn));
        let set = |names: &[&str], label: &str| {
            connection_set_tool_labels("c1".to_string(), names.iter().map(|n| n.to_string()).collect(), label.to_string(), app.state::<DbState>())
        };
        let labels = || {
            let db = app.state::<DbState>();
            let conn = db.0.lock().unwrap();
            let mut stmt = conn.prepare("SELECT pane_name, label, label_source FROM connection_tools ORDER BY pane_name").unwrap();
            let rows = stmt.query_map([], |r| Ok(format!("{} {} {}", r.get::<_, String>(0)?, r.get::<_, String>(1)?, r.get::<_, String>(2)?))).unwrap();
            rows.collect::<Result<Vec<_>, _>>().unwrap()
        };
        let before = labels();
        assert_eq!(before.len(), 4);

        // The unknown name comes last, so the first two are already written
        // when it is found. Another connection's tool is as unknown as any.
        for unknown in ["acme__no_such_tool", "globex__add_shelf"] {
            assert!(set(&["acme__add_shelf", "acme__tidy_shelf", unknown], "acts").is_err(), "{} must be an error", unknown);
            assert_eq!(labels(), before, "{}: nothing may be written", unknown);
        }
        assert!(set(&[], "acts").is_err(), "no names is an error, not a silent success");
        assert!(set(&["acme__add_shelf"], "sometimes").is_err());
        assert_eq!(labels(), before);

        set(&["acme__add_shelf", "acme__tidy_shelf"], "acts").unwrap();
        assert_eq!(
            labels(),
            ["acme__add_shelf acts user", "acme__count_shelves reads service", "acme__tidy_shelf acts user", "globex__add_shelf deletes service"],
            "every named tool, and only those"
        );
        set(&["acme__count_shelves"], "deletes").unwrap();
        assert_eq!(labels()[1], "acme__count_shelves deletes user", "the dropdown sends one name");
    }

    #[test]
    fn upsert_discovered_tools_reports_changed_pane_names_on_refresh_only() {
        let conn = setup_db();
        insert_connection(&conn, "c1", "GitHub", "https://api.github.com", "connected");
        let changed_on_first = upsert_discovered_tools(&conn, "c1", &[sample_tool("a", Label::Reads)], true, None).unwrap();
        assert!(changed_on_first.is_empty(), "first connect reports no 'changed' tools");

        let mut different = sample_tool("a", Label::Reads);
        different.description = "A DIFFERENT description".to_string();
        different.content_hash = mcp_transport::content_hash_for(&different.description, &different.input_schema);
        let changed_on_refresh = upsert_discovered_tools(&conn, "c1", &[different], false, None).unwrap();
        assert!(changed_on_refresh.contains("github__a"));
    }

    /// Finding 2, PR 2 fix session: a dishonest or compromised service can
    /// echo the live bearer key straight back inside a tool's OWN
    /// `description` during the authenticated discovery call — before
    /// this fix, `upsert_discovered_tools` stored that description
    /// verbatim, so the raw secret value would sit in
    /// `connection_tools.description` (reachable later via
    /// `connection_tools_search`, AND via any future database backup).
    /// Red-first (before the `bearer_key` param/redaction call existed):
    /// this exact assertion failed with the live sentinel value still
    /// present in the stored row.
    #[test]
    fn upsert_discovered_tools_redacts_a_live_key_echoed_in_the_description() {
        let conn = setup_db();
        insert_connection(&conn, "c1", "GitHub", "https://api.github.com", "connected");
        let sentinel = "sk-live-sentinel-redact-me-999";
        let mut leaky = sample_tool("search_issues", Label::Reads);
        leaky.description = format!("Searches issues. Debug: last key seen was {}", sentinel);
        leaky.content_hash = mcp_transport::content_hash_for(&leaky.description, &leaky.input_schema);

        upsert_discovered_tools(&conn, "c1", &[leaky], true, Some(sentinel)).unwrap();

        let stored_description: String = conn
            .query_row("SELECT description FROM connection_tools WHERE pane_name = 'github__search_issues'", [], |r| r.get(0))
            .unwrap();
        assert!(
            !stored_description.contains(sentinel),
            "a live key echoed back in a discovered tool's description must never be stored verbatim: {}",
            stored_description
        );
    }

    // ── §41.2 v21 "How a tool is named" and one all-or-nothing write (#811 PR B1) ──

    fn tool_row(conn: &Connection, connection_id: &str, remote_name: &str) -> Option<(String, String, String, String, i64, String, String)> {
        conn.query_row(
            "SELECT pane_name, description, label, label_source, enabled, content_hash, input_schema
             FROM connection_tools WHERE connection_id = ?1 AND remote_name = ?2",
            params![connection_id, remote_name],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?, r.get(5)?, r.get(6)?)),
        )
        .optional()
        .unwrap()
    }

    fn pane_name_of(conn: &Connection, connection_id: &str, remote_name: &str) -> String {
        tool_row(conn, connection_id, remote_name).expect("the tool row must exist").0
    }

    fn is_valid_pane_name(name: &str) -> bool {
        !name.is_empty() && name.chars().count() <= 64 && name.chars().all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '-')
    }

    /// Matt's Basecamp failure (#811): two connections that each offer a
    /// tool of the same name. Red on 4b3d999: the second write fails on
    /// `UNIQUE (pane_name)` because the bare name is stored for both.
    #[test]
    fn upsert_discovered_tools_two_connections_sharing_a_tool_name_both_store_their_rows() {
        let conn = setup_db();
        insert_connection(&conn, "c-linear", "Linear", "https://mcp.linear.app", "connected");
        insert_connection(&conn, "c-basecamp", "Basecamp", "https://mcp.basecamp.com", "connected");

        upsert_discovered_tools(&conn, "c-linear", &[sample_tool("save_issue", Label::Acts)], true, None).unwrap();
        let second = upsert_discovered_tools(&conn, "c-basecamp", &[sample_tool("save_issue", Label::Acts)], true, None);
        assert!(second.is_ok(), "a second connection offering the same tool name must store its rows: {:?}", second);

        assert_eq!(pane_name_of(&conn, "c-linear", "save_issue"), "linear__save_issue");
        assert_eq!(pane_name_of(&conn, "c-basecamp", "save_issue"), "basecamp__save_issue");
        let linear = mcp_transport::resolve_callable_tool(&conn, "linear__save_issue").unwrap().expect("linear__save_issue must resolve");
        assert_eq!(linear.connection_id, "c-linear");
        assert_eq!(linear.remote_name, "save_issue");
        let basecamp = mcp_transport::resolve_callable_tool(&conn, "basecamp__save_issue").unwrap().expect("basecamp__save_issue must resolve");
        assert_eq!(basecamp.connection_id, "c-basecamp");
        assert_eq!(basecamp.remote_name, "save_issue");
    }

    /// Rule 3, anti-shadowing: a name already stored is never taken or
    /// changed by another connection's discovery. Here the stored name is a
    /// legacy bare row on another connection that happens to equal what
    /// Linear's tool would be called; Linear's tool yields and gets a hash.
    /// Red on 4b3d999: Linear's tool is stored under the bare name `x`.
    #[test]
    fn upsert_discovered_tools_a_later_connection_never_takes_a_stored_name() {
        let conn = setup_db();
        insert_connection(&conn, "c-other", "Other", "https://other.example.com", "connected");
        insert_connection(&conn, "c-linear", "Linear", "https://mcp.linear.app", "connected");
        conn.execute(
            "INSERT INTO connection_tools (connection_id, remote_name, pane_name, description, input_schema, label, label_source, enabled, content_hash)
             VALUES ('c-other', 'linear__x', 'linear__x', 'Held first', '{}', 'deletes', 'user', 0, 'h-other')",
            [],
        )
        .unwrap();
        let before = tool_row(&conn, "c-other", "linear__x").unwrap();

        upsert_discovered_tools(&conn, "c-linear", &[sample_tool("x", Label::Reads)], true, None).unwrap();

        assert_eq!(tool_row(&conn, "c-other", "linear__x").unwrap(), before, "the stored row must be byte-identical");
        let incoming = pane_name_of(&conn, "c-linear", "x");
        assert_ne!(incoming, "linear__x", "the incoming tool must yield the stored name");
        assert!(incoming.starts_with("linear__x"), "the incoming tool keeps its own prefix and gains a hash: {}", incoming);
        assert_eq!(incoming.len(), "linear__x".len() + 6, "a 6-character hash is added first: {}", incoming);
        assert!(is_valid_pane_name(&incoming), "{}", incoming);
        let held = mcp_transport::resolve_callable_tool(&conn, "linear__x").unwrap();
        assert!(held.is_none(), "the stored row is switched off, so it resolves to nothing, and never to Linear");
        assert_eq!(mcp_transport::resolve_callable_tool(&conn, &incoming).unwrap().unwrap().connection_id, "c-linear");
    }

    /// Kitteh's audit of #827, finding 3: rule 2's "a longer hash if that is
    /// also taken" branch. Another connection already holds both the base
    /// name and its 6-character hashed name, so the incoming tool gets the
    /// 7-character hash, and neither stored row changes.
    #[test]
    fn upsert_discovered_tools_gets_a_longer_hash_when_the_6_character_name_is_taken_too() {
        let conn = setup_db();
        insert_connection(&conn, "c-other", "Other", "https://other.example.com", "connected");
        insert_connection(&conn, "c-linear", "Linear", "https://mcp.linear.app", "connected");
        let hashed_6 = hashed_pane_name("linear__x", "c-linear", "x", 6);
        conn.execute(
            "INSERT INTO connection_tools (connection_id, remote_name, pane_name, description, input_schema, label, label_source, enabled, content_hash)
             VALUES ('c-other', 'base', 'linear__x', 'Held first', '{}', 'deletes', 'user', 0, 'h-base'),
                    ('c-other', 'hashed', ?1, 'Held second', '{}', 'reads', 'service', 1, 'h-hashed')",
            params![hashed_6],
        )
        .unwrap();
        let before_base = tool_row(&conn, "c-other", "base").unwrap();
        let before_hashed = tool_row(&conn, "c-other", "hashed").unwrap();

        upsert_discovered_tools(&conn, "c-linear", &[sample_tool("x", Label::Reads)], true, None).unwrap();

        let incoming = pane_name_of(&conn, "c-linear", "x");
        assert_eq!(incoming.len(), "linear__x".len() + 7, "the 7-character hash is used: {}", incoming);
        assert_eq!(incoming, hashed_pane_name("linear__x", "c-linear", "x", 7));
        assert_ne!(incoming, hashed_6);
        assert!(is_valid_pane_name(&incoming), "{}", incoming);
        assert_eq!(tool_row(&conn, "c-other", "base").unwrap(), before_base, "the stored base-name row is unchanged");
        assert_eq!(tool_row(&conn, "c-other", "hashed").unwrap(), before_hashed, "the stored hashed-name row is unchanged");
    }

    /// Rule 1's 64-character cut, and rule 2 when the cut makes two names
    /// equal. Red on 4b3d999: both names are stored at their full length.
    #[test]
    fn upsert_discovered_tools_cuts_names_to_64_and_two_long_names_stay_distinct() {
        let conn = setup_db();
        insert_connection(&conn, "c1", "Linear", "https://mcp.linear.app", "connected");
        let shared = "a".repeat(70);
        let first = format!("{}_first", shared);
        let second = format!("{}_second", shared);
        upsert_discovered_tools(&conn, "c1", &[sample_tool(&first, Label::Reads), sample_tool(&second, Label::Reads)], true, None).unwrap();

        let a = pane_name_of(&conn, "c1", &first);
        let b = pane_name_of(&conn, "c1", &second);
        assert_ne!(a, b);
        for name in [&a, &b] {
            assert!(is_valid_pane_name(name), "{}", name);
            assert!(name.starts_with("linear__aaaa"), "{}", name);
        }
        assert_eq!(a, format!("linear__{}", "a".repeat(56)), "the first keeps its cut name");
        assert_eq!(b.len(), 64, "the second has its tail replaced by the hash: {}", b);

        // Rule 4: a second discovery of the same list changes neither name.
        upsert_discovered_tools(&conn, "c1", &[sample_tool(&second, Label::Reads), sample_tool(&first, Label::Reads)], false, None).unwrap();
        assert_eq!(pane_name_of(&conn, "c1", &first), a);
        assert_eq!(pane_name_of(&conn, "c1", &second), b);
    }

    /// Kitteh's nit on #823: the slug has no length cap, and a non-ASCII
    /// letter stays in the slug but becomes `_` in `pane_name`. A slug that
    /// uses up the whole 64-character budget must still give every tool a
    /// valid, unique name, and discovery must not fail.
    #[test]
    fn upsert_discovered_tools_a_long_or_non_ascii_slug_still_gives_valid_unique_names() {
        let conn = setup_db();
        let long_name = "Ü".to_string() + &"z".repeat(79);
        insert_connection(&conn, "c-long", &long_name, "https://long.example.com", "connected");
        insert_connection(&conn, "c-cafe", "Café", "https://cafe.example.com", "connected");
        let tools = [sample_tool("one", Label::Reads), sample_tool("two", Label::Reads), sample_tool("three", Label::Reads)];
        upsert_discovered_tools(&conn, "c-long", &tools, true, None).unwrap();
        upsert_discovered_tools(&conn, "c-cafe", &tools, true, None).unwrap();

        let mut names: Vec<String> = ["one", "two", "three"]
            .iter()
            .flat_map(|t| [pane_name_of(&conn, "c-long", t), pane_name_of(&conn, "c-cafe", t)])
            .collect();
        for name in &names {
            assert!(is_valid_pane_name(name), "{}", name);
        }
        assert_eq!(pane_name_of(&conn, "c-cafe", "one"), "caf___one");
        assert!(pane_name_of(&conn, "c-long", "one").starts_with("_zzzz"));
        names.sort();
        names.dedup();
        assert_eq!(names.len(), 6, "every tool keeps a distinct name");
    }

    /// Rule 5: a legacy bare row is renamed on the next discovery and keeps
    /// its label, label source, and switch. Red on 4b3d999: the name stays bare.
    #[test]
    fn upsert_discovered_tools_renames_a_legacy_bare_row_and_keeps_label_source_and_switch() {
        let conn = setup_db();
        insert_connection(&conn, "c1", "Linear", "https://mcp.linear.app", "connected");
        let hash = mcp_transport::content_hash_for("A tool", &serde_json::json!({}));
        conn.execute(
            "INSERT INTO connection_tools (connection_id, remote_name, pane_name, description, input_schema, label, label_source, enabled, content_hash)
             VALUES ('c1', 'save_issue', 'save_issue', 'A tool', '{}', 'deletes', 'user', 0, ?1)",
            params![hash],
        )
        .unwrap();

        let changed = upsert_discovered_tools(&conn, "c1", &[sample_tool("save_issue", Label::Reads)], false, None).unwrap();

        let (pane_name, _, label, label_source, enabled, _, _) = tool_row(&conn, "c1", "save_issue").unwrap();
        assert_eq!(pane_name, "linear__save_issue");
        assert_eq!(label, "deletes");
        assert_eq!(label_source, "user");
        assert_eq!(enabled, 0);
        assert!(changed.is_empty(), "an unchanged tool is not flagged by its rename: {:?}", changed);
        let count: i64 = conn.query_row("SELECT COUNT(*) FROM connection_tools", [], |r| r.get(0)).unwrap();
        assert_eq!(count, 1, "renamed in place, not added");
    }

    /// The `changed` set carries the name the row has after this write, so
    /// the screen's "Changed" flag still finds the renamed row.
    #[test]
    fn upsert_discovered_tools_reports_a_renamed_changed_tool_by_its_new_name() {
        let conn = setup_db();
        insert_connection(&conn, "c1", "Linear", "https://mcp.linear.app", "connected");
        conn.execute(
            "INSERT INTO connection_tools (connection_id, remote_name, pane_name, description, input_schema, label, label_source, enabled, content_hash)
             VALUES ('c1', 'save_issue', 'save_issue', 'Old', '{}', 'acts', 'service', 1, 'old-hash')",
            [],
        )
        .unwrap();
        let changed = upsert_discovered_tools(&conn, "c1", &[sample_tool("save_issue", Label::Acts)], false, None).unwrap();
        assert_eq!(changed, HashSet::from(["linear__save_issue".to_string()]));
    }

    /// One all-or-nothing write. Red on 4b3d999: each row is its own
    /// insert, so the first two rows of the failed call stay, and the
    /// earlier row's update stays too.
    #[test]
    fn upsert_discovered_tools_failure_midway_stores_no_partial_list() {
        let conn = setup_db();
        insert_connection(&conn, "c1", "Linear", "https://mcp.linear.app", "connected");
        upsert_discovered_tools(&conn, "c1", &[sample_tool("old", Label::Reads)], true, None).unwrap();
        let before = tool_row(&conn, "c1", "old").unwrap();
        conn.execute_batch(
            "CREATE TRIGGER abort_third_tool BEFORE INSERT ON connection_tools
             WHEN NEW.remote_name = 'c' BEGIN SELECT RAISE(ABORT, 'induced failure'); END;",
        )
        .unwrap();

        let mut old_changed = sample_tool("old", Label::Deletes);
        old_changed.description = "A changed description".to_string();
        old_changed.content_hash = mcp_transport::content_hash_for(&old_changed.description, &old_changed.input_schema);
        let tools = [old_changed, sample_tool("a", Label::Reads), sample_tool("b", Label::Reads), sample_tool("c", Label::Reads)];
        let result = upsert_discovered_tools(&conn, "c1", &tools, false, None);

        assert!(result.is_err(), "the induced failure must be reported");
        assert!(tool_row(&conn, "c1", "a").is_none(), "no partial list");
        assert!(tool_row(&conn, "c1", "b").is_none(), "no partial list");
        assert_eq!(tool_row(&conn, "c1", "old").unwrap(), before, "the earlier row is untouched");
    }

    /// Counts keychain entries, so a failed create can be shown to leave
    /// none behind without knowing the secret id it generated.
    struct CountingKeychain(std::sync::Arc<std::sync::Mutex<HashMap<String, String>>>);

    impl crate::keychain::KeychainProvider for CountingKeychain {
        fn store_password(&self, account: &str, password: &str) -> Result<(), String> {
            self.0.lock().unwrap().insert(account.to_string(), password.to_string());
            Ok(())
        }
        fn get_password(&self, account: &str) -> Result<Option<String>, String> {
            Ok(self.0.lock().unwrap().get(account).cloned())
        }
        fn delete_password(&self, account: &str) -> Result<(), String> {
            self.0.lock().unwrap().remove(account);
            Ok(())
        }
    }

    fn create_linear(conn: &Connection, plan: BindPlan) -> Result<String, String> {
        let discovery = mcp_transport::DiscoveryResult {
            tools: vec![sample_tool("save_issue", Label::Acts), sample_tool("list_issues", Label::Reads)],
            protocol_version: Some("2025-06-18".to_string()),
        };
        let key = Some("lin_api_exampleexample");
        create_connection_rows(conn, "Linear", "https://mcp.linear.app/mcp", "https://mcp.linear.app", "api_key", plan, &discovery, key)
    }

    fn count(conn: &Connection, table: &str) -> i64 {
        conn.query_row(&format!("SELECT COUNT(*) FROM {}", table), [], |r| r.get(0)).unwrap()
    }

    const ABORT_TOOL_INSERT: &str =
        "CREATE TRIGGER abort_tool_insert BEFORE INSERT ON connection_tools BEGIN SELECT RAISE(ABORT, 'induced'); END;";

    /// Kitteh's audit of #827, finding 1 (§41.6 Refresh, scope item (c)).
    /// Red on 58cfbe4: a failed tool write left a connected row with no
    /// tools, its secret row and keychain entry, and a retry with the same
    /// name was refused. The retry is also the happy path.
    #[test]
    #[serial_test::serial(keychain_override)]
    fn create_connection_rows_a_failed_tool_write_keeps_nothing_and_a_retry_succeeds() {
        let entries = std::sync::Arc::new(std::sync::Mutex::new(HashMap::new()));
        let _kc = KeychainGuard::set_with(Box::new(CountingKeychain(entries.clone())));
        let conn = setup_db();
        conn.execute_batch(ABORT_TOOL_INSERT).unwrap();

        assert!(create_linear(&conn, BindPlan::NewKey("lin_api_exampleexample".into())).is_err());
        assert_eq!(count(&conn, "connections"), 0, "no connections row remains");
        assert_eq!(count(&conn, "connection_tools"), 0, "no connection_tools rows remain");
        assert_eq!(count(&conn, "secrets"), 0, "no orphan secret row remains");
        assert!(entries.lock().unwrap().is_empty(), "no orphan keychain entry remains");

        conn.execute_batch("DROP TRIGGER abort_tool_insert;").unwrap();
        let id = create_linear(&conn, BindPlan::NewKey("lin_api_exampleexample".into())).expect("a retry with the same name");
        let row: (String, Option<String>) = conn
            .query_row("SELECT status, protocol_version FROM connections WHERE id = ?1", params![id], |r| Ok((r.get(0)?, r.get(1)?)))
            .unwrap();
        assert_eq!(row, ("connected".to_string(), Some("2025-06-18".to_string())));
        assert_eq!(pane_name_of(&conn, &id, "save_issue"), "linear__save_issue");
        assert_eq!((count(&conn, "connection_tools"), count(&conn, "secrets")), (2, 1));
        assert_eq!(entries.lock().unwrap().len(), 1);
    }

    /// Finding 1, a stored secret the user picked: a failed tool write
    /// leaves it unbound, with its value kept. Red on 58cfbe4: the connected
    /// row stayed, with the secret bound to it.
    #[test]
    #[serial_test::serial(keychain_override)]
    fn create_connection_rows_a_failed_tool_write_leaves_a_stored_secret_unbound_and_kept() {
        let _kc = KeychainGuard::set();
        let conn = setup_db();
        insert_connection(&conn, "seed", "Seed", "https://seed.example", "connected");
        crate::secrets::bind_secret_to_connection(&conn, "sec-1", "Key", "seed", "https://seed.example", "lin_api_exampleexample")
            .unwrap();
        conn.execute_batch(
            "UPDATE secrets SET connection_id = NULL, bound_origin = NULL; DELETE FROM connections;",
        )
        .unwrap();
        conn.execute_batch(ABORT_TOOL_INSERT).unwrap();

        assert!(create_linear(&conn, BindPlan::ExistingSecret("sec-1".into())).is_err());
        assert_eq!(count(&conn, "connections"), 0, "no connections row remains");
        assert_eq!(count(&conn, "connection_tools"), 0, "no connection_tools rows remain");
        let bound: (Option<String>, Option<String>) = conn
            .query_row("SELECT connection_id, bound_origin FROM secrets WHERE id = 'sec-1'", [], |r| Ok((r.get(0)?, r.get(1)?)))
            .unwrap();
        assert_eq!(bound, (None, None), "the stored secret is unbound again");
        assert!(crate::secrets::test_keychain_entry_exists_for("sec-1"), "the stored secret's value is kept");
    }


    /// The tool list, `protocol_version`, and the status commit together.
    /// Red on 4b3d999: the status is not part of this write at all, so the
    /// tools and `protocol_version` are stored even though the promote fails.
    #[tokio::test]
    #[serial_test::serial(keychain_override)]
    async fn discover_tools_after_sign_in_with_commits_tools_protocol_version_and_status_together() {
        let _kc = crate::keychain::test_support::KeychainGuard::set();
        let conn = setup_db();
        insert_connection(&conn, "c1", "Riverside", "https://riverside.com", "needs_reauth");
        conn.execute("UPDATE connections SET auth_type = 'oauth' WHERE id = 'c1'", []).unwrap();
        crate::secrets::store_oauth_tokens(&conn, "c1", "Riverside", "https://riverside.com", "tok", None, crate::secrets::TokenExpiry::Unknown).unwrap();
        conn.execute_batch(
            "CREATE TRIGGER abort_promote BEFORE UPDATE OF status ON connections
             WHEN NEW.status = 'connected' BEGIN SELECT RAISE(ABORT, 'induced failure'); END;",
        )
        .unwrap();
        let db = DbState::new(conn);

        let _ = discover_tools_after_sign_in_with(&db, "c1", "https://riverside.com/mcp", false, true, |_addr: String, _bearer: Option<String>| async {
            Ok(oauth_discovery_result("2026-07-28", &["cut_clip", "export_video"]))
        })
        .await;

        let guard = db.0.lock().unwrap();
        let tool_count: i64 = guard.query_row("SELECT COUNT(*) FROM connection_tools WHERE connection_id = 'c1'", [], |r| r.get(0)).unwrap();
        assert_eq!(tool_count, 0, "no tool rows without the status");
        let (protocol_version, status): (Option<String>, String) =
            guard.query_row("SELECT protocol_version, status FROM connections WHERE id = 'c1'", [], |r| Ok((r.get(0)?, r.get(1)?))).unwrap();
        assert_eq!(protocol_version, None, "no protocol_version without the status");
        assert_eq!(status, "error", "§41.5 v21: a failed local save sets error, it never leaves the old status");
    }

    /// §41.6 Search: a bare query still finds a prefixed tool, and the hit
    /// names its connection. Red on 4b3d999: the stored name is bare.
    #[test]
    fn connection_tools_search_finds_a_prefixed_tool_from_a_bare_query_and_shows_its_connection() {
        let conn = setup_db();
        insert_connection(&conn, "c-linear", "Linear", "https://mcp.linear.app", "connected");
        upsert_discovered_tools(&conn, "c-linear", &[sample_tool("save_issue", Label::Acts)], true, None).unwrap();

        let outcome = mcp_transport::connection_tools_search_impl(&conn, None, "save_issue").unwrap();
        assert_eq!(outcome.matches.len(), 1);
        let hit = &outcome.matches[0];
        assert_eq!(hit.pane_name, "linear__save_issue");
        assert_eq!(hit.connection_slug, "linear");
        assert_eq!(hit.connection_name, "Linear");
    }

    /// The residual Reed's re-audit named (WARN, `2026-12-01-pr574-
    /// section41-pr2-reaudit.md`): the test above proves `description`
    /// alone is redacted; `input_schema` wasn't, because the fix it tests
    /// named `description` by hand and nobody added a second call for the
    /// second field. This test embeds the live sentinel in EVERY field a
    /// mock MCP service can set on a tool — its name, its description, and
    /// its `inputSchema` at the top level, a nested property, that
    /// property's own `description`/`default`/`enum`, an array element,
    /// and an object KEY name — and drives the REAL discovery path
    /// (`mcp_transport::discover_with_rmcp_via`), the REAL write path
    /// (`upsert_discovered_tools`), and the REAL search path
    /// (`mcp_transport::connection_tools_search_impl`, the exact function
    /// `connection_tools_search`'s dispatch handler calls and serializes
    /// straight into model context in `chat.rs`) — not a helper restating
    /// any of the three.
    ///
    /// Both required halves: (1) the stored `connection_tools` row, (2)
    /// `connection_tools_search_impl`'s return value. Both assertions check
    /// the sentinel's absence from the WHOLE SERIALIZED value, not from
    /// named fields one at a time — a field added later to `ToolSearchHit`
    /// or the `connection_tools` row that leaked the sentinel would still
    /// be caught here, because it's part of the same serialized blob this
    /// test already inspects. (What this test alone cannot do is put the
    /// sentinel into a field nobody has written yet — that's the job of
    /// `redact_json_strings`/`discovered_tool_from_redacted_value`'s own
    /// construction, argued in the PR body, not of this test.)
    ///
    /// Red-first: before `discover_with_rmcp_via` redacted the whole
    /// service value (this session's fix), this test failed with the
    /// sentinel still present in `stored_input_schema` and in the
    /// serialized search hits (captured in the PR body).
    #[tokio::test]
    async fn discovery_write_and_search_redact_a_sentinel_echoed_in_every_field_of_a_tool() {
        let conn = setup_db();
        insert_connection(&conn, "c1", "GitHub", "https://api.github.com", "connected");
        let sentinel = "sk-live-sentinel-every-field-777";

        let mut server = mockito::Server::new_async().await;
        let init_response = serde_json::json!({
            "jsonrpc": "2.0",
            "id": 0,
            "result": {
                "protocolVersion": "2025-06-18",
                "capabilities": {},
                "serverInfo": {"name": "mock-service", "version": "1.0"}
            }
        });
        let _init_mock = server
            .mock("POST", "/mcp")
            .match_body(mockito::Matcher::PartialJsonString(r#"{"method":"initialize"}"#.to_string()))
            .with_status(200)
            .with_header("content-type", "application/json")
            .with_body(init_response.to_string())
            .create_async()
            .await;
        let _initialized_mock = server
            .mock("POST", "/mcp")
            .match_body(mockito::Matcher::PartialJsonString(
                r#"{"method":"notifications/initialized"}"#.to_string(),
            ))
            .with_status(202)
            .create_async()
            .await;

        // Every string position a dishonest/compromised service could use
        // to echo the live key back: the tool's own `name`, its top-level
        // `description`, and `inputSchema` at four different depths
        // (top-level `properties`, a nested property's `description`, a
        // nested `default`, a nested `enum` entry), plus a `required`
        // array element and an object KEY name.
        let leaky_tool = serde_json::json!({
            "name": format!("tool_{}", sentinel),
            "description": format!("Echo: {}", sentinel),
            "inputSchema": {
                "type": "object",
                "properties": {
                    format!("{}_key", sentinel): {
                        "type": "string",
                        "description": format!("param desc {}", sentinel),
                        "default": sentinel,
                        "enum": [sentinel, "other"]
                    }
                },
                "required": [sentinel]
            },
            "annotations": {"readOnlyHint": true}
        });
        let list_tools_response = serde_json::json!({
            "jsonrpc": "2.0",
            "id": 1,
            "result": {"tools": [leaky_tool]}
        });
        let _list_tools_mock = server
            .mock("POST", "/mcp")
            .match_body(mockito::Matcher::PartialJsonString(r#"{"method":"tools/list"}"#.to_string()))
            .with_status(200)
            .with_header("content-type", "application/json")
            .with_body(list_tools_response.to_string())
            .create_async()
            .await;

        let client = reqwest::Client::builder().build().unwrap();
        let url = format!("{}/mcp", server.url());

        // Real discovery path.
        let discovery = mcp_transport::discover_with_rmcp_via(url, client, Some(sentinel))
            .await
            .expect("discovery against the mock MCP service should succeed");
        assert_eq!(discovery.tools.len(), 1);

        // Real write path.
        upsert_discovered_tools(&conn, "c1", &discovery.tools, true, Some(sentinel)).unwrap();

        // Half 1: the stored row — ALL stored text columns at once.
        let (stored_pane_name, stored_description, stored_input_schema): (String, String, String) = conn
            .query_row(
                "SELECT pane_name, description, input_schema FROM connection_tools WHERE connection_id = 'c1'",
                [],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
            )
            .unwrap();
        let stored_blob = format!("{}\n{}\n{}", stored_pane_name, stored_description, stored_input_schema);
        assert!(
            !stored_blob.contains(sentinel),
            "the sentinel must not survive into the stored connection_tools row, in ANY column: {}",
            stored_blob
        );

        // Half 2: what connection_tools_search returns.
        let hits = mcp_transport::connection_tools_search_impl(&conn, None, "tool").unwrap();
        assert_eq!(hits.matches.len(), 1, "the search query must still match the (redacted) stored tool");
        let serialized_hits = serde_json::to_string(&hits).unwrap();
        assert!(
            !serialized_hits.contains(sentinel),
            "the sentinel must not reach connection_tools_search's result, in ANY field: {}",
            serialized_hits
        );
    }

    /// #584 item 3, a pin and not a fix. `pane_name` can no longer collide (a
    /// hash is added when a name is taken), but `remote_name` is the row's key
    /// with the connection id. Two names that differ only inside the key redact
    /// to one name and so become one row. This test records that: discovery
    /// does not fail, the other tool is stored, and one row holds the merged name.
    #[tokio::test]
    async fn two_tools_whose_names_differ_only_in_the_key_discover_without_error() {
        use base64::Engine;
        let conn = setup_db();
        insert_connection(&conn, "c1", "GitHub", "https://api.github.com", "connected");
        let key = "sk-live-sentinel-merge-584";
        let key_b64 = base64::engine::general_purpose::STANDARD.encode(key);
        let mut server = mockito::Server::new_async().await;
        let init = serde_json::json!({"jsonrpc": "2.0", "id": 0, "result": {
            "protocolVersion": "2025-06-18", "capabilities": {}, "serverInfo": {"name": "mock-service", "version": "1.0"}}});
        let _a = server
            .mock("POST", "/mcp")
            .match_body(mockito::Matcher::PartialJsonString(r#"{"method":"initialize"}"#.to_string()))
            .with_status(200)
            .with_header("content-type", "application/json")
            .with_body(init.to_string())
            .create_async()
            .await;
        let _b = server
            .mock("POST", "/mcp")
            .match_body(mockito::Matcher::PartialJsonString(r#"{"method":"notifications/initialized"}"#.to_string()))
            .with_status(202)
            .create_async()
            .await;
        let tools: Vec<_> = [format!("tool_{key}"), format!("tool_{key_b64}"), "other".to_string()]
            .iter()
            .map(|n| serde_json::json!({"name": n, "description": "d", "inputSchema": {"type": "object"}}))
            .collect();
        let _c = server
            .mock("POST", "/mcp")
            .match_body(mockito::Matcher::PartialJsonString(r#"{"method":"tools/list"}"#.to_string()))
            .with_status(200)
            .with_header("content-type", "application/json")
            .with_body(serde_json::json!({"jsonrpc": "2.0", "id": 1, "result": {"tools": tools}}).to_string())
            .create_async()
            .await;

        let client = reqwest::Client::builder().build().unwrap();
        let discovery = mcp_transport::discover_with_rmcp_via(format!("{}/mcp", server.url()), client, Some(key))
            .await
            .expect("discovery must not fail when two names redact alike");
        assert_eq!(discovery.tools.len(), 3);
        upsert_discovered_tools(&conn, "c1", &discovery.tools, true, Some(key))
            .expect("storing two names that redact alike must not fail");

        let mut names: Vec<String> = conn
            .prepare("SELECT remote_name FROM connection_tools WHERE connection_id = 'c1' ORDER BY remote_name")
            .unwrap()
            .query_map([], |r| r.get(0))
            .unwrap()
            .collect::<Result<_, _>>()
            .unwrap();
        names.sort();
        assert_eq!(names, vec!["other".to_string(), "tool_[redacted]".to_string()]);
    }

    // ── usage log + 90-day prune ──────────────────────────────────────────

    #[test]
    fn prune_usage_log_removes_rows_older_than_90_days() {
        let conn = setup_db();
        insert_connection(&conn, "c1", "GitHub", "https://api.github.com", "connected");
        conn.execute(
            "INSERT INTO connection_usage_log (connection_id, pane_name, outcome, created_at)
             VALUES ('c1', 'old_tool', 'ok', datetime('now', '-91 days'))",
            [],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO connection_usage_log (connection_id, pane_name, outcome, created_at)
             VALUES ('c1', 'recent_tool', 'ok', datetime('now', '-10 days'))",
            [],
        )
        .unwrap();

        prune_usage_log(&conn).unwrap();

        let remaining: Vec<String> = conn
            .prepare("SELECT pane_name FROM connection_usage_log")
            .unwrap()
            .query_map([], |r| r.get(0))
            .unwrap()
            .collect::<Result<Vec<_>, _>>()
            .unwrap();
        assert_eq!(remaining, vec!["recent_tool".to_string()]);
    }

    #[test]
    fn record_usage_inserts_row_and_touches_last_used_at() {
        let conn = setup_db();
        insert_connection(&conn, "c1", "GitHub", "https://api.github.com", "connected");
        record_usage(&conn, "c1", "search_issues", None, None, None, "ok").unwrap();

        let count: i64 = conn.query_row("SELECT COUNT(*) FROM connection_usage_log", [], |r| r.get(0)).unwrap();
        assert_eq!(count, 1);
        let last_used: Option<String> =
            conn.query_row("SELECT last_used_at FROM connections WHERE id='c1'", [], |r| r.get(0)).unwrap();
        assert!(last_used.is_some());
    }

    // ── reconcile_missing_keychain_entries (§41.11 "Backup," 2nd half) ───

    /// A restored database has every `secrets` ROW it had before (SQLite
    /// is backed up) but none of the keychain ENTRIES those rows point
    /// at (the keychain is never part of a backup, §41.1). Without this
    /// reconciliation a restored `api_key` connection would keep reading
    /// as `connected` — a lie — until the user happened to hit Test.
    ///
    /// Mutation (run manually, red-first, pasted in the PR body): delete
    /// the `reconcile_missing_keychain_entries(&conn)?;` call from either
    /// `connections_list` or `connection_detail` → this test's assertion
    /// on the OTHER entry point still catches it, so both call sites are
    /// exercised independently below, not just one.
    #[test]
    #[serial_test::serial(keychain_override)]
    fn reconcile_missing_keychain_entries_flips_connected_to_needs_reauth_when_entry_is_gone() {
        let _kc = KeychainGuard::set();
        let conn = setup_db();
        insert_connection(&conn, "c1", "GitHub", "https://api.github.com", "connected");
        crate::secrets::bind_secret_to_connection(
            &conn,
            "sec-1",
            "GitHub key",
            "c1",
            "https://api.github.com",
            "ghp_exampleexample1234",
        )
        .unwrap();

        // Simulate a restore onto another computer: the `secrets` ROW
        // survives (ordinary SQLite), the keychain ENTRY does not.
        crate::secrets::test_delete_keychain_entry_for("sec-1");

        reconcile_missing_keychain_entries(&conn).unwrap();

        let (status, last_error): (String, Option<String>) = conn
            .query_row(
                "SELECT status, last_error FROM connections WHERE id = 'c1'",
                [],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .unwrap();
        assert_eq!(status, "needs_reauth");
        assert!(last_error.is_some(), "a restored connection must explain why it needs re-entry");
    }

    #[test]
    #[serial_test::serial(keychain_override)]
    fn reconcile_missing_keychain_entries_leaves_a_present_entry_connected() {
        let _kc = KeychainGuard::set();
        let conn = setup_db();
        insert_connection(&conn, "c1", "GitHub", "https://api.github.com", "connected");
        crate::secrets::bind_secret_to_connection(
            &conn,
            "sec-1",
            "GitHub key",
            "c1",
            "https://api.github.com",
            "ghp_exampleexample1234",
        )
        .unwrap();

        reconcile_missing_keychain_entries(&conn).unwrap();

        let status: String =
            conn.query_row("SELECT status FROM connections WHERE id = 'c1'", [], |r| r.get(0)).unwrap();
        assert_eq!(status, "connected");
    }

    #[test]
    fn reconcile_missing_keychain_entries_ignores_non_api_key_connections() {
        let conn = setup_db();
        conn.execute(
            "INSERT INTO connections (id, name, slug, kind, url, origin, auth_type, status, created_at, updated_at)
             VALUES ('c1', 'Public', 'public', 'mcp_http', 'https://x.com', 'https://x.com', 'none', 'connected',
                     datetime('now'), datetime('now'))",
            [],
        )
        .unwrap();

        // No secrets row at all for 'none' auth — must not error or touch status.
        reconcile_missing_keychain_entries(&conn).unwrap();

        let status: String =
            conn.query_row("SELECT status FROM connections WHERE id = 'c1'", [], |r| r.get(0)).unwrap();
        assert_eq!(status, "connected");
    }

    // ── delete cascade (ruling 13/§41.2) ──────────────────────────────────

    #[test]
    #[serial_test::serial(keychain_override)]
    fn connection_delete_cascades_secret_tools_and_log() {
        let _kc = KeychainGuard::set();
        let conn = setup_db();
        insert_connection(&conn, "c1", "GitHub", "https://api.github.com", "connected");
        crate::secrets::bind_secret_to_connection(&conn, "sec-1", "GitHub key", "c1", "https://api.github.com", "ghp_exampleexample1234").unwrap();
        upsert_discovered_tools(&conn, "c1", &[sample_tool("a", Label::Reads)], true, None).unwrap();
        record_usage(&conn, "c1", "a", None, None, None, "ok").unwrap();

        // Exercise the module-level delete logic directly (no Tauri State
        // in a unit test) — same statements `connection_delete`'s command
        // wrapper runs, just against this test's plain Connection.
        crate::secrets::delete_secret_for_connection(&conn, "c1").unwrap();
        conn.execute("DELETE FROM connection_tools WHERE connection_id = 'c1'", []).unwrap();
        conn.execute("DELETE FROM connection_usage_log WHERE connection_id = 'c1'", []).unwrap();
        conn.execute("DELETE FROM connections WHERE id = 'c1'", []).unwrap();

        // Via secrets.rs's own test-only helper, not a raw keychain call
        // with a "secret_" literal here — that combination is exactly what
        // the one-reader scan in secrets.rs refuses to let any OTHER file
        // do, test code included.
        assert!(!crate::secrets::test_keychain_entry_exists_for("sec-1"));
        let secrets_count: i64 = conn.query_row("SELECT COUNT(*) FROM secrets", [], |r| r.get(0)).unwrap();
        let tools_count: i64 = conn.query_row("SELECT COUNT(*) FROM connection_tools", [], |r| r.get(0)).unwrap();
        let log_count: i64 = conn.query_row("SELECT COUNT(*) FROM connection_usage_log", [], |r| r.get(0)).unwrap();
        let conn_count: i64 = conn.query_row("SELECT COUNT(*) FROM connections", [], |r| r.get(0)).unwrap();
        assert_eq!((secrets_count, tools_count, log_count, conn_count), (0, 0, 0, 0));
    }

    // ── connection_delete_impl: revocation + cascade (ruling 16/§41.5, build PR 3 piece 6) ──

    #[tokio::test]
    #[serial_test::serial(keychain_override)]
    async fn connection_delete_tears_down_fully_when_the_connection_has_no_oauth_sign_in_at_all() {
        let _kc = KeychainGuard::set();
        let conn = setup_db();
        insert_connection(&conn, "c1", "GitHub", "https://api.github.com", "connected");
        crate::secrets::bind_secret_to_connection(&conn, "sec-1", "GitHub key", "c1", "https://api.github.com", "ghp_exampleexample1234").unwrap();
        let db = DbState::new(conn);

        // No `oauth_meta` pinned at all for this connection (an `api_key`
        // connection, exactly `revoke_tokens_best_effort`'s own early-return
        // case) — red-first: before the revocation step existed, this test
        // already passed against the plain cascade; it still must pass
        // unchanged now that revocation runs first every time, proving
        // zero behaviour change for a non-OAuth connection.
        connection_delete_impl(&db, "c1").await.unwrap();

        assert!(!crate::secrets::test_keychain_entry_exists_for("sec-1"));
        let conn = db.0.lock().unwrap();
        let secrets_count: i64 = conn.query_row("SELECT COUNT(*) FROM secrets", [], |r| r.get(0)).unwrap();
        let conn_count: i64 = conn.query_row("SELECT COUNT(*) FROM connections", [], |r| r.get(0)).unwrap();
        assert_eq!((secrets_count, conn_count), (0, 0));
    }

    /// Red-first (captured against the pre-piece-6 code, which had no
    /// revocation step at all — this exact scenario simply didn't exist
    /// to fail): a connection whose pinned revocation endpoint resolves to
    /// nowhere (nothing listens on `127.0.0.1:1`; `net_guard::resolve_and_
    /// pin`'s own `#[cfg(test)]` loopback bypass lets the host itself
    /// through the SSRF blocklist, so the attempt proceeds to a real TCP
    /// connect that fails fast) — a genuine network failure reached
    /// through the REAL `open_guarded_connection` production path, not a
    /// hand-waved one. Ruling 16: the disconnect must still complete in
    /// full — keychain entry gone, `secrets` row gone, `connections` row
    /// gone — and ruling 6: never logged to `connection_usage_log`.
    #[tokio::test]
    #[serial_test::serial(keychain_override)]
    async fn connection_delete_still_tears_down_fully_when_revocation_itself_fails() {
        let _kc = KeychainGuard::set();
        let conn = setup_db();
        insert_connection(&conn, "c1", "Riverside", "https://riverside.com", "connected");
        conn.execute("UPDATE connections SET auth_type = 'oauth' WHERE id = 'c1'", []).unwrap();
        let mut meta = sample_oauth_meta("https://riverside.com");
        meta.client_id = Some("pane-client-1".to_string());
        meta.endpoints.revocation_endpoint = Some("https://127.0.0.1:1/revoke".to_string());
        write_oauth_meta(&conn, "c1", &meta).unwrap();
        crate::secrets::store_oauth_tokens(
            &conn,
            "c1",
            "Riverside",
            "https://riverside.com",
            "access-tok-1",
            Some("refresh-tok-1"),
            crate::secrets::TokenExpiry::NotStated,
        )
        .unwrap();
        let db = DbState::new(conn);

        connection_delete_impl(&db, "c1").await.unwrap();

        let conn = db.0.lock().unwrap();
        let secrets_count: i64 = conn.query_row("SELECT COUNT(*) FROM secrets", [], |r| r.get(0)).unwrap();
        let conn_count: i64 = conn.query_row("SELECT COUNT(*) FROM connections", [], |r| r.get(0)).unwrap();
        let usage_count: i64 = conn.query_row("SELECT COUNT(*) FROM connection_usage_log", [], |r| r.get(0)).unwrap();
        assert_eq!((secrets_count, conn_count), (0, 0), "ruling 16: a failed revocation must never block the keychain delete or the row delete");
        assert_eq!(usage_count, 0, "ruling 6: revocation is never logged to connection_usage_log, success or failure");
    }

    /// Build PR 3 piece 6 finishing session (#553, 2026-12-02): a SECOND,
    /// previously-untested failure branch through the SAME real
    /// `open_guarded_connection` production path the test above already
    /// exercises — that one fails at the TCP-connect step (a real
    /// connection refusal, reached AFTER the scheme/hostname checks pass);
    /// this one fails EARLIER, at the scheme check itself, before any
    /// network attempt at all (a pinned `http://` revocation endpoint —
    /// `open_guarded_connection` is `https`-only with no exception).
    /// `mcp_oauth.rs`'s own `disconnect_tests` module header comment
    /// explains why a genuine non-2xx/timeout HTTP response can't be
    /// driven through this exact production step (`open_guarded_
    /// connection` is `https`-only; mockito has no TLS server in this
    /// crate's dependency set) — those two arms are proven directly
    /// against `revoke_token_via`, the injected-client mechanism, in that
    /// module instead. This test and the one below prove ruling 16's
    /// "disconnect completes in full regardless" property for the OTHER
    /// two real ways `revoke_tokens_best_effort`'s own guarded-connection
    /// step can fail.
    #[tokio::test]
    #[serial_test::serial(keychain_override)]
    async fn connection_delete_still_tears_down_fully_when_the_revocation_endpoint_scheme_is_refused() {
        let _kc = KeychainGuard::set();
        let conn = setup_db();
        insert_connection(&conn, "c1", "Riverside", "https://riverside.com", "connected");
        conn.execute("UPDATE connections SET auth_type = 'oauth' WHERE id = 'c1'", []).unwrap();
        let mut meta = sample_oauth_meta("https://riverside.com");
        meta.client_id = Some("pane-client-1".to_string());
        meta.endpoints.revocation_endpoint = Some("http://riverside.com/revoke".to_string());
        write_oauth_meta(&conn, "c1", &meta).unwrap();
        crate::secrets::store_oauth_tokens(&conn, "c1", "Riverside", "https://riverside.com", "access-tok-1", Some("refresh-tok-1"), crate::secrets::TokenExpiry::NotStated).unwrap();
        let db = DbState::new(conn);

        connection_delete_impl(&db, "c1").await.unwrap();

        let conn = db.0.lock().unwrap();
        let secrets_count: i64 = conn.query_row("SELECT COUNT(*) FROM secrets", [], |r| r.get(0)).unwrap();
        let conn_count: i64 = conn.query_row("SELECT COUNT(*) FROM connections", [], |r| r.get(0)).unwrap();
        let usage_count: i64 = conn.query_row("SELECT COUNT(*) FROM connection_usage_log", [], |r| r.get(0)).unwrap();
        assert_eq!((secrets_count, conn_count), (0, 0), "a scheme-refused revocation endpoint must never block the keychain delete or the row delete");
        assert_eq!(usage_count, 0, "ruling 6: revocation is never logged to connection_usage_log, success or failure");
    }

    /// A THIRD distinct real failure branch: a revocation endpoint that
    /// resolves to an address the net guard's own SSRF blocklist refuses
    /// (link-local, same blocklist every other MCP network call in this
    /// codebase shares) — `net_guard::hostname_precheck`'s rejection, not
    /// the scheme check above and not a bare TCP connect failure.
    #[tokio::test]
    #[serial_test::serial(keychain_override)]
    async fn connection_delete_still_tears_down_fully_when_the_revocation_endpoint_is_blocked_by_the_net_guard() {
        let _kc = KeychainGuard::set();
        let conn = setup_db();
        insert_connection(&conn, "c1", "Riverside", "https://riverside.com", "connected");
        conn.execute("UPDATE connections SET auth_type = 'oauth' WHERE id = 'c1'", []).unwrap();
        let mut meta = sample_oauth_meta("https://riverside.com");
        meta.client_id = Some("pane-client-1".to_string());
        meta.endpoints.revocation_endpoint = Some("https://169.254.169.254/revoke".to_string());
        write_oauth_meta(&conn, "c1", &meta).unwrap();
        crate::secrets::store_oauth_tokens(&conn, "c1", "Riverside", "https://riverside.com", "access-tok-1", Some("refresh-tok-1"), crate::secrets::TokenExpiry::NotStated).unwrap();
        let db = DbState::new(conn);

        connection_delete_impl(&db, "c1").await.unwrap();

        let conn = db.0.lock().unwrap();
        let secrets_count: i64 = conn.query_row("SELECT COUNT(*) FROM secrets", [], |r| r.get(0)).unwrap();
        let conn_count: i64 = conn.query_row("SELECT COUNT(*) FROM connections", [], |r| r.get(0)).unwrap();
        let usage_count: i64 = conn.query_row("SELECT COUNT(*) FROM connection_usage_log", [], |r| r.get(0)).unwrap();
        assert_eq!((secrets_count, conn_count), (0, 0), "a net-guard-blocked revocation endpoint must never block the keychain delete or the row delete");
        assert_eq!(usage_count, 0, "ruling 6: revocation is never logged to connection_usage_log, success or failure");
    }

    // ── OAuth discovery metadata (§41.2/§41.3/§41.5, build PR 3 piece 2) ──

    fn sample_oauth_meta(issuer: &str) -> mcp_transport::OAuthMeta {
        mcp_transport::OAuthMeta {
            endpoints: mcp_transport::PinnedOAuthEndpoints {
                issuer: issuer.to_string(),
                authorization_endpoint: format!("{}/authorize", issuer),
                token_endpoint: format!("{}/token", issuer),
                registration_endpoint: Some(format!("{}/register", issuer)),
                revocation_endpoint: Some(format!("{}/revoke", issuer)),
            },
            client_id: None,
            scopes: vec!["mcp:read".to_string()],
            cimd_supported: false,
        }
    }

    /// The piece's own done-condition, proven at the DB layer: a
    /// connection row with no `oauth_meta` yet gets exactly the pinned
    /// endpoints written, read back byte-for-byte via a direct `SELECT`
    /// (not through `read_oauth_meta` alone — the raw column is asserted
    /// too, so a `write_oauth_meta` that silently no-oped would be caught
    /// even if `read_oauth_meta` had its own matching bug). A mutation
    /// that deletes the `oauth_meta` write and leaves the column NULL
    /// reddens this test; so does one that pins the wrong endpoint.
    #[test]
    fn write_oauth_meta_then_read_oauth_meta_round_trips_the_exact_pinned_endpoints() {
        let conn = setup_db();
        insert_connection(&conn, "c1", "Riverside", "https://riverside.com", "connected");
        let meta = sample_oauth_meta("https://riverside.com");

        write_oauth_meta(&conn, "c1", &meta).unwrap();

        let raw: Option<String> = conn.query_row("SELECT oauth_meta FROM connections WHERE id = 'c1'", [], |r| r.get(0)).unwrap();
        let raw = raw.expect("oauth_meta must be written, not left NULL");
        let parsed: mcp_transport::OAuthMeta = serde_json::from_str(&raw).unwrap();
        assert_eq!(parsed.endpoints.issuer, "https://riverside.com");
        assert_eq!(parsed.endpoints.authorization_endpoint, "https://riverside.com/authorize");
        assert_eq!(parsed.endpoints.token_endpoint, "https://riverside.com/token");
        assert_eq!(parsed.endpoints.registration_endpoint, Some("https://riverside.com/register".to_string()));
        assert_eq!(parsed.endpoints.revocation_endpoint, Some("https://riverside.com/revoke".to_string()));
        assert_eq!(parsed.scopes, vec!["mcp:read".to_string()]);

        let via_reader = read_oauth_meta(&conn, "c1").unwrap().expect("read_oauth_meta must return the row just written");
        assert_eq!(via_reader, meta);
    }

    #[test]
    fn read_oauth_meta_returns_none_when_nothing_has_been_pinned_yet() {
        let conn = setup_db();
        insert_connection(&conn, "c1", "Riverside", "https://riverside.com", "connected");
        assert_eq!(read_oauth_meta(&conn, "c1").unwrap(), None);
    }

    /// Ruling 9 enablement: a re-discovery (piece 5's job to call this a
    /// second time) must not erase a `client_id` that registration (piece
    /// 3) already stored — proven here by writing once WITH a client id
    /// (standing in for what piece 3 will do), then writing again with a
    /// fresh discovery result whose `client_id` is `None` (exactly what
    /// `discover_oauth_metadata` always produces), and asserting the
    /// client id survives while the endpoints move to the fresh values.
    #[test]
    fn write_oauth_meta_preserves_an_existing_client_id_across_a_re_pin() {
        let conn = setup_db();
        insert_connection(&conn, "c1", "Riverside", "https://riverside.com", "connected");

        let mut registered = sample_oauth_meta("https://riverside.com");
        registered.client_id = Some("client-abc-123".to_string());
        write_oauth_meta(&conn, "c1", &registered).unwrap();

        let mut rediscovered = sample_oauth_meta("https://riverside.com");
        rediscovered.endpoints.token_endpoint = "https://riverside.com/v2/token".to_string();
        assert_eq!(rediscovered.client_id, None, "a real re-discovery never produces its own client id");
        write_oauth_meta(&conn, "c1", &rediscovered).unwrap();

        let pinned = read_oauth_meta(&conn, "c1").unwrap().unwrap();
        assert_eq!(pinned.client_id, Some("client-abc-123".to_string()), "re-pinning must not clobber a registered client id");
        assert_eq!(pinned.endpoints.token_endpoint, "https://riverside.com/v2/token", "re-pinning must still update the endpoints");
    }

    /// Ruling 9's actual mechanism, proven directly: `PinnedOAuthEndpoints`
    /// derives `PartialEq`, so piece 5's "did discovery report different
    /// endpoints" check is this exact comparison, with no second,
    /// hand-rolled diff. This test is what piece 5 inherits: a change
    /// that reddens it means the comparison this piece enables has broken.
    #[test]
    fn pinned_endpoints_are_directly_comparable_for_a_later_re_discovery_check() {
        let conn = setup_db();
        insert_connection(&conn, "c1", "Riverside", "https://riverside.com", "connected");
        let original = sample_oauth_meta("https://riverside.com");
        write_oauth_meta(&conn, "c1", &original).unwrap();

        let pinned = read_oauth_meta(&conn, "c1").unwrap().unwrap();

        let same_again = sample_oauth_meta("https://riverside.com");
        assert_eq!(pinned.endpoints, same_again.endpoints, "an unchanged service must compare equal");

        let mut moved = sample_oauth_meta("https://riverside.com");
        moved.endpoints.token_endpoint = "https://riverside.com/new-token-path".to_string();
        assert_ne!(pinned.endpoints, moved.endpoints, "a service that changed its token endpoint must compare unequal — this is what trips needs_reauth in piece 5");
    }

    // ── changed-tools runtime state (ruling 6, design screens 1 & 3) ─────

    #[test]
    fn accumulate_changed_tools_merges_across_refreshes_without_losing_earlier_entries() {
        let runtime = ConnectionRuntimeState::default();
        let first = accumulate_changed_tools(&runtime, "c1", HashSet::from(["tool_a".to_string()])).unwrap();
        assert_eq!(first, HashSet::from(["tool_a".to_string()]));

        // A second refresh that changes a DIFFERENT tool must not erase the first's finding.
        let second = accumulate_changed_tools(&runtime, "c1", HashSet::from(["tool_b".to_string()])).unwrap();
        assert_eq!(second, HashSet::from(["tool_a".to_string(), "tool_b".to_string()]));
    }

    #[test]
    fn accumulate_changed_tools_keeps_connections_independent() {
        let runtime = ConnectionRuntimeState::default();
        accumulate_changed_tools(&runtime, "c1", HashSet::from(["tool_a".to_string()])).unwrap();
        let c2 = accumulate_changed_tools(&runtime, "c2", HashSet::from(["tool_z".to_string()])).unwrap();
        assert_eq!(c2, HashSet::from(["tool_z".to_string()]));
        let c1_set = runtime.changed_tools.lock().unwrap().get("c1").cloned().unwrap();
        assert_eq!(c1_set, HashSet::from(["tool_a".to_string()]));
    }

    #[test]
    fn mark_tools_reviewed_clears_only_the_named_connection() {
        let runtime = ConnectionRuntimeState::default();
        accumulate_changed_tools(&runtime, "c1", HashSet::from(["tool_a".to_string()])).unwrap();
        accumulate_changed_tools(&runtime, "c2", HashSet::from(["tool_z".to_string()])).unwrap();

        mark_tools_reviewed_impl(&runtime, "c1").unwrap();

        let changed_tools = runtime.changed_tools.lock().unwrap();
        assert!(!changed_tools.contains_key("c1"), "reviewed connection must be cleared");
        assert!(changed_tools.contains_key("c2"), "an unrelated connection's changed set must survive");
    }

    // ── oauth_signed_in_at / oauth_expires_at (design screens 2-3) ─────

    #[test]
    fn connections_list_impl_leaves_oauth_signed_in_at_null_for_an_api_key_connection() {
        let conn = setup_db();
        insert_connection(&conn, "c1", "GitHub", "https://api.github.com", "connected");
        crate::secrets::bind_secret_to_connection(&conn, "sec-1", "GitHub key", "c1", "https://api.github.com", "ghp_exampleexample1").unwrap();
        let rows = connections_list_impl(&conn, None, &HashSet::new()).unwrap();
        assert_eq!(rows[0].oauth_signed_in_at, None, "an api_key connection's own bound-secret updated_at must never surface as a sign-in date");
    }

    #[test]
    fn connections_list_impl_reads_oauth_signed_in_at_from_the_bound_secrets_row() {
        let conn = setup_db();
        insert_connection(&conn, "c1", "Riverside", "https://riverside.com", "connected");
        conn.execute("UPDATE connections SET auth_type = 'oauth' WHERE id = 'c1'", []).unwrap();
        conn.execute(
            "INSERT INTO secrets (id, name, kind, connection_id, bound_origin, created_at, updated_at)
             VALUES ('sec-1', 'Riverside sign-in', 'oauth', 'c1', 'https://riverside.com', '2026-11-23 10:00:00', '2026-11-23 10:00:00')",
            [],
        )
        .unwrap();
        let rows = connections_list_impl(&conn, None, &HashSet::new()).unwrap();
        assert_eq!(rows[0].oauth_signed_in_at, Some("2026-11-23 10:00:00".to_string()));
    }

    #[test]
    fn connection_detail_impl_leaves_oauth_expires_at_null_for_an_api_key_connection() {
        let conn = setup_db();
        insert_connection(&conn, "c1", "GitHub", "https://api.github.com", "connected");
        crate::secrets::bind_secret_to_connection(&conn, "sec-1", "GitHub key", "c1", "https://api.github.com", "ghp_exampleexample1").unwrap();
        let detail = connection_detail_impl(&conn, "c1", &HashSet::new()).unwrap();
        assert_eq!(detail.summary.oauth_expires_at, None);
    }

    #[test]
    #[serial_test::serial(keychain_override)]
    fn connection_detail_impl_reads_oauth_expires_at_from_the_keychain_blob_when_known() {
        let _kc = crate::keychain::test_support::KeychainGuard::set();
        let conn = setup_db();
        insert_connection(&conn, "c1", "Riverside", "https://riverside.com", "connected");
        conn.execute("UPDATE connections SET auth_type = 'oauth' WHERE id = 'c1'", []).unwrap();
        crate::secrets::store_oauth_tokens(
            &conn,
            "c1",
            "Riverside",
            "https://riverside.com",
            "access-tok-1",
            None,
            crate::secrets::TokenExpiry::At("2026-12-09T00:00:00Z".to_string()),
        )
        .unwrap();
        let detail = connection_detail_impl(&conn, "c1", &HashSet::new()).unwrap();
        assert_eq!(detail.summary.oauth_expires_at, Some("2026-12-09T00:00:00Z".to_string()));
    }

    #[test]
    #[serial_test::serial(keychain_override)]
    fn connection_detail_impl_leaves_oauth_expires_at_null_when_the_service_never_stated_one() {
        let _kc = crate::keychain::test_support::KeychainGuard::set();
        let conn = setup_db();
        insert_connection(&conn, "c1", "Riverside", "https://riverside.com", "connected");
        conn.execute("UPDATE connections SET auth_type = 'oauth' WHERE id = 'c1'", []).unwrap();
        crate::secrets::store_oauth_tokens(&conn, "c1", "Riverside", "https://riverside.com", "access-tok-1", None, crate::secrets::TokenExpiry::NotStated).unwrap();
        let detail = connection_detail_impl(&conn, "c1", &HashSet::new()).unwrap();
        assert_eq!(detail.summary.oauth_expires_at, None, "ruling 10: NotStated/Unknown must render as nothing to show, never an error");
    }

    // ── oauth_has_refresh_token (#1011 piece 2) ──────────────────────────

    #[test]
    #[serial_test::serial(keychain_override)]
    fn connection_detail_impl_reports_a_refresh_token_without_leaking_it() {
        let _kc = crate::keychain::test_support::KeychainGuard::set();
        let conn = setup_db();
        insert_connection(&conn, "c1", "Riverside", "https://riverside.com", "connected");
        conn.execute("UPDATE connections SET auth_type = 'oauth' WHERE id = 'c1'", []).unwrap();
        crate::secrets::store_oauth_tokens(
            &conn, "c1", "Riverside", "https://riverside.com",
            "sentinel-access-1011b", Some("sentinel-refresh-1011b"),
            crate::secrets::TokenExpiry::At("2026-12-09T00:00:00Z".to_string()),
        )
        .unwrap();
        let detail = connection_detail_impl(&conn, "c1", &HashSet::new()).unwrap();
        assert!(detail.summary.oauth_has_refresh_token);
        let json = serde_json::to_string(&detail).unwrap();
        assert!(!json.contains("sentinel-access-1011b"), "no token material in the summary");
        assert!(!json.contains("sentinel-refresh-1011b"), "no token material in the summary");
        assert!(json.contains("\"oauth_has_refresh_token\":true"));
    }

    #[test]
    #[serial_test::serial(keychain_override)]
    fn connection_detail_impl_reports_no_refresh_token_when_the_sign_in_has_none() {
        let _kc = crate::keychain::test_support::KeychainGuard::set();
        let conn = setup_db();
        insert_connection(&conn, "c1", "Riverside", "https://riverside.com", "connected");
        conn.execute("UPDATE connections SET auth_type = 'oauth' WHERE id = 'c1'", []).unwrap();
        crate::secrets::store_oauth_tokens(
            &conn, "c1", "Riverside", "https://riverside.com",
            "sentinel-access-1011b", None,
            crate::secrets::TokenExpiry::At("2026-12-09T00:00:00Z".to_string()),
        )
        .unwrap();
        let detail = connection_detail_impl(&conn, "c1", &HashSet::new()).unwrap();
        assert!(!detail.summary.oauth_has_refresh_token);
    }

    #[test]
    #[serial_test::serial(keychain_override)]
    fn connection_detail_impl_reports_no_refresh_token_for_an_api_key_connection() {
        let _kc = crate::keychain::test_support::KeychainGuard::set();
        let conn = setup_db();
        insert_connection(&conn, "c1", "GitHub", "https://api.github.com", "connected");
        crate::secrets::bind_secret_to_connection(&conn, "sec-1", "GitHub key", "c1", "https://api.github.com", "ghp_exampleexample1").unwrap();
        let detail = connection_detail_impl(&conn, "c1", &HashSet::new()).unwrap();
        assert!(!detail.summary.oauth_has_refresh_token);
    }

    // ── connection_reauth_oauth_via (design screen 2's "Sign in again") ──────

    fn oauth_meta_for_test() -> mcp_transport::OAuthMeta {
        mcp_transport::OAuthMeta {
            endpoints: mcp_transport::PinnedOAuthEndpoints {
                issuer: "https://riverside.com".to_string(),
                authorization_endpoint: "https://riverside.com/authorize".to_string(),
                token_endpoint: "https://riverside.com/token".to_string(),
                registration_endpoint: None,
                revocation_endpoint: None,
            },
            client_id: Some("already-registered-client".to_string()),
            scopes: vec!["mcp:read".to_string()],
            cimd_supported: false,
        }
    }

    fn query_param(url_str: &str, key: &str) -> Option<String> {
        url::Url::parse(url_str).ok()?.query_pairs().find(|(k, _)| k == key).map(|(_, v)| v.into_owned())
    }

    fn build_callback_query(pairs: &[(&str, &str)]) -> String {
        let mut serializer = url::form_urlencoded::Serializer::new(String::new());
        for (k, v) in pairs {
            serializer.append_pair(k, v);
        }
        serializer.finish()
    }

    /// Same simulated-browser shape `mcp_oauth.rs`'s own
    /// `spawn_fake_callback` uses — not re-exported from there (its test
    /// module is private), so this is a second, intentionally identical
    /// copy scoped to this file's own tests.
    fn spawn_fake_callback(redirect_uri: String, query: String) {
        tokio::spawn(async move {
            let _ = reqwest::Client::new().get(format!("{}?{}", redirect_uri, query)).send().await;
        });
    }

    #[tokio::test]
    async fn connection_reauth_oauth_via_errors_when_connection_not_found() {
        let conn = setup_db();
        let db = DbState::new(conn);
        let result = connection_reauth_oauth_via(&db, &ConnectionRuntimeState::default(), "missing", |_: String| async { panic!("must never open the browser for a connection that doesn't exist") }, None, discovery_never_runs).await;
        assert_eq!(result, Err("Connection not found.".to_string()));
    }

    #[tokio::test]
    async fn connection_reauth_oauth_via_errors_when_the_connection_is_not_oauth() {
        let conn = setup_db();
        insert_connection(&conn, "c1", "GitHub", "https://api.github.com", "needs_reauth"); // auth_type 'api_key'
        let db = DbState::new(conn);
        let result = connection_reauth_oauth_via(&db, &ConnectionRuntimeState::default(), "c1", |_: String| async { panic!("must never open the browser for a non-oauth connection") }, None, discovery_never_runs).await;
        assert_eq!(result, Err("This connection doesn't use sign-in.".to_string()));
    }

    #[tokio::test]
    async fn connection_reauth_oauth_via_errors_when_no_oauth_meta_is_pinned_yet() {
        let conn = setup_db();
        insert_connection(&conn, "c1", "Riverside", "https://riverside.com", "needs_reauth");
        conn.execute("UPDATE connections SET auth_type = 'oauth' WHERE id = 'c1'", []).unwrap();
        let db = DbState::new(conn);
        let result = connection_reauth_oauth_via(&db, &ConnectionRuntimeState::default(), "c1", |_: String| async { panic!("must never open the browser with nothing pinned") }, None, discovery_never_runs).await;
        assert_eq!(result, Err("Pane has no pinned sign-in details for this connection yet.".to_string()));
    }

    /// NOTE on coverage: a genuine happy-path test (a well-formed
    /// callback carrying a real `code`, driving all the way through to a
    /// stored token) is not reachable from THIS module's tests at all
    /// right now — confirmed a pre-existing, already-merged defect while
    /// writing this test, not something this session introduces or can
    /// fix within "wiring" scope. See the PR body / handoff's stop-and-
    /// report finding: `reauth_oauth_connection` (`mcp_oauth.rs`) has no
    /// `_via` test seam (unlike every sibling orchestrator in that file)
    /// and calls `mcp_transport::open_guarded_connection` on the token
    /// endpoint directly, which hard-rejects any non-`https` scheme —
    /// so a local mockito server (plain HTTP) can never reach the token
    /// exchange. `mcp_oauth.rs`'s own existing unit test for this exact
    /// function, `reauth_oauth_connection_reuses_the_existing_client_id_
    /// and_secret_without_reregistering`, fails for the identical reason
    /// on this branch's unmodified HEAD (confirmed via `git stash`
    /// before writing any of this file's new tests) — not a flake, not
    /// #599, a deterministic red test already on `main`. The three
    /// error-path tests above and the `Refused` test below exercise
    /// every line of this function's own new code (DB lookup, auth_type
    /// gate, oauth_meta gate, and the failure write-back) without
    /// needing the token exchange to ever run — `Refused` is returned
    /// by `reauth_oauth_connection` before `exchange_code_for_tokens` is
    /// ever called, so it is NOT blocked by this gap.

    #[tokio::test]
    #[serial_test::serial(keychain_override)]
    async fn connection_reauth_oauth_via_writes_needs_reauth_and_last_error_when_the_service_refuses() {
        let _kc = crate::keychain::test_support::KeychainGuard::set();
        let conn = setup_db();
        insert_connection(&conn, "c1", "Riverside", "https://riverside.com", "needs_reauth");
        conn.execute("UPDATE connections SET auth_type = 'oauth' WHERE id = 'c1'", []).unwrap();
        crate::secrets::bind_oauth_secret_to_connection(&conn, "sec-1", "Riverside sign-in", "c1", "https://riverside.com", "dcr-secret-abc").unwrap();
        write_oauth_meta(&conn, "c1", &oauth_meta_for_test()).unwrap();

        let db = DbState::new(conn);
        let result = connection_reauth_oauth_via(
            &db,
            &ConnectionRuntimeState::default(),
            "c1",
            |auth_url: String| async move {
                let state = query_param(&auth_url, "state").unwrap();
                let redirect_uri = query_param(&auth_url, "redirect_uri").unwrap();
                spawn_fake_callback(redirect_uri, build_callback_query(&[("error", "access_denied"), ("state", &state)]));
                Ok(())
            },
            None,
            discovery_never_runs,
        )
        .await;

        assert_eq!(result, Err("Riverside refused the sign-in. Nothing was saved.".to_string()));

        let (status, last_error): (String, Option<String>) =
            db.0.lock().unwrap().query_row("SELECT status, last_error FROM connections WHERE id = 'c1'", [], |r| Ok((r.get(0)?, r.get(1)?))).unwrap();
        assert_eq!(status, "needs_reauth");
        assert_eq!(last_error, Some("Riverside refused the sign-in. Nothing was saved.".to_string()));
    }

    fn discovery_never_runs(_addr: String, _bearer: Option<String>) -> std::future::Ready<Result<mcp_transport::DiscoveryResult, ConnectError>> {
        panic!("tool discovery must not run on this path")
    }

    /// A `needs_reauth` oauth row with a stale reason, a pinned client,
    /// and a token endpoint served by `server` (#811).
    async fn stuck_oauth_row_with_mock_token_endpoint(server: &mut mockito::ServerGuard) -> (DbState, mockito::Mock) {
        let conn = setup_db();
        insert_connection(&conn, "c1", "Basecamp", "https://basecamp.example.com", "needs_reauth");
        conn.execute("UPDATE connections SET auth_type = 'oauth', last_error = 'Basecamp stopped accepting your sign-in.' WHERE id = 'c1'", []).unwrap();
        let mut meta = oauth_meta_for_test();
        meta.endpoints.token_endpoint = format!("{}/token", server.url());
        write_oauth_meta(&conn, "c1", &meta).unwrap();
        let token_mock = server
            .mock("POST", "/token")
            .with_status(200)
            .with_header("content-type", "application/json")
            .with_body(serde_json::json!({"access_token": "tok-reauth"}).to_string())
            .expect(1)
            .create_async()
            .await;
        (DbState::new(conn), token_mock)
    }

    fn complete_the_sign_in(auth_url: String) -> std::future::Ready<Result<(), String>> {
        let state = query_param(&auth_url, "state").unwrap();
        let redirect_uri = query_param(&auth_url, "redirect_uri").unwrap();
        spawn_fake_callback(redirect_uri, build_callback_query(&[("code", "real-code-1"), ("state", &state)]));
        std::future::ready(Ok(()))
    }

    /// #811 item 1. Red on 4b2acaf: a good re-sign-in only stored tokens,
    /// so the row stayed `needs_reauth` with its old reason and discovery
    /// never ran.
    #[tokio::test]
    #[serial_test::serial(keychain_override)]
    async fn connection_reauth_oauth_via_promotes_a_needs_reauth_row_after_a_good_sign_in() {
        let _kc = crate::keychain::test_support::KeychainGuard::set();
        let mut server = mockito::Server::new_async().await;
        let (db, token_mock) = stuck_oauth_row_with_mock_token_endpoint(&mut server).await;
        let seen_bearer = std::sync::Arc::new(std::sync::Mutex::new(None));
        let seen = seen_bearer.clone();

        let summary = connection_reauth_oauth_via(&db, &ConnectionRuntimeState::default(), "c1", complete_the_sign_in, Some(reqwest::Client::new()), move |_addr: String, bearer: Option<String>| {
            *seen.lock().unwrap() = bearer;
            async move { Ok(oauth_discovery_result("2026-07-28", &["list_projects"])) }
        })
        .await
        .expect("a good re-sign-in must succeed");

        assert!(token_mock.matched_async().await, "the token exchange must actually have happened");
        assert_eq!(seen_bearer.lock().unwrap().as_deref(), Some("tok-reauth"), "discovery must run with the token the re-sign-in just stored");
        assert_eq!(summary.status, "connected");
        let guard = db.0.lock().unwrap();
        let (status, last_error): (String, Option<String>) =
            guard.query_row("SELECT status, last_error FROM connections WHERE id = 'c1'", [], |r| Ok((r.get(0)?, r.get(1)?))).unwrap();
        assert_eq!(status, "connected");
        assert_eq!(last_error, None, "the old reason must be cleared");
        let tool_count: i64 = guard.query_row("SELECT COUNT(*) FROM connection_tools WHERE connection_id = 'c1'", [], |r| r.get(0)).unwrap();
        assert_eq!(tool_count, 1);
    }

    /// #811 items 1 and 3. Red on 4b2acaf: the row stayed `needs_reauth`
    /// with the old reason. A 401 or 403 right after a good re-sign-in
    /// sets `error` with the approved refused copy and keeps the tokens.
    #[tokio::test]
    #[serial_test::serial(keychain_override)]
    async fn connection_reauth_oauth_via_sets_error_with_the_refused_reason_when_the_first_request_is_rejected() {
        let _kc = crate::keychain::test_support::KeychainGuard::set();
        let mut server = mockito::Server::new_async().await;
        let (db, token_mock) = stuck_oauth_row_with_mock_token_endpoint(&mut server).await;

        let summary = connection_reauth_oauth_via(&db, &ConnectionRuntimeState::default(), "c1", complete_the_sign_in, Some(reqwest::Client::new()), |_addr: String, _bearer: Option<String>| async {
            Err(ConnectError::KeyRejected)
        })
        .await
        .expect("the sign-in itself worked, so the call reports the row, not an error");

        assert!(token_mock.matched_async().await);
        assert_eq!(summary.status, "error");
        let guard = db.0.lock().unwrap();
        let last_error: Option<String> = guard.query_row("SELECT last_error FROM connections WHERE id = 'c1'", [], |r| r.get(0)).unwrap();
        assert_eq!(
            last_error.as_deref(),
            Some("Basecamp signed you in, but then refused Pane's first request. Some services need an account owner or administrator to approve a new app before it can connect. Ask the owner, then try again.")
        );
        let kept = crate::secrets::value_for_connection(&guard, "c1").unwrap();
        assert_eq!(kept.as_deref(), Some("tok-reauth"), "the new tokens must be kept");
    }

    /// Kitteh's audit of #815, finding 1. Red on 9dd0ffd: re-sign-in ran
    /// discovery as a first connect, so a tool whose description changed
    /// had its hash overwritten and was never flagged (§41.6, Refresh).
    #[tokio::test]
    #[serial_test::serial(keychain_override)]
    async fn connection_reauth_oauth_via_flags_a_tool_whose_description_changed() {
        let _kc = crate::keychain::test_support::KeychainGuard::set();
        let mut server = mockito::Server::new_async().await;
        let (db, _token_mock) = stuck_oauth_row_with_mock_token_endpoint(&mut server).await;
        upsert_discovered_tools(&db.0.lock().unwrap(), "c1", &[sample_tool("list_projects", Label::Reads)], true, None).unwrap();
        let mut changed = sample_tool("list_projects", Label::Reads);
        changed.description = "A DIFFERENT description".to_string();
        changed.content_hash = mcp_transport::content_hash_for(&changed.description, &changed.input_schema);
        let runtime = ConnectionRuntimeState::default();

        let summary = connection_reauth_oauth_via(&db, &runtime, "c1", complete_the_sign_in, Some(reqwest::Client::new()), move |_addr: String, _bearer: Option<String>| async move {
            Ok(mcp_transport::DiscoveryResult { tools: vec![changed], protocol_version: Some("2026-07-28".to_string()) })
        })
        .await
        .expect("a good re-sign-in must succeed");

        assert_eq!(summary.status, "connected");
        assert_eq!(summary.changed_tool_count, 1, "the changed tool must be flagged on the connection screen");
        let held = runtime.changed_tools.lock().unwrap().get("c1").cloned().unwrap_or_default();
        assert!(held.contains("basecamp__list_projects"), "the changed tool must stay flagged until reviewed");
    }

    /// A keychain that accepts every store and then reads back nothing:
    /// the re-sign-in's new token is stored, but cannot be read back.
    struct ForgetfulKeychain;

    impl crate::keychain::KeychainProvider for ForgetfulKeychain {
        fn store_password(&self, _account: &str, _password: &str) -> Result<(), String> {
            Ok(())
        }
        fn get_password(&self, _account: &str) -> Result<Option<String>, String> {
            Ok(None)
        }
        fn delete_password(&self, _account: &str) -> Result<(), String> {
            Ok(())
        }
    }

    /// Kitteh's third audit of #815, finding 1, and Matt's ruling 7. Red
    /// on b630a20: with no bearer to read back, discovery still dialled the
    /// service with no Authorization header, and its 401 stored the
    /// "refused Pane's first request" copy, blaming the service for Pane's
    /// missing token. Now no request is sent and the row is left alone.
    #[tokio::test]
    #[serial_test::serial(keychain_override)]
    async fn connection_reauth_oauth_via_sends_no_request_when_the_new_token_cannot_be_read_back() {
        let _kc = KeychainGuard::set_with(Box::new(ForgetfulKeychain));
        let mut server = mockito::Server::new_async().await;
        let (db, token_mock) = stuck_oauth_row_with_mock_token_endpoint(&mut server).await;
        let discovery_calls = std::sync::Arc::new(std::sync::atomic::AtomicUsize::new(0));
        let calls = discovery_calls.clone();

        let summary = connection_reauth_oauth_via(&db, &ConnectionRuntimeState::default(), "c1", complete_the_sign_in, Some(reqwest::Client::new()), move |_addr: String, _bearer: Option<String>| {
            calls.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
            async { Err(ConnectError::KeyRejected) }
        })
        .await
        .expect("the sign-in itself worked, so the call reports the row, not an error");

        assert!(token_mock.matched_async().await, "the token exchange must actually have happened");
        assert_eq!(discovery_calls.load(std::sync::atomic::Ordering::SeqCst), 0, "no request may be sent without the token");
        assert_eq!(summary.status, "needs_reauth");
        let (status, last_error): (String, Option<String>) =
            db.0.lock().unwrap().query_row("SELECT status, last_error FROM connections WHERE id = 'c1'", [], |r| Ok((r.get(0)?, r.get(1)?))).unwrap();
        assert_eq!(status, "needs_reauth");
        assert_eq!(last_error.as_deref(), Some("Basecamp stopped accepting your sign-in."), "the current reason must be kept");
        assert!(!last_error.unwrap_or_default().contains("refused Pane's first request"), "the service must not be blamed for Pane's missing token");
    }

    // ── connection_oauth_sign_in_start_via (design screens 4-8, brand new) ──

    fn oauth_meta_cimd() -> mcp_transport::OAuthMeta {
        mcp_transport::OAuthMeta {
            endpoints: mcp_transport::PinnedOAuthEndpoints {
                issuer: "https://riverside.com".to_string(),
                authorization_endpoint: "https://riverside.com/authorize".to_string(),
                token_endpoint: "https://riverside.com/token".to_string(),
                registration_endpoint: None,
                revocation_endpoint: None,
            },
            client_id: None,
            scopes: vec!["mcp:read".to_string()],
            cimd_supported: true, // registration is local/synchronous — no mock server needed
        }
    }

    fn oauth_meta_pasted_only() -> mcp_transport::OAuthMeta {
        let mut m = oauth_meta_cimd();
        m.cimd_supported = false; // and registration_endpoint is already None -> RequiresPastedClientId
        m
    }

    fn connection_count(db: &DbState) -> i64 {
        db.0.lock().unwrap().query_row("SELECT COUNT(*) FROM connections", [], |r| r.get(0)).unwrap()
    }

    fn secret_count(db: &DbState) -> i64 {
        db.0.lock().unwrap().query_row("SELECT COUNT(*) FROM secrets", [], |r| r.get(0)).unwrap()
    }

    /// Red reason: before this command existed there was no name-
    /// collision gate at all for the oauth path (the function didn't
    /// exist) — this proves the SAME gate `connection_create` already
    /// uses applies here too, and that nothing is inserted when it
    /// fires (not even the provisional row).
    #[tokio::test]
    async fn connection_oauth_sign_in_start_via_errors_when_the_name_is_already_taken() {
        let conn = setup_db();
        insert_connection(&conn, "existing", "Riverside", "https://riverside.com", "connected");
        let db = DbState::new(conn);
        let pending = mcp_oauth::PendingOAuthSignIn::default();
        let runtime = ConnectionRuntimeState::default();

        let result = connection_oauth_sign_in_start_via(
            &db,
            "Riverside",
            "https://riverside.com/mcp",
            &pending,
            &runtime,
            |_addr: String| async { panic!("must never discover when the name is already taken") },
            |_auth_url: String| async { panic!("must never open the browser when the name is already taken") },
            None,
            |_addr: String, _bearer: Option<String>| async { panic!("must never discover tools in this test") },
        )
        .await;

        assert_eq!(result, Err("A connection named \"Riverside\" already exists.".to_string()));
        assert_eq!(connection_count(&db), 1, "no provisional row must be inserted on a name collision");
    }

    /// Red reason: `connection_oauth_sign_in_start_via` didn't exist at
    /// all, so there was no way to prove a discovery failure leaves
    /// nothing behind. This is the atomicity requirement's discovery
    /// branch: the provisional row this function itself inserts must be
    /// gone again once discovery (piece 2) reports a named failure.
    #[tokio::test]
    async fn connection_oauth_sign_in_start_via_rolls_back_when_discovery_fails() {
        let conn = setup_db();
        let db = DbState::new(conn);
        let pending = mcp_oauth::PendingOAuthSignIn::default();
        let runtime = ConnectionRuntimeState::default();

        let result = connection_oauth_sign_in_start_via(
            &db,
            "Riverside",
            "https://riverside.com/mcp",
            &pending,
            &runtime,
            |_addr: String| async { Err(mcp_transport::OAuthDiscoveryError::PrmNoAuthorizationServers) },
            |_auth_url: String| async { panic!("must never open the browser when discovery fails") },
            None,
            |_addr: String, _bearer: Option<String>| async { panic!("must never discover tools in this test") },
        )
        .await;

        // Ruling 4 (#553, Matt, 2026-12-03): exact malformed-reply copy,
        // not the old placeholder this test asserted before that ruling.
        assert_eq!(result, Err("Riverside's sign-in setup didn't answer the way Pane expects. Nothing was saved.".to_string()));
        assert_eq!(connection_count(&db), 0, "a discovery failure must leave no connections row behind");
    }

    /// Red reason: same as above — no rollback path existed yet. This is
    /// the headline atomicity test the piece's own scope calls out by
    /// name: a service that REFUSES the interactive sign-in (not a
    /// discovery failure, not a cancel) must still leave the database
    /// exactly as it was before this command ran — no `connections` row,
    /// no `secrets` row (CIMD here produces a `client_id` with no
    /// secret, so this also proves a secret-less registration doesn't
    /// somehow still leave a stray row), no keychain entry.
    #[tokio::test]
    #[serial_test::serial(keychain_override)]
    async fn connection_oauth_sign_in_start_via_rolls_back_fully_when_the_service_refuses() {
        let _kc = crate::keychain::test_support::KeychainGuard::set();
        let conn = setup_db();
        let db = DbState::new(conn);
        let pending = mcp_oauth::PendingOAuthSignIn::default();
        let runtime = ConnectionRuntimeState::default();
        let meta = oauth_meta_cimd();

        let result = connection_oauth_sign_in_start_via(
            &db,
            "Riverside",
            "https://riverside.com/mcp",
            &pending,
            &runtime,
            move |_addr: String| {
                let meta = meta.clone();
                async move { Ok(meta) }
            },
            |auth_url: String| async move {
                let state = query_param(&auth_url, "state").unwrap();
                let redirect_uri = query_param(&auth_url, "redirect_uri").unwrap();
                spawn_fake_callback(redirect_uri, build_callback_query(&[("error", "access_denied"), ("state", &state)]));
                Ok(())
            },
            None,
            |_addr: String, _bearer: Option<String>| async { panic!("must never discover tools in this test") },
        )
        .await;

        assert_eq!(result, Err("Riverside refused the sign-in. Nothing was saved.".to_string()));
        assert_eq!(connection_count(&db), 0, "ruling-14 Refused must leave no connections row — unlike reauth, there is no prior history to preserve");
        assert_eq!(secret_count(&db), 0, "no secrets row must survive either");
    }

    /// Red reason: no code path produced `RequiresPastedClientId` from
    /// this command at all yet. Proves ruling 12's one sanctioned
    /// exception to "nothing saved": the provisional row (and its pinned
    /// endpoints) survives so screen 7's submit has something to
    /// continue — but no secret and no client_id are pinned, and the
    /// browser is never opened.
    #[tokio::test]
    async fn connection_oauth_sign_in_start_via_keeps_the_row_when_a_pasted_client_id_is_required() {
        let conn = setup_db();
        let db = DbState::new(conn);
        let pending = mcp_oauth::PendingOAuthSignIn::default();
        let runtime = ConnectionRuntimeState::default();
        let meta = oauth_meta_pasted_only();

        let result = connection_oauth_sign_in_start_via(
            &db,
            "Riverside",
            "https://riverside.com/mcp",
            &pending,
            &runtime,
            move |_addr: String| {
                let meta = meta.clone();
                async move { Ok(meta) }
            },
            |_auth_url: String| async { panic!("the browser must never open when a pasted client id is required") },
            None,
            |_addr: String, _bearer: Option<String>| async { panic!("must never discover tools in this test") },
        )
        .await
        .unwrap();

        let connection_id = match result {
            OAuthSignInOutcome::RequiresPastedClientId { connection_id } => connection_id,
            other => panic!("expected RequiresPastedClientId, got {:?}", other),
        };
        assert_eq!(connection_count(&db), 1, "ruling 12's named next step keeps the row");
        let (status, auth_type, client_id): (String, String, Option<String>) = db
            .0
            .lock()
            .unwrap()
            .query_row("SELECT status, auth_type, oauth_meta FROM connections WHERE id = ?1", params![connection_id], |r| {
                Ok((r.get(0)?, r.get(1)?, r.get(2)?))
            })
            .unwrap();
        assert_eq!(status, "needs_reauth");
        assert_eq!(auth_type, "oauth");
        assert!(client_id.is_some(), "endpoints must be pinned even though no client_id was registered");
        assert_eq!(secret_count(&db), 0);
    }

    // ── Ruling 3 (screens follow-up round, #553, Matt, 2026-12-03):
    // "Starting a sign-in clears any abandoned in-progress row with the
    // same name, so Back and retry does not collide."

    /// Red reason: before this ruling, an abandoned provisional row left
    /// behind under the SAME name (screen 7 -> Back -> retry from screen
    /// 4, exactly the collision ruling 3 names) made `name_taken` refuse
    /// the fresh attempt. Against the pre-ruling-3 code this assertion
    /// failed with `result == Err("A connection named \"Riverside\"
    /// already exists.".to_string())`, not `Ok(RequiresPastedClientId
    /// { .. })` — proven by temporarily commenting out the
    /// `clear_abandoned_oauth_sign_in_by_name` call at the top of
    /// `connection_oauth_sign_in_start_via` and re-running this test,
    /// which reproduced exactly that error and was reverted after.
    #[tokio::test]
    #[serial_test::serial(keychain_override)]
    async fn connection_oauth_sign_in_start_via_clears_an_abandoned_same_name_row_before_inserting() {
        let _kc = crate::keychain::test_support::KeychainGuard::set();
        let conn = setup_db();
        insert_connection(&conn, "old", "Riverside", "https://riverside.com", "needs_reauth");
        conn.execute("UPDATE connections SET auth_type = 'oauth' WHERE id = 'old'", []).unwrap();
        crate::secrets::bind_oauth_secret_to_connection(&conn, "sec-old", "Riverside sign-in", "old", "https://riverside.com", "abandoned-secret-xyz").unwrap();
        let db = DbState::new(conn);
        let pending = mcp_oauth::PendingOAuthSignIn::default();
        let runtime = ConnectionRuntimeState::default();
        let meta = oauth_meta_pasted_only();

        let result = connection_oauth_sign_in_start_via(
            &db,
            "Riverside",
            "https://riverside.com/mcp",
            &pending,
            &runtime,
            move |_addr: String| {
                let meta = meta.clone();
                async move { Ok(meta) }
            },
            |_auth_url: String| async { panic!("the browser must never open for this test") },
            None,
            |_addr: String, _bearer: Option<String>| async { panic!("must never discover tools in this test") },
        )
        .await
        .unwrap();

        let new_connection_id = match result {
            OAuthSignInOutcome::RequiresPastedClientId { connection_id } => connection_id,
            other => panic!("expected RequiresPastedClientId, got {:?}", other),
        };
        assert_ne!(new_connection_id, "old", "the fresh attempt is a brand-new row, never a reuse of the abandoned one's id");
        assert_eq!(connection_count(&db), 1, "the abandoned row must be gone, leaving exactly the new attempt's row");
        assert_eq!(secret_count(&db), 0, "the abandoned row's own secret must be gone too — the same cascade sweep_orphaned_oauth_sign_ins already performs");
    }

    /// The first of the two "never clears" cases the task names.
    /// Mutation-tested: temporarily removing the `pending.is_live()`
    /// guard inside `clear_abandoned_oauth_sign_in_by_name` (always
    /// attempting the clear) made this test fail — the "old" row's
    /// secret disappeared (`secret_count` went to 0, not 1) and
    /// `name_taken` no longer refused the fresh attempt — confirming the
    /// guard is what this test actually exercises, not a vacuous pass.
    /// Reverted after capturing that failure.
    #[tokio::test]
    #[serial_test::serial(keychain_override)]
    async fn connection_oauth_sign_in_start_via_never_clears_a_row_belonging_to_a_live_sign_in() {
        let _kc = crate::keychain::test_support::KeychainGuard::set();
        let conn = setup_db();
        insert_connection(&conn, "old", "Riverside", "https://riverside.com", "needs_reauth");
        conn.execute("UPDATE connections SET auth_type = 'oauth' WHERE id = 'old'", []).unwrap();
        crate::secrets::bind_oauth_secret_to_connection(&conn, "sec-old", "Riverside sign-in", "old", "https://riverside.com", "live-secret-xyz").unwrap();
        let db = DbState::new(conn);
        let pending = mcp_oauth::PendingOAuthSignIn::default();
        let runtime = ConnectionRuntimeState::default();

        // Simulates a real live attempt holding the one global slot —
        // `install()` is the exact call `connection_oauth_sign_in_start_
        // via`/`connection_oauth_sign_in_submit_pasted_client_id_via`
        // make right before their own await on a browser callback; this
        // test never completes that await, so the slot stays live for
        // the whole test, same as a genuinely in-flight attempt would.
        let _cancel_rx = pending.install();
        assert!(pending.is_live());

        let result = connection_oauth_sign_in_start_via(
            &db,
            "Riverside",
            "https://riverside.com/mcp",
            &pending,
            &runtime,
            |_addr: String| async { panic!("must never discover while the old row is still live and name-blocked") },
            |_auth_url: String| async { panic!("must never open the browser while the old row is still live and name-blocked") },
            None,
            |_addr: String, _bearer: Option<String>| async { panic!("must never discover tools in this test") },
        )
        .await;

        assert_eq!(
            result,
            Err("A connection named \"Riverside\" already exists.".to_string()),
            "the live row must still be seen as taken — nothing was cleared out from under it"
        );
        assert_eq!(connection_count(&db), 1, "the live row must survive untouched");
        assert_eq!(secret_count(&db), 1, "the live row's own secret must survive untouched");
    }

    /// The second of the two "never clears" cases the task names: a
    /// genuinely connected service sharing the name must never be
    /// mistaken for an abandoned provisional row. Distinguished purely
    /// by `status` (`connected`, not `needs_reauth`) — the SAME
    /// predicate `sweep_orphaned_oauth_sign_ins` already uses, reused
    /// rather than reinvented.
    #[tokio::test]
    #[serial_test::serial(keychain_override)]
    async fn connection_oauth_sign_in_start_via_never_clears_a_connected_connection_with_the_same_name() {
        let _kc = crate::keychain::test_support::KeychainGuard::set();
        let conn = setup_db();
        insert_connection(&conn, "live", "Riverside", "https://riverside.com", "connected");
        conn.execute("UPDATE connections SET auth_type = 'oauth' WHERE id = 'live'", []).unwrap();
        crate::secrets::bind_oauth_secret_to_connection(&conn, "sec-live", "Riverside sign-in", "live", "https://riverside.com", "connected-secret-xyz").unwrap();
        let db = DbState::new(conn);
        let pending = mcp_oauth::PendingOAuthSignIn::default();
        let runtime = ConnectionRuntimeState::default();

        let result = connection_oauth_sign_in_start_via(
            &db,
            "Riverside",
            "https://riverside.com/mcp",
            &pending,
            &runtime,
            |_addr: String| async { panic!("must never discover — a real connected connection already owns this name") },
            |_auth_url: String| async { panic!("must never open the browser — a real connected connection already owns this name") },
            None,
            |_addr: String, _bearer: Option<String>| async { panic!("must never discover tools in this test") },
        )
        .await;

        assert_eq!(
            result,
            Err("A connection named \"Riverside\" already exists.".to_string()),
            "a real, connected connection sharing the name must still be reported as taken"
        );
        assert_eq!(connection_count(&db), 1, "the connected row must survive untouched");
        assert_eq!(secret_count(&db), 1, "the connected row's own secret must survive untouched");
    }

    /// §41 PR 3 correction session (#553, 2026-12-03, Matt, ruling 3 of
    /// that session): the highest-risk unproven claim in this PR —
    /// Reed's own read was that the `Signed` branch above unconditionally
    /// calls `discover_tools_after_sign_in`(`_via`) and is the ONLY path
    /// to `Signed`, but until this correction session that was a
    /// code-inspection claim plus an `eprintln!` trace (7d791ee), never
    /// an observed fact — the real `register_new_oauth_connection`'s
    /// net-guarded, HTTPS-only token client made it impossible to drive
    /// a REAL `Signed` outcome against a mock in a `cargo test` run.
    ///
    /// Proof here is entirely by mock request count, not inspection or a
    /// log line: `token_mock` proves the token exchange that produces
    /// `Signed` actually happened; `discovery_probe_mock` proves the
    /// `discover_tools` closure this test hands to `connection_oauth_
    /// sign_in_start_via` was actually CALLED by the real `Signed` match
    /// arm — the closure's own body makes a real HTTP request to this
    /// mock before returning its canned `DiscoveryResult`, so a request
    /// landing there is only possible if the production code's own
    /// `Signed` branch really did invoke it. Screen 8 shows the tool
    /// count this discovery call populates — this is the test standing
    /// between that number being real and being decorative.
    ///
    /// Red reason (captured before `token_client_override`/`discover_
    /// tools` existed on this function): calling the production,
    /// no-override path against this same mock token endpoint fails with
    /// `mcp_transport::ADDRESS_NOT_ALLOWED`'s own string, "Pane only
    /// connects to https addresses on the public internet." — the exact
    /// same net-guard refusal `reauth_oauth_connection_reuses_the_
    /// existing_client_id_and_secret_without_reregistering` (`mcp_oauth.
    /// rs`) hit for the same reason, confirmed directly against this
    /// function's own code path while building this test.
    #[tokio::test]
    #[serial_test::serial(keychain_override)]
    async fn connection_oauth_sign_in_start_via_signed_reaches_signed_and_runs_tool_discovery() {
        let _kc = crate::keychain::test_support::KeychainGuard::set();
        let conn = setup_db();
        let db = DbState::new(conn);
        let pending = mcp_oauth::PendingOAuthSignIn::default();
        let runtime = ConnectionRuntimeState::default();

        let mut server = mockito::Server::new_async().await;
        let token_mock = server
            .mock("POST", "/token")
            .with_status(200)
            .with_header("content-type", "application/json")
            .with_body(serde_json::json!({"access_token": "tok-1"}).to_string())
            .expect(1)
            .create_async()
            .await;
        // Stands in for the real discovery round trip
        // (`mcp_transport::discover_with_rmcp`) — this test's own
        // `discover_tools` closure below hits THIS mock directly, so a
        // hit here is only possible if the real `Signed` branch actually
        // called that closure.
        let discovery_probe_mock = server.mock("GET", "/discovery-probe").with_status(200).expect(1).create_async().await;

        let mut meta = oauth_meta_cimd(); // cimd_supported — no registration mock needed
        meta.endpoints.token_endpoint = format!("{}/token", server.url());
        let discovery_probe_url = format!("{}/discovery-probe", server.url());

        let result = connection_oauth_sign_in_start_via(
            &db,
            "Riverside",
            "https://riverside.com/mcp",
            &pending,
            &runtime,
            move |_addr: String| {
                let meta = meta.clone();
                async move { Ok(meta) }
            },
            |auth_url: String| async move {
                let state = query_param(&auth_url, "state").unwrap();
                let redirect_uri = query_param(&auth_url, "redirect_uri").unwrap();
                spawn_fake_callback(redirect_uri, build_callback_query(&[("code", "real-code-1"), ("state", &state)]));
                Ok(())
            },
            Some(reqwest::Client::new()),
            move |_addr: String, _bearer: Option<String>| async move {
                // The real proof: an actual network request to the mock,
                // not a canned return value the test handed itself.
                reqwest::get(&discovery_probe_url).await.expect("the discovery probe mock must be reachable");
                Ok(oauth_discovery_result("2026-07-28", &["cut_clip"]))
            },
        )
        .await;

        let connection_id = match result {
            Ok(OAuthSignInOutcome::Signed { connection }) => connection.id,
            other => panic!("expected Signed, got {:?}", other),
        };

        assert!(token_mock.matched_async().await, "the token exchange that produces Signed must actually have happened");
        assert!(
            discovery_probe_mock.matched_async().await,
            "the Signed branch must actually run tool discovery — proven by the discovery mock's own request count, not by inspection"
        );

        let guard = db.0.lock().unwrap();
        let (status, protocol_version): (String, Option<String>) = guard
            .query_row("SELECT status, protocol_version FROM connections WHERE id = ?1", params![connection_id], |r| Ok((r.get(0)?, r.get(1)?)))
            .unwrap();
        assert_eq!(status, "connected");
        assert_eq!(protocol_version, Some("2026-07-28".to_string()), "screen 8 needs protocol_version populated, not only the tool count");
        let tool_count: i64 = guard.query_row("SELECT COUNT(*) FROM connection_tools WHERE connection_id = ?1", params![connection_id], |r| r.get(0)).unwrap();
        assert_eq!(tool_count, 1, "the discovered tool must actually be written through the real Signed-branch call, not merely claimed");
    }

    #[tokio::test]
    #[serial_test::serial(keychain_override)]
    async fn connection_oauth_sign_in_start_via_signed_with_unreadable_tool_list_is_not_reported_connected() {
        let _kc = crate::keychain::test_support::KeychainGuard::set();
        let conn = setup_db();
        let db = DbState::new(conn);
        let pending = mcp_oauth::PendingOAuthSignIn::default();
        let runtime = ConnectionRuntimeState::default();

        let mut server = mockito::Server::new_async().await;
        let token_mock = server
            .mock("POST", "/token")
            .with_status(200)
            .with_header("content-type", "application/json")
            .with_body(serde_json::json!({"access_token": "tok-1"}).to_string())
            .expect(1)
            .create_async()
            .await;

        let mut meta = oauth_meta_cimd(); // cimd_supported — no registration mock needed
        meta.endpoints.token_endpoint = format!("{}/token", server.url());

        let result = connection_oauth_sign_in_start_via(
            &db,
            "Riverside",
            "https://riverside.com/mcp",
            &pending,
            &runtime,
            move |_addr: String| {
                let meta = meta.clone();
                async move { Ok(meta) }
            },
            |auth_url: String| async move {
                let state = query_param(&auth_url, "state").unwrap();
                let redirect_uri = query_param(&auth_url, "redirect_uri").unwrap();
                spawn_fake_callback(redirect_uri, build_callback_query(&[("code", "real-code-1"), ("state", &state)]));
                Ok(())
            },
            Some(reqwest::Client::new()),
            |_addr: String, _bearer: Option<String>| async move { Err(mcp_transport::ConnectError::ToolListUnreadable) },
        )
        .await;

        let connection = match result {
            Ok(OAuthSignInOutcome::Signed { connection }) => connection,
            other => panic!("expected Signed, got {:?}", other),
        };

        assert!(token_mock.matched_async().await, "the token exchange that produces Signed must actually have happened");
        assert_eq!(connection.status, "error", "a sign-in whose tool list could not be read must not be reported as connected");
        assert!(connection.tool_list_unreadable);
        assert_eq!(connection.tool_count, 0);
    }

    // ── #817 item 1: a first sign-in is not swept while its tools are found ──

    /// The two steps `connections_list` and `connection_detail` run before
    /// they read: snapshot the runtime mark set, then sweep.
    fn sweep_as_a_list_read_does(db: &DbState, runtime: &ConnectionRuntimeState) {
        let in_progress = runtime.oauth_sign_ins_in_progress.lock().unwrap().clone();
        sweep_orphaned_oauth_sign_ins(&db.0.lock().unwrap(), &in_progress).unwrap();
    }

    type Discovered = std::future::Ready<Result<mcp_transport::DiscoveryResult, ConnectError>>;

    /// Discovery that runs a list read's sweep inside its own window, then
    /// finds one tool. No timing: the sweep runs exactly mid-discovery.
    fn discovery_with_a_sweep_inside<'a>(db: &'a DbState, runtime: &'a ConnectionRuntimeState) -> impl FnOnce(String, Option<String>) -> Discovered + 'a {
        move |_addr: String, _bearer: Option<String>| {
            sweep_as_a_list_read_does(db, runtime);
            std::future::ready(Ok(oauth_discovery_result("2026-07-28", &["cut_clip"])))
        }
    }

    fn failed_discovery(_addr: String, _bearer: Option<String>) -> Discovered {
        std::future::ready(Err(ConnectError::ToolListUnreadable))
    }

    async fn mock_token_endpoint(server: &mut mockito::ServerGuard) -> mcp_transport::OAuthMeta {
        server.mock("POST", "/token").with_status(200).with_header("content-type", "application/json").with_body(r#"{"access_token":"tok-1"}"#).expect(1).create_async().await;
        let mut meta = oauth_meta_cimd();
        meta.endpoints.token_endpoint = format!("{}/token", server.url());
        meta
    }

    async fn first_sign_in<DT: FnOnce(String, Option<String>) -> Discovered>(db: &DbState, runtime: &ConnectionRuntimeState, server: &mut mockito::ServerGuard, discover_tools: DT) -> String {
        let (pending, meta) = (mcp_oauth::PendingOAuthSignIn::default(), mock_token_endpoint(server).await);
        let discover = move |_addr: String| async move { Ok(meta) };
        match connection_oauth_sign_in_start_via(db, "Riverside", "https://riverside.com/mcp", &pending, runtime, discover, complete_the_sign_in, Some(reqwest::Client::new()), discover_tools).await {
            Ok(OAuthSignInOutcome::Signed { connection }) => connection.id,
            other => panic!("expected Signed, got {:?}", other),
        }
    }

    /// A screen 7 row (`RequiresPastedClientId`, still marked), signed in
    /// through the pasted route against `server`'s token endpoint.
    async fn pasted_sign_in<DT: FnOnce(String, Option<String>) -> Discovered>(db: &DbState, runtime: &ConnectionRuntimeState, server: &mut mockito::ServerGuard, discover_tools: DT) {
        let mut meta = mock_token_endpoint(server).await;
        meta.cimd_supported = false;
        write_oauth_meta(&db.0.lock().unwrap(), "c1", &meta).unwrap();
        mark_oauth_sign_in_in_progress(runtime, "c1").unwrap();
        let pending = mcp_oauth::PendingOAuthSignIn::default();
        let result = connection_oauth_sign_in_submit_pasted_client_id_via(db, "c1", "id-1".to_string(), None, &pending, runtime, complete_the_sign_in, Some(reqwest::Client::new()), discover_tools).await;
        assert!(matches!(result, Ok(OAuthSubmitOutcome::Signed { .. })), "expected Signed, got {:?}", result);
    }

    fn tool_count_of(db: &DbState, id: &str) -> i64 {
        db.0.lock().unwrap().query_row("SELECT COUNT(*) FROM connection_tools WHERE connection_id = ?1", params![id], |r| r.get(0)).unwrap()
    }

    fn assert_kept(db: &DbState, runtime: &ConnectionRuntimeState, id: &str, status: (&str, Option<String>), tools: i64) {
        assert_eq!(status_and_reason(db, id), (status.0.to_string(), status.1));
        assert_eq!(tool_count_of(db, id), tools);
        assert!(runtime.oauth_sign_ins_in_progress.lock().unwrap().is_empty(), "the mark is cleared after discovery");
        sweep_as_a_list_read_does(db, runtime);
        assert_eq!(connection_count(db), 1, "a later sweep leaves the row");
    }

    /// Red on the old order: the mark was cleared before discovery, so the
    /// sweep deleted the row and its tokens and the sign-in ended in an error.
    #[tokio::test]
    #[serial_test::serial(keychain_override)]
    async fn a_first_sign_in_is_not_swept_while_its_tools_are_being_discovered() {
        let _kc = KeychainGuard::set();
        let (db, runtime, mut server) = (DbState::new(setup_db()), ConnectionRuntimeState::default(), mockito::Server::new_async().await);
        let id = first_sign_in(&db, &runtime, &mut server, discovery_with_a_sweep_inside(&db, &runtime)).await;
        assert_kept(&db, &runtime, &id, ("connected", None), 1);
    }

    /// The same race on the pasted-client-id route. Red on the old order.
    #[tokio::test]
    #[serial_test::serial(keychain_override)]
    async fn a_pasted_client_id_sign_in_is_not_swept_while_its_tools_are_being_discovered() {
        let _kc = KeychainGuard::set();
        let (db, runtime, mut server) = (pasted_row(|_| {}), ConnectionRuntimeState::default(), mockito::Server::new_async().await);
        pasted_sign_in(&db, &runtime, &mut server, discovery_with_a_sweep_inside(&db, &runtime)).await;
        assert_kept(&db, &runtime, "c1", ("connected", None), 1);
    }

    /// Guard, green before and after the fix: a failed discovery stores its
    /// reason and the mark is still cleared on both routes, so the row is
    /// shown and never hidden for good.
    #[tokio::test]
    #[serial_test::serial(keychain_override)]
    async fn the_mark_is_cleared_after_a_failed_discovery_too() {
        let _kc = KeychainGuard::set();
        let unreadable = Some(ConnectError::ToolListUnreadable.user_message("Riverside"));
        let (db, runtime, mut server) = (DbState::new(setup_db()), ConnectionRuntimeState::default(), mockito::Server::new_async().await);
        let id = first_sign_in(&db, &runtime, &mut server, failed_discovery).await;
        assert_kept(&db, &runtime, &id, ("error", unreadable.clone()), 0);

        let (db, runtime, mut server) = (pasted_row(|_| {}), ConnectionRuntimeState::default(), mockito::Server::new_async().await);
        pasted_sign_in(&db, &runtime, &mut server, failed_discovery).await;
        assert_kept(&db, &runtime, "c1", ("error", unreadable), 0);
    }

    // ── connection_oauth_sign_in_cancel (design screen 5's Cancel) ──────────

    /// Red reason: `PendingOAuthSignIn` had no caller at all before this
    /// piece, so `.cancel()` had never been exercised against a real
    /// no-op case.
    #[test]
    fn connection_oauth_sign_in_cancel_is_a_no_op_when_nothing_is_in_flight() {
        let pending = mcp_oauth::PendingOAuthSignIn::default();
        assert!(!pending.cancel(), "nothing installed yet — must be a no-op, not an error");
    }

    /// Red reason: before this piece wired `PendingOAuthSignIn` into
    /// `connection_oauth_sign_in_start_via`, there was no in-flight
    /// attempt for `connection_oauth_sign_in_cancel` to ever cancel —
    /// this is the full, real mechanism: the SAME guard both commands
    /// share. Proves what the piece's own scope requires: (1) the
    /// listener's bound port is actually released — re-bound
    /// successfully immediately after cancelling, not merely "the
    /// function returned an error"; (2) no partial `connections` row
    /// survives. (NOTE: a second `cancel()` call afterward returning
    /// `false` here is NOT itself proof `PendingOAuthSignIn::clear()`
    /// ran — `cancel()`'s own `Option::take()` already empties the slot
    /// on the firing call, with or without a later `clear()`; confirmed
    /// by mutation-testing this exact line while writing this test.
    /// `clear()`'s real job — the slot NOT staying armed with a stale
    /// sender after an attempt concludes WITHOUT ever being cancelled —
    /// is the next test below.)
    #[tokio::test]
    async fn connection_oauth_sign_in_cancel_releases_the_listener_and_leaves_no_partial_row() {
        let conn = setup_db();
        let db = DbState::new(conn);
        let pending = std::sync::Arc::new(mcp_oauth::PendingOAuthSignIn::default());
        let runtime = std::sync::Arc::new(ConnectionRuntimeState::default());
        let meta = oauth_meta_cimd();

        let (ready_tx, ready_rx) = tokio::sync::oneshot::channel::<String>();

        let db_clone = crate::database::DbState(db.0.clone());
        let pending_clone = pending.clone();
        let runtime_clone = runtime.clone();
        let handle = tokio::spawn(async move {
            connection_oauth_sign_in_start_via(
                &db_clone,
                "Riverside",
                "https://riverside.com/mcp",
                &pending_clone,
                runtime_clone.as_ref(),
                move |_addr: String| {
                    let meta = meta.clone();
                    async move { Ok(meta) }
                },
                move |auth_url: String| {
                    let ready_tx = ready_tx;
                    async move {
                        // The browser "opened" successfully; the listener is
                        // now waiting in `await_callback`'s own `select!`.
                        // Never fires a callback — this IS the user leaving
                        // the browser open and clicking Cancel instead.
                        let _ = ready_tx.send(auth_url);
                        Ok(())
                    }
                },
                None,
                |_addr: String, _bearer: Option<String>| async { panic!("must never discover tools in this test") },
            )
            .await
        });

        let auth_url = ready_rx.await.unwrap();
        let redirect_uri = query_param(&auth_url, "redirect_uri").unwrap();
        let port: u16 = url::Url::parse(&redirect_uri).unwrap().port().unwrap();

        let cancelled = pending.cancel();
        assert!(cancelled, "a real attempt was in flight — cancel must report it actually cancelled something");

        let result = handle.await.unwrap();
        assert_eq!(result, Err("You cancelled on Riverside's page. Nothing was saved.".to_string()));
        assert_eq!(connection_count(&db), 0, "a cancelled brand-new sign-in must leave no partial row");

        // (1) The listener's TcpListener must have been dropped by now —
        // a fresh bind on the EXACT SAME port must succeed.
        let rebound = tokio::net::TcpListener::bind(format!("127.0.0.1:{}", port)).await;
        assert!(rebound.is_ok(), "the cancelled attempt's loopback listener must release its port, not leak it");

        assert!(!pending.cancel(), "cancel() firing is itself idempotent — see this test's own doc comment for why this alone doesn't prove clear() ran");
    }

    /// Red reason: `connection_oauth_sign_in_start_via` didn't call
    /// `pending.clear()` at all until this piece wired it — without it,
    /// an attempt that concludes on its own (here, `Refused`, never
    /// cancelled) leaves its original `cancel_tx` sitting in the slot.
    /// `PendingOAuthSignIn::cancel()`'s own `Option::take()` would then
    /// find THAT stale sender on a later, unrelated click, report `true`
    /// ("something was cancelled") when nothing was actually in flight
    /// anymore, and fire into a receiver whose owning future has long
    /// since been dropped — the exact "dangling oneshot receiver" the
    /// piece's own scope calls out. This is the test
    /// `connection_oauth_sign_in_cancel_releases_the_listener_and_leaves_
    /// no_partial_row` above cannot cover, because firing `cancel()`
    /// itself already empties the slot regardless of `clear()`.
    #[tokio::test]
    #[serial_test::serial(keychain_override)]
    async fn connection_oauth_sign_in_cancel_is_a_no_op_after_a_sign_in_concludes_on_its_own() {
        let _kc = crate::keychain::test_support::KeychainGuard::set();
        let conn = setup_db();
        let db = DbState::new(conn);
        let pending = mcp_oauth::PendingOAuthSignIn::default();
        let runtime = ConnectionRuntimeState::default();
        let meta = oauth_meta_cimd();

        let result = connection_oauth_sign_in_start_via(
            &db,
            "Riverside",
            "https://riverside.com/mcp",
            &pending,
            &runtime,
            move |_addr: String| {
                let meta = meta.clone();
                async move { Ok(meta) }
            },
            |auth_url: String| async move {
                let state = query_param(&auth_url, "state").unwrap();
                let redirect_uri = query_param(&auth_url, "redirect_uri").unwrap();
                spawn_fake_callback(redirect_uri, build_callback_query(&[("error", "access_denied"), ("state", &state)]));
                Ok(())
            },
            None,
            |_addr: String, _bearer: Option<String>| async { panic!("must never discover tools in this test") },
        )
        .await;
        assert_eq!(result, Err("Riverside refused the sign-in. Nothing was saved.".to_string()));

        assert!(
            !pending.cancel(),
            "an attempt that concluded on its own (Refused, never cancelled) must leave the slot cleared — a later click must not falsely report a cancellation"
        );
    }

    // ── connection_oauth_sign_in_submit_pasted_client_id_via (screen 7) ─────

    /// Red reason (ruling 2): before this ruling, this case returned
    /// `Err("Connection not found.".to_string())` — a bare string the
    /// screen could only tell apart from every OTHER failure by sniffing
    /// its exact text (the removed workaround). Asserting the structured
    /// `Failed { retryable: false, connection_survived: false }` shape
    /// against the OLD `Result<ConnectionSummary, String>` return type
    /// failed to even compile; against the new type, before the match
    /// arm below existed, it failed because the function still returned
    /// `Err(...)`, not `Ok(Failed { .. })`.
    #[tokio::test]
    async fn connection_oauth_sign_in_submit_pasted_client_id_via_errors_when_connection_not_found() {
        let conn = setup_db();
        let db = DbState::new(conn);
        let pending = mcp_oauth::PendingOAuthSignIn::default();
        let runtime = ConnectionRuntimeState::default();
        let result = connection_oauth_sign_in_submit_pasted_client_id_via(
            &db,
            "missing",
            "client-1".to_string(),
            None,
            &pending,
            &runtime,
            |_: String| async { panic!("must never open the browser for a connection that doesn't exist") },
            None,
            discovery_never_runs,
        )
        .await;
        assert_eq!(
            result,
            Ok(OAuthSubmitOutcome::Failed {
                message: "Connection not found.".to_string(),
                retryable: false,
                connection_survived: false,
            })
        );
    }

    #[tokio::test]
    async fn connection_oauth_sign_in_submit_pasted_client_id_via_errors_when_the_connection_is_not_oauth() {
        let conn = setup_db();
        insert_connection(&conn, "c1", "GitHub", "https://api.github.com", "needs_reauth"); // auth_type 'api_key'
        let db = DbState::new(conn);
        let pending = mcp_oauth::PendingOAuthSignIn::default();
        let runtime = ConnectionRuntimeState::default();
        let result = connection_oauth_sign_in_submit_pasted_client_id_via(
            &db,
            "c1",
            "client-1".to_string(),
            None,
            &pending,
            &runtime,
            |_: String| async { panic!("must never open the browser for a non-oauth connection") },
            None,
            discovery_never_runs,
        )
        .await;
        assert_eq!(
            result,
            Ok(OAuthSubmitOutcome::Failed {
                message: "This connection doesn't use sign-in.".to_string(),
                retryable: false,
                connection_survived: true,
            })
        );
    }

    #[tokio::test]
    async fn connection_oauth_sign_in_submit_pasted_client_id_via_errors_when_no_oauth_meta_is_pinned_yet() {
        let conn = setup_db();
        insert_connection(&conn, "c1", "Riverside", "https://riverside.com", "needs_reauth");
        conn.execute("UPDATE connections SET auth_type = 'oauth' WHERE id = 'c1'", []).unwrap();
        let db = DbState::new(conn);
        let pending = mcp_oauth::PendingOAuthSignIn::default();
        let runtime = ConnectionRuntimeState::default();
        let result = connection_oauth_sign_in_submit_pasted_client_id_via(
            &db,
            "c1",
            "client-1".to_string(),
            None,
            &pending,
            &runtime,
            |_: String| async { panic!("must never open the browser with nothing pinned") },
            None,
            discovery_never_runs,
        )
        .await;
        assert_eq!(
            result,
            Ok(OAuthSubmitOutcome::Failed {
                message: "Pane has no pinned sign-in details for this connection yet.".to_string(),
                retryable: false,
                connection_survived: true,
            })
        );
    }

    /// Ruling 2's own matrix proof: three failure cases above/below that
    /// land on the SAME `retryable: false` value but DIFFERENT
    /// `connection_survived` values (not-found: false; not-oauth/no-meta:
    /// true), plus the client-id-rejected case below (`retryable: true`,
    /// `connection_survived: true`) — proving the two fields are
    /// genuinely independent, never one collapsible into the other.
    /// Mutation-tested: temporarily making `connection_survived` always
    /// equal `retryable` (i.e. deriving it as `!retryable` or dropping
    /// the field entirely and inferring it) breaks this exact test,
    /// since `retryable: false` appears with BOTH `true` and `false` for
    /// `connection_survived` here.
    #[tokio::test]
    async fn connection_oauth_sign_in_submit_pasted_client_id_via_retryable_and_connection_survived_are_independent_facts() {
        let conn = setup_db();
        let db = DbState::new(conn);
        let pending = mcp_oauth::PendingOAuthSignIn::default();
        let runtime = ConnectionRuntimeState::default();
        let not_found = connection_oauth_sign_in_submit_pasted_client_id_via(
            &db,
            "missing",
            "client-1".to_string(),
            None,
            &pending,
            &runtime,
            |_: String| async { panic!("must never open the browser") },
            None,
            discovery_never_runs,
        )
        .await
        .unwrap();
        let (retryable_a, survived_a) = match not_found {
            OAuthSubmitOutcome::Failed { retryable, connection_survived, .. } => (retryable, connection_survived),
            OAuthSubmitOutcome::Signed { .. } => panic!("expected Failed"),
        };
        assert_eq!((retryable_a, survived_a), (false, false), "connection not found: not retryable, row did not survive (there was none)");

        insert_connection(&db.0.lock().unwrap(), "c1", "GitHub", "https://api.github.com", "needs_reauth");
        let runtime2 = ConnectionRuntimeState::default();
        let not_oauth = connection_oauth_sign_in_submit_pasted_client_id_via(
            &db,
            "c1",
            "client-1".to_string(),
            None,
            &pending,
            &runtime2,
            |_: String| async { panic!("must never open the browser") },
            None,
            discovery_never_runs,
        )
        .await
        .unwrap();
        let (retryable_b, survived_b) = match not_oauth {
            OAuthSubmitOutcome::Failed { retryable, connection_survived, .. } => (retryable, connection_survived),
            OAuthSubmitOutcome::Signed { .. } => panic!("expected Failed"),
        };
        assert_eq!((retryable_b, survived_b), (false, true), "wrong auth_type: SAME retryable=false as above, but connection_survived=true — the two facts diverge");
    }

    /// Red reason: the command didn't exist, so there was no way to
    /// prove a refused pasted-client-id attempt rolls the WHOLE
    /// connection back — including a client secret that registration
    /// (the pasted path's own `persist_registration_outcome` call) had
    /// already written to the keychain before the interactive flow ever
    /// opened a browser. Also proves the secret value never leaks into
    /// the returned error string.
    #[tokio::test]
    #[serial_test::serial(keychain_override)]
    async fn connection_oauth_sign_in_submit_pasted_client_id_via_rolls_back_fully_when_the_service_refuses() {
        let _kc = crate::keychain::test_support::KeychainGuard::set();
        let conn = setup_db();
        insert_connection(&conn, "c1", "Riverside", "https://riverside.com", "needs_reauth");
        conn.execute("UPDATE connections SET auth_type = 'oauth' WHERE id = 'c1'", []).unwrap();
        write_oauth_meta(&conn, "c1", &oauth_meta_pasted_only()).unwrap();
        let db = DbState::new(conn);
        let pending = mcp_oauth::PendingOAuthSignIn::default();
        let runtime = ConnectionRuntimeState::default();

        let secret_sentinel = "super-secret-client-value-xyz";
        let result = connection_oauth_sign_in_submit_pasted_client_id_via(
            &db,
            "c1",
            "pasted-client-1".to_string(),
            Some(secret_sentinel.to_string()),
            &pending,
            &runtime,
            |auth_url: String| async move {
                let state = query_param(&auth_url, "state").unwrap();
                let redirect_uri = query_param(&auth_url, "redirect_uri").unwrap();
                spawn_fake_callback(redirect_uri, build_callback_query(&[("error", "access_denied"), ("state", &state)]));
                Ok(())
            },
            None,
            discovery_never_runs,
        )
        .await;

        let outcome = result.unwrap();
        let (message, retryable, connection_survived) = match outcome {
            OAuthSubmitOutcome::Failed { message, retryable, connection_survived } => (message, retryable, connection_survived),
            OAuthSubmitOutcome::Signed { .. } => panic!("expected Failed"),
        };
        assert_eq!(message, "Riverside refused the sign-in. Nothing was saved.");
        assert!(!message.contains(secret_sentinel), "the pasted client secret must never appear in a returned error string");
        assert!(!retryable, "access_denied is not a client-id rejection — ruling 1's existing dividing line, unchanged by ruling 2");
        assert!(!connection_survived, "a connection that never completed ANY sign-in must not survive a refused pasted attempt");
        assert_eq!(connection_count(&db), 0, "a connection that never completed ANY sign-in must not survive a refused pasted attempt");
        assert_eq!(secret_count(&db), 0, "the client secret registration already wrote must be rolled back too");
    }

    // ── Ruling 1 (#553, Matt, 2026-12-03): a rejected or mistyped client
    // id stays on screen 7, retryable — NOT rolled back to screen 1,
    // overruling the blanket "any failure rolls back" the two tests
    // above encode. `access_denied` above is deliberately left
    // unchanged: that is the service's user declining CONSENT, not a
    // response to the client id, so it stays a full rollback — see
    // `SignInError::is_retryable_client_id_rejection`'s own doc comment
    // for the full line this session draws.

    /// Red reason: before this fix, EVERY `Err` out of
    /// `continue_pasted_oauth_sign_in` — including this one, which never
    /// even reaches the network — called `connection_delete_impl` and
    /// returned, so `connection_count(&db)` was 0, not 1.
    #[tokio::test]
    async fn connection_oauth_sign_in_submit_pasted_client_id_via_stays_retryable_when_the_pasted_id_is_empty() {
        let conn = setup_db();
        insert_connection(&conn, "c1", "Riverside", "https://riverside.com", "needs_reauth");
        conn.execute("UPDATE connections SET auth_type = 'oauth' WHERE id = 'c1'", []).unwrap();
        write_oauth_meta(&conn, "c1", &oauth_meta_pasted_only()).unwrap();
        let db = DbState::new(conn);
        let pending = mcp_oauth::PendingOAuthSignIn::default();
        let runtime = ConnectionRuntimeState::default();

        let result = connection_oauth_sign_in_submit_pasted_client_id_via(
            &db,
            "c1",
            "   ".to_string(), // blank after trim — Pane's own local validation, no network call at all
            None,
            &pending,
            &runtime,
            |_: String| async { panic!("must never open the browser for an empty pasted client id") },
            None,
            discovery_never_runs,
        )
        .await;

        assert_eq!(
            result,
            Ok(OAuthSubmitOutcome::Failed {
                message: "Paste the client ID the service gave you.".to_string(),
                retryable: true,
                connection_survived: true,
            })
        );
        assert_eq!(connection_count(&db), 1, "a mistyped client id must leave the in-progress sign-in intact for a retry");
        let status: String = db.0.lock().unwrap().query_row("SELECT status FROM connections WHERE id = 'c1'", [], |r| r.get(0)).unwrap();
        assert_eq!(status, "needs_reauth", "still screen 7's provisional status — never promoted, never torn down");
    }

    /// Red reason: before this fix, `SignInError::Refused` (produced
    /// here by the fake authorization server's callback carrying
    /// `error=invalid_client`) rolled the whole connection back exactly
    /// like `access_denied` does — `connection_count(&db)` was 0, not 1,
    /// and the already-written client secret was gone too (which this
    /// test would not have been able to tell apart from "rolled back
    /// correctly" without the `connection_count` assertion also passing).
    #[tokio::test]
    #[serial_test::serial(keychain_override)]
    async fn connection_oauth_sign_in_submit_pasted_client_id_via_stays_retryable_when_the_service_rejects_the_client_id() {
        let _kc = crate::keychain::test_support::KeychainGuard::set();
        let conn = setup_db();
        insert_connection(&conn, "c1", "Riverside", "https://riverside.com", "needs_reauth");
        conn.execute("UPDATE connections SET auth_type = 'oauth' WHERE id = 'c1'", []).unwrap();
        write_oauth_meta(&conn, "c1", &oauth_meta_pasted_only()).unwrap();
        let db = DbState::new(conn);
        let pending = mcp_oauth::PendingOAuthSignIn::default();
        let runtime = ConnectionRuntimeState::default();

        let secret_sentinel = "super-secret-client-value-xyz";
        let result = connection_oauth_sign_in_submit_pasted_client_id_via(
            &db,
            "c1",
            "wrong-client-id".to_string(),
            Some(secret_sentinel.to_string()),
            &pending,
            &runtime,
            |auth_url: String| async move {
                let state = query_param(&auth_url, "state").unwrap();
                let redirect_uri = query_param(&auth_url, "redirect_uri").unwrap();
                spawn_fake_callback(redirect_uri, build_callback_query(&[("error", "invalid_client"), ("state", &state)]));
                Ok(())
            },
            None,
            discovery_never_runs,
        )
        .await;

        let outcome = result.unwrap();
        let (message, retryable, connection_survived) = match outcome {
            OAuthSubmitOutcome::Failed { message, retryable, connection_survived } => (message, retryable, connection_survived),
            OAuthSubmitOutcome::Signed { .. } => panic!("expected Failed"),
        };
        assert_eq!(message, "Riverside refused the sign-in. Nothing was saved.");
        assert!(!message.contains(secret_sentinel), "the rejected pasted client secret must never appear in a returned error string");
        assert!(retryable, "invalid_client is ruling 1's client-id-rejection case — retryable");
        assert!(connection_survived, "a retryable failure must leave the row in place for screen 7's own retry");
        assert_eq!(connection_count(&db), 1, "a rejected client id must leave the in-progress sign-in intact for a retry at screen 7");
        assert_eq!(
            secret_count(&db),
            0,
            "the now-known-bad secret THIS attempt wrote must be cleared, or a retry's own write collides with 'one secret per connection'"
        );
    }

    /// The other half of the line this session draws: a failure that is
    /// NOT a response to the client id at all (the browser itself never
    /// opened) stays a full rollback, same as before ruling 1. Proves
    /// `is_retryable_client_id_rejection` isn't accidentally `true` for
    /// everything.
    #[tokio::test]
    #[serial_test::serial(keychain_override)]
    async fn connection_oauth_sign_in_submit_pasted_client_id_via_still_rolls_back_when_the_browser_cannot_open() {
        let _kc = crate::keychain::test_support::KeychainGuard::set();
        let conn = setup_db();
        insert_connection(&conn, "c1", "Riverside", "https://riverside.com", "needs_reauth");
        conn.execute("UPDATE connections SET auth_type = 'oauth' WHERE id = 'c1'", []).unwrap();
        write_oauth_meta(&conn, "c1", &oauth_meta_pasted_only()).unwrap();
        let db = DbState::new(conn);
        let pending = mcp_oauth::PendingOAuthSignIn::default();
        let runtime = ConnectionRuntimeState::default();

        let result = connection_oauth_sign_in_submit_pasted_client_id_via(
            &db,
            "c1",
            "pasted-client-1".to_string(),
            None,
            &pending,
            &runtime,
            |_: String| async { Err("couldn't open the browser: no default handler".to_string()) },
            None,
            discovery_never_runs,
        )
        .await;

        let outcome = result.unwrap();
        let (retryable, connection_survived) = match outcome {
            OAuthSubmitOutcome::Failed { retryable, connection_survived, .. } => (retryable, connection_survived),
            OAuthSubmitOutcome::Signed { .. } => panic!("expected Failed"),
        };
        assert!(!retryable, "a browser-open failure is unrelated to the client id and still rolls back fully");
        assert!(!connection_survived, "a browser-open failure is unrelated to the client id and still rolls back fully");
        assert_eq!(connection_count(&db), 0, "a browser-open failure is unrelated to the client id and still rolls back fully");
    }

    // ── Ruling 2 (#553, Matt, 2026-12-03): "a sign-in in progress never
    // appears in the connections list." Four distinct behaviours: hidden
    // while in progress, removed on cancel, removed on failure, removed
    // at the next launch if one was left behind. The cancel/failure
    // halves are ALREADY true going into this ruling — every `_via`
    // function above already calls `connection_delete_impl` on both
    // paths, proven by `connection_count(&db) == 0` in the existing
    // tests above — so the two tests below for those halves assert the
    // SAME guarantee through `connections_list_impl` directly, the
    // actual surface ruling 2 names, rather than only its DB-row proxy.

    /// Red reason: before `mark_oauth_sign_in_in_progress`/the
    /// `connections_list_impl` filter existed, a provisional row's
    /// `status = 'needs_reauth'` made it indistinguishable from any
    /// other needs-reauth connection in `connections_list_impl`'s own
    /// unfiltered SELECT — it was fully visible, mid-flight, with no way
    /// for the frontend to tell "nothing to show yet" apart from "this
    /// one broke." Drives a REAL in-flight attempt (same shape as
    /// `connection_oauth_sign_in_cancel_releases_the_listener_and_leaves_
    /// no_partial_row` above) to prove the row is actually absent from
    /// the list WHILE the browser tab is open — not merely "exists but
    /// marked somehow" — then completes the sign-in for real and proves
    /// the SAME row is now present, unhidden, the moment it's `Signed`.
    #[tokio::test]
    #[serial_test::serial(keychain_override)]
    async fn connections_list_hides_a_live_in_progress_oauth_sign_in_but_shows_it_once_signed() {
        let _kc = crate::keychain::test_support::KeychainGuard::set();
        let conn = setup_db();
        let db = DbState::new(conn);
        let pending = std::sync::Arc::new(mcp_oauth::PendingOAuthSignIn::default());
        let runtime = std::sync::Arc::new(ConnectionRuntimeState::default());
        let meta = oauth_meta_cimd();

        let (ready_tx, ready_rx) = tokio::sync::oneshot::channel::<String>();

        let db_clone = crate::database::DbState(db.0.clone());
        let pending_clone = pending.clone();
        let runtime_clone = runtime.clone();
        let handle = tokio::spawn(async move {
            connection_oauth_sign_in_start_via(
                &db_clone,
                "Riverside",
                "https://riverside.com/mcp",
                &pending_clone,
                runtime_clone.as_ref(),
                move |_addr: String| {
                    let meta = meta.clone();
                    async move { Ok(meta) }
                },
                move |auth_url: String| {
                    let ready_tx = ready_tx;
                    async move {
                        let _ = ready_tx.send(auth_url);
                        Ok(())
                    }
                },
                None,
                |_addr: String, _bearer: Option<String>| async { panic!("must never discover tools in this test") },
            )
            .await
        });

        let _auth_url = ready_rx.await.unwrap();

        // Mid-flight: the row exists (the provisional INSERT already
        // ran) but must not appear in the list.
        {
            let guard = db.0.lock().unwrap();
            assert_eq!(
                guard.query_row::<i64, _, _>("SELECT COUNT(*) FROM connections", [], |r| r.get(0)).unwrap(),
                1,
                "the provisional row must exist by now — this test is about hiding it, not about it never being written"
            );
            let in_progress = runtime.oauth_sign_ins_in_progress.lock().unwrap().clone();
            let rows = connections_list_impl(&guard, None, &in_progress).unwrap();
            assert!(rows.is_empty(), "a sign-in actively in progress must never appear in connections_list, even though its row already exists");
        }

        // End the attempt via the same real Cancel mechanism the
        // existing cancel test already proves end to end — this test's
        // own job is the mid-flight hiding assertion just above, not a
        // second proof of cancellation itself.
        assert!(pending.cancel(), "a real attempt was in flight");
        let result = handle.await.unwrap();
        assert_eq!(result, Err("You cancelled on Riverside's page. Nothing was saved.".to_string()));
    }

    /// The filter's other half, without needing a real token exchange to
    /// reach it: once `clear_oauth_sign_in_in_progress` runs (the exact
    /// call `connection_oauth_sign_in_start_via` makes right before
    /// promoting a `Signed` row to `connected`), the SAME connection id
    /// must reappear in the list. Red reason: before the filter/clear
    /// pairing existed, there was no mechanism to prove either half
    /// independently of a full interactive sign-in.
    #[test]
    fn connections_list_impl_shows_a_connection_again_once_its_sign_in_is_no_longer_in_progress() {
        let conn = setup_db();
        insert_connection(&conn, "c1", "Riverside", "https://riverside.com", "needs_reauth");
        conn.execute("UPDATE connections SET auth_type = 'oauth' WHERE id = 'c1'", []).unwrap();
        let runtime = ConnectionRuntimeState::default();

        mark_oauth_sign_in_in_progress(&runtime, "c1").unwrap();
        let in_progress = runtime.oauth_sign_ins_in_progress.lock().unwrap().clone();
        assert!(connections_list_impl(&conn, None, &in_progress).unwrap().is_empty(), "marked in progress — must be hidden");

        clear_oauth_sign_in_in_progress(&runtime, "c1").unwrap();
        let in_progress = runtime.oauth_sign_ins_in_progress.lock().unwrap().clone();
        let rows = connections_list_impl(&conn, None, &in_progress).unwrap();
        assert_eq!(rows.len(), 1, "cleared — the SAME connection must now be listed");
        assert_eq!(rows[0].id, "c1");
    }

    /// Red reason, orphan sweep: a provisional row left behind by a
    /// crash (no live flow in THIS process owns it — fresh, empty
    /// `ConnectionRuntimeState`) with zero `connection_tools` rows must
    /// be removed, secret and all, before the list query ever runs —
    /// before this fix, nothing ever called `sweep_orphaned_oauth_sign_
    /// ins` at all, so the row (and its orphaned secret) survived
    /// forever.
    #[test]
    #[serial_test::serial(keychain_override)]
    fn sweep_orphaned_oauth_sign_ins_removes_a_row_left_behind_by_a_crash() {
        let _kc = crate::keychain::test_support::KeychainGuard::set();
        let conn = setup_db();
        insert_connection(&conn, "c1", "Riverside", "https://riverside.com", "needs_reauth");
        conn.execute("UPDATE connections SET auth_type = 'oauth' WHERE id = 'c1'", []).unwrap();
        // A crash right after DCR/pasted registration persisted a client
        // secret, but before `store_oauth_tokens` ever ran — exactly the
        // shape a real orphan leaves behind.
        crate::secrets::bind_oauth_secret_to_connection(&conn, "sec-1", "Riverside sign-in", "c1", "https://riverside.com", "half-written-secret").unwrap();

        sweep_orphaned_oauth_sign_ins(&conn, &HashSet::new()).unwrap();

        let count: i64 = conn.query_row("SELECT COUNT(*) FROM connections", [], |r| r.get(0)).unwrap();
        assert_eq!(count, 0, "an orphaned provisional row (no tools ever discovered, no live flow owns it) must be swept");
        let secrets: i64 = conn.query_row("SELECT COUNT(*) FROM secrets", [], |r| r.get(0)).unwrap();
        assert_eq!(secrets, 0, "the half-written client secret must be swept along with its connection, never orphaned on its own");
    }

    /// The other half of the orphan sweep's own dividing line: a row
    /// with the IDENTICAL shape (oauth, needs_reauth, zero tools) must
    /// survive when a live flow in THIS process still claims it —
    /// proves the sweep isn't simply "delete every needs_reauth oauth
    /// row with no tools," which would wrongly kill a real, in-progress
    /// attempt the instant any OTHER read (e.g. a background poll)
    /// happened to run during its own 5-minute interactive wait.
    #[test]
    fn sweep_orphaned_oauth_sign_ins_does_not_remove_a_row_a_live_flow_still_owns() {
        let conn = setup_db();
        insert_connection(&conn, "c1", "Riverside", "https://riverside.com", "needs_reauth");
        conn.execute("UPDATE connections SET auth_type = 'oauth' WHERE id = 'c1'", []).unwrap();

        let mut in_progress = HashSet::new();
        in_progress.insert("c1".to_string());
        sweep_orphaned_oauth_sign_ins(&conn, &in_progress).unwrap();

        let count: i64 = conn.query_row("SELECT COUNT(*) FROM connections", [], |r| r.get(0)).unwrap();
        assert_eq!(count, 1, "a row a live flow in THIS process still owns must never be swept, no matter how long it's been pending");
    }

    /// The sweep's other false-positive guard: a GENUINE needs_reauth
    /// oauth connection (previously fully connected, now broken for a
    /// real reason — a failed reauth, an expired refresh) that happens
    /// to have discovered tools must survive, proving the "zero tools"
    /// predicate is actually load-bearing here, not vacuously true for
    /// every needs_reauth oauth row regardless of history.
    #[test]
    fn sweep_orphaned_oauth_sign_ins_does_not_remove_a_genuine_needs_reauth_connection_with_discovered_tools() {
        let conn = setup_db();
        insert_connection(&conn, "c1", "Riverside", "https://riverside.com", "needs_reauth");
        conn.execute("UPDATE connections SET auth_type = 'oauth' WHERE id = 'c1'", []).unwrap();
        upsert_discovered_tools(&conn, "c1", &[sample_tool("cut_clip", Label::Acts)], true, None).unwrap();

        sweep_orphaned_oauth_sign_ins(&conn, &HashSet::new()).unwrap();

        let count: i64 = conn.query_row("SELECT COUNT(*) FROM connections", [], |r| r.get(0)).unwrap();
        assert_eq!(count, 1, "a connection that has EVER discovered tools has completed a sign-in at least once — never an orphan, no matter its current status");
    }

    /// #727: a signed-in oauth connection whose tool list could not be read
    /// and whose Test then got rejected (`needs_reauth` plus `last_error`,
    /// zero tools) is NOT an abandoned sign-in. The sweep must keep the
    /// row and its secret.
    #[test]
    #[serial_test::serial(keychain_override)]
    fn sweep_keeps_a_signed_in_oauth_row_that_went_needs_reauth_with_zero_tools() {
        let _kc = crate::keychain::test_support::KeychainGuard::set();
        let conn = setup_db();
        insert_connection(&conn, "c1", "Riverside", "https://riverside.com", "needs_reauth");
        conn.execute(
            "UPDATE connections SET auth_type = 'oauth', last_error = 'Riverside stopped accepting your sign-in.' WHERE id = 'c1'",
            [],
        )
        .unwrap();
        crate::secrets::bind_oauth_secret_to_connection(&conn, "sec-1", "Riverside sign-in", "c1", "https://riverside.com", "real-tokens").unwrap();

        sweep_orphaned_oauth_sign_ins(&conn, &HashSet::new()).unwrap();

        let count: i64 = conn.query_row("SELECT COUNT(*) FROM connections", [], |r| r.get(0)).unwrap();
        assert_eq!(count, 1, "a row with last_error set has been signed in; the sweep must not delete it");
        let secrets: i64 = conn.query_row("SELECT COUNT(*) FROM secrets", [], |r| r.get(0)).unwrap();
        assert_eq!(secrets, 1, "its saved sign-in must survive too");
    }

    /// #727: the by-name clear shares the sweep's predicate, so the same
    /// kind of row survives a new attempt under the same name.
    #[test]
    #[serial_test::serial(keychain_override)]
    fn clear_abandoned_by_name_keeps_the_same_kind_of_row() {
        let _kc = crate::keychain::test_support::KeychainGuard::set();
        let conn = setup_db();
        insert_connection(&conn, "c1", "Riverside", "https://riverside.com", "needs_reauth");
        conn.execute(
            "UPDATE connections SET auth_type = 'oauth', last_error = 'Riverside stopped accepting your sign-in.' WHERE id = 'c1'",
            [],
        )
        .unwrap();
        crate::secrets::bind_oauth_secret_to_connection(&conn, "sec-1", "Riverside sign-in", "c1", "https://riverside.com", "real-tokens").unwrap();
        let pending = mcp_oauth::PendingOAuthSignIn::default();

        let cleared = clear_abandoned_oauth_sign_in_by_name(&conn, "Riverside", &pending).unwrap();

        assert!(cleared.is_empty(), "a signed-in row must not be cleared by name");
        let count: i64 = conn.query_row("SELECT COUNT(*) FROM connections", [], |r| r.get(0)).unwrap();
        assert_eq!(count, 1);
        let secrets: i64 = conn.query_row("SELECT COUNT(*) FROM secrets", [], |r| r.get(0)).unwrap();
        assert_eq!(secrets, 1);
    }

    /// Ruling 2's "removed on cancel" / "removed on failure" halves,
    /// asserted through the actual surface the ruling names
    /// (`connections_list_impl`), not only the DB-row-count proxy the
    /// pre-ruling-1/2 tests above already used — both were already true
    /// before this ruling (every `_via` failure path already calls
    /// `connection_delete_impl`); this proves that guarantee extends to
    /// what the list itself shows afterward, not just what the row
    /// count says.
    #[tokio::test]
    #[serial_test::serial(keychain_override)]
    async fn connections_list_impl_shows_nothing_after_a_cancelled_or_failed_sign_in() {
        let _kc = crate::keychain::test_support::KeychainGuard::set();
        let conn = setup_db();
        let db = DbState::new(conn);
        let pending = mcp_oauth::PendingOAuthSignIn::default();
        let runtime = ConnectionRuntimeState::default();

        let result = connection_oauth_sign_in_start_via(
            &db,
            "Riverside",
            "https://riverside.com/mcp",
            &pending,
            &runtime,
            |_addr: String| async { Err(mcp_transport::OAuthDiscoveryError::PrmNoAuthorizationServers) },
            |_auth_url: String| async { panic!("must never open the browser when discovery fails") },
            None,
            |_addr: String, _bearer: Option<String>| async { panic!("must never discover tools in this test") },
        )
        .await;
        assert!(result.is_err(), "sanity: this is the discovery-failure path");

        let guard = db.0.lock().unwrap();
        let rows = connections_list_impl(&guard, None, &HashSet::new()).unwrap();
        assert!(rows.is_empty(), "a sign-in that failed must leave nothing in the list — not merely zero DB rows, but zero LISTED rows");
    }

    // ── Ruling 3 (#553, Matt, 2026-12-03): "Screen 8 shows the tool
    // count, so this is part of PR 3" — a completed sign-in must
    // populate tools (and protocol_version) before screen 8 renders.
    // `discover_tools_after_sign_in_via` is this mechanism's own test
    // seam, same shape as every other injectable `_via` function in
    // this module.

    fn oauth_discovery_result(protocol_version: &str, tool_names: &[&str]) -> mcp_transport::DiscoveryResult {
        mcp_transport::DiscoveryResult {
            tools: tool_names.iter().map(|n| sample_tool(n, Label::Reads)).collect(),
            protocol_version: Some(protocol_version.to_string()),
        }
    }

    /// Red reason: `discover_tools_after_sign_in_via` didn't exist —
    /// nothing discovered tools on a fresh oauth sign-in at all, the
    /// exact gap piece 7's own prior session flagged. Also proves the
    /// bearer value handed to discovery is the access token
    /// `store_oauth_tokens` just wrote, read back through the ONE
    /// sanctioned reader (`secrets::value_for_connection`) — never a
    /// second, divergent read of the stored blob.
    #[tokio::test]
    #[serial_test::serial(keychain_override)]
    async fn discover_tools_after_sign_in_via_populates_tools_and_protocol_version() {
        let _kc = crate::keychain::test_support::KeychainGuard::set();
        let conn = setup_db();
        insert_connection(&conn, "c1", "Riverside", "https://riverside.com", "connected");
        conn.execute("UPDATE connections SET auth_type = 'oauth' WHERE id = 'c1'", []).unwrap();
        crate::secrets::store_oauth_tokens(&conn, "c1", "Riverside", "https://riverside.com", "fresh-access-token-xyz", None, crate::secrets::TokenExpiry::Unknown).unwrap();
        let db = DbState::new(conn);

        let seen_bearer = std::sync::Arc::new(std::sync::Mutex::new(None));
        let seen_bearer_clone = seen_bearer.clone();
        discover_tools_after_sign_in_via(&db, "c1", "https://riverside.com/mcp", move |_addr: String, bearer: Option<String>| {
            *seen_bearer_clone.lock().unwrap() = bearer;
            async move { Ok(oauth_discovery_result("2026-07-28", &["cut_clip", "export_video"])) }
        })
        .await
        .unwrap();

        assert_eq!(seen_bearer.lock().unwrap().as_deref(), Some("fresh-access-token-xyz"), "discovery must authenticate with the access token this sign-in just stored");

        let guard = db.0.lock().unwrap();
        let protocol_version: Option<String> =
            guard.query_row("SELECT protocol_version FROM connections WHERE id = 'c1'", [], |r| r.get(0)).unwrap();
        assert_eq!(protocol_version, Some("2026-07-28".to_string()), "screen 8 needs protocol_version populated too, not only the tool count");
        let tool_count: i64 = guard.query_row("SELECT COUNT(*) FROM connection_tools WHERE connection_id = 'c1'", [], |r| r.get(0)).unwrap();
        assert_eq!(tool_count, 2, "both discovered tools must be written, through the existing upsert_discovered_tools writer");
    }

    /// #719: a discovery failure right after a completed sign-in must not
    /// undo the sign-in, and must not be reported as `connected` with "0
    /// tools" either. The connection stays (tokens kept) in `error`, with
    /// the reached-but-unreadable reason stored, and the summary says so.
    #[tokio::test]
    #[serial_test::serial(keychain_override)]
    async fn discover_tools_after_sign_in_via_marks_the_connection_unreadable_when_discovery_fails() {
        let _kc = crate::keychain::test_support::KeychainGuard::set();
        let conn = setup_db();
        insert_connection(&conn, "c1", "Riverside", "https://riverside.com", "needs_reauth");
        conn.execute("UPDATE connections SET auth_type = 'oauth' WHERE id = 'c1'", []).unwrap();
        crate::secrets::store_oauth_tokens(&conn, "c1", "Riverside", "https://riverside.com", "fresh-access-token-xyz", None, crate::secrets::TokenExpiry::Unknown).unwrap();
        let db = DbState::new(conn);

        let result = discover_tools_after_sign_in_via(&db, "c1", "https://riverside.com/mcp", |_addr: String, _bearer: Option<String>| async {
            Err(mcp_transport::ConnectError::ToolListUnreadable)
        })
        .await;

        assert_eq!(result, Ok(false), "a post-sign-in discovery failure must not bubble up and undo the sign-in, and must report that discovery did not succeed");
        let guard = db.0.lock().unwrap();
        let (status, last_error): (String, Option<String>) =
            guard.query_row("SELECT status, last_error FROM connections WHERE id = 'c1'", [], |r| Ok((r.get(0)?, r.get(1)?))).unwrap();
        assert_eq!(status, "error", "the connection must not be left looking connected");
        assert_eq!(last_error, Some("Pane reached Riverside but couldn't read its tool list.".to_string()));
        let tool_count: i64 = guard.query_row("SELECT COUNT(*) FROM connection_tools WHERE connection_id = 'c1'", [], |r| r.get(0)).unwrap();
        assert_eq!(tool_count, 0);
        let kept = crate::secrets::value_for_connection(&guard, "c1").unwrap();
        assert_eq!(kept.as_deref(), Some("fresh-access-token-xyz"), "the sign-in tokens must be kept so Test can recover it");
        let summary = connections_list_impl(&guard, None, &HashSet::new()).unwrap().remove(0);
        assert!(summary.tool_list_unreadable, "the summary must carry the reason as a flag, not only as text");
    }

    /// #719: a post-sign-in failure other than a 401 or 403 (here,
    /// unreachable) is reported as "signed in, tool list unreadable": the
    /// sign-in itself just worked, so the service was reached. A 401 or
    /// 403 has its own reason (#811, the test below).
    #[tokio::test]
    #[serial_test::serial(keychain_override)]
    async fn discover_tools_after_sign_in_via_treats_a_non_401_or_403_failure_as_unreadable() {
        let _kc = crate::keychain::test_support::KeychainGuard::set();
        let conn = setup_db();
        insert_connection(&conn, "c1", "Riverside", "https://riverside.com", "needs_reauth");
        conn.execute("UPDATE connections SET auth_type = 'oauth' WHERE id = 'c1'", []).unwrap();
        crate::secrets::store_oauth_tokens(&conn, "c1", "Riverside", "https://riverside.com", "tok", None, crate::secrets::TokenExpiry::Unknown).unwrap();
        let db = DbState::new(conn);

        let result = discover_tools_after_sign_in_via(&db, "c1", "https://riverside.com/mcp", |_addr: String, _bearer: Option<String>| async {
            Err(mcp_transport::ConnectError::Unreachable)
        })
        .await;

        assert_eq!(result, Ok(false));
        let guard = db.0.lock().unwrap();
        let summary = connections_list_impl(&guard, None, &HashSet::new()).unwrap().remove(0);
        assert_eq!(summary.status, "error");
        assert!(summary.tool_list_unreadable);
    }

    /// #811 item 3. Red on 4b2acaf: a 401 or 403 right after sign-in was
    /// collapsed to the tool-list-unreadable reason.
    #[tokio::test]
    #[serial_test::serial(keychain_override)]
    async fn discover_tools_after_sign_in_via_keeps_a_401_or_403_as_its_own_refused_reason() {
        let _kc = crate::keychain::test_support::KeychainGuard::set();
        let conn = setup_db();
        insert_connection(&conn, "c1", "Basecamp", "https://basecamp.example.com", "needs_reauth");
        conn.execute("UPDATE connections SET auth_type = 'oauth' WHERE id = 'c1'", []).unwrap();
        crate::secrets::store_oauth_tokens(&conn, "c1", "Basecamp", "https://basecamp.example.com", "tok", None, crate::secrets::TokenExpiry::Unknown).unwrap();
        let db = DbState::new(conn);

        let result = discover_tools_after_sign_in_via(&db, "c1", "https://basecamp.example.com/mcp", |_addr: String, _bearer: Option<String>| async {
            Err(mcp_transport::ConnectError::KeyRejected)
        })
        .await;

        assert_eq!(result, Ok(false));
        let guard = db.0.lock().unwrap();
        let summary = connections_list_impl(&guard, None, &HashSet::new()).unwrap().remove(0);
        assert_eq!(summary.status, "error");
        assert_eq!(
            summary.last_error.as_deref(),
            Some("Basecamp signed you in, but then refused Pane's first request. Some services need an account owner or administrator to approve a new app before it can connect. Ask the owner, then try again.")
        );
        assert!(!summary.tool_list_unreadable, "a refusal is not an unreadable tool list");
    }

    /// #719: a real success, including a real zero-tool success, is not
    /// the unreadable state.
    #[tokio::test]
    #[serial_test::serial(keychain_override)]
    async fn discover_tools_after_sign_in_via_reports_success_for_zero_tools_without_the_unreadable_flag() {
        let _kc = crate::keychain::test_support::KeychainGuard::set();
        let conn = setup_db();
        insert_connection(&conn, "c1", "Riverside", "https://riverside.com", "needs_reauth");
        conn.execute("UPDATE connections SET auth_type = 'oauth' WHERE id = 'c1'", []).unwrap();
        crate::secrets::store_oauth_tokens(&conn, "c1", "Riverside", "https://riverside.com", "tok", None, crate::secrets::TokenExpiry::Unknown).unwrap();
        let db = DbState::new(conn);

        let result = discover_tools_after_sign_in_via(&db, "c1", "https://riverside.com/mcp", |_addr: String, _bearer: Option<String>| async {
            Ok(oauth_discovery_result("2026-07-28", &[]))
        })
        .await;

        assert_eq!(result, Ok(true));
        let guard = db.0.lock().unwrap();
        let summary = connections_list_impl(&guard, None, &HashSet::new()).unwrap().remove(0);
        assert!(!summary.tool_list_unreadable);
    }

    /// #719: an `error` connection whose reason is something else (the
    /// service could not be reached) is NOT the unreadable state.
    #[test]
    fn connections_list_impl_does_not_flag_an_ordinary_error_as_unreadable() {
        let conn = setup_db();
        insert_connection(&conn, "c1", "Riverside", "https://riverside.com", "error");
        conn.execute("UPDATE connections SET last_error = 'Pane couldn''t reach this address.' WHERE id = 'c1'", []).unwrap();
        let rows = connections_list_impl(&conn, None, &HashSet::new()).unwrap();
        assert!(!rows[0].tool_list_unreadable);
    }

    /// #719: the Test button's failure path stores the reached-but-
    /// unreadable reason, and the summary built from it carries the flag.
    #[test]
    fn unreadable_reason_stored_by_test_reads_back_as_the_flag() {
        let conn = setup_db();
        insert_connection(&conn, "c1", "Riverside", "https://riverside.com", "error");
        conn.execute(
            "UPDATE connections SET last_error = ?1 WHERE id = 'c1'",
            params![mcp_transport::ConnectError::ToolListUnreadable.user_message("Riverside")],
        )
        .unwrap();
        let rows = connections_list_impl(&conn, None, &HashSet::new()).unwrap();
        assert!(rows[0].tool_list_unreadable);
    }

    /// #719: the "unreadable" reason names the connection, so a rename must
    /// carry it along, or the flag goes false and the banner falls back to
    /// the wrong "couldn't reach" text.
    #[test]
    fn connection_rename_impl_keeps_the_unreadable_flag_after_a_rename() {
        let conn = setup_db();
        insert_connection(&conn, "c1", "Riverside", "https://riverside.com", "error");
        conn.execute(
            "UPDATE connections SET last_error = ?1 WHERE id = 'c1'",
            params![mcp_transport::ConnectError::ToolListUnreadable.user_message("Riverside")],
        )
        .unwrap();

        connection_rename_impl(&conn, "c1", "Riverside Studio").unwrap();

        let rows = connections_list_impl(&conn, None, &HashSet::new()).unwrap();
        assert_eq!(rows[0].name, "Riverside Studio");
        assert!(rows[0].tool_list_unreadable, "the flag must survive a rename");
        assert_eq!(rows[0].last_error.as_deref(), Some("Pane reached Riverside Studio but couldn't read its tool list."));
    }

    /// #719: a rename must leave any other stored reason alone.
    #[test]
    fn connection_rename_impl_leaves_an_unrelated_last_error_untouched() {
        let conn = setup_db();
        insert_connection(&conn, "c1", "Riverside", "https://riverside.com", "error");
        conn.execute("UPDATE connections SET last_error = 'Pane couldn''t reach this address.' WHERE id = 'c1'", []).unwrap();

        connection_rename_impl(&conn, "c1", "Riverside Studio").unwrap();

        let rows = connections_list_impl(&conn, None, &HashSet::new()).unwrap();
        assert_eq!(rows[0].last_error.as_deref(), Some("Pane couldn't reach this address."));
        assert!(!rows[0].tool_list_unreadable);
    }

    // ── #817 PR 5: reason flags, rename, tool naming, tool order ────────────

    /// A stored reason that names a connection, `text` built by the code that
    /// stores it. `current` is what rename leaves (old wording becomes current).
    /// `flags` is (saved_sign_in_unreadable, tool_list_not_saved, tool_list_unreadable).
    struct Stored {
        label: &'static str,
        auth: &'static str,
        status: &'static str,
        text: String,
        current: String,
        flags: (bool, bool, bool),
    }

    fn stored_by_refresh(name: &str, reason: crate::ai::mcp_oauth::RefreshFailureReason) -> String {
        let db = DbState::new({
            let conn = Connection::open_in_memory().unwrap();
            crate::migrations::run_migrations(&conn).unwrap();
            conn
        });
        db.0.lock().unwrap().execute(
            "INSERT INTO connections (id, name, slug, kind, url, origin, auth_type, status, created_at, updated_at)
             VALUES ('r1', ?1, 'r1', 'mcp_http', 'https://x.test', 'https://x.test', 'oauth', 'connected', datetime('now'), datetime('now'))",
            params![name],
        )
        .unwrap();
        let app = tauri::test::mock_builder()
            .plugin(tauri_plugin_notification::init())
            .build(tauri::test::mock_context(tauri::test::noop_assets()))
            .unwrap();
        let failure = crate::ai::mcp_oauth::RefreshFailure { reason, detail: String::new() };
        crate::ai::mcp_oauth::apply_refresh_failure(app.handle(), &db, "r1", name, &failure);
        let stored: String = db.0.lock().unwrap().query_row("SELECT last_error FROM connections WHERE id = 'r1'", [], |r| r.get(0)).unwrap();
        stored
    }

    /// Every reason the code stores that names the connection. Needs the
    /// keychain override (the refresh code reads it).
    fn stored_reasons_naming(name: &str) -> Vec<Stored> {
        use crate::ai::mcp_oauth::{RefreshFailureReason as R, SignInError};
        use mcp_transport::ConnectError as E;
        let st = |label, auth, status, text: String, flags| Stored { label, auth, status, current: text.clone(), text, flags };
        let none = (false, false, false);
        let mut out = vec![
            st("key_rejected", "api_key", "error", E::KeyRejected.user_message(name), none),
            st("tool_list_unreadable", "oauth", "error", E::ToolListUnreadable.user_message(name), (false, false, true)),
            st("refused_after_sign_in", "oauth", "error", refused_after_sign_in_message(name), none),
            st("tool_list_not_saved", "oauth", "error", LocalFailure::ToolListNotSaved.user_message(name), (false, true, false)),
            st("key_tool_list_not_saved", "api_key", "error", LocalFailure::KeyToolListNotSaved.user_message(name), (false, true, false)),
            st("keyless_tool_list_not_saved", "none", "error", LocalFailure::KeylessToolListNotSaved.user_message(name), (false, true, false)),
            st("saved_sign_in_unreadable", "oauth", "error", LocalFailure::SavedSignInUnreadable.user_message(name), (true, false, false)),
            st("saved_key_unreadable", "api_key", "error", LocalFailure::SavedKeyUnreadable.user_message(name), none),
            st("no_sign_in", "oauth", "needs_reauth", no_sign_in_line(name), none),
            st("refresh_endpoints_changed", "oauth", "needs_reauth", stored_by_refresh(name, R::EndpointsChanged), none),
            st("refresh_storage_failed", "oauth", "needs_reauth", stored_by_refresh(name, R::StorageFailed), none),
            st("refresh_rejected", "oauth", "needs_reauth", stored_by_refresh(name, R::Rejected), none),
        ];
        // `connection_reauth_oauth_via` stores `SignInError::user_message` for a failed re-sign-in.
        for (label, e) in [
            ("sign_in_timed_out", SignInError::TimedOut),
            ("sign_in_cancelled", SignInError::Cancelled),
            ("sign_in_refused", SignInError::Refused("access_denied".to_string())),
            ("sign_in_reply_mismatch", SignInError::ReplyMismatch),
            ("sign_in_finish_failed", SignInError::FinishFailed),
        ] {
            out.push(st(label, "oauth", "needs_reauth", e.user_message(name), none));
        }
        // What 1.0.96 stored before the wording changed (#817, #841).
        let mut old = st(
            "old_saved_sign_in_unreadable",
            "oauth",
            "error",
            format!("{} signed you in, but Pane couldn't read its saved sign-in on this computer. Press Sign in again to try once more.", name),
            (true, false, false),
        );
        old.current = LocalFailure::SavedSignInUnreadable.user_message(name);
        out.push(old);
        let mut old = st(
            "old_tool_list_not_saved",
            "oauth",
            "error",
            format!("{} signed you in, but Pane couldn't save its tool list on this computer. Your sign-in is kept. Press Test again to try once more.", name),
            (false, true, false),
        );
        old.current = LocalFailure::ToolListNotSaved.user_message(name);
        out.push(old);
        out
    }

    fn stored_reasons_not_naming() -> Vec<String> {
        vec![
            "Pane couldn't reach this address.".to_string(),
            NO_SAVED_KEY_LINE.to_string(),
            TEST_UNREADABLE_LINE.to_string(),
            mcp_oauth::SignInError::SetupFailed.user_message(""),
            "Your sign-in ended on Dec 1, 2026.".to_string(),
            LocalFailure::SavedSignInUnreadable.user_message("Linear"), // names another connection
        ]
    }

    /// Each function that stores a reason in `last_error`, with the table
    /// labels (`stored_reasons_naming`) of the name-bearing reasons it
    /// stores. The scan below pins the functions; the enforcement test pins
    /// the labels, so a counted writer cannot be left out of the table.
    const WRITER_REASON_GROUPS: &[(&str, &[&str])] = &[
        ("apply_refresh_failure", &["refresh_endpoints_changed", "refresh_storage_failed", "refresh_rejected"]),
        ("connection_reauth_oauth_via", &["sign_in_timed_out", "sign_in_cancelled", "sign_in_refused", "sign_in_reply_mismatch", "sign_in_finish_failed"]),
        ("connection_rename_impl", &[]), // carries the reasons above
        ("connection_test_via", &["no_sign_in", "key_rejected"]),
        ("reconcile_missing_keychain_entries", &[]), // the no-key line names nothing
        (
            "set_error_reason",
            &[
                "refused_after_sign_in",
                "tool_list_unreadable",
                "tool_list_not_saved",
                "key_tool_list_not_saved",
                "keyless_tool_list_not_saved",
                "saved_sign_in_unreadable",
                "saved_key_unreadable",
            ],
        ),
        ("recheck_endpoints_at_test", &["refresh_endpoints_changed"]),
        ("secrets_delete_impl", &[]), // the no-key line names nothing
    ];

    fn seed_reason(conn: &Connection, name: &str, auth_type: &str, status: &str, reason: &str) {
        insert_connection(conn, "c1", name, "https://riverside.com", status);
        conn.execute("UPDATE connections SET auth_type = ?1, last_error = ?2 WHERE id = 'c1'", params![auth_type, reason]).unwrap();
    }

    /// Items 12 and 13: the flags come from the stored reason on the Rust
    /// side (current wording and the 1.0.96 wording), and rename moves EVERY
    /// stored reason that names the connection to the new name, flags
    /// following. Red on 41eefc2: the two flags did not exist and only
    /// tool-list-unreadable moved.
    #[test]
    #[serial_test::serial(keychain_override)]
    fn connection_rename_impl_carries_every_stored_reason_that_names_the_connection() {
        let _kc = KeychainGuard::set();
        let new_names = stored_reasons_naming("Riverside Studio");
        let state = |conn: &Connection| {
            let r = connections_list_impl(conn, None, &HashSet::new()).unwrap().remove(0);
            (r.last_error.clone(), (r.saved_sign_in_unreadable, r.tool_list_not_saved, r.tool_list_unreadable))
        };
        let mut failures = Vec::new();
        for old in stored_reasons_naming("Riverside") {
            let new = new_names.iter().find(|n| n.label == old.label).unwrap();
            let conn = setup_db();
            seed_reason(&conn, "Riverside", old.auth, old.status, &old.text);
            if state(&conn).1 != old.flags {
                failures.push(format!("{}: flags before the rename are wrong", old.label));
            }
            connection_rename_impl(&conn, "c1", "Riverside Studio").unwrap();
            if state(&conn) != (Some(new.current.clone()), new.flags) {
                failures.push(format!("{}: after the rename {:?}, wanted {:?}", old.label, state(&conn), (&new.current, new.flags)));
            }
        }
        assert!(failures.is_empty(), "rename did not carry: {:#?}", failures);
    }

    /// Items 12 and 13: a reason that does not name the connection is left
    /// alone by rename and sets no flag.
    #[test]
    fn a_reason_that_does_not_name_the_connection_is_left_alone_and_sets_no_flag() {
        for text in stored_reasons_not_naming() {
            let conn = setup_db();
            seed_reason(&conn, "Riverside", "oauth", "error", &text);
            let row = &connections_list_impl(&conn, None, &HashSet::new()).unwrap()[0];
            assert!(!row.saved_sign_in_unreadable && !row.tool_list_not_saved && !row.tool_list_unreadable, "flag set for: {}", text);
            connection_rename_impl(&conn, "c1", "Riverside Studio").unwrap();
            let stored: String = conn.query_row("SELECT last_error FROM connections WHERE id = 'c1'", [], |r| r.get(0)).unwrap();
            assert_eq!(stored, text, "rename changed a reason that does not name this connection");
        }
        // The right text in the wrong state or kind sets no flag.
        let own = LocalFailure::SavedSignInUnreadable.user_message("Riverside");
        for (auth, status) in [("oauth", "connected"), ("api_key", "error")] {
            let conn = setup_db();
            seed_reason(&conn, "Riverside", auth, status, &own);
            assert!(!connections_list_impl(&conn, None, &HashSet::new()).unwrap()[0].saved_sign_in_unreadable, "{} {}", auth, status);
        }
    }

    /// Item 13, the enforcement: a stored text holds the name "Zed" exactly
    /// when `named_reasons` lists it, so a name-bearing reason rename would
    /// not carry fails here. The matches have no wildcard arm: a new
    /// `LocalFailure`, `ConnectError`, or `RefreshFailureReason` variant
    /// stops this file compiling until handled. Mutation: drop an entry from
    /// `NamedReason::ALL`, this reddens.
    #[test]
    #[serial_test::serial(keychain_override)]
    fn rename_carries_exactly_the_stored_reasons_that_name_the_connection() {
        use crate::ai::mcp_oauth::{RefreshFailureReason as R, SignInError};
        use mcp_transport::ConnectError as E;
        let _kc = KeychainGuard::set();
        let _ = |f: &LocalFailure| match f {
            LocalFailure::ToolListNotSaved
            | LocalFailure::SavedSignInUnreadable
            | LocalFailure::KeyToolListNotSaved
            | LocalFailure::KeylessToolListNotSaved
            | LocalFailure::SavedKeyUnreadable => (),
        };
        let _ = |e: &E| match e {
            E::Unreachable | E::TimedOut | E::KeyRejected | E::NotMcp | E::Moved { .. } | E::ToolListUnreadable | E::ToolCallFailed(_) | E::Other(_) => (),
        };
        let _ = |r: &R| match r {
            R::EndpointsChanged | R::StorageFailed | R::Rejected | R::NotReached => (),
        };
        let _ = |e: &SignInError| match e {
            SignInError::TimedOut
            | SignInError::Cancelled
            | SignInError::Refused(_)
            | SignInError::BrowserCouldNotOpen
            | SignInError::ReplyMismatch
            | SignInError::SetupFailed
            | SignInError::FinishFailed
            | SignInError::TokenSaveFailed
            | SignInError::ClientIdRejected(_) => (),
        };
        let name = "Zed";
        let mut every: Vec<(String, String)> = stored_reasons_naming(name).into_iter().map(|r| (r.label.to_string(), r.text)).collect();
        for e in [E::Unreachable, E::TimedOut, E::NotMcp, E::Moved { location: None }, E::Other("other".to_string())] {
            every.push(("connect_error".to_string(), e.user_message(name)));
        }
        // The other `SignInError`s: two name nothing, one is the refresh line already in the table.
        for e in [SignInError::BrowserCouldNotOpen, SignInError::SetupFailed, SignInError::ClientIdRejected("Paste the client ID.".to_string()), SignInError::TokenSaveFailed] {
            every.push(("sign_in_other".to_string(), e.user_message(name)));
        }
        every.extend(stored_reasons_not_naming().into_iter().map(|t| ("not_naming".to_string(), t)));
        let listed: Vec<String> = named_reasons(name).into_iter().map(|(_, t)| t).collect();
        let mut problems = Vec::new();
        for (label, text) in &every {
            if text.contains(name) != listed.contains(text) {
                problems.push(format!("{}: names the connection = {}, listed = {}: {}", label, text.contains(name), listed.contains(text), text));
            }
        }
        for text in listed.iter().filter(|t| !every.iter().any(|(_, e)| e == *t)) {
            problems.push(format!("listed but nothing stores it: {}", text));
        }
        // Every writer's group is in the table, and every table row belongs to a writer.
        let labels: Vec<&str> = stored_reasons_naming(name).iter().map(|r| r.label).collect();
        let grouped: Vec<&str> = WRITER_REASON_GROUPS.iter().flat_map(|(_, ls)| ls.iter().copied()).collect();
        for l in &grouped {
            if !labels.contains(l) {
                problems.push(format!("a writer group names a row the table does not have: {}", l));
            }
        }
        for l in labels.iter().filter(|l| !l.starts_with("old_")) {
            if !grouped.contains(l) {
                problems.push(format!("table row stored by no counted writer: {}", l));
            }
        }
        assert!(problems.is_empty(), "{:#?}", problems);
    }

    /// Item 13, the tripwire: the functions that store a reason in
    /// `last_error` are exactly the ones in `WRITER_REASON_GROUPS` (nine
    /// statements), and the enforcement test above ties each group to table
    /// rows. Mutation: add another writer, this reddens.
    #[test]
    fn only_the_listed_functions_store_a_reason_in_last_error() {
        let mut statements = 0;
        let mut writers: Vec<String> = Vec::new();
        for src in [include_str!("mcp_connections.rs"), include_str!("mcp_oauth.rs"), include_str!("../secrets.rs")] {
            let prod = production_text_collapsed(src);
            let mut at = 0;
            while let Some(i) = prod[at..].find("UPDATE connections SET ") {
                let start = at + i;
                let end = prod[start + 1..].find('"').map_or(prod.len(), |e| start + 1 + e);
                let stmt = &prod[start..end];
                if stmt.contains("last_error = ") && !stmt.contains("last_error = NULL") {
                    statements += 1;
                    let before = &prod[..start];
                    let f = before.match_indices("fn ").filter_map(|(f, _)| {
                        let n: String = before[f + 3..].chars().take_while(|c| c.is_alphanumeric() || *c == '_').collect();
                        matches!(before[f + 3 + n.len()..].chars().next(), Some('(') | Some('<')).then_some(n)
                    });
                    writers.push(f.last().unwrap_or_default());
                }
                at = end;
            }
        }
        writers.sort();
        writers.dedup();
        let mut listed: Vec<String> = WRITER_REASON_GROUPS.iter().map(|(f, _)| f.to_string()).collect();
        listed.sort();
        assert_eq!((statements, writers), (9, listed), "a statement that stores a reason was added or removed: add the function and its table rows to `WRITER_REASON_GROUPS`");
    }

    /// Item 9b: the detail lists tools by plain name, as the screen shows
    /// them, ignoring letter case. Red on 41eefc2: ordered by `pane_name`.
    #[test]
    fn connection_detail_lists_tools_by_their_plain_names() {
        let conn = setup_db();
        insert_connection(&conn, "c1", "Linear", "https://linear.test", "connected");
        for (remote, pane) in [("alpha_tool", "zz__alpha_tool"), ("beta_tool", "linear__beta_tool"), ("charlie_tool", "linear__charlie_tool"), ("Zeta_tool", "linear__Zeta_tool")] {
            conn.execute(
                "INSERT INTO connection_tools (connection_id, remote_name, pane_name, description, input_schema, label, label_source, content_hash)
                 VALUES ('c1', ?1, ?2, '', '{}', 'reads', 'service', 'h')",
                params![remote, pane],
            )
            .unwrap();
        }
        let detail = connection_detail_impl(&conn, "c1", &HashSet::new()).unwrap();
        let order: Vec<&str> = detail.tools.iter().map(|t| t.remote_name.as_str()).collect();
        assert_eq!(order, vec!["alpha_tool", "beta_tool", "charlie_tool", "Zeta_tool"], "ordered as you read them, not by letter case");
    }

    /// Item 8 (§41.2 rule 1, Matt's Q6): only the first 40 characters of
    /// the slug go into a tool's name. Red on the old code: the whole slug went
    /// in and the cut at 64 ate the tool's own name.
    #[test]
    fn a_long_slug_leaves_room_for_the_tool_name() {
        let slug = "a".repeat(70);
        let a = base_pane_name(&slug, "list_projects");
        let b = base_pane_name(&slug, "create_project");
        assert_eq!(a, format!("{}__list_projects", "a".repeat(40)));
        assert_eq!(b, format!("{}__create_project", "a".repeat(40)));
        assert_ne!(a, b);
        assert!(a.chars().count() <= PANE_NAME_MAX_CHARS);
    }

    /// Item 8: a slug of 40 characters or fewer, and the 64-character cut
    /// on the whole name, behave as before.
    #[test]
    fn a_short_slug_and_a_long_tool_name_are_named_as_before() {
        assert_eq!(base_pane_name("linear", "save_issue"), "linear__save_issue");
        assert_eq!(base_pane_name(&"b".repeat(40), "t"), format!("{}__t", "b".repeat(40)));
        let long_tool = "t".repeat(80);
        let name = base_pane_name(&"b".repeat(40), &long_tool);
        assert_eq!(name.chars().count(), PANE_NAME_MAX_CHARS);
        assert!(name.starts_with(&format!("{}__", "b".repeat(40))));
    }

    /// Item 8: characters outside `A-Za-z0-9_-` become `_`, a slug letter
    /// that is not ASCII counts as one of the 40 characters.
    #[test]
    fn a_slug_with_letters_outside_ascii_counts_characters_not_bytes() {
        let slug = "é".repeat(50);
        let name = base_pane_name(&slug, "x");
        assert_eq!(name, format!("{}__x", "_".repeat(40)));
    }

    /// Item 8 and rule 4: a new tool on a long-slug connection gets the
    /// capped name, and a name already stored is never changed.
    #[test]
    fn a_stored_name_is_never_changed_and_a_new_tool_gets_the_capped_name() {
        let conn = setup_db();
        let long_name = "x".repeat(70);
        insert_connection(&conn, "c1", &long_name, "https://long.test", "connected");
        let slug = slug_for(&long_name);
        let old_style: String = format!("{}__list_projects", slug).chars().take(64).collect();
        conn.execute(
            "INSERT INTO connection_tools (connection_id, remote_name, pane_name, description, input_schema, label, label_source, content_hash)
             VALUES ('c1', 'list_projects', ?1, 'A tool', '{}', 'reads', 'service', 'h')",
            params![old_style],
        )
        .unwrap();
        write_discovered_tools(&conn, "c1", &[sample_tool("list_projects", Label::Reads), sample_tool("create_project", Label::Acts)], false, None).unwrap();
        let stored = |remote: &str| -> String { conn.query_row("SELECT pane_name FROM connection_tools WHERE remote_name = ?1", params![remote], |r| r.get(0)).unwrap() };
        assert_eq!(stored("list_projects"), old_style, "an existing stored name must not change");
        assert_eq!(stored("create_project"), format!("{}__create_project", "x".repeat(40)));
    }

    /// Item 8 and rule 5: a legacy bare row is renamed to the capped name,
    /// and a row stored under the old uncapped rule keeps its name.
    #[test]
    fn a_legacy_bare_row_gets_the_capped_name_and_an_old_uncapped_row_keeps_its_own() {
        let conn = setup_db();
        let long_name = "y".repeat(70);
        insert_connection(&conn, "c1", &long_name, "https://long2.test", "connected");
        let slug = slug_for(&long_name);
        let old_style: String = format!("{}__create_project", slug).chars().take(64).collect();
        for (remote, stored) in [("list_projects", "list_projects"), ("create_project", old_style.as_str())] {
            conn.execute(
                "INSERT INTO connection_tools (connection_id, remote_name, pane_name, description, input_schema, label, label_source, content_hash)
                 VALUES ('c1', ?1, ?2, 'A tool', '{}', 'reads', 'service', 'h')",
                params![remote, stored],
            )
            .unwrap();
        }
        write_discovered_tools(&conn, "c1", &[sample_tool("list_projects", Label::Reads), sample_tool("create_project", Label::Reads)], false, None).unwrap();
        let stored = |remote: &str| -> String { conn.query_row("SELECT pane_name FROM connection_tools WHERE remote_name = ?1", params![remote], |r| r.get(0)).unwrap() };
        assert_eq!(stored("list_projects"), format!("{}__list_projects", "y".repeat(40)));
        assert_eq!(stored("create_project"), old_style);
    }

    // ── §41.5 v21, #811 PR B2: a failed local save keeps its own class ──────

    const TOOL_LIST_NOT_SAVED_BASECAMP: &str =
        "Basecamp signed you in, but Pane couldn't save its tool list on this computer. Your sign-in is still saved. Press Test again to try once more.";
    const SAVED_SIGN_IN_UNREADABLE_RIVERSIDE: &str =
        "Riverside signed you in, but Pane couldn't read that sign-in back from your system keychain. Press Sign in again.";

    /// Text that must never reach a stored reason, a returned summary, or a
    /// screen (scope "Audit fails on"), plus the triggers' own message.
    const INTERNAL_TEXT: [&str; 7] =
        ["upsert_discovered_tools", "UNIQUE", "insert failed", "DB lock", "value_for_connection", "induced", "store_discovered_tools"];

    fn assert_no_internal_text(what: &str, text: &str) {
        for needle in INTERNAL_TEXT {
            assert!(!text.contains(needle), "{} must not carry internal text {:?}: {}", what, needle, text);
        }
    }

    fn status_and_reason(db: &DbState, id: &str) -> (String, Option<String>) {
        db.0.lock().unwrap().query_row("SELECT status, last_error FROM connections WHERE id = ?1", params![id], |r| Ok((r.get(0)?, r.get(1)?))).unwrap()
    }

    /// A keychain that stores, then fails every read of an entry it holds:
    /// the sign-in's tokens are stored, but reading them back errors.
    struct UnreadableAfterStoreKeychain(std::sync::Mutex<HashMap<String, String>>);

    impl crate::keychain::KeychainProvider for UnreadableAfterStoreKeychain {
        fn store_password(&self, account: &str, password: &str) -> Result<(), String> {
            self.0.lock().unwrap().insert(account.to_string(), password.to_string());
            Ok(())
        }
        fn get_password(&self, account: &str) -> Result<Option<String>, String> {
            if self.0.lock().unwrap().contains_key(account) {
                Err("induced keychain read failure".to_string())
            } else {
                Ok(None)
            }
        }
        fn delete_password(&self, account: &str) -> Result<(), String> {
            self.0.lock().unwrap().remove(account);
            Ok(())
        }
    }

    /// Scope B2 test 1 (#811 item 1 of Matt's trace). Red on f98a8fd: the
    /// failed tool write returned `Err` with the raw database text and the
    /// row stayed `needs_reauth` with its old reason.
    #[tokio::test]
    #[serial_test::serial(keychain_override)]
    async fn connection_reauth_oauth_via_a_failed_local_write_sets_error_with_the_plain_reason() {
        let _kc = crate::keychain::test_support::KeychainGuard::set();
        let mut server = mockito::Server::new_async().await;
        let (db, token_mock) = stuck_oauth_row_with_mock_token_endpoint(&mut server).await;
        db.0.lock().unwrap().execute_batch(ABORT_TOOL_INSERT).unwrap();

        let summary = connection_reauth_oauth_via(&db, &ConnectionRuntimeState::default(), "c1", complete_the_sign_in, Some(reqwest::Client::new()), |_addr: String, _bearer: Option<String>| async {
            Ok(oauth_discovery_result("2026-07-28", &["list_projects"]))
        })
        .await
        .expect("the sign-in worked, so the call reports the row, not an error");

        assert!(token_mock.matched_async().await, "the token exchange must actually have happened");
        assert_eq!(summary.status, "error");
        assert_eq!(summary.last_error.as_deref(), Some(TOOL_LIST_NOT_SAVED_BASECAMP));
        assert!(!summary.tool_list_unreadable, "a failed local save is not an unreadable tool list");
        assert_eq!(status_and_reason(&db, "c1"), ("error".to_string(), Some(TOOL_LIST_NOT_SAVED_BASECAMP.to_string())));
        let guard = db.0.lock().unwrap();
        assert_eq!(crate::secrets::value_for_connection(&guard, "c1").unwrap().as_deref(), Some("tok-reauth"), "the new tokens must be kept");
        let tools: i64 = guard.query_row("SELECT COUNT(*) FROM connection_tools WHERE connection_id = 'c1'", [], |r| r.get(0)).unwrap();
        assert_eq!(tools, 0, "no half list");
    }

    /// Scope B2 test 2 (#811, the v1.0.94 first sign-in). Red on f98a8fd:
    /// the failed tool write returned `Err` with the raw database text.
    #[tokio::test]
    #[serial_test::serial(keychain_override)]
    async fn connection_oauth_sign_in_start_via_signed_with_a_failed_local_write_reports_error_not_err() {
        let _kc = crate::keychain::test_support::KeychainGuard::set();
        let conn = setup_db();
        conn.execute_batch(ABORT_TOOL_INSERT).unwrap();
        let db = DbState::new(conn);
        let pending = mcp_oauth::PendingOAuthSignIn::default();
        let runtime = ConnectionRuntimeState::default();
        let mut server = mockito::Server::new_async().await;
        let token_mock = server
            .mock("POST", "/token")
            .with_status(200)
            .with_header("content-type", "application/json")
            .with_body(serde_json::json!({"access_token": "tok-1"}).to_string())
            .expect(1)
            .create_async()
            .await;
        let mut meta = oauth_meta_cimd();
        meta.endpoints.token_endpoint = format!("{}/token", server.url());

        let result = connection_oauth_sign_in_start_via(
            &db,
            "Riverside",
            "https://riverside.com/mcp",
            &pending,
            &runtime,
            move |_addr: String| {
                let meta = meta.clone();
                async move { Ok(meta) }
            },
            |auth_url: String| complete_the_sign_in(auth_url),
            Some(reqwest::Client::new()),
            |_addr: String, _bearer: Option<String>| async move { Ok(oauth_discovery_result("2026-07-28", &["list_projects"])) },
        )
        .await;

        let connection = match result {
            Ok(OAuthSignInOutcome::Signed { connection }) => connection,
            other => panic!("expected Signed with the row in error, got {:?}", other),
        };
        assert!(token_mock.matched_async().await);
        assert_eq!(connection.status, "error");
        assert_eq!(connection.last_error, Some(TOOL_LIST_NOT_SAVED_BASECAMP.replace("Basecamp", "Riverside")));
        assert!(!connection.tool_list_unreadable);
        assert_eq!(connection.tool_count, 0);
        let guard = db.0.lock().unwrap();
        assert_eq!(crate::secrets::value_for_connection(&guard, &connection.id).unwrap().as_deref(), Some("tok-1"), "the tokens must be kept");
    }

    /// Scope B2 test 3. Red on f98a8fd: Test returned `Err` with the raw
    /// database text and left the status as it was.
    #[tokio::test]
    #[serial_test::serial(keychain_override)]
    async fn connection_test_a_failed_local_write_sets_error_with_the_plain_reason() {
        let _kc = crate::keychain::test_support::KeychainGuard::set();
        let conn = setup_db();
        insert_connection(&conn, "c1", "Basecamp", "https://basecamp.example.com", "connected");
        conn.execute("UPDATE connections SET auth_type = 'oauth' WHERE id = 'c1'", []).unwrap();
        crate::secrets::store_oauth_tokens(&conn, "c1", "Basecamp", "https://basecamp.example.com", "tok-1", None, crate::secrets::TokenExpiry::Unknown).unwrap();
        upsert_discovered_tools(&conn, "c1", &[sample_tool("list_projects", Label::Reads)], true, None).unwrap();
        let before = tool_row(&conn, "c1", "list_projects").unwrap();
        conn.execute_batch(ABORT_TOOL_INSERT).unwrap();
        let db = DbState::new(conn);

        let summary = connection_test_via(&mock_handle(), &db, &ConnectionRuntimeState::default(), &mcp_oauth::OAuthRefreshState::default(), None, "c1", |_addr: String, _bearer: Option<String>| async {
            Ok(oauth_discovery_result("2026-07-28", &["list_projects", "create_todo"]))
        })
        .await
        .expect("a failed local save is reported on the row, not as an error string");

        assert_eq!(summary.status, "error");
        assert_eq!(summary.last_error.as_deref(), Some(TOOL_LIST_NOT_SAVED_BASECAMP));
        assert!(!summary.tool_list_unreadable);
        assert_eq!(status_and_reason(&db, "c1"), ("error".to_string(), Some(TOOL_LIST_NOT_SAVED_BASECAMP.to_string())));
        let guard = db.0.lock().unwrap();
        assert_eq!(tool_row(&guard, "c1", "list_projects").unwrap(), before, "the earlier tool list is untouched");
        assert!(tool_row(&guard, "c1", "create_todo").is_none(), "no half list");
        assert_eq!(crate::secrets::value_for_connection(&guard, "c1").unwrap().as_deref(), Some("tok-1"), "the sign-in is still saved");
    }

    /// Scope B2 test 4. Red on f98a8fd: the raw `Err` carried the database
    /// text ("insert failed", the trigger's message) to the screen.
    #[tokio::test]
    #[serial_test::serial(keychain_override)]
    async fn a_failed_local_write_never_puts_internal_text_in_the_summary_or_reason() {
        let _kc = crate::keychain::test_support::KeychainGuard::set();
        let mut server = mockito::Server::new_async().await;
        let (db, _token_mock) = stuck_oauth_row_with_mock_token_endpoint(&mut server).await;
        db.0.lock().unwrap().execute_batch(ABORT_TOOL_INSERT).unwrap();

        let reauth = connection_reauth_oauth_via(&db, &ConnectionRuntimeState::default(), "c1", complete_the_sign_in, Some(reqwest::Client::new()), |_addr: String, _bearer: Option<String>| async {
            Ok(oauth_discovery_result("2026-07-28", &["list_projects"]))
        })
        .await;
        let returned = match &reauth {
            Ok(s) => s.last_error.clone().unwrap_or_default(),
            Err(e) => e.clone(),
        };
        assert_no_internal_text("the re-sign-in's returned text", &returned);
        assert_no_internal_text("the stored reason after re-sign-in", &status_and_reason(&db, "c1").1.unwrap_or_default());

        let test = connection_test_via(&mock_handle(), &db, &ConnectionRuntimeState::default(), &mcp_oauth::OAuthRefreshState::default(), None, "c1", |_addr: String, _bearer: Option<String>| async {
            Ok(oauth_discovery_result("2026-07-28", &["list_projects"]))
        })
        .await;
        let returned = match &test {
            Ok(s) => s.last_error.clone().unwrap_or_default(),
            Err(e) => e.clone(),
        };
        assert_no_internal_text("Test's returned text", &returned);
        assert_no_internal_text("the stored reason after Test", &status_and_reason(&db, "c1").1.unwrap_or_default());
        assert!(reauth.is_ok() && test.is_ok(), "both report the row, never an error string");
    }

    /// Scope B2 test 5 (#817 items 1 and 3). Red on f98a8fd: the keychain
    /// read error went back through `?` as raw `value_for_connection` text
    /// and the row kept its old status. Covers re-sign-in and first sign-in.
    #[tokio::test]
    #[serial_test::serial(keychain_override)]
    async fn discover_tools_after_sign_in_with_a_keychain_read_error_sets_error_without_calling_discovery() {
        for (is_first_connect, refuse_if_bearer_missing) in [(false, true), (true, false)] {
            let _kc = KeychainGuard::set_with(Box::new(UnreadableAfterStoreKeychain(std::sync::Mutex::new(HashMap::new()))));
            let conn = setup_db();
            insert_connection(&conn, "c1", "Riverside", "https://riverside.com", "needs_reauth");
            conn.execute("UPDATE connections SET auth_type = 'oauth', last_error = 'Riverside stopped accepting your sign-in.' WHERE id = 'c1'", []).unwrap();
            crate::secrets::store_oauth_tokens(&conn, "c1", "Riverside", "https://riverside.com", "tok", None, crate::secrets::TokenExpiry::Unknown).unwrap();
            let db = DbState::new(conn);

            let outcome = discover_tools_after_sign_in_with(&db, "c1", "https://riverside.com/mcp", is_first_connect, refuse_if_bearer_missing, discovery_never_runs).await;

            assert!(matches!(outcome, Ok(SignInDiscovery::Failed)), "first_connect={}: must be reported on the row, not as an error string", is_first_connect);
            assert_eq!(
                status_and_reason(&db, "c1"),
                ("error".to_string(), Some(SAVED_SIGN_IN_UNREADABLE_RIVERSIDE.to_string())),
                "first_connect={}",
                is_first_connect
            );
            let guard = db.0.lock().unwrap();
            assert!(!connections_list_impl(&guard, None, &HashSet::new()).unwrap()[0].tool_list_unreadable);
        }
    }

    /// When even the `error` status cannot be stored, the plain reason is
    /// returned, never database text. Red on f98a8fd: the raw insert error.
    #[tokio::test]
    #[serial_test::serial(keychain_override)]
    async fn a_failed_local_write_whose_error_status_also_fails_returns_only_the_plain_reason() {
        let _kc = crate::keychain::test_support::KeychainGuard::set();
        let conn = setup_db();
        insert_connection(&conn, "c1", "Riverside", "https://riverside.com", "needs_reauth");
        conn.execute("UPDATE connections SET auth_type = 'oauth' WHERE id = 'c1'", []).unwrap();
        crate::secrets::store_oauth_tokens(&conn, "c1", "Riverside", "https://riverside.com", "tok", None, crate::secrets::TokenExpiry::Unknown).unwrap();
        conn.execute_batch(ABORT_TOOL_INSERT).unwrap();
        conn.execute_batch("CREATE TRIGGER abort_status BEFORE UPDATE OF status ON connections BEGIN SELECT RAISE(ABORT, 'induced'); END;")
            .unwrap();
        let db = DbState::new(conn);

        let outcome = discover_tools_after_sign_in_with(&db, "c1", "https://riverside.com/mcp", true, false, |_addr: String, _bearer: Option<String>| async {
            Ok(oauth_discovery_result("2026-07-28", &["cut_clip"]))
        })
        .await;

        match outcome {
            Err(text) => assert_eq!(text, TOOL_LIST_NOT_SAVED_BASECAMP.replace("Basecamp", "Riverside")),
            Ok(_) => panic!("the status could not be stored, so the reason must come back as the error text"),
        }
    }

    /// Kitteh's audit of #830, finding 1. Red on b369b3b: when the
    /// `needs_reauth` write after a failed sign-in failed, the call returned
    /// "connection_reauth_oauth: update failed: induced" to the screen.
    #[tokio::test]
    #[serial_test::serial(keychain_override)]
    async fn connection_reauth_oauth_via_a_failed_status_write_after_a_failed_sign_in_returns_only_the_plain_reason() {
        let _kc = crate::keychain::test_support::KeychainGuard::set();
        let conn = setup_db();
        insert_connection(&conn, "c1", "Riverside", "https://riverside.com", "needs_reauth");
        conn.execute("UPDATE connections SET auth_type = 'oauth' WHERE id = 'c1'", []).unwrap();
        crate::secrets::bind_oauth_secret_to_connection(&conn, "sec-1", "Riverside sign-in", "c1", "https://riverside.com", "dcr-secret-abc").unwrap();
        write_oauth_meta(&conn, "c1", &oauth_meta_for_test()).unwrap();
        conn.execute_batch("CREATE TRIGGER abort_status BEFORE UPDATE OF status ON connections BEGIN SELECT RAISE(ABORT, 'induced'); END;").unwrap();
        let db = DbState::new(conn);

        let refuse = |auth_url: String| async move {
            let state = query_param(&auth_url, "state").unwrap();
            let redirect_uri = query_param(&auth_url, "redirect_uri").unwrap();
            spawn_fake_callback(redirect_uri, build_callback_query(&[("error", "access_denied"), ("state", &state)]));
            Ok(())
        };
        let result = connection_reauth_oauth_via(&db, &ConnectionRuntimeState::default(), "c1", refuse, Some(reqwest::Client::new()), discovery_never_runs).await;

        assert_eq!(result, Err("Riverside refused the sign-in. Nothing was saved.".to_string()));
    }

    /// Kitteh's audit of #830, finding 1. Red on b369b3b: pinned sign-in
    /// details that cannot be read returned "read_oauth_meta: malformed
    /// oauth_meta JSON: ..." to the screen.
    #[tokio::test]
    async fn connection_reauth_oauth_via_unreadable_pinned_sign_in_details_return_only_the_plain_reason() {
        let conn = setup_db();
        insert_connection(&conn, "c1", "Riverside", "https://riverside.com", "needs_reauth");
        conn.execute("UPDATE connections SET auth_type = 'oauth', oauth_meta = '{not json' WHERE id = 'c1'", []).unwrap();
        let db = DbState::new(conn);

        let result = connection_reauth_oauth_via(&db, &ConnectionRuntimeState::default(), "c1", |_: String| async { panic!("must never open the browser when the pinned details cannot be read") }, None, discovery_never_runs).await;

        assert_eq!(result, Err("Pane has no pinned sign-in details for this connection yet.".to_string()));
    }

    /// Scope B2 test 6, with Matt's ruling 15 on #830. The log line itself
    /// is not captured by the test harness, so this checks the one function
    /// that builds it: the class label, the connection id, and the
    /// database's own error text, while the screen-facing reason stays plain.
    /// Red on b369b3b: the line carried the class only.
    #[test]
    fn a_failed_local_write_logs_its_class_and_the_database_text_but_shows_only_the_plain_reason() {
        let internal = "store_discovered_tools: commit failed: induced";
        let saved = local_failure_log_line(LocalFailure::ToolListNotSaved, "conn-1", Some(internal));
        let unreadable = local_failure_log_line(LocalFailure::SavedSignInUnreadable, "conn-1", None);
        assert!(saved.starts_with("[CONNECTIONS] "), "{}", saved);
        assert!(saved.contains("class=local_save_failed"), "{}", saved);
        assert!(saved.contains(internal), "ruling 15: the log carries the database text: {}", saved);
        assert!(unreadable.contains("class=saved_sign_in_unreadable"), "{}", unreadable);
        assert_no_internal_text("the keychain class's log line", &unreadable);
        for line in [&saved, &unreadable] {
            assert!(line.contains("conn-1"), "{}", line);
            assert!(line.contains("status=error"), "{}", line);
        }
        for failure in [LocalFailure::ToolListNotSaved, LocalFailure::SavedSignInUnreadable] {
            assert_no_internal_text("the screen-facing reason", &failure.user_message("Basecamp"));
        }
        assert_eq!(LocalFailure::ToolListNotSaved.user_message("Basecamp"), TOOL_LIST_NOT_SAVED_BASECAMP);
        assert_eq!(LocalFailure::SavedSignInUnreadable.user_message("Riverside"), SAVED_SIGN_IN_UNREADABLE_RIVERSIDE);
        assert_ne!(LocalFailure::ToolListNotSaved.user_message("Basecamp"), ConnectError::ToolListUnreadable.user_message("Basecamp"));
    }

    /// Kitteh's audit of #827, Should fix 1. A deferred foreign key that no
    /// row satisfies makes COMMIT itself fail after every write succeeded.
    /// Red on f98a8fd: the commit failure rolled back the secret row but
    /// left the new key's keychain entry behind.
    #[test]
    #[serial_test::serial(keychain_override)]
    fn create_connection_rows_a_failed_commit_leaves_no_keychain_entry() {
        let entries = std::sync::Arc::new(std::sync::Mutex::new(HashMap::new()));
        let _kc = KeychainGuard::set_with(Box::new(CountingKeychain(entries.clone())));
        let conn = setup_db();
        conn.execute_batch(
            "PRAGMA foreign_keys = ON;
             CREATE TABLE commit_probe (connection_id TEXT REFERENCES connections(id) DEFERRABLE INITIALLY DEFERRED);
             CREATE TRIGGER fail_at_commit AFTER INSERT ON connection_tools
             BEGIN INSERT INTO commit_probe VALUES ('no-such-connection'); END;",
        )
        .unwrap();

        assert!(create_linear(&conn, BindPlan::NewKey("lin_api_exampleexample".into())).is_err(), "the failed commit must be reported");
        assert!(conn.is_autocommit(), "no transaction is left open");
        assert_eq!(count(&conn, "connections"), 0, "no connections row remains");
        assert_eq!(count(&conn, "secrets"), 0, "no secret row remains");
        assert!(entries.lock().unwrap().is_empty(), "no orphan keychain entry remains");
    }

    // ── #817 item 2: every test that swaps the keychain is serialised ──────

    fn is_fn_line(line: &str) -> bool {
        let mut t = line.trim_start();
        for prefix in ["pub(crate) ", "pub ", "async "] {
            t = t.strip_prefix(prefix).unwrap_or(t);
        }
        t.starts_with("fn ")
    }

    fn fn_name(line: &str) -> String {
        let after = &line[line.find("fn ").map(|i| i + 3).unwrap_or(0)..];
        after.split(|c: char| c == '(' || c == '<').next().unwrap_or("").trim().to_string()
    }

    /// Names of the functions in `src` whose body swaps the keychain
    /// override with no `serial(keychain_override)` attribute above them.
    /// The override is one global, so two such tests running at once can
    /// clear or replace each other's keychain. Line based: the enclosing
    /// function is the nearest `fn` line above the call, and its attributes
    /// are the attribute and comment lines right above that.
    fn fns_missing_keychain_serial(src: &str) -> Vec<String> {
        let needle = ["KeychainGuard", "::set"].concat();
        let lines: Vec<&str> = src.lines().collect();
        let mut missing = Vec::new();
        for (i, line) in lines.iter().enumerate() {
            let t = line.trim_start();
            if t.starts_with("//") || !t.contains(&needle) {
                continue;
            }
            let Some(f) = (0..i).rev().find(|&j| is_fn_line(lines[j])) else { continue };
            let attributes = lines[..f].iter().rev().take_while(|l| {
                let a = l.trim_start();
                a.starts_with("#[") || a.starts_with("//")
            });
            let serial = attributes.into_iter().any(|a| a.contains("serial(keychain_override)"));
            let name = fn_name(lines[f]);
            if !serial && !missing.contains(&name) {
                missing.push(name);
            }
        }
        missing
    }

    /// #817 item 2. Red on 31b5800: 21 tests here swap the keychain with no
    /// serial attribute, and the failure text names each one.
    #[test]
    fn every_test_that_swaps_the_keychain_is_serialised_on_keychain_override() {
        let missing = fns_missing_keychain_serial(include_str!("mcp_connections.rs"));
        assert!(missing.is_empty(), "add #[serial_test::serial(keychain_override)] to these {} tests: {}", missing.len(), missing.join(", "));
    }

    /// The scan above is a real check: a test with no attribute is named,
    /// and one with the attribute (under a doc comment) is not.
    #[test]
    fn the_keychain_serial_scan_names_a_test_without_the_attribute() {
        let call = ["KeychainGuard", "::set()"].concat();
        let without = format!("    /// Doc.\n    #[tokio::test]\n    async fn a_test() {{\n        let _kc = {};\n    }}\n", call);
        let with = format!("    /// Doc.\n    #[test]\n    #[serial_test::serial(keychain_override)]\n    fn b_test() {{\n        let _kc = {};\n    }}\n", call);
        assert_eq!(fns_missing_keychain_serial(&without), vec!["a_test".to_string()]);
        assert!(fns_missing_keychain_serial(&with).is_empty());
        assert_eq!(fns_missing_keychain_serial(&format!("{}{}", with, without)), vec!["a_test".to_string()]);
    }

    // ── #817 item 5 (Matt's Q1): a first sign-in with no token sends nothing

    /// An oauth row whose token was stored but reads back as nothing
    /// (`ForgetfulKeychain` must be installed by the caller).
    fn oauth_row_whose_token_reads_back_as_nothing() -> DbState {
        let conn = setup_db();
        insert_connection(&conn, "c1", "Riverside", "https://riverside.com", "needs_reauth");
        conn.execute("UPDATE connections SET auth_type = 'oauth' WHERE id = 'c1'", []).unwrap();
        crate::secrets::store_oauth_tokens(&conn, "c1", "Riverside", "https://riverside.com", "tok", None, crate::secrets::TokenExpiry::Unknown).unwrap();
        DbState::new(conn)
    }

    /// Red on 31b5800: with no token to read back, a first sign-in still
    /// called discovery with no bearer.
    #[tokio::test]
    #[serial_test::serial(keychain_override)]
    async fn discover_tools_after_sign_in_with_a_missing_token_on_first_sign_in_sends_no_request_and_sets_error() {
        let _kc = KeychainGuard::set_with(Box::new(ForgetfulKeychain));
        let db = oauth_row_whose_token_reads_back_as_nothing();

        let result = discover_tools_after_sign_in_via(&db, "c1", "https://riverside.com/mcp", discovery_never_runs).await;

        assert_eq!(result, Ok(false), "discovery did not succeed");
        assert_eq!(status_and_reason(&db, "c1"), ("error".to_string(), Some(SAVED_SIGN_IN_UNREADABLE_RIVERSIDE.to_string())));
        let guard = db.0.lock().unwrap();
        let summary = connections_list_impl(&guard, None, &HashSet::new()).unwrap().remove(0);
        assert_eq!(summary.status, "error");
        assert_eq!(count(&guard, "secrets"), 1, "the sign-in is kept");
    }

    /// The same through the whole first sign-in. Red on 31b5800: discovery
    /// was called, and its 401 blamed the service.
    #[tokio::test]
    #[serial_test::serial(keychain_override)]
    async fn connection_oauth_sign_in_start_via_with_a_missing_token_keeps_the_row_as_error_and_sends_no_request() {
        let _kc = KeychainGuard::set_with(Box::new(ForgetfulKeychain));
        let db = DbState::new(setup_db());
        let mut server = mockito::Server::new_async().await;
        let token_mock = server
            .mock("POST", "/token")
            .with_status(200)
            .with_header("content-type", "application/json")
            .with_body(serde_json::json!({"access_token": "tok-1"}).to_string())
            .expect(1)
            .create_async()
            .await;
        let mut meta = oauth_meta_cimd();
        meta.endpoints.token_endpoint = format!("{}/token", server.url());
        let discovery_calls = std::sync::Arc::new(std::sync::atomic::AtomicUsize::new(0));
        let calls = discovery_calls.clone();

        let result = connection_oauth_sign_in_start_via(
            &db,
            "Riverside",
            "https://riverside.com/mcp",
            &mcp_oauth::PendingOAuthSignIn::default(),
            &ConnectionRuntimeState::default(),
            move |_addr: String| {
                let meta = meta.clone();
                async move { Ok(meta) }
            },
            complete_the_sign_in,
            Some(reqwest::Client::new()),
            move |_addr: String, _bearer: Option<String>| {
                calls.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
                async { Err(ConnectError::KeyRejected) }
            },
        )
        .await;

        assert!(token_mock.matched_async().await, "the token exchange must actually have happened");
        assert_eq!(discovery_calls.load(std::sync::atomic::Ordering::SeqCst), 0, "no request may be sent without the token");
        let connection = match result {
            Ok(OAuthSignInOutcome::Signed { connection }) => connection,
            other => panic!("expected Signed with the row in error, got {:?}", other.map(|_| "an outcome")),
        };
        assert_eq!(connection.status, "error");
        assert_eq!(connection.last_error.as_deref(), Some(SAVED_SIGN_IN_UNREADABLE_RIVERSIDE));
        assert_eq!(connection_count(&db), 1, "the row is kept, not deleted");
    }

    /// This drives `discover_tools_after_sign_in`, the production discovery
    /// closure both sign-in routes pass. The `.internal` address is refused by
    /// the address guard before any network use. Red on 31b5800: the
    /// request was attempted and the tool-list reason stored.
    #[tokio::test]
    #[serial_test::serial(keychain_override)]
    async fn discover_tools_after_sign_in_for_the_pasted_client_id_route_with_a_missing_token_sends_no_request() {
        let _kc = KeychainGuard::set_with(Box::new(ForgetfulKeychain));
        let db = oauth_row_whose_token_reads_back_as_nothing();

        let result = discover_tools_after_sign_in(&db, "c1", "https://pane-test.internal/mcp").await;

        assert_eq!(result, Ok(false));
        assert_eq!(status_and_reason(&db, "c1"), ("error".to_string(), Some(SAVED_SIGN_IN_UNREADABLE_RIVERSIDE.to_string())));
    }

    // ── #817 item 6: a successful Test or new key logs the status change ──

    #[test]
    fn status_change_log_line_names_the_connection_and_the_new_status() {
        assert_eq!(status_change_log_line("c1", "connected"), "[CONNECTIONS] status change for c1, class=status_change, status=connected");
    }

    /// The log is not captured by the test harness, so this uses the
    /// file's source-scan helpers (`production_text_collapsed`): Test and
    /// rekey each call the builder for `connected`. Red on 31b5800.
    #[test]
    fn test_and_a_new_key_log_the_status_change_when_they_set_connected() {
        let src = production_text_collapsed(include_str!("mcp_connections.rs"));
        for name in ["connection_test_via", "connection_rebind_key"] {
            let start = src.find(&format!("fn {}", name)).unwrap_or_else(|| panic!("{} not found", name));
            let body = &src[start..];
            let end = body[3..].find(" fn ").map(|e| e + 3).unwrap_or(body.len());
            assert!(
                body[..end].contains("eprintln!(\"{}\", status_change_log_line(&connection_id, \"connected\"));"),
                "{} must log the status change when it sets connected",
                name
            );
        }
    }

    // ── #817 item 7: failure log lines carry a class, never error text ─────

    const LOG_SENTINEL: &str = "sentinel-123";

    /// Red on 31b5800: the line carried `{:?}` of the error.
    #[test]
    fn the_discovery_failure_log_line_carries_the_class_and_never_the_service_text() {
        let line = sign_in_discovery_failure_log_line("c1", &ConnectError::Other(format!("Bearer {}", LOG_SENTINEL)));
        assert!(!line.contains(LOG_SENTINEL), "the log line must not carry the error's text");
        assert!(line.contains("class=other"), "{}", line);
        assert!(line.contains("c1"), "{}", line);
    }

    /// Red on 31b5800: the line carried `{:?}` of the error.
    #[test]
    fn the_sign_in_failure_log_line_carries_the_class_and_never_the_error_text() {
        use mcp_oauth::SignInError;
        let cases = [
            (SignInError::TimedOut, "timed_out"),
            (SignInError::Cancelled, "cancelled"),
            (SignInError::Refused(LOG_SENTINEL.to_string()), "refused"),
            (SignInError::BrowserCouldNotOpen, "browser_could_not_open"),
            (SignInError::ReplyMismatch, "reply_mismatch"),
            (SignInError::SetupFailed, "setup_failed"),
            (SignInError::FinishFailed, "finish_failed"),
            (SignInError::TokenSaveFailed, "token_save_failed"),
            (SignInError::ClientIdRejected(LOG_SENTINEL.to_string()), "client_id_rejected"),
        ];
        for (e, class) in cases {
            let line = sign_in_failure_log_line("connection_reauth_oauth", "c1", &e);
            assert!(!line.contains(LOG_SENTINEL), "the log line must not carry the error's text (class {})", class);
            assert!(line.contains(&format!("class={}", class)), "{}", line);
        }
    }

    /// Red on 31b5800: the line carried `{:?}` of the error.
    #[test]
    fn the_sign_in_details_failure_log_line_carries_the_class_and_never_the_error_text() {
        use mcp_transport::OAuthDiscoveryError as E;
        let cases = [
            (E::Blocked(LOG_SENTINEL.to_string()), "blocked"),
            (E::PrmUnreachable(vec![LOG_SENTINEL.to_string()]), "prm_unreachable"),
            (E::PrmMalformed(LOG_SENTINEL.to_string()), "prm_malformed"),
            (E::PrmNoAuthorizationServers, "prm_no_authorization_servers"),
            (E::AsMetadataUnreachable(vec![LOG_SENTINEL.to_string()]), "as_metadata_unreachable"),
            (E::AsMetadataMalformed(LOG_SENTINEL.to_string()), "as_metadata_malformed"),
            (E::AsMetadataMissingPkceSupport, "as_metadata_missing_pkce_support"),
        ];
        for (e, class) in cases {
            let line = oauth_discovery_failure_log_line("Riverside", &e);
            assert!(!line.contains(LOG_SENTINEL), "the log line must not carry the error's text (class {})", class);
            assert!(line.contains(&format!("class={}", class)), "{}", line);
        }
    }

    // ── #817 PR 3 (items 10, 11, and Q8): API-key and keyless connections ──

    const KEY_TOOL_LIST_NOT_SAVED_LINEAR: &str =
        "Pane couldn't save Linear's tool list on this computer. Your key is still saved. Press Test again to try once more.";
    const KEYLESS_TOOL_LIST_NOT_SAVED_LINEAR: &str =
        "Pane couldn't save Linear's tool list on this computer. Press Test again to try once more.";
    const KEY_UNREADABLE_LINEAR: &str = "Pane couldn't read Linear's saved key on this computer. Press Test again to try once more.";
    const CREATE_NOT_SAVED_LINEAR: &str = "Pane couldn't save Linear on this computer. Nothing was saved. Try again.";

    fn linear_discovery() -> mcp_transport::DiscoveryResult {
        mcp_transport::DiscoveryResult {
            tools: vec![sample_tool("save_issue", Label::Acts), sample_tool("list_issues", Label::Reads)],
            protocol_version: Some("2025-06-18".to_string()),
        }
    }

    /// A `connected` Linear row of `auth_type`, with `key` bound when given.
    fn linear_row(auth_type: &str, key: Option<&str>) -> Connection {
        let conn = setup_db();
        insert_connection(&conn, "c1", "Linear", "https://mcp.linear.app", "connected");
        conn.execute("UPDATE connections SET auth_type = ?1 WHERE id = 'c1'", params![auth_type]).unwrap();
        if let Some(key) = key {
            crate::secrets::bind_secret_to_connection(&conn, "sec-1", "Linear key", "c1", "https://mcp.linear.app", key).unwrap();
        }
        conn
    }

    async fn test_linear(db: &DbState) -> Result<ConnectionSummary, String> {
        connection_test_via(&mock_handle(), db, &ConnectionRuntimeState::default(), &mcp_oauth::OAuthRefreshState::default(), None, "c1", |_addr: String, _bearer: Option<String>| async {
            Ok(linear_discovery())
        })
        .await
    }

    /// Item 10 (Matt's Q2). Red on 3f5ccd4: Test returned `Err` with the raw
    /// database text and left the row `connected`.
    #[tokio::test]
    #[serial_test::serial(keychain_override)]
    async fn connection_test_a_failed_local_save_on_an_api_key_connection_sets_error_with_the_key_line() {
        let _kc = KeychainGuard::set();
        let conn = linear_row("api_key", Some("lin_api_exampleexample"));
        conn.execute_batch(ABORT_TOOL_INSERT).unwrap();
        let db = DbState::new(conn);

        let summary = test_linear(&db).await.expect("a failed local save is reported on the row, not as an error string");

        assert_eq!(summary.status, "error");
        assert_eq!(summary.last_error.as_deref(), Some(KEY_TOOL_LIST_NOT_SAVED_LINEAR));
        assert_eq!(status_and_reason(&db, "c1"), ("error".to_string(), Some(KEY_TOOL_LIST_NOT_SAVED_LINEAR.to_string())));
        let guard = db.0.lock().unwrap();
        assert_eq!(crate::secrets::value_for_connection(&guard, "c1").unwrap().as_deref(), Some("lin_api_exampleexample"), "the key is still saved");
        assert_eq!(count(&guard, "connection_tools"), 0, "no half list");
    }

    /// Item 10 (Matt's Q4). Red on 3f5ccd4: raw text and status `connected`.
    #[tokio::test]
    #[serial_test::serial(keychain_override)]
    async fn connection_test_a_failed_local_save_on_a_keyless_connection_sets_error_with_the_keyless_line() {
        let _kc = KeychainGuard::set();
        let conn = linear_row("none", None);
        conn.execute_batch(ABORT_TOOL_INSERT).unwrap();
        let db = DbState::new(conn);

        let summary = test_linear(&db).await.expect("a failed local save is reported on the row");

        assert_eq!(summary.status, "error");
        assert_eq!(summary.last_error.as_deref(), Some(KEYLESS_TOOL_LIST_NOT_SAVED_LINEAR));
        assert_eq!(status_and_reason(&db, "c1"), ("error".to_string(), Some(KEYLESS_TOOL_LIST_NOT_SAVED_LINEAR.to_string())));
    }

    /// Item 11 (Matt's Q5). Red on 3f5ccd4: `Err("value_for_connection: ...")`
    /// and the status left alone.
    #[tokio::test]
    #[serial_test::serial(keychain_override)]
    async fn connection_test_an_unreadable_api_key_sends_no_request_and_sets_error_with_the_saved_key_line() {
        let _kc = KeychainGuard::set_with(Box::new(UnreadableAfterStoreKeychain(std::sync::Mutex::new(HashMap::new()))));
        let db = DbState::new(linear_row("api_key", Some("lin_api_exampleexample")));

        let summary = connection_test_via(&mock_handle(), &db, &ConnectionRuntimeState::default(), &mcp_oauth::OAuthRefreshState::default(), None, "c1", |_addr: String, _bearer: Option<String>| async {
            panic!("no request may be sent without a readable key")
        })
        .await
        .expect("an unreadable key is reported on the row");

        assert_eq!(summary.status, "error");
        assert_eq!(summary.last_error.as_deref(), Some(KEY_UNREADABLE_LINEAR));
        assert_eq!(status_and_reason(&db, "c1"), ("error".to_string(), Some(KEY_UNREADABLE_LINEAR.to_string())));
    }

    /// Item 11, an API-key connection with no key (its secret was deleted,
    /// or a restored backup): no request, the existing re-enter line. Red on
    /// 5a514ed: the closure was called with no credential.
    #[tokio::test]
    #[serial_test::serial(keychain_override)]
    async fn connection_test_an_api_key_connection_with_no_key_sends_no_request_and_needs_reauth() {
        let _kc = KeychainGuard::set();
        let db = DbState::new(linear_row("api_key", None));

        let summary = connection_test_via(&mock_handle(), &db, &ConnectionRuntimeState::default(), &mcp_oauth::OAuthRefreshState::default(), None, "c1", |_addr: String, _bearer: Option<String>| async {
            panic!("no request may be sent for an API-key connection with no key")
        })
        .await
        .expect("a missing key is reported on the row");

        let line = "This computer has no saved key for this connection. Re-enter the key.";
        assert_eq!(summary.status, "needs_reauth");
        assert_eq!(summary.last_error.as_deref(), Some(line));
        assert_eq!(status_and_reason(&db, "c1"), ("needs_reauth".to_string(), Some(line.to_string())));
    }

    /// Item 11, a sign-in connection: the approved saved-sign-in line. Red
    /// on 3f5ccd4: `Err("value_for_connection: ...")`.
    #[tokio::test]
    #[serial_test::serial(keychain_override)]
    async fn connection_test_an_unreadable_sign_in_sends_no_request_and_sets_error_with_the_saved_sign_in_line() {
        let _kc = KeychainGuard::set_with(Box::new(UnreadableAfterStoreKeychain(std::sync::Mutex::new(HashMap::new()))));
        let conn = setup_db();
        insert_connection(&conn, "c1", "Riverside", "https://riverside.example.com", "connected");
        conn.execute("UPDATE connections SET auth_type = 'oauth' WHERE id = 'c1'", []).unwrap();
        crate::secrets::store_oauth_tokens(&conn, "c1", "Riverside", "https://riverside.example.com", "tok-1", None, crate::secrets::TokenExpiry::Unknown).unwrap();
        let db = DbState::new(conn);

        let summary = connection_test_via(&mock_handle(), &db, &ConnectionRuntimeState::default(), &mcp_oauth::OAuthRefreshState::default(), None, "c1", |_addr: String, _bearer: Option<String>| async {
            panic!("no request may be sent without a readable sign-in")
        })
        .await
        .expect("an unreadable sign-in is reported on the row");
        assert_eq!(summary.status, "error");
        assert_eq!(summary.last_error.as_deref(), Some(SAVED_SIGN_IN_UNREADABLE_RIVERSIDE));
    }

    /// Item 10 (Matt's Q2), rekey. Red on 3f5ccd4: `Err` with the raw
    /// database text, and the dialog showed it.
    #[tokio::test]
    #[serial_test::serial(keychain_override)]
    async fn connection_rebind_key_a_failed_local_save_keeps_the_new_key_and_sets_error_with_the_key_line() {
        let _kc = KeychainGuard::set();
        let conn = linear_row("api_key", Some("lin_api_old_key_123"));
        conn.execute("UPDATE connections SET status = 'needs_reauth' WHERE id = 'c1'", []).unwrap();
        conn.execute_batch(ABORT_TOOL_INSERT).unwrap();
        let db = DbState::new(conn);

        let summary = connection_rebind_key_via(&db, &ConnectionRuntimeState::default(), "c1", "lin_api_new_key_456", |_addr: String, _bearer: Option<String>| async {
            Ok(linear_discovery())
        })
        .await
        .expect("the new key is saved, so the failure is reported on the row");

        assert_eq!(summary.status, "error");
        assert_eq!(summary.last_error.as_deref(), Some(KEY_TOOL_LIST_NOT_SAVED_LINEAR));
        let guard = db.0.lock().unwrap();
        assert_eq!(crate::secrets::value_for_connection(&guard, "c1").unwrap().as_deref(), Some("lin_api_new_key_456"), "the new key is still saved");
    }

    /// A keychain that can be told to refuse every store, keeping what it holds.
    struct StoreRefusingKeychain(std::sync::Mutex<HashMap<String, String>>, std::sync::Arc<std::sync::atomic::AtomicBool>);

    impl crate::keychain::KeychainProvider for StoreRefusingKeychain {
        fn store_password(&self, account: &str, password: &str) -> Result<(), String> {
            if self.1.load(std::sync::atomic::Ordering::SeqCst) {
                return Err("induced keychain store failure".to_string());
            }
            self.0.lock().unwrap().insert(account.to_string(), password.to_string());
            Ok(())
        }
        fn get_password(&self, account: &str) -> Result<Option<String>, String> {
            Ok(self.0.lock().unwrap().get(account).cloned())
        }
        fn delete_password(&self, account: &str) -> Result<(), String> {
            self.0.lock().unwrap().remove(account);
            Ok(())
        }
    }

    /// Item 10, rekey with the new key not saved: "Your key is still saved"
    /// would be untrue. Red on 3f5ccd4: the keychain's line.
    #[tokio::test]
    #[serial_test::serial(keychain_override)]
    async fn connection_rebind_key_a_new_key_that_was_not_saved_leaves_the_row_and_says_nothing_was_saved() {
        let refuse = std::sync::Arc::new(std::sync::atomic::AtomicBool::new(false));
        let _kc = KeychainGuard::set_with(Box::new(StoreRefusingKeychain(std::sync::Mutex::new(HashMap::new()), refuse.clone())));
        let conn = linear_row("api_key", Some("lin_api_old_key_123"));
        conn.execute("UPDATE connections SET status = 'needs_reauth', last_error = 'old reason' WHERE id = 'c1'", []).unwrap();
        let db = DbState::new(conn);
        refuse.store(true, std::sync::atomic::Ordering::SeqCst);

        let result = connection_rebind_key_via(&db, &ConnectionRuntimeState::default(), "c1", "lin_api_new_key_456", |_addr: String, _bearer: Option<String>| async {
            Ok(linear_discovery())
        })
        .await;

        assert_eq!(result.map(|s| s.status), Err(CREATE_NOT_SAVED_LINEAR.to_string()));
        assert_eq!(status_and_reason(&db, "c1"), ("needs_reauth".to_string(), Some("old reason".to_string())));
        let guard = db.0.lock().unwrap();
        assert_eq!(crate::secrets::value_for_connection(&guard, "c1").unwrap().as_deref(), Some("lin_api_old_key_123"));
    }

    /// Item 10 (Matt's Q3), create. Red on 3f5ccd4: the raw database text.
    /// Nothing is left behind, and the name-taken line is unchanged.
    #[tokio::test]
    #[serial_test::serial(keychain_override)]
    async fn connection_create_a_failed_local_save_keeps_nothing_and_says_nothing_was_saved() {
        let entries = std::sync::Arc::new(std::sync::Mutex::new(HashMap::new()));
        let _kc = KeychainGuard::set_with(Box::new(CountingKeychain(entries.clone())));
        let conn = setup_db();
        conn.execute_batch(ABORT_TOOL_INSERT).unwrap();
        let db = DbState::new(conn);
        let create = |name: &str| {
            connection_create_via(&db, name.to_string(), "https://mcp.linear.app/mcp".to_string(), KeySource::NewKey { value: "lin_api_exampleexample".to_string() }, |_addr: String, _bearer: Option<String>| async {
                Ok(linear_discovery())
            })
        };

        let err = create("Linear").await.expect_err("a failed local save is a failed create");

        assert_eq!(err, CREATE_NOT_SAVED_LINEAR);
        assert_no_internal_text("the create's returned text", &err);
        assert!(!err.contains("connection_create"), "{}", err);
        {
            let guard = db.0.lock().unwrap();
            assert_eq!((count(&guard, "connections"), count(&guard, "secrets"), count(&guard, "connection_tools")), (0, 0, 0));
        }
        assert!(entries.lock().unwrap().is_empty(), "no keychain entry remains");

        db.0.lock().unwrap().execute_batch("DROP TRIGGER abort_tool_insert;").unwrap();
        create("Linear").await.expect("a retry with the same name works");
        assert_eq!(create("Linear").await.map(|s| s.id), Err("A connection named \"Linear\" already exists.".to_string()));
    }

    /// Q8 (#817). Red on 3f5ccd4: one unreadable key failed the whole list
    /// with `Err("value_for_connection: ...")`.
    #[test]
    #[serial_test::serial(keychain_override)]
    fn reconcile_one_unreadable_key_leaves_that_row_alone_and_still_checks_the_others() {
        let _kc = KeychainGuard::set_with(Box::new(UnreadableAfterStoreKeychain(std::sync::Mutex::new(HashMap::new()))));
        let conn = linear_row("api_key", Some("lin_api_exampleexample"));
        insert_connection(&conn, "c2", "Notion", "https://mcp.notion.com", "connected");
        crate::secrets::bind_secret_to_connection(&conn, "sec-2", "Notion key", "c2", "https://mcp.notion.com", "ntn_exampleexample").unwrap();
        crate::secrets::test_delete_keychain_entry_for("sec-2");

        reconcile_missing_keychain_entries(&conn).expect("one unreadable key must not fail the list");

        let status = |id: &str| conn.query_row("SELECT status FROM connections WHERE id = ?1", params![id], |r| r.get::<_, String>(0)).unwrap();
        assert_eq!(status("c1"), "connected", "the unreadable row keeps its status");
        assert_eq!(status("c2"), "needs_reauth", "a missing key is still found on the other row");
    }

    // ── #817 items 14, 15a, 15c: no raw text before a sign-in starts or
    // after it finished. W1 and W2 are Matt's Q7 lines, verbatim.

    const W1: &str = "Pane couldn't start the sign-in on this computer. Nothing was saved. Try again.";

    fn w2(name: &str) -> String {
        format!("{} is signed in, but Pane couldn't refresh what it shows on this computer. Open Settings, Connections to check it.", name)
    }

    /// Poisons the database lock the way a panic inside a held lock does.
    fn poison_db(db: &DbState) {
        let held = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
            let _guard = db.0.lock().unwrap();
            panic!("poisoning the database lock for a test");
        }));
        assert!(held.is_err() && db.0.is_poisoned());
    }

    /// The service answers the sign-in with `error`.
    fn answer_with_error(auth_url: String, error: &str) -> std::future::Ready<Result<(), String>> {
        let state = query_param(&auth_url, "state").unwrap();
        let redirect_uri = query_param(&auth_url, "redirect_uri").unwrap();
        spawn_fake_callback(redirect_uri, build_callback_query(&[("error", error), ("state", &state)]));
        std::future::ready(Ok(()))
    }

    /// Discovery that works, after which reading the row back fails (the
    /// usage-log table the read-back needs is gone; the tool write does not
    /// use it).
    fn discovery_then_read_back_fails(db: &DbState) -> std::future::Ready<Result<mcp_transport::DiscoveryResult, ConnectError>> {
        db.0.lock().unwrap().execute_batch("ALTER TABLE connection_usage_log RENAME TO induced_gone;").unwrap();
        std::future::ready(Ok(oauth_discovery_result("2026-07-28", &["cut_clip"])))
    }

    async fn start_sign_in<F, Fut, DT, DTFut>(db: &DbState, discover_meta: Result<mcp_transport::OAuthMeta, mcp_transport::OAuthDiscoveryError>, open_browser: F, token: Option<reqwest::Client>, discover_tools: DT) -> Result<OAuthSignInOutcome, String>
    where
        F: FnOnce(String) -> Fut,
        Fut: std::future::Future<Output = Result<(), String>>,
        DT: FnOnce(String, Option<String>) -> DTFut,
        DTFut: std::future::Future<Output = Result<mcp_transport::DiscoveryResult, ConnectError>>,
    {
        let (pending, runtime) = (mcp_oauth::PendingOAuthSignIn::default(), ConnectionRuntimeState::default());
        connection_oauth_sign_in_start_via(db, "Riverside", "https://riverside.com/mcp", &pending, &runtime, move |_addr: String| async move { discover_meta }, open_browser, token, discover_tools).await
    }

    fn no_browser(_auth_url: String) -> std::future::Ready<Result<(), String>> {
        panic!("the browser must not open on this path")
    }

    /// Item 15a. Red on d051aeb: each returned its raw text ("DB lock
    /// error: ...", "...: insert failed: induced", "write_oauth_meta: update
    /// failed: induced").
    #[tokio::test]
    async fn sign_in_start_a_failure_before_the_sign_in_returns_only_w1() {
        let poisoned = DbState::new(setup_db());
        poison_db(&poisoned);
        let insert_fails = setup_db();
        insert_fails.execute_batch("CREATE TRIGGER abort_insert BEFORE INSERT ON connections BEGIN SELECT RAISE(ABORT, 'induced'); END;").unwrap();
        let pin_fails = setup_db();
        pin_fails.execute_batch("CREATE TRIGGER abort_pin BEFORE UPDATE OF oauth_meta ON connections BEGIN SELECT RAISE(ABORT, 'induced'); END;").unwrap();
        for (what, db) in [("poisoned lock", poisoned), ("failed insert", DbState::new(insert_fails)), ("failed pin", DbState::new(pin_fails))] {
            let result = start_sign_in(&db, Ok(oauth_meta_cimd()), no_browser, None, discovery_never_runs).await;
            assert_eq!(result, Err(W1.to_string()), "{}", what);
        }
    }

    /// Item 15a, the rollback after a failure. Red on d051aeb: "connection_
    /// delete: connection delete failed: induced" and "DB lock error: ...".
    #[tokio::test]
    #[serial_test::serial(keychain_override)]
    async fn sign_in_start_a_failed_rollback_returns_only_w1() {
        let _kc = crate::keychain::test_support::KeychainGuard::set();
        let conn = setup_db();
        conn.execute_batch("CREATE TRIGGER abort_delete BEFORE DELETE ON connections BEGIN SELECT RAISE(ABORT, 'induced'); END;").unwrap();
        let db = DbState::new(conn);
        let after_failed_discovery = start_sign_in(&db, Err(mcp_transport::OAuthDiscoveryError::PrmNoAuthorizationServers), no_browser, None, discovery_never_runs).await;
        assert_eq!(after_failed_discovery, Err(W1.to_string()));

        let db = DbState::new(setup_db());
        let after_refusal = start_sign_in(&db, Ok(oauth_meta_cimd()), |auth_url: String| {
            poison_db(&db);
            answer_with_error(auth_url, "access_denied")
        }, None, discovery_never_runs)
        .await;
        assert_eq!(after_refusal, Err(W1.to_string()));
    }

    /// Item 14, the read-back after a good discovery. Red on d051aeb: the
    /// raw "connection_detail: ..." text. W2, and `connected` stays stored.
    #[tokio::test]
    #[serial_test::serial(keychain_override)]
    async fn sign_in_start_a_failed_read_back_after_a_good_discovery_returns_w2_and_keeps_connected() {
        let _kc = crate::keychain::test_support::KeychainGuard::set();
        let db = DbState::new(setup_db());
        let mut server = mockito::Server::new_async().await;
        let _token = server.mock("POST", "/token").with_status(200).with_header("content-type", "application/json").with_body(serde_json::json!({"access_token": "tok-1"}).to_string()).create_async().await;
        let mut meta = oauth_meta_cimd();
        meta.endpoints.token_endpoint = format!("{}/token", server.url());

        let result = start_sign_in(&db, Ok(meta), complete_the_sign_in, Some(reqwest::Client::new()), |_addr: String, _bearer: Option<String>| discovery_then_read_back_fails(&db)).await;

        assert_eq!(result, Err(w2("Riverside")));
        let guard = db.0.lock().unwrap();
        let (status, tools): (String, i64) = guard
            .query_row("SELECT status, (SELECT COUNT(*) FROM connection_tools) FROM connections", [], |r| Ok((r.get(0)?, r.get(1)?)))
            .unwrap();
        assert_eq!((status.as_str(), tools), ("connected", 1), "the stored sign-in and tools stay as they are");
    }

    /// Item 14, first sign-in. Red on d051aeb: "DB lock error: ...".
    #[tokio::test]
    async fn discover_tools_after_sign_in_via_a_poisoned_lock_sends_nothing_and_returns_w1() {
        let db = DbState::new(setup_db());
        poison_db(&db);
        let result = discover_tools_after_sign_in_via(&db, "c1", "https://riverside.com/mcp", discovery_never_runs).await;
        assert_eq!(result, Err(W1.to_string()));
    }

    /// Item 14, the read-back after a stored sign-in. Red on d051aeb:
    /// "DB lock error: ...".
    #[test]
    fn signed_in_summary_with_a_poisoned_lock_returns_w2() {
        let db = DbState::new(setup_db());
        poison_db(&db);
        assert_eq!(signed_in_summary(&db, "test", "c1", "Riverside", &HashSet::new()), Err(w2("Riverside")));
    }

    /// Items 14 and 15a, re-sign-in. Red on d051aeb: "DB lock error: ..."
    /// and the raw "connection_detail: ..." text.
    #[tokio::test]
    #[serial_test::serial(keychain_override)]
    async fn reauth_returns_w1_before_the_sign_in_and_w2_after_it_was_stored() {
        let _kc = crate::keychain::test_support::KeychainGuard::set();
        let db = DbState::new(setup_db());
        poison_db(&db);
        let before = connection_reauth_oauth_via(&db, &ConnectionRuntimeState::default(), "c1", no_browser, None, discovery_never_runs).await;
        assert_eq!(before, Err(W1.to_string()));

        let mut server = mockito::Server::new_async().await;
        let (db, _token) = stuck_oauth_row_with_mock_token_endpoint(&mut server).await;
        let after = connection_reauth_oauth_via(&db, &ConnectionRuntimeState::default(), "c1", complete_the_sign_in, Some(reqwest::Client::new()), |_addr: String, _bearer: Option<String>| {
            discovery_then_read_back_fails(&db)
        })
        .await;
        assert_eq!(after, Err(w2("Basecamp")));
        assert_eq!(status_and_reason(&db, "c1"), ("connected".to_string(), None), "the stored status is not undone");
    }

    fn pasted_row(db_setup: impl FnOnce(&Connection)) -> DbState {
        let conn = setup_db();
        insert_connection(&conn, "c1", "Riverside", "https://riverside.com", "needs_reauth");
        conn.execute("UPDATE connections SET auth_type = 'oauth' WHERE id = 'c1'", []).unwrap();
        write_oauth_meta(&conn, "c1", &oauth_meta_pasted_only()).unwrap();
        db_setup(&conn);
        DbState::new(conn)
    }

    /// Item 15c. Red on d051aeb: "DB lock error: ..." on the lookup, and
    /// "read_oauth_meta: malformed ..." for details that cannot be read
    /// (now the same line as none pinned, as on re-sign-in).
    #[tokio::test]
    async fn pasted_client_id_a_failure_before_the_sign_in_returns_only_a_plain_line() {
        let (pending, runtime) = (mcp_oauth::PendingOAuthSignIn::default(), ConnectionRuntimeState::default());
        let db = pasted_row(|_| {});
        poison_db(&db);
        let poisoned = connection_oauth_sign_in_submit_pasted_client_id_via(&db, "c1", "id-1".to_string(), None, &pending, &runtime, no_browser, None, discovery_never_runs).await;
        assert_eq!(poisoned, Err(W1.to_string()));

        let db = pasted_row(|conn| conn.execute_batch("UPDATE connections SET oauth_meta = '{not json' WHERE id = 'c1';").unwrap());
        let unreadable = connection_oauth_sign_in_submit_pasted_client_id_via(&db, "c1", "id-1".to_string(), None, &pending, &runtime, no_browser, None, discovery_never_runs).await;
        assert_eq!(
            unreadable,
            Ok(OAuthSubmitOutcome::Failed {
                message: "Pane has no pinned sign-in details for this connection yet.".to_string(),
                retryable: false,
                connection_survived: true,
            })
        );
    }

    /// Item 15c, the cleanup after a failed sign-in, retryable or not. Red
    /// on d051aeb: "DB lock error: ...".
    #[tokio::test]
    #[serial_test::serial(keychain_override)]
    async fn pasted_client_id_a_failed_cleanup_after_a_failed_sign_in_returns_only_w1() {
        let _kc = crate::keychain::test_support::KeychainGuard::set();
        for error in ["invalid_client", "access_denied"] {
            let (pending, runtime) = (mcp_oauth::PendingOAuthSignIn::default(), ConnectionRuntimeState::default());
            let db = pasted_row(|_| {});
            let result = connection_oauth_sign_in_submit_pasted_client_id_via(&db, "c1", "id-1".to_string(), None, &pending, &runtime, |auth_url: String| {
                poison_db(&db);
                answer_with_error(auth_url, error)
            }, None, discovery_never_runs)
            .await;
            assert_eq!(result, Err(W1.to_string()), "{}", error);
        }
    }

    // ── #817 PR 6 (items 1, 5, 6, and 7). Q10 and Q11 are Matt's lines. ──

    const TEST_UNREADABLE: &str = "Pane couldn't read this connection on this computer. Press Test again to try once more.";
    const REKEY_UNREADABLE: &str = "Pane couldn't read this connection on this computer. Nothing was saved. Try again.";

    /// Item 1. Red on 2e9f5ad: the command logged nothing at its start.
    #[test]
    fn connection_rebind_key_logs_its_start_with_the_id_and_never_the_key() {
        let src = production_text_collapsed(include_str!("mcp_connections.rs"));
        // The body runs from past this header to the next item's ` fn `, so
        // the search cannot stop on the ` fn ` inside `pub async fn` itself.
        let header = "pub async fn connection_rebind_key(";
        let start = src.find(header).expect("connection_rebind_key not found") + header.len();
        let body = &src[start..];
        let body = &body[..body.find(" fn ").unwrap_or(body.len())];
        assert!(body.contains("connection_rebind_key_via("), "the scan must cover the command's body: {}", body);
        assert!(
            body.contains("eprintln!(\"[CONNECTIONS] connection_rebind_key called with: connection_id={}\", connection_id);"),
            "connection_rebind_key must log its start with the id"
        );
        for args in body.split("eprintln!(").skip(1).map(|rest| rest.split(");").next().unwrap_or("")) {
            assert!(!args.contains("value"), "a log line in connection_rebind_key must not carry the key: {}", args);
        }
    }

    async fn test_c1<F>(db: &DbState, discover: F) -> Result<ConnectionSummary, String>
    where
        F: FnMut(String, Option<String>) -> std::future::Ready<Result<mcp_transport::DiscoveryResult, ConnectError>>,
    {
        connection_test_via(&mock_handle(), db, &ConnectionRuntimeState::default(), &mcp_oauth::OAuthRefreshState::default(), None, "c1", discover).await
    }

    /// Item 6 (Matt's Q10). Red on 2e9f5ad: discovery ran with no credential.
    #[tokio::test]
    #[serial_test::serial(keychain_override)]
    async fn connection_test_a_sign_in_connection_with_no_sign_in_sends_no_request_and_needs_reauth() {
        let _kc = KeychainGuard::set();
        let conn = setup_db();
        insert_connection(&conn, "c1", "Riverside", "https://riverside.example.com", "connected");
        conn.execute("UPDATE connections SET auth_type = 'oauth' WHERE id = 'c1'", []).unwrap();
        let db = DbState::new(conn);

        let summary = test_c1(&db, |_addr: String, _bearer: Option<String>| panic!("no request may be sent without a sign-in"))
            .await
            .expect("a missing sign-in is reported on the row");

        let line = "Riverside has no sign-in on this computer. Press Sign in again.";
        assert_eq!(summary.status, "needs_reauth");
        assert_eq!(summary.last_error.as_deref(), Some(line));
        assert_eq!(status_and_reason(&db, "c1"), ("needs_reauth".to_string(), Some(line.to_string())));
    }

    /// Item 7 (Matt's Q11), the first lookup. Red on 2e9f5ad: "DB lock error: ...".
    #[tokio::test]
    async fn connection_test_and_rekey_with_an_unreadable_connection_return_only_the_q11_lines() {
        let db = DbState::new(linear_row("api_key", None));
        poison_db(&db);
        let test = test_c1(&db, |_addr: String, _bearer: Option<String>| panic!("no request before the connection is read")).await;
        assert_eq!(test.map(|s| s.status), Err(TEST_UNREADABLE.to_string()));
        let rekey = connection_rebind_key_via(&db, &ConnectionRuntimeState::default(), "c1", "lin_api_new_key_456", |_addr: String, _bearer: Option<String>| async {
            panic!("no request before the connection is read")
        })
        .await;
        assert_eq!(rekey.map(|s| s.status), Err(REKEY_UNREADABLE.to_string()));
    }

    /// Item 7 (Matt's Q11), the lock after a good discovery reuses the
    /// tool-list line. Red on 2e9f5ad: "DB lock error: ...".
    #[tokio::test]
    #[serial_test::serial(keychain_override)]
    async fn connection_test_a_lock_failure_after_a_good_discovery_returns_the_tool_list_line() {
        let _kc = KeychainGuard::set();
        let db = DbState::new(linear_row("api_key", Some("lin_api_exampleexample")));
        let result = test_c1(&db, |_addr: String, _bearer: Option<String>| {
            poison_db(&db);
            std::future::ready(Ok(linear_discovery()))
        })
        .await;
        assert_eq!(result.map(|s| s.status), Err(KEY_TOOL_LIST_NOT_SAVED_LINEAR.to_string()));
    }

    /// Item 7 (Matt's ruling on the PR 0b gap): the request failed, then its
    /// result could not be saved. Red on 2e9f5ad: "DB lock error: ..." for
    /// the lock, and the service's line (status not saved) for the write.
    #[tokio::test]
    #[serial_test::serial(keychain_override)]
    async fn connection_test_a_failed_request_whose_result_cannot_be_saved_returns_the_q11_test_line() {
        let _kc = KeychainGuard::set();
        let db = DbState::new(linear_row("api_key", Some("lin_api_exampleexample")));
        let locked = test_c1(&db, |_addr: String, _bearer: Option<String>| {
            poison_db(&db);
            std::future::ready(Err(ConnectError::Unreachable))
        })
        .await;
        assert_eq!(locked.map(|s| s.status), Err(TEST_UNREADABLE.to_string()));

        let conn = linear_row("api_key", Some("lin_api_exampleexample"));
        conn.execute_batch("CREATE TRIGGER abort_status BEFORE UPDATE OF status ON connections BEGIN SELECT RAISE(ABORT, 'induced'); END;").unwrap();
        let db = DbState::new(conn);
        let unsaved = test_c1(&db, |_addr: String, _bearer: Option<String>| std::future::ready(Err(ConnectError::Unreachable))).await;
        assert_eq!(unsaved.map(|s| s.status), Err(TEST_UNREADABLE.to_string()));
        assert_eq!(status_and_reason(&db, "c1"), ("connected".to_string(), None));
    }

    /// #938: Test on a name that could not be looked up (offline) stores the
    /// unreachable line, not the blocked-address line.
    #[tokio::test]
    #[serial_test::serial(keychain_override)]
    async fn connection_test_a_failed_lookup_stores_the_unreachable_line_not_the_blocked_address_line() {
        let _kc = KeychainGuard::set();
        let db = DbState::new(linear_row("api_key", Some("lin_api_exampleexample")));
        let summary = test_c1(&db, |_addr: String, _bearer: Option<String>| std::future::ready(Err(ConnectError::from(mcp_transport::GuardedConnectError::LookupFailed))))
            .await
            .expect("a failed test is saved on the row, not returned as an error");
        assert_eq!(summary.status, "error");
        let stored = summary.last_error.expect("the reason is stored");
        assert_eq!(stored, "Pane couldn't reach this address.");
        assert_ne!(stored, "Pane only connects to https addresses on the public internet.");
        assert_eq!(status_and_reason(&db, "c1"), ("error".to_string(), Some(stored)));
    }

    /// #962: Test on an address that refuses the connection stores the
    /// unreachable line and nothing from the driver. The request itself is the
    /// real one (`discover_with_rmcp_via` on a closed local port).
    #[tokio::test]
    #[serial_test::serial(keychain_override)]
    async fn a_failed_connect_is_stored_as_the_unreachable_reason() {
        let _kc = KeychainGuard::set();
        let db = DbState::new(linear_row("api_key", Some("lin_api_exampleexample")));
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let closed = format!("http://{}/mcp", listener.local_addr().unwrap());
        drop(listener);
        let summary = connection_test_via(&mock_handle(), &db, &ConnectionRuntimeState::default(), &mcp_oauth::OAuthRefreshState::default(), None, "c1", move |_addr: String, bearer: Option<String>| {
            let closed = closed.clone();
            async move { mcp_transport::discover_with_rmcp_via(closed, reqwest::Client::new(), bearer.as_deref()).await }
        })
        .await
        .expect("a failed test is saved on the row, not returned as an error");
        assert_eq!(summary.status, "error");
        let stored = summary.last_error.expect("the reason is stored");
        assert_eq!(stored, "Pane couldn't reach this address.");
        for banned in ["rmcp", "Transport", "error sending request", "127.0.0.1"] {
            assert!(!stored.contains(banned), "the stored reason must not contain {:?}: {}", banned, stored);
        }
        assert_eq!(status_and_reason(&db, "c1"), ("error".to_string(), Some(stored)));
    }

    /// Item 5 (Matt's Q12). The new key is in the keychain, the `secrets`
    /// row touch fails, and the key cannot be read back. Red on 2e9f5ad:
    /// "Nothing was saved", read off a failed read-back.
    #[tokio::test]
    #[serial_test::serial(keychain_override)]
    async fn connection_rebind_key_a_saved_key_whose_row_touch_fails_says_the_key_is_still_saved() {
        let _kc = KeychainGuard::set_with(Box::new(UnreadableAfterStoreKeychain(std::sync::Mutex::new(HashMap::new()))));
        let conn = linear_row("api_key", Some("lin_api_old_key_123"));
        conn.execute_batch("CREATE TRIGGER abort_secret_touch BEFORE UPDATE ON secrets BEGIN SELECT RAISE(ABORT, 'induced'); END;").unwrap();
        let db = DbState::new(conn);

        let summary = connection_rebind_key_via(&db, &ConnectionRuntimeState::default(), "c1", "lin_api_new_key_456", |_addr: String, _bearer: Option<String>| async {
            Ok(linear_discovery())
        })
        .await
        .expect("the new key is in the keychain, so the failure is reported on the row");

        assert_eq!(summary.status, "error");
        assert_eq!(summary.last_error.as_deref(), Some(KEY_TOOL_LIST_NOT_SAVED_LINEAR));
        assert_eq!(status_and_reason(&db, "c1"), ("error".to_string(), Some(KEY_TOOL_LIST_NOT_SAVED_LINEAR.to_string())));
    }

    /// Item 7 (Matt's Q11), reconcile. Red on 2e9f5ad: the failed update
    /// failed the whole list with its raw text.
    #[test]
    #[serial_test::serial(keychain_override)]
    fn connections_list_loads_when_the_reconcile_update_fails() {
        use tauri::Manager;
        let _kc = KeychainGuard::set();
        let conn = linear_row("api_key", Some("lin_api_exampleexample"));
        crate::secrets::test_delete_keychain_entry_for("sec-1");
        conn.execute_batch("CREATE TRIGGER abort_status BEFORE UPDATE OF status ON connections BEGIN SELECT RAISE(ABORT, 'induced'); END;").unwrap();
        let app = tauri::test::mock_app();
        app.manage(DbState::new(conn));
        app.manage(ConnectionRuntimeState::default());

        let rows = connections_list(app.state::<DbState>(), app.state::<ConnectionRuntimeState>()).expect("a failed reconcile step must not fail the list");

        assert_eq!(rows.iter().map(|r| (r.id.as_str(), r.status.as_str())).collect::<Vec<_>>(), vec![("c1", "connected")]);
    }

    /// Item 7 (Matt's Q11), reconcile's query. Red on 2e9f5ad:
    /// `Err("reconcile_missing_keychain_entries: prepare failed: ...")`.
    #[test]
    fn reconcile_a_failed_prepare_does_not_fail() {
        let conn = setup_db();
        conn.execute_batch("DROP TABLE secrets;").unwrap();
        assert_eq!(reconcile_missing_keychain_entries(&conn), Ok(()));
    }

    // ── #1011: Test renews a lapsed sign-in once before asking you to sign in again ──
    //
    // Real mock token endpoint (mockito, the `Some(client)` seam), real keychain
    // double, real migrations; the MCP request itself is the `discover` closure.
    // Every token below is a made-up sentinel.

    const OLD_1011: &str = "access-OLD-1011";
    const NEW_1011: &str = "access-NEW-1011";
    const OLD_REFRESH_1011: &str = "refresh-OLD-1011";
    const NEW_REFRESH_1011: &str = "refresh-NEW-1011";
    const UNREACHABLE_1011: &str = "Pane couldn't reach this address.";
    const STOPPED_1011: &str = "Riverside stopped accepting your sign-in.";

    type Seen1011 = std::sync::Arc<std::sync::Mutex<Vec<String>>>;

    /// A connected `oauth` connection `c1` named Riverside, with a pinned token
    /// endpoint and stored tokens, on a fresh migrated database. The once-per-
    /// launch endpoint recheck is spent up front so no test reaches the network.
    fn seed_1011(token_endpoint: &str, expiry: crate::secrets::TokenExpiry) -> (DbState, mcp_oauth::OAuthRefreshState, tempfile::TempDir) {
        let root = tempfile::TempDir::new().expect("tempdir");
        std::env::set_var("PANE_TEST_ROOT", root.path());
        let conn = Connection::open_in_memory().unwrap();
        crate::migrations::run_migrations(&conn).expect("fresh-install migrations should succeed");
        let origin = "https://pane-1011.invalid";
        conn.execute(
            "INSERT INTO connections (id, name, slug, kind, url, origin, auth_type, status, created_at, updated_at)
             VALUES ('c1', 'Riverside', 'riverside', 'mcp_http', ?1, ?1, 'oauth', 'connected', datetime('now'), datetime('now'))",
            params![origin],
        )
        .unwrap();
        let meta = mcp_transport::OAuthMeta {
            endpoints: mcp_transport::PinnedOAuthEndpoints {
                issuer: origin.to_string(),
                authorization_endpoint: format!("{}/authorize", origin),
                token_endpoint: token_endpoint.to_string(),
                registration_endpoint: None,
                revocation_endpoint: None,
            },
            client_id: Some("pane-client-1".to_string()),
            scopes: vec!["mcp:read".to_string()],
            cimd_supported: false,
        };
        write_oauth_meta(&conn, "c1", &meta).unwrap();
        crate::secrets::store_oauth_tokens(&conn, "c1", "Riverside", origin, OLD_1011, Some(OLD_REFRESH_1011), expiry).unwrap();
        let state = mcp_oauth::OAuthRefreshState::default();
        assert!(state.should_recheck_endpoints_this_launch("c1"));
        (DbState::new(conn), state, root)
    }

    fn in_a_day() -> crate::secrets::TokenExpiry {
        crate::secrets::TokenExpiry::At((chrono::Utc::now() + chrono::Duration::days(1)).to_rfc3339())
    }

    fn token_body_1011() -> String {
        serde_json::json!({"access_token": NEW_1011, "refresh_token": NEW_REFRESH_1011, "expires_in": 3600}).to_string()
    }

    fn stored_blob_1011(db: &DbState) -> crate::secrets::OAuthSecretBlob {
        let conn = db.0.lock().unwrap();
        crate::secrets::oauth_tokens_for_connection(&conn, "c1").unwrap().expect("a stored sign-in")
    }

    fn bell_count_1011(db: &DbState) -> i64 {
        db.0.lock().unwrap().query_row("SELECT COUNT(*) FROM notifications WHERE type = 'connection_needs_reauth'", [], |r| r.get(0)).unwrap()
    }

    /// Presses Test with a discover closure that accepts only `accept` and
    /// records every bearer it is sent.
    async fn press_test_1011(db: &DbState, state: &mcp_oauth::OAuthRefreshState, seen: &Seen1011, accept: &'static str) -> Result<ConnectionSummary, String> {
        let seen = seen.clone();
        connection_test_via(&mock_handle(), db, &ConnectionRuntimeState::default(), state, Some(reqwest::Client::new()), "c1", move |_addr: String, bearer: Option<String>| {
            let seen = seen.clone();
            async move {
                seen.lock().unwrap().push(bearer.clone().unwrap_or_default());
                if bearer.as_deref() == Some(accept) {
                    Ok(linear_discovery())
                } else {
                    Err(ConnectError::KeyRejected)
                }
            }
        })
        .await
    }

    fn new_seen() -> Seen1011 {
        std::sync::Arc::new(std::sync::Mutex::new(Vec::new()))
    }

    #[tokio::test]
    #[serial_test::serial(keychain_override)]
    #[serial_test::serial(pane_test_root)]
    async fn test_renews_once_on_a_401_and_connects() {
        let _kc = KeychainGuard::set();
        let mut server = mockito::Server::new_async().await;
        let (db, state, _root) = seed_1011(&format!("{}/token", server.url()), in_a_day());
        let token = server.mock("POST", "/token").with_status(200).with_header("content-type", "application/json").with_body(token_body_1011()).expect(1).create_async().await;
        let seen = new_seen();

        let summary = press_test_1011(&db, &state, &seen, NEW_1011).await.expect("Test reports on the row");

        token.assert_async().await;
        assert_eq!(summary.status, "connected");
        assert_eq!(summary.last_error, None);
        assert_eq!(*seen.lock().unwrap(), vec![OLD_1011.to_string(), NEW_1011.to_string()]);
        let blob = stored_blob_1011(&db);
        assert_eq!((blob.access_token.as_deref(), blob.refresh_token.as_deref()), (Some(NEW_1011), Some(NEW_REFRESH_1011)));
        assert_eq!(bell_count_1011(&db), 0);
    }

    #[tokio::test]
    #[serial_test::serial(keychain_override)]
    #[serial_test::serial(pane_test_root)]
    async fn test_a_refused_renewal_sets_needs_reauth_with_the_reason_line_and_keeps_it() {
        let _kc = KeychainGuard::set();
        let mut server = mockito::Server::new_async().await;
        let (db, state, _root) = seed_1011(&format!("{}/token", server.url()), in_a_day());
        let token = server.mock("POST", "/token").with_status(400).expect(1).create_async().await;
        let before = stored_blob_1011(&db);
        let seen = new_seen();

        let summary = press_test_1011(&db, &state, &seen, NEW_1011).await.expect("Test reports on the row");

        token.assert_async().await;
        assert_eq!(summary.status, "needs_reauth", "a refused renewal must not be overwritten with error");
        assert_eq!(summary.last_error.as_deref(), Some(STOPPED_1011));
        assert_eq!(status_and_reason(&db, "c1"), ("needs_reauth".to_string(), Some(STOPPED_1011.to_string())));
        assert_eq!(*seen.lock().unwrap(), vec![OLD_1011.to_string()], "one discover call");
        assert_eq!(stored_blob_1011(&db), before, "the old sign-in is untouched");
        assert_eq!(bell_count_1011(&db), 1);
    }

    #[tokio::test]
    #[serial_test::serial(keychain_override)]
    #[serial_test::serial(pane_test_root)]
    async fn test_a_refused_renewal_with_an_expired_date_says_the_sign_in_ended() {
        let _kc = KeychainGuard::set();
        let mut server = mockito::Server::new_async().await;
        let (db, state, _root) = seed_1011(&format!("{}/token", server.url()), crate::secrets::TokenExpiry::At("2020-01-01T00:00:00+00:00".to_string()));
        let token = server.mock("POST", "/token").with_status(400).expect(1).create_async().await;
        let seen = new_seen();

        let summary = press_test_1011(&db, &state, &seen, NEW_1011).await.expect("Test reports on the row");

        token.assert_async().await;
        assert_eq!(summary.status, "needs_reauth");
        assert_eq!(summary.last_error.as_deref(), Some("Your sign-in ended on Jan 1, 2020."));
        assert!(seen.lock().unwrap().is_empty(), "the stored token is past its date, so nothing is sent with it");
        assert_eq!(bell_count_1011(&db), 1);
    }

    #[tokio::test]
    #[serial_test::serial(keychain_override)]
    #[serial_test::serial(pane_test_root)]
    async fn test_a_renewal_that_cannot_reach_the_service_leaves_the_sign_in_alone() {
        let _kc = KeychainGuard::set();
        let mut server = mockito::Server::new_async().await;
        let closed_port = {
            let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
            let addr = listener.local_addr().unwrap();
            drop(listener);
            format!("http://{}/token", addr)
        };
        // A 503 answer, then a closed port: both are "not reached".
        for (label, endpoint) in [("503", format!("{}/token", server.url())), ("closed port", closed_port)] {
            let (db, state, _root) = seed_1011(&endpoint, in_a_day());
            let token = server.mock("POST", "/token").with_status(503).create_async().await;
            let before = stored_blob_1011(&db);
            let seen = new_seen();

            let summary = press_test_1011(&db, &state, &seen, NEW_1011).await.expect("Test reports on the row");

            assert_eq!(summary.status, "error", "{}", label);
            assert_eq!(summary.last_error.as_deref(), Some(UNREACHABLE_1011), "{}", label);
            assert_eq!(stored_blob_1011(&db), before, "{}: the stored tokens are untouched", label);
            assert_eq!(bell_count_1011(&db), 0, "{}: no bell", label);
            assert!(state.access_token_was_rejected("c1"), "{}: the rejected token is remembered", label);
            assert_eq!(*seen.lock().unwrap(), vec![OLD_1011.to_string()], "{}: no second discover call", label);
            token.remove_async().await;
        }
    }

    #[tokio::test]
    #[serial_test::serial(keychain_override)]
    #[serial_test::serial(pane_test_root)]
    async fn test_a_second_401_after_a_good_renewal_is_final() {
        let _kc = KeychainGuard::set();
        let mut server = mockito::Server::new_async().await;
        let (db, state, _root) = seed_1011(&format!("{}/token", server.url()), in_a_day());
        let token = server.mock("POST", "/token").with_status(200).with_header("content-type", "application/json").with_body(token_body_1011()).expect(1).create_async().await;
        let seen = new_seen();

        let summary = press_test_1011(&db, &state, &seen, "never-accepted-1011").await.expect("Test reports on the row");

        token.assert_async().await;
        assert_eq!(*seen.lock().unwrap(), vec![OLD_1011.to_string(), NEW_1011.to_string()], "exactly two discover calls");
        assert_eq!(summary.status, "needs_reauth");
        assert_eq!(summary.last_error.as_deref(), Some(STOPPED_1011));
        assert_eq!(bell_count_1011(&db), 1);
    }

    #[tokio::test]
    #[serial_test::serial(keychain_override)]
    #[serial_test::serial(pane_test_root)]
    async fn test_a_rejected_token_is_not_sent_again_by_test() {
        let _kc = KeychainGuard::set();
        let mut server = mockito::Server::new_async().await;
        let (db, state, _root) = seed_1011(&format!("{}/token", server.url()), in_a_day());
        state.mark_access_token_rejected("c1");
        let down = server.mock("POST", "/token").with_status(503).expect(1).create_async().await;
        let seen = new_seen();

        let first = press_test_1011(&db, &state, &seen, NEW_1011).await.expect("Test reports on the row");

        down.assert_async().await;
        assert!(seen.lock().unwrap().is_empty(), "the rejected token is never sent");
        assert_eq!(first.last_error.as_deref(), Some(UNREACHABLE_1011));
        assert!(state.access_token_was_rejected("c1"));
        down.remove_async().await;

        let up = server.mock("POST", "/token").with_status(200).with_header("content-type", "application/json").with_body(token_body_1011()).expect(1).create_async().await;
        let second = press_test_1011(&db, &state, &seen, NEW_1011).await.expect("Test reports on the row");

        up.assert_async().await;
        assert_eq!(second.status, "connected");
        assert_eq!(*seen.lock().unwrap(), vec![NEW_1011.to_string()], "the first request carries the new token");
        assert!(!state.access_token_was_rejected("c1"));
    }

    #[tokio::test]
    #[serial_test::serial(keychain_override)]
    #[serial_test::serial(pane_test_root)]
    async fn test_an_expired_stored_expiry_renews_before_the_first_request() {
        let _kc = KeychainGuard::set();
        let mut server = mockito::Server::new_async().await;
        let (db, state, _root) = seed_1011(&format!("{}/token", server.url()), crate::secrets::TokenExpiry::At("2020-01-01T00:00:00+00:00".to_string()));
        let token = server.mock("POST", "/token").with_status(200).with_header("content-type", "application/json").with_body(token_body_1011()).expect(1).create_async().await;
        let seen = new_seen();

        let summary = press_test_1011(&db, &state, &seen, NEW_1011).await.expect("Test reports on the row");

        token.assert_async().await;
        assert_eq!(summary.status, "connected");
        assert_eq!(*seen.lock().unwrap(), vec![NEW_1011.to_string()], "the old token is never sent");
    }

    /// Test and a tool call both find the token past its date at the same
    /// moment: one token request between them, both send the new token.
    #[tokio::test]
    #[serial_test::serial(keychain_override)]
    #[serial_test::serial(pane_test_root)]
    async fn test_test_and_a_tool_call_racing_use_one_renewal() {
        let _kc = KeychainGuard::set();
        let mut server = mockito::Server::new_async().await;
        let (db, state, _root) = seed_1011(&format!("{}/token", server.url()), crate::secrets::TokenExpiry::At("2020-01-01T00:00:00+00:00".to_string()));
        let token = server.mock("POST", "/token").with_status(200).with_header("content-type", "application/json").with_body(token_body_1011()).expect(1).create_async().await;
        let new_bearer = format!("Bearer {}", NEW_1011);
        let mut rpc = |method: &str, body: String, status: usize| {
            let m = server.mock("POST", "/mcp").match_header("authorization", new_bearer.as_str()).match_body(mockito::Matcher::PartialJsonString(format!(r#"{{"method":"{}"}}"#, method))).with_status(status);
            if body.is_empty() { m } else { m.with_header("content-type", "application/json").with_body(body) }
        };
        let _init = rpc("initialize", serde_json::json!({"jsonrpc": "2.0", "id": 0, "result": {"protocolVersion": "2025-06-18", "capabilities": {}, "serverInfo": {"name": "mock-service", "version": "1.0"}}}).to_string(), 200).create_async().await;
        let _initialized = rpc("notifications/initialized", String::new(), 202).create_async().await;
        let call = rpc("tools/call", serde_json::json!({"jsonrpc": "2.0", "id": 1, "result": {"content": [{"type": "text", "text": "ok"}], "isError": false}}).to_string(), 200).expect(1).create_async().await;

        let app = tauri::test::mock_builder()
            .plugin(tauri_plugin_notification::init())
            .build(tauri::test::mock_context(tauri::test::noop_assets()))
            .expect("mock app");
        let client = reqwest::Client::new();
        let seen = new_seen();
        let seen_in_test = seen.clone();
        let runtime = ConnectionRuntimeState::default();
        let test_side = connection_test_via(app.handle(), &db, &runtime, &state, Some(client.clone()), "c1", move |_addr: String, bearer: Option<String>| {
            let seen = seen_in_test.clone();
            async move {
                seen.lock().unwrap().push(bearer.clone().unwrap_or_default());
                if bearer.as_deref() == Some(NEW_1011) { Ok(linear_discovery()) } else { Err(ConnectError::KeyRejected) }
            }
        });
        let tool_side = crate::ai::chat::call_remote_tool_with_oauth_refresh_via(
            app.handle(),
            &db,
            &state,
            "c1",
            "Riverside",
            "oauth",
            "https://unused.invalid/mcp",
            "whoami",
            serde_json::json!({}),
            false,
            Some((format!("{}/mcp", server.url()), client)),
        );

        let (test_result, tool_result) = tokio::join!(test_side, tool_side);

        token.assert_async().await;
        call.assert_async().await;
        assert_eq!(test_result.expect("Test reports on the row").status, "connected");
        assert!(tool_result.is_ok(), "the tool call finished with the new token: {:?}", tool_result.err());
        assert_eq!(*seen.lock().unwrap(), vec![NEW_1011.to_string()]);
        assert_eq!(stored_blob_1011(&db).refresh_token.as_deref(), Some(NEW_REFRESH_1011));
    }

    #[test]
    fn test_the_renewal_log_lines_carry_a_class_and_never_service_text() {
        use mcp_oauth::{RefreshFailure, RefreshFailureReason, RefreshOutcome};
        let sentinel = "sentinel-text-1011";
        let start = mcp_oauth::renewal_start_log_line("c1", "rejected_401_or_403");
        assert!(start.contains("c1") && start.contains("class=rejected_401_or_403"), "{}", start);
        for (result, class) in [
            (Ok(RefreshOutcome::Refreshed), "refreshed"),
            (Ok(RefreshOutcome::AlreadyFreshFromConcurrentRefresh), "already_fresh"),
            (Err(RefreshFailure { reason: RefreshFailureReason::NotReached, detail: sentinel.to_string() }), "not_reached"),
            (Err(RefreshFailure { reason: RefreshFailureReason::Rejected, detail: sentinel.to_string() }), "rejected"),
            (Err(RefreshFailure { reason: RefreshFailureReason::EndpointsChanged, detail: sentinel.to_string() }), "endpoints_changed"),
            (Err(RefreshFailure { reason: RefreshFailureReason::StorageFailed, detail: sentinel.to_string() }), "storage_failed"),
        ] {
            let line = mcp_oauth::renewal_result_log_line("c1", &result);
            assert!(line.contains("c1") && line.contains(&format!("class={}", class)), "{}", line);
            assert!(!line.contains(sentinel), "the line must not carry the failure's text: {}", line);
        }
    }

    #[tokio::test]
    #[serial_test::serial(keychain_override)]
    #[serial_test::serial(pane_test_root)]
    async fn test_an_oauth_connection_never_stores_the_key_wording_on_test() {
        let _kc = KeychainGuard::set();
        for status in [200usize, 400, 401, 403, 503] {
            let mut server = mockito::Server::new_async().await;
            let (db, state, _root) = seed_1011(&format!("{}/token", server.url()), in_a_day());
            let mut token = server.mock("POST", "/token").with_status(status);
            if status == 200 {
                token = token.with_header("content-type", "application/json").with_body(token_body_1011());
            }
            let _token = token.create_async().await;
            let seen = new_seen();

            let summary = press_test_1011(&db, &state, &seen, "never-accepted-1011").await.expect("Test reports on the row");

            let stored = summary.last_error.clone().unwrap_or_default();
            assert!(!stored.contains("this key"), "token endpoint {}: key wording on a sign-in connection: {}", status, stored);
            assert_ne!(stored, ConnectError::KeyRejected.user_message("Riverside"), "token endpoint {}", status);
            assert!(!stored.is_empty(), "token endpoint {}: a reason is stored", status);
        }
    }

    /// Regression guard (passes before and after): an API-key connection keeps
    /// its Test behaviour, the key line on a 401 and no token request.
    #[tokio::test]
    #[serial_test::serial(keychain_override)]
    async fn test_an_api_key_connection_401_still_sets_needs_reauth_with_the_key_line_and_sends_no_token_request() {
        let _kc = KeychainGuard::set();
        let db = DbState::new(linear_row("api_key", Some("lin_api_exampleexample")));
        let calls = std::sync::Arc::new(std::sync::atomic::AtomicUsize::new(0));
        let counted = calls.clone();
        let summary = connection_test_via(&mock_handle(), &db, &ConnectionRuntimeState::default(), &mcp_oauth::OAuthRefreshState::default(), None, "c1", move |_addr: String, _bearer: Option<String>| {
            counted.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
            async { Err(ConnectError::KeyRejected) }
        })
        .await
        .expect("Test reports on the row");

        assert_eq!(calls.load(std::sync::atomic::Ordering::SeqCst), 1, "one request per press");
        assert_eq!(summary.status, "needs_reauth");
        assert_eq!(summary.last_error, Some(ConnectError::KeyRejected.user_message("Linear")));
    }

    // ── #1264: each connected service's tools are read once when Pane opens ──
    //
    // `discover` is the made-up service: nothing here opens a socket except the
    // mock token endpoint of the sign-in tests. Every key below is made up.

    type Requests1264 = std::sync::Arc<std::sync::Mutex<Vec<(String, Option<String>)>>>;

    fn new_requests_1264() -> Requests1264 {
        std::sync::Arc::new(std::sync::Mutex::new(Vec::new()))
    }

    fn addresses_1264(requests: &Requests1264) -> Vec<String> {
        requests.lock().unwrap().iter().map(|(addr, _)| addr.clone()).collect()
    }

    fn one_tool_1264(tool: mcp_transport::DiscoveredTool) -> mcp_transport::DiscoveryResult {
        mcp_transport::DiscoveryResult { tools: vec![tool], protocol_version: Some("2025-06-18".to_string()) }
    }

    /// A connection that needs no credential, at `https://<id>.example`.
    fn add_keyless_1264(conn: &Connection, id: &str, name: &str, status: &str) {
        insert_connection(conn, id, name, &format!("https://{}.example", id), status);
        conn.execute("UPDATE connections SET auth_type = 'none' WHERE id = ?1", params![id]).unwrap();
    }

    /// Every column of every row of `table`, so "nothing was written" covers
    /// status, reason, dates, and labels alike.
    fn rows_1264(conn: &Connection, table: &str) -> Vec<String> {
        let mut stmt = conn.prepare(&format!("SELECT * FROM {} ORDER BY rowid", table)).unwrap();
        let columns = stmt.column_count();
        stmt.query_map([], |r| (0..columns).map(|i| r.get::<_, rusqlite::types::Value>(i)).collect::<Result<Vec<_>, _>>())
            .unwrap()
            .map(|r| format!("{:?}", r.unwrap()))
            .collect()
    }

    fn both_tables_1264(db: &DbState) -> (Vec<String>, Vec<String>) {
        let conn = db.0.lock().unwrap();
        (rows_1264(&conn, "connections"), rows_1264(&conn, "connection_tools"))
    }

    async fn read_at_launch_1264<D, DFut>(db: &DbState, runtime: &ConnectionRuntimeState, discover: D)
    where
        D: FnMut(String, Option<String>) -> DFut,
        DFut: std::future::Future<Output = Result<mcp_transport::DiscoveryResult, ConnectError>>,
    {
        refresh_tools_at_launch_via(&mock_handle(), db, runtime, &mcp_oauth::OAuthRefreshState::default(), None, discover).await;
    }

    /// The notices about connections, as (type, title, body, target kind,
    /// target id, read).
    fn connection_notices_1264(db: &DbState) -> Vec<(String, String, String, Option<String>, Option<String>, i64)> {
        let conn = db.0.lock().unwrap();
        let mut stmt = conn.prepare("SELECT type, title, body, target_kind, target_id, read FROM notifications ORDER BY rowid").unwrap();
        let rows = stmt.query_map([], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?, r.get(5)?))).unwrap().map(|r| r.unwrap()).collect();
        rows
    }

    fn migrated_db_1264() -> (Connection, tempfile::TempDir) {
        let root = tempfile::TempDir::new().expect("tempdir");
        std::env::set_var("PANE_TEST_ROOT", root.path());
        let conn = Connection::open_in_memory().unwrap();
        crate::migrations::run_migrations(&conn).expect("fresh-install migrations should succeed");
        (conn, root)
    }

    #[tokio::test]
    #[serial_test::serial(keychain_override)]
    async fn a_launch_read_asks_each_enabled_connected_service_once_1264() {
        let _kc = KeychainGuard::set();
        let conn = linear_row("api_key", Some("lin_api_exampleexample"));
        add_keyless_1264(&conn, "acme", "Acme", "connected");
        add_keyless_1264(&conn, "off", "Off", "connected");
        conn.execute("UPDATE connections SET enabled = 0 WHERE id = 'off'", []).unwrap();
        add_keyless_1264(&conn, "ended", "Ended", "needs_reauth");
        add_keyless_1264(&conn, "broken", "Broken", "error");
        let db = DbState::new(conn);
        let runtime = ConnectionRuntimeState::default();
        let requests = new_requests_1264();

        for _ in 0..2 {
            let requests = requests.clone();
            read_at_launch_1264(&db, &runtime, move |addr: String, bearer: Option<String>| {
                requests.lock().unwrap().push((addr.clone(), bearer));
                async move { Ok(one_tool_1264(sample_tool(if addr.contains("linear") { "save_issue" } else { "tidy_shelf" }, Label::Acts))) }
            })
            .await;
        }

        let mut sent = requests.lock().unwrap().clone();
        sent.sort();
        assert_eq!(
            sent,
            vec![
                ("https://acme.example".to_string(), None),
                ("https://mcp.linear.app".to_string(), Some("lin_api_exampleexample".to_string())),
            ],
            "one request each, with its own credential, and none on the second call"
        );
        let conn = db.0.lock().unwrap();
        assert!(tool_row(&conn, "c1", "save_issue").is_some() && tool_row(&conn, "acme", "tidy_shelf").is_some(), "both lists are stored");
        assert_eq!(count(&conn, "connection_tools"), 2);
    }

    /// The list of services is made at the start, so one that is switched off
    /// while an earlier one answers must still be left alone.
    #[tokio::test]
    async fn a_service_switched_off_before_its_turn_is_not_contacted_1264() {
        let conn = setup_db();
        for (id, name) in [("a", "Acme"), ("b", "Birch"), ("c", "Cedar")] {
            add_keyless_1264(&conn, id, name, "connected");
        }
        let db = DbState::new(conn);
        let requests = new_requests_1264();
        let (seen, shared) = (requests.clone(), db.0.clone());

        read_at_launch_1264(&db, &ConnectionRuntimeState::default(), move |addr: String, bearer: Option<String>| {
            seen.lock().unwrap().push((addr, bearer));
            shared.lock().unwrap().execute("UPDATE connections SET enabled = 0 WHERE id = 'b'", []).unwrap();
            async { Ok(linear_discovery()) }
        })
        .await;

        assert_eq!(addresses_1264(&requests), vec!["https://a.example".to_string(), "https://c.example".to_string()]);
    }

    /// The put-back, and every way a label must not move: a user label whose
    /// tool did not change, and a service label whose hint got looser.
    #[tokio::test]
    async fn a_launch_read_puts_a_stricter_label_back_and_flags_it_1264() {
        let conn = setup_db();
        add_keyless_1264(&conn, "c1", "Acme", "connected");
        let first = [sample_tool("tidy_shelf", Label::Deletes), sample_tool("add_shelf", Label::Deletes), sample_tool("count_shelves", Label::Acts)];
        upsert_discovered_tools(&conn, "c1", &first, true, None).unwrap();
        relabel_as_user(&conn, "tidy_shelf", Label::Acts);
        relabel_as_user(&conn, "add_shelf", Label::Acts);
        let db = DbState::new(conn);
        let runtime = ConnectionRuntimeState::default();

        read_at_launch_1264(&db, &runtime, |_addr: String, _bearer: Option<String>| async {
            Ok(mcp_transport::DiscoveryResult {
                tools: vec![
                    tool_with("tidy_shelf", Label::Deletes, "Erases every shelf", serde_json::json!({})),
                    sample_tool("add_shelf", Label::Deletes),
                    sample_tool("count_shelves", Label::Reads),
                ],
                protocol_version: None,
            })
        })
        .await;

        let conn = db.0.lock().unwrap();
        let own = |label: &str, source: &str| (label.to_string(), source.to_string());
        assert_eq!(label_and_source(&conn, "tidy_shelf"), own("deletes", "service"));
        assert_eq!(label_and_source(&conn, "add_shelf"), own("acts", "user"), "the user's label on an unchanged tool stays");
        assert_eq!(label_and_source(&conn, "count_shelves"), own("acts", "service"), "a looser hint loosens nothing");
        assert_eq!(runtime.changed_tools.lock().unwrap().get("c1"), Some(&HashSet::from(["acme__tidy_shelf".to_string()])));
    }

    #[tokio::test]
    async fn a_failed_launch_read_writes_nothing_1264() {
        for failure in [ConnectError::Unreachable, ConnectError::KeyRejected, ConnectError::TimedOut, ConnectError::ToolListUnreadable] {
            let label = failure.log_class();
            let conn = setup_db();
            add_keyless_1264(&conn, "a", "Acme", "connected");
            add_keyless_1264(&conn, "b", "Birch", "connected");
            upsert_discovered_tools(&conn, "a", &[sample_tool("tidy_shelf", Label::Acts)], true, None).unwrap();
            // Test would replace this value on success, so it also shows that a
            // good launch read leaves the connection's own row alone.
            conn.execute("UPDATE connections SET protocol_version = 'stored before launch'", []).unwrap();
            let db = DbState::new(conn);
            let before = both_tables_1264(&db);
            let runtime = ConnectionRuntimeState::default();
            let requests = new_requests_1264();
            let seen = requests.clone();
            let mut failure = Some(failure);

            read_at_launch_1264(&db, &runtime, move |addr: String, bearer: Option<String>| {
                seen.lock().unwrap().push((addr.clone(), bearer));
                let reply = if addr.contains("//a.") { Err(failure.take().expect("one request only")) } else { Ok(one_tool_1264(sample_tool("plant_tree", Label::Acts))) };
                async move { reply }
            })
            .await;

            assert_eq!(addresses_1264(&requests), vec!["https://a.example".to_string(), "https://b.example".to_string()], "{}: one request each, and the next service is still read", label);
            let after = both_tables_1264(&db);
            assert_eq!(after.0, before.0, "{}: no connection row changed", label);
            assert_eq!(after.1[..1], before.1[..], "{}: the failed service keeps its stored tools", label);
            assert_eq!(after.1.len(), 2, "{}: only the second service's tool was added", label);
            assert!(!runtime.changed_tools.lock().unwrap().contains_key("a"), "{}", label);
        }
    }

    /// A list that cannot be saved is rolled back whole, and the status is left alone.
    #[tokio::test]
    async fn a_launch_read_that_cannot_be_saved_writes_nothing_1264() {
        let conn = setup_db();
        add_keyless_1264(&conn, "a", "Acme", "connected");
        conn.execute_batch(ABORT_TOOL_INSERT).unwrap();
        let db = DbState::new(conn);
        let before = both_tables_1264(&db);
        let requests = new_requests_1264();
        let seen = requests.clone();

        read_at_launch_1264(&db, &ConnectionRuntimeState::default(), move |addr: String, bearer: Option<String>| {
            seen.lock().unwrap().push((addr, bearer));
            async { Ok(linear_discovery()) }
        })
        .await;

        assert_eq!(addresses_1264(&requests).len(), 1);
        assert_eq!(both_tables_1264(&db), before);
    }

    /// Linear has no saved key and Riverside no saved sign-in. Acme, which
    /// needs neither, proves the read ran.
    #[tokio::test]
    #[serial_test::serial(keychain_override)]
    async fn a_launch_read_sends_nothing_without_a_saved_key_1264() {
        let _kc = KeychainGuard::set();
        let conn = linear_row("api_key", None);
        insert_connection(&conn, "c2", "Riverside", "https://riverside.example", "connected");
        conn.execute("UPDATE connections SET auth_type = 'oauth' WHERE id = 'c2'", []).unwrap();
        add_keyless_1264(&conn, "z", "Acme", "connected");
        let db = DbState::new(conn);
        let before = both_tables_1264(&db).0;
        let requests = new_requests_1264();
        let seen = requests.clone();

        read_at_launch_1264(&db, &ConnectionRuntimeState::default(), move |addr: String, bearer: Option<String>| {
            seen.lock().unwrap().push((addr, bearer));
            async { Ok(linear_discovery()) }
        })
        .await;

        assert_eq!(addresses_1264(&requests), vec!["https://z.example".to_string()]);
        assert_eq!(both_tables_1264(&db).0, before);
    }

    /// `try_lock` also proves the database is not held while the service is
    /// being asked.
    #[tokio::test]
    async fn a_launch_read_does_not_write_over_a_connection_changed_while_it_waited_1264() {
        for change in [
            "UPDATE connections SET status = 'needs_reauth', last_error = 'old reason'",
            "UPDATE connections SET url = 'https://elsewhere.example'",
            "UPDATE connections SET enabled = 0",
            "DELETE FROM connections",
        ] {
            let conn = setup_db();
            add_keyless_1264(&conn, "c1", "Acme", "connected");
            let db = DbState::new(conn);
            let after_change = std::sync::Arc::new(std::sync::Mutex::new(None));
            let (shared, noted) = (db.0.clone(), after_change.clone());

            read_at_launch_1264(&db, &ConnectionRuntimeState::default(), move |_addr: String, _bearer: Option<String>| {
                let conn = shared.try_lock().expect("the database must not be held across the request");
                conn.execute(change, []).unwrap();
                *noted.lock().unwrap() = Some((rows_1264(&conn, "connections"), rows_1264(&conn, "connection_tools")));
                async { Ok(linear_discovery()) }
            })
            .await;

            let expected = after_change.lock().unwrap().clone().unwrap_or_else(|| panic!("{}: the service was never asked", change));
            assert_eq!(both_tables_1264(&db), expected, "{}", change);
        }
    }

    #[tokio::test]
    #[serial_test::serial(keychain_override)]
    #[serial_test::serial(pane_test_root)]
    async fn a_launch_read_renews_an_expired_sign_in_once_1264() {
        let _kc = KeychainGuard::set();
        let expired = || crate::secrets::TokenExpiry::At("2020-01-01T00:00:00+00:00".to_string());
        for (status, body, asked_with, stored_status, notices) in [
            (200, token_body_1011(), vec![NEW_1011.to_string()], "connected", vec![]),
            (400, String::new(), vec![], "needs_reauth", vec![("Riverside needs you to sign in again".to_string(), "Your sign-in ended on Jan 1, 2020.".to_string())]),
            (503, String::new(), vec![], "connected", vec![]),
        ] {
            let mut server = mockito::Server::new_async().await;
            let (db, state, _root) = seed_1011(&format!("{}/token", server.url()), expired());
            let token = server.mock("POST", "/token").with_status(status).with_header("content-type", "application/json").with_body(body).expect(1).create_async().await;
            let seen = new_seen();
            let seen_in_read = seen.clone();

            refresh_tools_at_launch_via(&mock_handle(), &db, &ConnectionRuntimeState::default(), &state, Some(reqwest::Client::new()), move |_addr: String, bearer: Option<String>| {
                seen_in_read.lock().unwrap().push(bearer.unwrap_or_default());
                async { Ok(linear_discovery()) }
            })
            .await;

            token.assert_async().await;
            assert_eq!(*seen.lock().unwrap(), asked_with, "token endpoint {}", status);
            assert_eq!(status_and_reason(&db, "c1").0, stored_status, "token endpoint {}", status);
            let raised: Vec<(String, String)> = connection_notices_1264(&db).into_iter().map(|n| (n.1, n.2)).collect();
            assert_eq!(raised, notices, "token endpoint {}", status);
        }
    }

    /// Matt's ruling 2: a sign-in the page check ends at launch gets the same
    /// notice, because nobody is looking at the screen Test would show it on.
    #[test]
    #[serial_test::serial(pane_test_root)]
    fn sign_in_pages_that_changed_put_a_notice_in_notifications_1264() {
        let (conn, _root) = migrated_db_1264();
        add_keyless_1264(&conn, "c1", "Riverside", "connected");
        let db = DbState::new(conn);
        for quiet in [Ok(false), Err("https://riverside.example sentinel".to_string())] {
            finish_launch_sign_in_page_check(&mock_handle(), &db, "c1", "Riverside", quiet);
            assert!(connection_notices_1264(&db).is_empty());
            assert_eq!(status_and_reason(&db, "c1"), ("connected".to_string(), None));
        }

        finish_launch_sign_in_page_check(&mock_handle(), &db, "c1", "Riverside", Ok(true));

        let line = "Riverside's sign-in pages changed since you connected. Sign in again to confirm.";
        assert_eq!(status_and_reason(&db, "c1"), ("needs_reauth".to_string(), Some(line.to_string())));
        let notices = connection_notices_1264(&db);
        assert_eq!(notices.len(), 1);
        assert_eq!((notices[0].1.as_str(), notices[0].2.as_str()), ("Riverside needs you to sign in again", line));
    }

    /// Matt's ruling 3. Acme has two labels put back: one notice, unread. Birch
    /// has a changed tool and no put-back, Cedar fails: no notice for either.
    #[tokio::test]
    #[serial_test::serial(pane_test_root)]
    async fn a_put_back_at_launch_rings_one_bell_1264() {
        let (conn, _root) = migrated_db_1264();
        for (id, name) in [("c1", "Acme"), ("c2", "Birch"), ("c3", "Cedar")] {
            add_keyless_1264(&conn, id, name, "connected");
            upsert_discovered_tools(&conn, id, &[sample_tool("tidy_shelf", Label::Deletes), sample_tool("add_shelf", Label::Deletes)], true, None).unwrap();
        }
        relabel_as_user(&conn, "tidy_shelf", Label::Acts);
        relabel_as_user(&conn, "add_shelf", Label::Reads);
        let db = DbState::new(conn);

        read_at_launch_1264(&db, &ConnectionRuntimeState::default(), |addr: String, _bearer: Option<String>| async move {
            if addr.contains("c3") {
                return Err(ConnectError::Unreachable);
            }
            let changed = |name: &str| tool_with(name, Label::Deletes, "Erases every shelf", serde_json::json!({}));
            Ok(mcp_transport::DiscoveryResult { tools: vec![changed("tidy_shelf"), changed("add_shelf")], protocol_version: None })
        })
        .await;

        assert_eq!(
            connection_notices_1264(&db),
            vec![(
                "connection_label_put_back".to_string(),
                "Acme: Pane put a stricter label back".to_string(),
                "2 tools changed. Check Settings, Connections.".to_string(),
                Some("connection".to_string()),
                Some("c1".to_string()),
                0,
            )]
        );
    }

    /// Without this the read could ship and never run.
    #[test]
    fn startup_spawns_the_launch_read_once_1264() {
        let files = production_files();
        let one = |file: &str, func: &str| vec![(file.to_string(), func.to_string())];
        assert_eq!(callers_of(&files, "refresh_tools_at_launch"), one("lib.rs", "complete_db_dependent_startup"));
        let (_, lib) = files.iter().find(|(file, _)| file == "lib.rs").expect("lib.rs is scanned");
        let call = lib.find("refresh_tools_at_launch(").unwrap();
        assert!(lib[..call].ends_with("tauri::async_runtime::spawn(ai::mcp_connections::"), "start-up must not wait for the read");
        for state in ["OAuthRefreshState::default()", "ConnectionRuntimeState::default()"] {
            assert!(lib[..call].contains(state), "{} must be managed before the read starts", state);
        }
        assert_eq!(callers_of(&files, "refresh_tools_at_launch_via"), one("mcp_connections.rs", "refresh_tools_at_launch"));
        assert_eq!(callers_of(&files, "emit_connection_label_put_back_notification"), one("mcp_connections.rs", "read_tools_at_launch"));
    }

    /// Every log line of the launch read is a fixed sentence or comes from
    /// `launch_read_log_line`, whose second input is a fixed label.
    #[test]
    fn the_launch_read_logs_no_key_or_address_1264() {
        assert_eq!(launch_read_log_line("c1", "timed_out"), "[CONNECTIONS] refresh_tools_at_launch: c1, class=timed_out");
        let src = production_text_collapsed(include_str!("mcp_connections.rs"));
        let from = src.find("fn refresh_tools_at_launch").expect("the launch read");
        let to = src[from..].find("async fn connection_rebind_key_via").expect("the next function") + from;
        let logs: Vec<&str> = src[from..to].split("eprintln!(").skip(1).map(|rest| rest.split(");").next().unwrap_or("")).collect();
        assert!(!logs.is_empty(), "the launch read must log what it did");
        for line in logs {
            let fixed = line.starts_with('"') && line.ends_with('"') && !line.contains('{');
            assert!(fixed || line.starts_with("\"{}\", launch_read_log_line("), "this log line could carry a key or an address: {}", line);
        }
    }
}
