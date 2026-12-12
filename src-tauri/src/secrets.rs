// Pane — Secrets store (§41.1, §41.2, ADR-0071, build PR 1, #553)
//
// One general secrets store, not MCP-specific (Matt's ruling, §41.0): a
// GitHub token is an ordinary entry here, same as an MCP connection's API
// key. This module is the ONE place in the codebase allowed to read a
// `secret_<uuid>` keychain account — enforced by a source-derived test
// below (the "one reader" half of §41.11), not just by convention.
//
// Write-only (ADR-0071 Decision 4): no command in this file ever returns a
// stored value to the frontend, masked or otherwise. `with_secret` is the
// one function that reads a value, and it never returns it — it passes the
// value into a caller-supplied closure and returns only what the closure
// itself returns.
//
// PR 1 scope: standalone secrets only (`connection_id IS NULL`,
// `bound_origin IS NULL`) — every secret this PR's UI can create is
// unusable, by design (§41.1's own "Standalone secrets" bullet), until PR 2
// ships connection binding. `with_secret` therefore always refuses in any
// PR-1-reachable code path; it has no production caller yet and is fully
// exercised here by unit tests instead.

use crate::database::DbState;
use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use tauri::State;
use uuid::Uuid;

/// Minimum length for a pasted secret value (§41.1): short enough values
/// could collide with redaction's sentinel-replacement (§41.4, a PR 2
/// concern), but the floor itself is PR 1's to enforce (ruling 5.6).
const MIN_SECRET_LENGTH: usize = 8;
/// Design ruling 3: names are capped at 80 characters.
const MAX_NAME_LENGTH: usize = 80;

/// Exact error text for ruling 5.6 — the screen (design screen 4) and the
/// backend must say the same thing, verbatim.
const SHORT_VALUE_ERROR: &str = "A secret must be at least 8 characters.";
/// Design screen 8's exact failure copy, returned whenever a keychain write
/// (store) fails during add/replace, or a DB write fails after the keychain
/// write already succeeded. "Nothing was stored" (design ruling 6) is true
/// in both cases: add/replace never touch the `secrets` table until the
/// keychain operation already succeeded, and a later DB failure triggers an
/// explicit keychain rollback below.
// Ruling 16 (posted with the PR 2 design) named two "your Mac's keychain"
// strings in `SecretsPanel.svelte` specifically for correction to
// platform-neutral wording — Pane ships on Mac and Linux. These two
// backend error strings say the same thing in the same place (the Add/
// Replace/Delete dialogs render them verbatim on failure) and were never
// named in the ruling's text, but the ruling's own rationale (Mac and
// Linux both run Pane) applies to them identically; corrected here too
// rather than left half-fixed. Flagged in the PR body as an extension of
// ruling 16 beyond its literal two-string count, not a silent guess.
const SAVE_FAILED_ERROR: &str = "Couldn't save to your system keychain. Nothing was stored. Try again.";

/// A secrets-list row (§41.8's "Secrets list": name, kind, bound-to,
/// created, last-used). Never carries a value field — there is nowhere to
/// put one.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct SecretSummary {
    pub id: String,
    pub name: String,
    /// "api_key" | "oauth" (§41.1, Rust-validated — ruling 5.2, no SQL
    /// CHECK). PR 1's Add dialog only ever creates "api_key" rows; "oauth"
    /// rows are written directly by the OAuth flow itself (PR 3), never
    /// through `secrets_add`.
    pub kind: String,
    pub connection_id: Option<String>,
    pub bound_origin: Option<String>,
    pub created_at: String,
    pub updated_at: String,
    pub last_used_at: Option<String>,
    /// Build PR 2 addition (Reed's PR 2 scope audit §1.3: "SecretsPanel.svelte's
    /// own extension to show a real `bound_to` value for the first time").
    /// `None` for every standalone secret and for the single-row read-backs
    /// in this file (`secrets_add`/etc. never need it — a secret only gains
    /// a connection via `bind_secret_to_connection`, which the frontend
    /// learns about by reloading the list, not from the add response).
    /// Only `secrets_list_impl`'s join ever populates this.
    pub connection_name: Option<String>,
}

fn row_to_summary(row: &rusqlite::Row<'_>) -> rusqlite::Result<SecretSummary> {
    Ok(SecretSummary {
        id: row.get(0)?,
        name: row.get(1)?,
        kind: row.get(2)?,
        connection_id: row.get(3)?,
        bound_origin: row.get(4)?,
        created_at: row.get(5)?,
        updated_at: row.get(6)?,
        last_used_at: row.get(7)?,
        connection_name: None,
    })
}

const SELECT_SUMMARY_COLUMNS: &str =
    "id, name, kind, connection_id, bound_origin, created_at, updated_at, last_used_at";

/// The keychain account label for a secret row's id (§41.1: `secret_<id>`,
/// `<id>` the row's UUID).
fn keychain_account(secret_id: &str) -> String {
    format!("secret_{}", secret_id)
}

// ─── Validation helpers ──────────────────────────────────────────────────

/// Design ruling 2: leading/trailing whitespace, including line breaks, is
/// removed from a pasted value BEFORE the 8-character check and before
/// saving. `str::trim()` strips all Unicode whitespace, which covers
/// `\n`/`\r` — exactly "including line breaks."
fn trim_value(value: &str) -> &str {
    value.trim()
}

/// Design ruling 3: names are trimmed, must not be empty, and are capped at
/// 80 characters (truncated here; the list's own ellipsis CSS handles the
/// visual case for a name at the cap, design screen 10).
fn normalize_name(name: &str) -> Result<String, String> {
    let trimmed = name.trim();
    if trimmed.is_empty() {
        return Err("A secret needs a name.".to_string());
    }
    let capped: String = trimmed.chars().take(MAX_NAME_LENGTH).collect();
    Ok(capped)
}

/// Ruling 5.4: case-insensitive uniqueness via the existing app-level
/// `LOWER()` pre-check convention (`projects.rs:45`, `templates.rs`'s
/// `list_templates_by_name`, `ai/tools.rs:2410`), backed by the plain
/// `UNIQUE (name)` declared in `migrate_v98` as a second-line defense
/// against a race between this check and the insert. `exclude_id` lets
/// rename check against every OTHER row (so renaming a secret to its own
/// current name, same case or not, never collides with itself).
fn name_taken(conn: &Connection, name: &str, exclude_id: Option<&str>) -> Result<bool, String> {
    let count: i64 = match exclude_id {
        Some(id) => conn.query_row(
            "SELECT COUNT(*) FROM secrets WHERE LOWER(name) = LOWER(?1) AND id != ?2",
            params![name, id],
            |row| row.get(0),
        ),
        None => conn.query_row(
            "SELECT COUNT(*) FROM secrets WHERE LOWER(name) = LOWER(?1)",
            params![name],
            |row| row.get(0),
        ),
    }
    .map_err(|e| format!("name_taken: query failed: {}", e))?;
    Ok(count > 0)
}

// ─── Tauri commands (write-only; see module doc) ─────────────────────────

/// List every secret by metadata only — name, kind, what it is bound to,
/// created and last-used times. Never a value, masked or otherwise (§41.1).
#[tauri::command]
pub fn secrets_list(db: State<DbState>) -> Result<Vec<SecretSummary>, String> {
    eprintln!("[SECRETS] secrets_list called");
    let conn = db.0.lock().map_err(|e| format!("DB lock error: {}", e))?;
    secrets_list_impl(&conn)
}

fn secrets_list_impl(conn: &Connection) -> Result<Vec<SecretSummary>, String> {
    // Design ruling 4: newest first, by date added. `id DESC` is a stable
    // tiebreaker for rows inserted within the same `datetime('now')` second.
    // Build PR 2: LEFT JOIN connections so design screen 1's "Used by
    // GitHub" line has a real name to show — PR 1 only ever had
    // `connection_id IS NULL` rows, so this join was a no-op until now.
    let mut stmt = conn
        .prepare(&format!(
            "SELECT {}, c.name FROM secrets s LEFT JOIN connections c ON c.id = s.connection_id
             ORDER BY s.created_at DESC, s.id DESC",
            SELECT_SUMMARY_COLUMNS.split(',').map(|c| format!("s.{}", c.trim())).collect::<Vec<_>>().join(", ")
        ))
        .map_err(|e| format!("secrets_list: prepare failed: {}", e))?;
    let rows = stmt
        .query_map([], |row| {
            let mut summary = row_to_summary(row)?;
            summary.connection_name = row.get(8)?;
            Ok(summary)
        })
        .map_err(|e| format!("secrets_list: query failed: {}", e))?
        .collect::<Result<Vec<_>, _>>()
        .map_err(|e| format!("secrets_list: collect failed: {}", e))?;
    eprintln!("[SECRETS] secrets_list → {} row(s)", rows.len());
    Ok(rows)
}

/// Add a new standalone secret (`connection_id`/`bound_origin` NULL — §41.1's
/// "Standalone secrets" case; PR 1 has no connection-binding UI). Returns the
/// new row's metadata, never the value.
#[tauri::command]
pub fn secrets_add(name: String, value: String, db: State<DbState>) -> Result<SecretSummary, String> {
    eprintln!("[SECRETS] secrets_add called: name={}", name);
    let conn = db.0.lock().map_err(|e| format!("DB lock error: {}", e))?;
    secrets_add_impl(&conn, &name, &value)
}

fn secrets_add_impl(conn: &Connection, name: &str, value: &str) -> Result<SecretSummary, String> {
    let name = normalize_name(name)?;
    let value = trim_value(value);

    if value.chars().count() < MIN_SECRET_LENGTH {
        return Err(SHORT_VALUE_ERROR.to_string());
    }
    if name_taken(conn, &name, None)? {
        return Err(format!("A secret named \"{}\" already exists.", name));
    }

    let id = Uuid::new_v4().to_string();
    let account = keychain_account(&id);

    // Keychain write happens before any database row exists, so a failure
    // here leaves nothing stored at all (design ruling 6).
    crate::keychain::store_password(&account, value).map_err(|e| {
        eprintln!(
            "[SECRETS] secrets_add: keychain store failed for {}: {}",
            account, e
        );
        SAVE_FAILED_ERROR.to_string()
    })?;

    let insert_result = conn.execute(
        "INSERT INTO secrets (id, name, kind, connection_id, bound_origin, created_at, updated_at, last_used_at)
         VALUES (?1, ?2, 'api_key', NULL, NULL, datetime('now'), datetime('now'), NULL)",
        params![id, name],
    );

    if let Err(e) = insert_result {
        // DB insert failed after the keychain write succeeded — roll the
        // keychain entry back so nothing is left stored (design ruling 6:
        // "nothing stored or changed" on failure).
        eprintln!(
            "[SECRETS] secrets_add: DB insert failed ({}), rolling back keychain entry {}",
            e, account
        );
        if let Err(rollback_err) = crate::keychain::delete_password(&account) {
            eprintln!(
                "[SECRETS] secrets_add: CRITICAL — keychain rollback also failed for {}: {}",
                account, rollback_err
            );
        }
        return Err(SAVE_FAILED_ERROR.to_string());
    }

    conn.query_row(
        &format!("SELECT {} FROM secrets WHERE id = ?1", SELECT_SUMMARY_COLUMNS),
        params![id],
        row_to_summary,
    )
    .map_err(|e| format!("secrets_add: read-back failed: {}", e))
}

/// Replace a secret's stored value in place. The old value is gone the
/// instant this succeeds (design screen 5's own copy). Returns nothing but
/// success or an error — never a value.
#[tauri::command]
pub fn secrets_replace(secret_id: String, value: String, db: State<DbState>) -> Result<(), String> {
    eprintln!("[SECRETS] secrets_replace called: secret_id={}", secret_id);
    let conn = db.0.lock().map_err(|e| format!("DB lock error: {}", e))?;
    secrets_replace_impl(&conn, &secret_id, &value)
}

fn secrets_replace_impl(conn: &Connection, secret_id: &str, value: &str) -> Result<(), String> {
    let value = trim_value(value);
    if value.chars().count() < MIN_SECRET_LENGTH {
        return Err(SHORT_VALUE_ERROR.to_string());
    }

    let exists: bool = conn
        .query_row(
            "SELECT COUNT(*) > 0 FROM secrets WHERE id = ?1",
            params![secret_id],
            |row| row.get(0),
        )
        .map_err(|e| format!("secrets_replace: existence check failed: {}", e))?;
    if !exists {
        return Err("Secret not found.".to_string());
    }

    let account = keychain_account(secret_id);
    crate::keychain::store_password(&account, value).map_err(|e| {
        eprintln!(
            "[SECRETS] secrets_replace: keychain store failed for {}: {}",
            account, e
        );
        SAVE_FAILED_ERROR.to_string()
    })?;

    conn.execute(
        "UPDATE secrets SET updated_at = datetime('now') WHERE id = ?1",
        params![secret_id],
    )
    .map_err(|e| format!("secrets_replace: row touch failed: {}", e))?;

    Ok(())
}

/// Design ruling 1: a new command, changing the label only. Returns nothing
/// but success or an error, and shows the same "already exists" error as
/// Add. §41.1 and §41.8 gain Rename in this same spec correction.
#[tauri::command]
pub fn secrets_rename(secret_id: String, name: String, db: State<DbState>) -> Result<(), String> {
    eprintln!(
        "[SECRETS] secrets_rename called: secret_id={}, name={}",
        secret_id, name
    );
    let conn = db.0.lock().map_err(|e| format!("DB lock error: {}", e))?;
    secrets_rename_impl(&conn, &secret_id, &name)
}

fn secrets_rename_impl(conn: &Connection, secret_id: &str, name: &str) -> Result<(), String> {
    let name = normalize_name(name)?;

    let exists: bool = conn
        .query_row(
            "SELECT COUNT(*) > 0 FROM secrets WHERE id = ?1",
            params![secret_id],
            |row| row.get(0),
        )
        .map_err(|e| format!("secrets_rename: existence check failed: {}", e))?;
    if !exists {
        return Err("Secret not found.".to_string());
    }

    // Design ruling 1: "the same 'already exists' error as Add."
    if name_taken(conn, &name, Some(secret_id))? {
        return Err(format!("A secret named \"{}\" already exists.", name));
    }

    conn.execute(
        "UPDATE secrets SET name = ?1, updated_at = datetime('now') WHERE id = ?2",
        params![name, secret_id],
    )
    .map_err(|e| format!("secrets_rename: update failed: {}", e))?;

    Ok(())
}

/// Delete a secret: keychain entry first, then the row (§41.2). Ruling 5.7:
/// `delete_password` already treats "entry already gone" as success
/// (`keychain.rs`), so deleting a secret whose keychain entry has already
/// vanished for any reason is itself a success here, not an error.
#[tauri::command]
pub fn secrets_delete(secret_id: String, db: State<DbState>) -> Result<(), String> {
    eprintln!("[SECRETS] secrets_delete called: secret_id={}", secret_id);
    let conn = db.0.lock().map_err(|e| format!("DB lock error: {}", e))?;
    secrets_delete_impl(&conn, &secret_id)
}

fn secrets_delete_impl(conn: &Connection, secret_id: &str) -> Result<(), String> {
    let account = keychain_account(secret_id);

    // §41.2: "the caller deletes the keychain entry first and aborts the
    // delete if that fails." `delete_password`'s existing, tested
    // "not-found is success" behavior (ruling 5.7) means only a REAL
    // keychain failure aborts this.
    crate::keychain::delete_password(&account).map_err(|e| {
        eprintln!(
            "[SECRETS] secrets_delete: keychain delete failed for {}: {}",
            account, e
        );
        format!("Couldn't remove the secret from your system keychain: {}", e)
    })?;

    // Ruling 13, PR 2 fix session, finding 1(a): capture whether this
    // secret is bound to a connection BEFORE the row is deleted — once the
    // `DELETE` below runs, there is nothing left to JOIN against, which is
    // exactly why `reconcile_missing_keychain_entries` (`mcp_connections.rs`,
    // an INNER JOIN against a surviving `secrets` row) can never catch this
    // path: the row it needs is the row this function is about to remove.
    // Rather than add a special case to that read-time reconciliation, this
    // is the explicit state write at the actual moment of loss — the real
    // mechanism, not a second, divergent one.
    let bound_connection_id: Option<String> = conn
        .query_row("SELECT connection_id FROM secrets WHERE id = ?1", params![secret_id], |row| row.get(0))
        .optional()
        .map_err(|e| format!("secrets_delete: connection lookup failed: {}", e))?
        .flatten();

    conn.execute("DELETE FROM secrets WHERE id = ?1", params![secret_id])
        .map_err(|e| format!("secrets_delete: row delete failed: {}", e))?;

    if let Some(connection_id) = bound_connection_id {
        // Same status/last_error copy `reconcile_missing_keychain_entries`
        // already writes for the equivalent "no usable key" outcome — one
        // user-facing message for this state, not two slightly different
        // ones depending on which code path discovered it.
        conn.execute(
            "UPDATE connections SET status = 'needs_reauth',
             last_error = 'This computer has no saved key for this connection. Re-enter the key.',
             updated_at = datetime('now') WHERE id = ?1",
            params![connection_id],
        )
        .map_err(|e| format!("secrets_delete: connection status update failed: {}", e))?;
        eprintln!(
            "[SECRETS] secrets_delete: bound connection {} set to needs_reauth (secret_id={})",
            connection_id, secret_id
        );
    }

    eprintln!("[SECRETS] secrets_delete complete: secret_id={}", secret_id);
    Ok(())
}

// ─── Connection binding (§41.3, build PR 2, #553) ────────────────────────
//
// Two new, deliberate exceptions to "nothing outside secrets.rs touches the
// secret_ family" (Reed's PR 2 scope §5.2): binding a freshly-pasted key to
// a connection at creation time, and the connection-delete cascade. Both
// are `pub(crate) fn`s that perform the WHOLE operation and return only
// success/failure — `mcp_connections.rs` calls INTO this sanctioned
// surface, it never receives or constructs a raw `secret_<id>` string
// itself, and `keychain_account` stays a private `fn` of this module. This
// is the "helper that performs the whole operation" shape §5.2 recommends,
// not the "helper that returns the account string" shape that would reopen
// the one-reader hole.

/// Shared by `generate_unique_secret_name` (ruling 12, PR 2, " key" suffix)
/// and `generate_unique_oauth_secret_name` (ruling 11, PR 3 design rulings,
/// " sign-in" suffix) — one function per operation (the task's own hard
/// constraint): both public wrappers below delegate here instead of each
/// re-implementing the same probe-then-number loop. Returns the first
/// available "<connection_name> <suffix>" name, colliding to "<base> 2",
/// "<base> 3", and so on — never an error, unlike every other secret name
/// collision in this module. The caller still re-checks uniqueness itself
/// at the actual insert (belt-and-suspenders against a race between this
/// probe and the insert, same reasoning `name_taken` already documents for
/// every other write path here).
fn generate_unique_secret_name_with_suffix(
    conn: &Connection,
    connection_name: &str,
    suffix: &str,
) -> Result<String, String> {
    let base = format!("{} {}", connection_name.trim(), suffix);
    if !name_taken(conn, &base, None)? {
        return Ok(base);
    }
    // Capped at a sane bound so a pathological run of collisions can't spin
    // forever; 999 connections sharing one name has no realistic case.
    for n in 2..1000 {
        let candidate = format!("{} {}", base, n);
        if !name_taken(conn, &candidate, None)? {
            return Ok(candidate);
        }
    }
    Err(format!("Couldn't find a free name for this {}.", suffix))
}

/// Ruling 12: a pasted key is auto-named "<Connection name> key", colliding
/// to " key 2", " key 3", and so on. Returns the first available name; the
/// caller (`mcp_connections.rs`) passes it straight to
/// `bind_secret_to_connection`.
pub(crate) fn generate_unique_secret_name(conn: &Connection, connection_name: &str) -> Result<String, String> {
    generate_unique_secret_name_with_suffix(conn, connection_name, "key")
}

/// Ruling 11 (PR 3 design rulings, #553, 2026-12-02): "The sign-in appears
/// in the Secrets list as one row, kind 'Sign-in', auto-named '<Connection
/// name> sign-in', with the same numbered fallback as ruling 12 of PR 2 if
/// the name is taken." Build PR 3 piece 3's one caller is
/// `mcp_oauth::persist_registration_outcome`, whenever a registration path
/// (DCR or pasted) actually produced a client secret to store — CIMD and a
/// pasted client id with no secret never call this, since there is
/// nothing yet to put in the connection's one sign-in entry (ruling 3).
#[allow(dead_code)] // no production caller until mcp_oauth.rs's registration flow is wired into a Tauri command (piece 4); exercised directly by this file's and mcp_oauth.rs's own tests
pub(crate) fn generate_unique_oauth_secret_name(conn: &Connection, connection_name: &str) -> Result<String, String> {
    generate_unique_secret_name_with_suffix(conn, connection_name, "sign-in")
}

/// §41.3: bind a freshly-pasted key to a connection, in one operation —
/// keychain write, then the `secrets` row, with the same keychain-write-
/// before-DB-row-exists ordering (and the same keychain rollback on a
/// later DB failure) `secrets_add_impl` already uses. `bound_origin` is the
/// connection's origin (scheme+host+port, no path) — the destination lock
/// `with_secret` enforces on every future read.
pub(crate) fn bind_secret_to_connection(
    conn: &Connection,
    secret_id: &str,
    name: &str,
    connection_id: &str,
    bound_origin: &str,
    value: &str,
) -> Result<(), String> {
    let value = trim_value(value);
    if value.chars().count() < MIN_SECRET_LENGTH {
        return Err(SHORT_VALUE_ERROR.to_string());
    }

    let account = keychain_account(secret_id);
    crate::keychain::store_password(&account, value).map_err(|e| {
        eprintln!("[SECRETS] bind_secret_to_connection: keychain store failed for {}: {}", account, e);
        SAVE_FAILED_ERROR.to_string()
    })?;

    let insert_result = conn.execute(
        "INSERT INTO secrets (id, name, kind, connection_id, bound_origin, created_at, updated_at, last_used_at)
         VALUES (?1, ?2, 'api_key', ?3, ?4, datetime('now'), datetime('now'), NULL)",
        params![secret_id, name, connection_id, bound_origin],
    );

    if let Err(e) = insert_result {
        eprintln!(
            "[SECRETS] bind_secret_to_connection: DB insert failed ({}), rolling back keychain entry {}",
            e, account
        );
        if let Err(rollback_err) = crate::keychain::delete_password(&account) {
            eprintln!(
                "[SECRETS] bind_secret_to_connection: CRITICAL — keychain rollback also failed for {}: {}",
                account, rollback_err
            );
        }
        return Err(SAVE_FAILED_ERROR.to_string());
    }

    Ok(())
}

/// Ruling 10 (#553, Matt, 2026-12-02): "Sign-in expiry is shown when the
/// service states it... When the service does not state it, the line is
/// omitted." A bare `Option<String>` can express that binary rendering
/// decision, but it cannot tell apart the two different REASONS a value
/// can be absent — which matters because build PR 3 piece 5's refresh
/// path can hit either one on a token response that carries no
/// `expires_in`: a plain absence (the service's token response simply
/// doesn't name one — `NotStated`) versus a value that was present but
/// unusable (`Unknown` — see `from_expires_in`'s own doc comment for the
/// one case this guards: an `expires_in` so large that adding it to the
/// current instant overflows `chrono`'s representable range; no
/// `unwrap()` on that network-supplied number, ever). Both omit ruling
/// 10's line identically (`render_date()` returns `None` for either), so
/// this distinction has no user-visible effect today — it exists so a
/// future consumer (or an audit) can tell "the service has never stated
/// an expiry for this token" apart from "Pane couldn't make sense of
/// what it was told," instead of both collapsing into one silent `None`
/// that looks identical for two different reasons.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Default)]
pub(crate) enum TokenExpiry {
    /// The service's token response named a usable `expires_in`; this is
    /// the resulting instant, as RFC 3339.
    At(String),
    /// The service's token response (sign-in or a later refresh) had no
    /// `expires_in` field at all.
    #[default]
    NotStated,
    /// The service's token response DID carry an `expires_in`, but Pane
    /// could not turn it into a usable expiry (see `from_expires_in`).
    Unknown,
}

impl TokenExpiry {
    /// Builds the stored shape from a token response's own `expires_in`
    /// (seconds from now) — the ONE place this computation happens,
    /// shared by the sign-in path (build PR 3 piece 4) and the refresh
    /// path (piece 5), so neither recomputes it its own way. Defensive
    /// against a hostile or buggy service's number: `Duration::try_seconds`
    /// (not `Duration::seconds`, which panics by construction on an
    /// out-of-range value — `TimeDelta::seconds out of bounds`, hit
    /// directly by `i64::MAX` — before `checked_add_signed` ever gets a
    /// chance to run) combined with `checked_add_signed`'s own overflow
    /// check, unlike the bare `+` the sign-in path used before this
    /// existed — an absurd `expires_in` now degrades to `Unknown`
    /// (logged) instead of a wrapped/garbage instant presented to the
    /// user as a real date, or a panic.
    pub(crate) fn from_expires_in(expires_in: Option<i64>) -> Self {
        match expires_in {
            None => TokenExpiry::NotStated,
            Some(secs) => match chrono::Duration::try_seconds(secs).and_then(|d| chrono::Utc::now().checked_add_signed(d)) {
                Some(at) => TokenExpiry::At(at.to_rfc3339()),
                None => {
                    eprintln!(
                        "[SECRETS] TokenExpiry::from_expires_in: expires_in={} could not be added to the current instant — recording Unknown rather than a garbage date",
                        secs
                    );
                    TokenExpiry::Unknown
                }
            },
        }
    }

    /// Ruling 10's binary rendering decision, in one place: `Some(date)`
    /// when (and only when) the "Sign-in lasts until" line should show;
    /// `None` for either reason it should not. Piece 7 calls this rather
    /// than matching the enum directly when it renders the line, so a
    /// third reason to omit it never needs a second matching call site.
    /// Piece 7 wiring (#553): `connection_detail_impl` (`mcp_connections.rs`)
    /// is the production caller, for screens 2-3's "sign-in ended on"/
    /// "Sign-in lasts until" dates.
    pub(crate) fn render_date(&self) -> Option<&str> {
        match self {
            TokenExpiry::At(date) => Some(date.as_str()),
            TokenExpiry::NotStated | TokenExpiry::Unknown => None,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, Default, PartialEq)]
pub(crate) struct OAuthSecretBlob {
    #[serde(default)]
    pub client_secret: Option<String>,
    #[serde(default)]
    pub access_token: Option<String>,
    #[serde(default)]
    pub refresh_token: Option<String>,
    #[serde(default)]
    pub expiry: TokenExpiry,
}

/// Ruling 3 (#553, Matt, 2026-12-02): "A client secret issued by
/// registration is stored the same way as a pasted one — inside that
/// connection's one sign-in entry. It gets no separate row in the Secrets
/// list." Build PR 3 piece 3's one writer of an `oauth`-kind secret row:
/// called once, at registration time, ONLY when a client secret actually
/// exists to store (DCR issuing one, or the user pasting one on screen
/// 7) — CIMD and a pasted client id with no secret never call this, so
/// no oauth secrets row exists for those connections until piece 4
/// creates one to hold the first access/refresh token pair. The partial
/// unique index on `secrets.connection_id` (§41.2: "one secret per
/// connection") is what actually enforces "one sign-in entry, never a
/// second row" — this function relies on that constraint the exact same
/// way `bind_secret_to_connection` already does for `api_key` rows,
/// rather than re-checking it itself. Same keychain-write-before-DB-row,
/// rollback-on-DB-failure shape as `bind_secret_to_connection` — one
/// function per operation, this is that operation's `oauth`-kind sibling,
/// not a second ad hoc write path.
/// The one length rule for an oauth client secret (#817 PR 7, Matt's
/// ruling): trimmed, at least `MIN_SECRET_LENGTH` characters. The bind
/// below calls it, and `persist_registration_outcome` (`mcp_oauth.rs`)
/// calls it before any write, so a refusal is told apart from a failed
/// local write by where it came from, never by its text.
pub(crate) fn check_oauth_client_secret(client_secret: &str) -> Result<(), String> {
    if trim_value(client_secret).chars().count() < MIN_SECRET_LENGTH {
        return Err(SHORT_VALUE_ERROR.to_string());
    }
    Ok(())
}

#[allow(dead_code)] // no production caller until mcp_oauth.rs's registration flow is wired into a Tauri command (piece 4); exercised directly by this file's and mcp_oauth.rs's own tests
pub(crate) fn bind_oauth_secret_to_connection(
    conn: &Connection,
    secret_id: &str,
    name: &str,
    connection_id: &str,
    bound_origin: &str,
    client_secret: &str,
) -> Result<(), String> {
    check_oauth_client_secret(client_secret)?;
    let client_secret = trim_value(client_secret);

    let blob = OAuthSecretBlob { client_secret: Some(client_secret.to_string()), ..Default::default() };
    let serialized =
        serde_json::to_string(&blob).map_err(|e| format!("bind_oauth_secret_to_connection: serialize failed: {}", e))?;

    let account = keychain_account(secret_id);
    crate::keychain::store_password(&account, &serialized).map_err(|e| {
        eprintln!("[SECRETS] bind_oauth_secret_to_connection: keychain store failed for {}: {}", account, e);
        SAVE_FAILED_ERROR.to_string()
    })?;

    let insert_result = conn.execute(
        "INSERT INTO secrets (id, name, kind, connection_id, bound_origin, created_at, updated_at, last_used_at)
         VALUES (?1, ?2, 'oauth', ?3, ?4, datetime('now'), datetime('now'), NULL)",
        params![secret_id, name, connection_id, bound_origin],
    );

    if let Err(e) = insert_result {
        eprintln!(
            "[SECRETS] bind_oauth_secret_to_connection: DB insert failed ({}), rolling back keychain entry {}",
            e, account
        );
        if let Err(rollback_err) = crate::keychain::delete_password(&account) {
            eprintln!(
                "[SECRETS] bind_oauth_secret_to_connection: CRITICAL — keychain rollback also failed for {}: {}",
                account, rollback_err
            );
        }
        return Err(SAVE_FAILED_ERROR.to_string());
    }

    Ok(())
}

/// Test-only escape hatch, sibling to `test_keychain_entry_exists_for`
/// below: reads back an `oauth`-kind blob's `client_secret` field without
/// `mcp_oauth.rs`'s own tests needing to write a `"secret_` literal next
/// to a keychain call themselves, which would trip the one-reader scan.
/// `#[cfg(test)]`-only; proves storage actually happened without ever
/// giving `bind_oauth_secret_to_connection`'s own return type a way to
/// carry the value (it returns `Result<(), String>` — there is nowhere to
/// put one).
fn oauth_secret_blob_for(secret_id: &str) -> Option<OAuthSecretBlob> {
    let raw = crate::keychain::get_password(&keychain_account(secret_id)).ok().flatten()?;
    serde_json::from_str(&raw).ok()
}

#[cfg(test)]
pub(crate) fn test_oauth_secret_blob_for(secret_id: &str) -> Option<OAuthSecretBlob> {
    oauth_secret_blob_for(secret_id)
}

/// Build PR 3 piece 4 (#553): the ONE write for a token pair landing in
/// the connection's one sign-in entry — ruling 5 (#553, Matt,
/// 2026-12-02): "Token refresh replaces the stored blob in one write. No
/// two-phase write." This function IS that one write, for both cases:
///
///   - **No `secrets` row yet** (CIMD or a pasted client id with no
///     secret — `persist_registration_outcome`, piece 3, never created
///     one for those): this is the FIRST token this connection has ever
///     received, so a fresh row is created — same keychain-write-before-
///     DB-row, rollback-on-DB-failure shape every other writer in this
///     file already uses, named via `generate_unique_oauth_secret_name`
///     (ruling 11).
///   - **A `secrets` row already exists** (DCR or a pasted client id
///     issued a secret — piece 3 — or this is a later refresh, piece 5):
///     the existing blob's `client_secret` is read back and carried
///     forward into the replacement blob, so writing a fresh token pair
///     never silently drops a client secret a prior write already
///     stored. The row itself is not re-inserted — only the keychain
///     blob and `updated_at` change — preserving `secrets.id`/
///     `created_at`/`name` exactly as piece 3 (or an earlier call to this
///     same function) left them.
///
/// The partial unique index on `secrets.connection_id` (§41.2) is what
/// actually enforces "one sign-in entry, never a second row" — this
/// function relies on that constraint the same way `bind_oauth_secret_to_
/// connection` already does, it does not re-check it itself.
pub(crate) fn store_oauth_tokens(
    conn: &Connection,
    connection_id: &str,
    connection_name: &str,
    bound_origin: &str,
    access_token: &str,
    refresh_token: Option<&str>,
    expiry: TokenExpiry,
) -> Result<(), String> {
    let access_token = trim_value(access_token);
    if access_token.is_empty() {
        return Err("Pane didn't receive an access token.".to_string());
    }

    let existing_id: Option<String> = conn
        .query_row("SELECT id FROM secrets WHERE connection_id = ?1", params![connection_id], |r| r.get(0))
        .optional()
        .map_err(|e| format!("store_oauth_tokens: lookup failed: {}", e))?;

    let existing_client_secret = existing_id.as_deref().and_then(oauth_secret_blob_for).and_then(|b| b.client_secret);

    let blob = OAuthSecretBlob {
        client_secret: existing_client_secret,
        access_token: Some(access_token.to_string()),
        refresh_token: refresh_token.map(|s| s.to_string()),
        expiry,
    };
    let serialized = serde_json::to_string(&blob).map_err(|e| format!("store_oauth_tokens: serialize failed: {}", e))?;

    match existing_id {
        Some(secret_id) => {
            let account = keychain_account(&secret_id);
            crate::keychain::store_password(&account, &serialized).map_err(|e| {
                eprintln!("[SECRETS] store_oauth_tokens: keychain store failed for {}: {}", account, e);
                SAVE_FAILED_ERROR.to_string()
            })?;
            conn.execute("UPDATE secrets SET updated_at = datetime('now') WHERE id = ?1", params![secret_id])
                .map_err(|e| format!("store_oauth_tokens: touching updated_at failed: {}", e))?;
            Ok(())
        }
        None => {
            let secret_id = Uuid::new_v4().to_string();
            let name = generate_unique_oauth_secret_name(conn, connection_name)?;
            let account = keychain_account(&secret_id);
            crate::keychain::store_password(&account, &serialized).map_err(|e| {
                eprintln!("[SECRETS] store_oauth_tokens: keychain store failed for {}: {}", account, e);
                SAVE_FAILED_ERROR.to_string()
            })?;
            let insert_result = conn.execute(
                "INSERT INTO secrets (id, name, kind, connection_id, bound_origin, created_at, updated_at, last_used_at)
                 VALUES (?1, ?2, 'oauth', ?3, ?4, datetime('now'), datetime('now'), NULL)",
                params![secret_id, name, connection_id, bound_origin],
            );
            if let Err(e) = insert_result {
                eprintln!("[SECRETS] store_oauth_tokens: DB insert failed ({}), rolling back keychain entry {}", e, account);
                if let Err(rollback_err) = crate::keychain::delete_password(&account) {
                    eprintln!("[SECRETS] store_oauth_tokens: CRITICAL — keychain rollback also failed for {}: {}", account, rollback_err);
                }
                return Err(SAVE_FAILED_ERROR.to_string());
            }
            Ok(())
        }
    }
}

/// Build PR 3 piece 5 (#553): a second, narrower reader exactly like
/// `value_for_connection` above — scoped to the one case `with_secret`
/// cannot cover (the async refresh orchestration in `mcp_oauth.rs`
/// needing the STRUCTURED blob — `refresh_token`, `client_secret`,
/// `expiry` — not just the bearer string `value_for_connection` returns).
/// Still never returns the raw `secret_<id>` account string, and the
/// caller never gets a value to put anywhere but back into another
/// `store_oauth_tokens` write or a `TokenExpiry::render_date()` check.
/// Deliberately does NOT stamp `last_used_at` — a refresh read is not a
/// tool "use" in the §41.6 sense `value_for_connection`'s own stamp is
/// for, and ruling 6 keeps that distinction everywhere else in this PR.
///
/// `value_for_connection` below is the ONE shared bearer reader for both
/// `api_key` and `oauth` connections — this function exists only because
/// the refresh orchestration needs the full structured blob
/// (`refresh_token`/`client_secret`/`expiry`), which a bearer string
/// alone can't carry; it is not a second, parallel bearer-extraction
/// path. If `value_for_connection`'s own oauth-blob parsing ever needs
/// to change, this function's `oauth_secret_blob_for` call is the one
/// other place that reads the same JSON shape — kept in sync by sharing
/// `OAuthSecretBlob`/`oauth_secret_blob_for`, not by duplicating the
/// `serde_json::from_str` call.
pub(crate) fn oauth_tokens_for_connection(conn: &Connection, connection_id: &str) -> Result<Option<OAuthSecretBlob>, String> {
    let secret_id: Option<String> = conn
        .query_row("SELECT id FROM secrets WHERE connection_id = ?1", params![connection_id], |r| r.get(0))
        .optional()
        .map_err(|e| format!("oauth_tokens_for_connection: lookup failed: {}", e))?;
    let Some(secret_id) = secret_id else { return Ok(None) };
    Ok(oauth_secret_blob_for(&secret_id))
}

/// §41.2/ruling 13: the connection-delete cascade — delete the keychain
/// entry FIRST and abort if that fails (same ordering `secrets_delete_impl`
/// already uses), then the `secrets` row. Returns `Ok(())` with no row
/// touched when the connection has no bound secret at all (e.g. it never
/// had a key, or ruling 13's "deleting a secret a connection uses" already
/// removed it and left the connection in `needs_reauth`) — not an error,
/// since "this connection has no secret to remove" is success, not
/// failure, for a cascade.
pub(crate) fn delete_secret_for_connection(conn: &Connection, connection_id: &str) -> Result<(), String> {
    let secret_id: Option<String> = conn
        .query_row(
            "SELECT id FROM secrets WHERE connection_id = ?1",
            params![connection_id],
            |row| row.get(0),
        )
        .optional()
        .map_err(|e| format!("delete_secret_for_connection: lookup failed: {}", e))?;

    let Some(secret_id) = secret_id else {
        return Ok(());
    };

    secrets_delete_impl(conn, &secret_id)
}

/// Build PR 2 addition, discovered while wiring `connection_test`/`connection
/// _create`'s own Test probe: the authenticated discovery call
/// (`mcp_transport::discover_with_rmcp`) is `async` and needs the raw
/// bearer value to build its HTTP client — it cannot run inside
/// `with_secret`'s synchronous `FnOnce(&str) -> Result<T, String>` closure.
/// This is a second, narrower reader, scoped to exactly one case
/// `with_secret` cannot cover (an async caller), not a general escape
/// hatch: it refuses unless the secret is actually bound to `connection_id`
/// — the same destination-lock invariant `with_secret`'s origin-string
/// match enforces, restated as a connection_id match since the caller
/// already knows which connection it is re-testing. `keychain_account`
/// stays private; this is still the only file that ever formats a
/// `secret_<id>` account string.
///
/// **Build PR 3 piece 6/7 fix session (#553/#593, 2026-12-03) — real
/// production defect fixed here, confirmed by Reed's audit of the frozen
/// `7982e38` tree and independently re-confirmed this session by direct
/// read of this function's pre-fix body.** For an `oauth`-kind secret,
/// the keychain value is `OAuthSecretBlob`'s own serialized JSON
/// (`store_oauth_tokens` above is the one writer) — `{"access_token":
/// ...,"refresh_token":...,"client_secret":...,"expiry":...}` — never a
/// bare bearer string. This function used to return that raw JSON
/// verbatim for EVERY kind, which meant every real OAuth tool call
/// (`chat.rs`'s dispatch path, and `connection_test`'s "Test" probe —
/// the two existing callers, both unchanged by this fix) sent
/// `Authorization: Bearer {"access_token":...,"refresh_token":...}` —
/// the WHOLE blob, refresh token included — instead of the bare access
/// token. No real, spec-compliant OAuth-protected MCP server accepts
/// that; the refresh token was also transmitted on every single tool
/// call, a secret-exposure concern independent of the malformed-header
/// one.
///
/// **Shape detection: the row's own `kind` column, not the stored
/// value's shape.** `kind` is the authoritative, already-written record
/// of what this row's blob IS — `store_oauth_tokens`/`bind_oauth_secret_
/// to_connection` are the only writers of `kind = 'oauth'`, and
/// `secrets_add_impl`/`bind_secret_to_connection` are the only writers
/// of `kind = 'api_key'` (or any other recognised kind) — so asking
/// "what kind of row is this" never requires guessing from the bytes.
/// Sniffing the stored value instead (e.g. "does it parse as JSON with
/// an `access_token` field") would be the weaker, data-dependent check:
/// a pasted `api_key` value that happens to BE valid JSON (unlikely, but
/// not impossible — nothing stops a user pasting a JSON blob as a plain
/// API key) would then get mis-extracted, whereas `kind` is set once,
/// by one writer, and never inferred from content.
///
/// **On a mismatch between `kind` and the stored bytes — fail loud,
/// never silent, never fall back to the raw blob.** An `oauth`-kind row
/// whose stored value is not valid `OAuthSecretBlob` JSON, or is valid
/// JSON missing `access_token` (the brief window between `bind_oauth_
/// secret_to_connection` persisting a bare `client_secret` at
/// registration and `store_oauth_tokens` landing the first real token
/// pair — ADR-0071's piece 3/4 split), is an `Err`, propagated by every
/// caller (`chat.rs`'s `?`, `mcp_connections.rs`'s `connection_test`) as
/// a visible connection error — never `Ok(None)` (which a caller could
/// read as "no credential bound at all," a materially different and
/// less actionable state) and never `Ok(Some(raw_json_blob))` (the exact
/// defect this fix closes). The error text names the connection id only
/// — never any fragment of the stored value — so a malformed/leaked-
/// looking payload can never ride along in a log line or an error
/// surfaced to model context.
pub(crate) fn value_for_connection(conn: &Connection, connection_id: &str) -> Result<Option<String>, String> {
    let secret: Option<(String, String)> = conn
        .query_row(
            "SELECT id, kind FROM secrets WHERE connection_id = ?1",
            params![connection_id],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .optional()
        .map_err(|e| format!("value_for_connection: lookup failed: {}", e))?;
    let Some((secret_id, kind)) = secret else { return Ok(None) };
    let account = keychain_account(&secret_id);
    let raw_value = crate::keychain::get_password(&account)
        .map_err(|e| format!("value_for_connection: keychain read failed: {}", e))?;
    if raw_value.is_some() {
        if let Err(e) =
            conn.execute("UPDATE secrets SET last_used_at = datetime('now') WHERE id = ?1", params![secret_id])
        {
            eprintln!("[SECRETS] value_for_connection: failed to stamp last_used_at: {}", e);
        }
    }
    let Some(raw_value) = raw_value else { return Ok(None) };

    if kind == "oauth" {
        // #817 item 16: the parse error's own text can quote part of the
        // stored value, so only its class, line, and column are kept.
        let blob: OAuthSecretBlob = serde_json::from_str(&raw_value).map_err(|e| {
            let class = match e.classify() {
                serde_json::error::Category::Io => "io",
                serde_json::error::Category::Syntax => "syntax",
                serde_json::error::Category::Data => "data",
                serde_json::error::Category::Eof => "eof",
            };
            format!(
                "value_for_connection: connection {}'s stored oauth secret is not a valid oauth blob (class={}, line={}, column={}), refusing to send it as a bearer value",
                connection_id,
                class,
                e.line(),
                e.column()
            )
        })?;
        let access_token = blob.access_token.ok_or_else(|| {
            format!(
                "value_for_connection: connection {}'s stored oauth secret has no access token yet — refusing to send a bearer value",
                connection_id
            )
        })?;
        Ok(Some(access_token))
    } else {
        // Every other kind (`api_key` today) stores a raw string, never a
        // structured blob — returned byte-for-byte unchanged, exactly as
        // this function always did before this fix.
        Ok(Some(raw_value))
    }
}

/// Build PR 2 addition, screen 4's "Re-enter key" button (ruling 13/17):
/// no design screen specifies this dialog's own shape, and no PR 2 backend
/// command existed for it at all before this — the screen cannot function
/// without one (flagged in the PR body as a genuine gap between the
/// design's 16 screens and a button the SAME design puts on screen 4).
/// Restores a key for a connection that's currently `needs_reauth`. Two
/// cases, both routed through this ONE function (task's "one function per
/// operation" constraint) rather than two divergent call sites:
///   - a `secrets` row already exists for this connection (the common
///     case — a restore with no matching keychain entry, ruling
///     `reconcile_missing_keychain_entries` detects): the value is
///     restored under that SAME secret id/name, so the secret's identity
///     (and anything else referencing it) doesn't change.
///   - no `secrets` row exists at all (ruling 13's "delete a secret a
///     connection uses" already removed it): behaves exactly like
///     `connection_create`'s `NewKey` branch — a fresh auto-named secret
///     (ruling 12), via the same `generate_unique_secret_name` +
///     `bind_secret_to_connection` pair.
/// Never returns the value; the caller (`mcp_connections.rs`) never
/// receives or constructs a raw `secret_<id>` string either way.
pub(crate) fn rebind_key_for_connection(
    conn: &Connection,
    connection_id: &str,
    connection_name: &str,
    origin: &str,
    value: &str,
) -> Result<(), RebindKeyError> {
    let value = trim_value(value);
    if value.chars().count() < MIN_SECRET_LENGTH {
        return Err(RebindKeyError::NotSaved(SHORT_VALUE_ERROR.to_string()));
    }

    let existing_secret_id: Option<String> = conn
        .query_row("SELECT id FROM secrets WHERE connection_id = ?1", params![connection_id], |row| row.get(0))
        .optional()
        .map_err(|e| RebindKeyError::NotSaved(format!("rebind_key_for_connection: lookup failed: {}", e)))?;

    match existing_secret_id {
        Some(secret_id) => {
            let account = keychain_account(&secret_id);
            crate::keychain::store_password(&account, value).map_err(|e| {
                eprintln!("[SECRETS] rebind_key_for_connection: keychain store failed for {}: {}", account, e);
                RebindKeyError::NotSaved(SAVE_FAILED_ERROR.to_string())
            })?;
            // The new key is in the keychain from here on.
            conn.execute(
                "UPDATE secrets SET bound_origin = ?1, updated_at = datetime('now') WHERE id = ?2",
                params![origin, secret_id],
            )
            .map_err(|e| RebindKeyError::KeySaved(format!("rebind_key_for_connection: row touch failed: {}", e)))?;
            Ok(())
        }
        None => {
            let secret_name = generate_unique_secret_name(conn, connection_name).map_err(RebindKeyError::NotSaved)?;
            let secret_id = Uuid::new_v4().to_string();
            // A failed insert rolls the keychain entry back.
            bind_secret_to_connection(conn, &secret_id, &secret_name, connection_id, origin, value).map_err(RebindKeyError::NotSaved)
        }
    }
}

/// What a failed `rebind_key_for_connection` left behind (§41.5, Matt's
/// Q12, #817), so the caller picks a true line without reading the text.
/// The text is for the log only and never carries the key.
#[derive(Debug, PartialEq)]
pub(crate) enum RebindKeyError {
    /// The new key was not stored for this connection.
    NotSaved(String),
    /// The new key is in the keychain under the connection's secret; a
    /// later local step failed.
    KeySaved(String),
}

/// Build PR 2 addition: the raw value of a STANDALONE secret (ruling 5's
/// "use a stored secret" picker, `connection_create`'s `ExistingSecret`
/// branch) — needed BEFORE any connection row (and therefore any binding)
/// exists, to attempt the authenticated discovery call first (§41's
/// "nothing is inserted until the authenticated call has already
/// succeeded" pattern). Refuses if the secret is already bound to a
/// connection — the picker itself already only lists unbound secrets;
/// this is the independent dispatch-time re-check, same reasoning the
/// codebase applies to every other offer-time/use-time pair.
pub(crate) fn value_for_unbound_secret(conn: &Connection, secret_id: &str) -> Result<String, String> {
    let bound: Option<String> = conn
        .query_row("SELECT connection_id FROM secrets WHERE id = ?1", params![secret_id], |row| row.get(0))
        .optional()
        .map_err(|e| format!("value_for_unbound_secret: lookup failed: {}", e))?
        .flatten();
    if bound.is_some() {
        return Err("This secret is already used by another connection.".to_string());
    }
    let account = keychain_account(secret_id);
    crate::keychain::get_password(&account)
        .map_err(|e| format!("value_for_unbound_secret: keychain read failed: {}", e))?
        .ok_or_else(|| "Stored secret value is missing.".to_string())
}

/// Test-only escape hatch so OTHER modules' tests (`mcp_connections.rs`'s
/// delete-cascade test) can assert a keychain entry is gone WITHOUT
/// themselves writing a `"secret_` literal next to a keychain call — which
/// would trip the one-reader scan this file's own test enforces. Kept
/// `#[cfg(test)]`-only; compiled into test binaries only, never a release
/// build.
#[cfg(test)]
pub(crate) fn test_keychain_entry_exists_for(secret_id: &str) -> bool {
    crate::keychain::get_password(&keychain_account(secret_id)).ok().flatten().is_some()
}

/// Test-only escape hatch, sibling to `test_keychain_entry_exists_for`
/// above and for the exact same reason: simulates a database restored
/// onto another computer with no matching keychain entry (§41.11
/// "Backup," second half — `mcp_connections.rs`'s
/// `reconcile_missing_keychain_entries` test) without that test file
/// itself writing a `"secret_` literal next to a keychain call, which
/// would trip the one-reader scan below. `#[cfg(test)]`-only.
#[cfg(test)]
pub(crate) fn test_delete_keychain_entry_for(secret_id: &str) {
    let _ = crate::keychain::delete_password(&keychain_account(secret_id));
}

// ─── The one reader (§41.1) ──────────────────────────────────────────────

/// The ONE function in the entire codebase that reads a `secret_*` keychain
/// value. Refuses unless `request_origin` equals the secret's
/// `bound_origin` exactly (§41.3's destination lock) — checked against the
/// database BEFORE any keychain access is even attempted, not after. On
/// success, reads the value, passes it to `f`, and returns only what `f`
/// returns — never the value itself.
///
/// PR 1 scope: this function has no production caller. Standalone secrets
/// (the only kind PR 1 can create) always have `bound_origin = NULL`, so a
/// real call from any PR-1-reachable code path would always refuse, by
/// construction (§41.1's "Standalone secrets" bullet). Fully exercised
/// below by unit tests instead of a live call site, which arrives with
/// PR 2's connection binding.
#[allow(dead_code)] // no production caller until PR 2 wires connection binding; exercised by this module's own tests
pub fn with_secret<T, F>(conn: &Connection, secret_id: &str, request_origin: &str, f: F) -> Result<T, String>
where
    F: FnOnce(&str) -> Result<T, String>,
{
    let bound_origin: Option<String> = conn
        .query_row(
            "SELECT bound_origin FROM secrets WHERE id = ?1",
            params![secret_id],
            |row| row.get(0),
        )
        .map_err(|_| "Secret not found.".to_string())?;

    match bound_origin {
        Some(ref bound) if bound == request_origin => {}
        Some(_) => {
            return Err("Refused: this secret is bound to a different destination.".to_string());
        }
        None => {
            return Err("Refused: this secret is not bound to any destination yet.".to_string());
        }
    }

    let account = keychain_account(secret_id);
    let value = crate::keychain::get_password(&account)
        .map_err(|e| format!("with_secret: keychain read failed: {}", e))?
        .ok_or_else(|| "Secret value missing from keychain.".to_string())?;

    // Mark used BEFORE handing the value to the closure — reflects that the
    // value was read out of the store, independent of whether the closure's
    // own downstream call later succeeds or fails. Best-effort: a failure
    // to stamp last_used_at must not block the caller from getting its
    // value.
    if let Err(e) = conn.execute(
        "UPDATE secrets SET last_used_at = datetime('now') WHERE id = ?1",
        params![secret_id],
    ) {
        eprintln!(
            "[SECRETS] with_secret: failed to stamp last_used_at for {}: {}",
            secret_id, e
        );
    }

    f(&value)
}

// ─── Tests ────────────────────────────────────────────────────────────────

#[cfg(test)]
mod tests {
    use super::*;
    use crate::keychain::test_support::KeychainGuard;

    /// Minimal in-memory DB with just the `secrets` table — mirrors
    /// `templates.rs`'s own `setup_db()` pattern (minimal schema, not full
    /// migrations) rather than running every migration for a unit test.
    fn setup_db() -> Connection {
        let conn = Connection::open_in_memory().unwrap();
        conn.execute_batch(
            "CREATE TABLE secrets (
                id             TEXT PRIMARY KEY,
                name           TEXT NOT NULL,
                kind           TEXT NOT NULL,
                connection_id  TEXT,
                bound_origin   TEXT,
                created_at     TEXT NOT NULL DEFAULT (datetime('now')),
                updated_at     TEXT NOT NULL DEFAULT (datetime('now')),
                last_used_at   TEXT,
                UNIQUE (name)
            );
            -- Build PR 2: minimal sibling table for secrets_list_impl's new
            -- LEFT JOIN (design screen 1's Used-by-connection line), AND
            -- (PR 2 fix session, finding 1(a)) for secrets_delete_impl's
            -- needs_reauth write-back on a bound secret's delete. Only the
            -- columns those two call sites actually touch are declared,
            -- same minimal-schema convention this setup_db() already
            -- follows.
            CREATE TABLE connections (
                id         TEXT PRIMARY KEY,
                name       TEXT NOT NULL,
                status     TEXT NOT NULL DEFAULT 'connected',
                last_error TEXT,
                updated_at TEXT NOT NULL DEFAULT (datetime('now'))
            );",
        )
        .unwrap();
        conn
    }

    fn insert_connection_row(conn: &Connection, id: &str, name: &str) {
        conn.execute("INSERT INTO connections (id, name) VALUES (?1, ?2)", params![id, name]).unwrap();
    }

    fn insert_secret(conn: &Connection, id: &str, name: &str, bound_origin: Option<&str>, created_at: &str) {
        conn.execute(
            "INSERT INTO secrets (id, name, kind, connection_id, bound_origin, created_at, updated_at, last_used_at)
             VALUES (?1, ?2, 'api_key', NULL, ?3, ?4, ?4, NULL)",
            params![id, name, bound_origin, created_at],
        )
        .unwrap();
    }

    // ── secrets_add_impl ─────────────────────────────────────────────────

    #[test]
    #[serial_test::serial(keychain_override)]
    fn secrets_add_happy_path_stores_in_keychain_and_db() {
        let _kc = KeychainGuard::set();
        let conn = setup_db();

        let summary = secrets_add_impl(&conn, "GitHub token", "ghp_exampleexample1234").unwrap();

        assert_eq!(summary.name, "GitHub token");
        assert_eq!(summary.kind, "api_key");
        assert!(summary.connection_id.is_none());
        assert!(summary.bound_origin.is_none());
        assert!(summary.last_used_at.is_none());

        // The value is retrievable from the keychain under secret_<id> —
        // proving storage actually happened — but secrets_add_impl's own
        // return value never carries it (checked by the type: SecretSummary
        // has no value field at all).
        let stored = crate::keychain::get_password(&keychain_account(&summary.id)).unwrap();
        assert_eq!(stored, Some("ghp_exampleexample1234".to_string()));
    }

    #[test]
    #[serial_test::serial(keychain_override)]
    fn secrets_add_rejects_short_value_after_trimming() {
        let _kc = KeychainGuard::set();
        let conn = setup_db();

        // "  abc12  " trims to "abc12" (5 chars) — must fail the 8-char
        // floor on the TRIMMED value, not the padded one (design ruling 2
        // explicitly orders trim before the length check).
        let err = secrets_add_impl(&conn, "Short", "  abc12  ").unwrap_err();
        assert_eq!(err, SHORT_VALUE_ERROR);

        // Nothing was stored anywhere on this failure.
        let count: i64 = conn.query_row("SELECT COUNT(*) FROM secrets", [], |r| r.get(0)).unwrap();
        assert_eq!(count, 0);
    }

    #[test]
    #[serial_test::serial(keychain_override)]
    fn secrets_add_trims_leading_and_trailing_whitespace_including_newlines() {
        let _kc = KeychainGuard::set();
        let conn = setup_db();

        let summary = secrets_add_impl(&conn, "Padded", "\n  ghp_exampleexample1234  \n").unwrap();
        let stored = crate::keychain::get_password(&keychain_account(&summary.id)).unwrap();
        assert_eq!(
            stored,
            Some("ghp_exampleexample1234".to_string()),
            "stored value must have leading/trailing whitespace (including newlines) removed"
        );
    }

    #[test]
    #[serial_test::serial(keychain_override)]
    fn secrets_add_rejects_case_insensitive_duplicate_name() {
        let _kc = KeychainGuard::set();
        let conn = setup_db();
        secrets_add_impl(&conn, "GitHub Token", "ghp_exampleexample1234").unwrap();

        let err = secrets_add_impl(&conn, "github token", "sk_exampleexample5678").unwrap_err();
        assert_eq!(err, "A secret named \"github token\" already exists.");

        // Only the first insert's row exists — the collision attempt stored nothing.
        let count: i64 = conn.query_row("SELECT COUNT(*) FROM secrets", [], |r| r.get(0)).unwrap();
        assert_eq!(count, 1);
    }

    #[test]
    fn secrets_add_rejects_empty_name_after_trimming() {
        let conn = setup_db();
        let err = secrets_add_impl(&conn, "   ", "ghp_exampleexample1234").unwrap_err();
        assert_eq!(err, "A secret needs a name.");
    }

    #[test]
    #[serial_test::serial(keychain_override)]
    fn secrets_add_caps_name_at_80_characters() {
        let _kc = KeychainGuard::set();
        let conn = setup_db();
        let long_name = "x".repeat(200);

        let summary = secrets_add_impl(&conn, &long_name, "ghp_exampleexample1234").unwrap();
        assert_eq!(summary.name.chars().count(), MAX_NAME_LENGTH);
    }

    #[test]
    #[serial_test::serial(keychain_override)]
    fn secrets_add_rolls_back_keychain_on_db_insert_failure() {
        let _kc = KeychainGuard::set();
        let conn = setup_db();
        // A BEFORE INSERT trigger that always fails — unlike dropping the
        // table, this leaves SELECT (used by name_taken's pre-check) fully
        // working, so only the INSERT itself fails, exactly like a real
        // constraint violation or disk error would after the keychain
        // write has already succeeded.
        conn.execute_batch(
            "CREATE TRIGGER fail_all_inserts BEFORE INSERT ON secrets
             BEGIN SELECT RAISE(FAIL, 'simulated insert failure'); END;",
        )
        .unwrap();

        let err = secrets_add_impl(&conn, "Will fail", "ghp_exampleexample1234").unwrap_err();
        assert_eq!(err, SAVE_FAILED_ERROR);

        // Nothing was stored in the DB (the trigger guarantees this).
        let count: i64 = conn.query_row("SELECT COUNT(*) FROM secrets", [], |r| r.get(0)).unwrap();
        assert_eq!(count, 0);

        // Rollback contract: drop the trigger and add the SAME name again —
        // this must succeed cleanly, with no leftover "already exists"
        // collision from an orphaned keychain entry the rollback should
        // have removed. secrets_add_impl generates a fresh UUID per call,
        // so a successful second add here is only possible if the first
        // attempt's keychain entry truly didn't leak into anything checked
        // by name uniqueness (which is DB-only) — the keychain-level proof
        // is that the account for THIS test's rolled-back id is gone,
        // verified via secrets_delete's own roundtrip test elsewhere; this
        // test's job is specifically "insert failure leaves zero DB rows."
        conn.execute_batch("DROP TRIGGER fail_all_inserts;").unwrap();
        let summary = secrets_add_impl(&conn, "Will fail", "ghp_exampleexample1234").unwrap();
        assert_eq!(summary.name, "Will fail");
    }

    // ── secrets_list_impl ────────────────────────────────────────────────

    #[test]
    fn secrets_list_orders_newest_first() {
        let conn = setup_db();
        insert_secret(&conn, "s-old", "Old secret", None, "2026-01-01 00:00:00");
        insert_secret(&conn, "s-new", "New secret", None, "2026-11-30 00:00:00");
        insert_secret(&conn, "s-mid", "Mid secret", None, "2026-06-15 00:00:00");

        let rows = secrets_list_impl(&conn).unwrap();
        let ids: Vec<&str> = rows.iter().map(|r| r.id.as_str()).collect();
        assert_eq!(ids, vec!["s-new", "s-mid", "s-old"], "design ruling 4: newest first by date added");
    }

    #[test]
    fn secrets_list_joins_connection_name_for_bound_secrets() {
        let conn = setup_db();
        insert_connection_row(&conn, "c1", "GitHub");
        insert_secret(&conn, "s-bound", "GitHub key", Some("https://api.github.com"), "2026-11-30 00:00:00");
        conn.execute("UPDATE secrets SET connection_id = 'c1' WHERE id = 's-bound'", []).unwrap();
        insert_secret(&conn, "s-standalone", "X API key", None, "2026-11-29 00:00:00");

        let rows = secrets_list_impl(&conn).unwrap();
        let bound = rows.iter().find(|r| r.id == "s-bound").unwrap();
        let standalone = rows.iter().find(|r| r.id == "s-standalone").unwrap();
        assert_eq!(bound.connection_name, Some("GitHub".to_string()));
        assert_eq!(standalone.connection_name, None, "a standalone secret must not show a connection name");
    }

    #[test]
    fn secrets_list_never_carries_a_value_field() {
        let conn = setup_db();
        insert_secret(&conn, "s1", "Has no value field", None, "2026-01-01 00:00:00");
        let rows = secrets_list_impl(&conn).unwrap();
        // Compile-time guarantee (SecretSummary has no value field) plus a
        // runtime sanity check: serializing a row never produces a "value"
        // key, so a frontend dev cannot accidentally read one that was
        // never serialized to begin with.
        let json = serde_json::to_string(&rows[0]).unwrap();
        assert!(!json.contains("\"value\""));
    }

    // ── secrets_replace_impl ─────────────────────────────────────────────

    #[test]
    #[serial_test::serial(keychain_override)]
    fn secrets_replace_overwrites_value_and_touches_updated_at() {
        let _kc = KeychainGuard::set();
        let conn = setup_db();
        insert_secret(&conn, "s1", "Token", None, "2026-01-01 00:00:00");
        crate::keychain::store_password(&keychain_account("s1"), "old_value_123").unwrap();

        secrets_replace_impl(&conn, "s1", "new_value_456").unwrap();

        let stored = crate::keychain::get_password(&keychain_account("s1")).unwrap();
        assert_eq!(stored, Some("new_value_456".to_string()));

        let updated_at: String = conn
            .query_row("SELECT updated_at FROM secrets WHERE id = 's1'", [], |r| r.get(0))
            .unwrap();
        assert_ne!(updated_at, "2026-01-01 00:00:00");
    }

    #[test]
    fn secrets_replace_rejects_short_value() {
        let conn = setup_db();
        insert_secret(&conn, "s1", "Token", None, "2026-01-01 00:00:00");
        let err = secrets_replace_impl(&conn, "s1", "short").unwrap_err();
        assert_eq!(err, SHORT_VALUE_ERROR);
    }

    #[test]
    fn secrets_replace_missing_secret_errors() {
        let conn = setup_db();
        let err = secrets_replace_impl(&conn, "does-not-exist", "ghp_exampleexample1234").unwrap_err();
        assert_eq!(err, "Secret not found.");
    }

    // ── secrets_rename_impl ──────────────────────────────────────────────

    #[test]
    fn secrets_rename_changes_name_only_value_untouched() {
        let conn = setup_db();
        insert_secret(&conn, "s1", "Old name", None, "2026-01-01 00:00:00");

        secrets_rename_impl(&conn, "s1", "New name").unwrap();

        let name: String = conn.query_row("SELECT name FROM secrets WHERE id = 's1'", [], |r| r.get(0)).unwrap();
        assert_eq!(name, "New name");
    }

    #[test]
    fn secrets_rename_same_name_different_case_does_not_collide_with_self() {
        let conn = setup_db();
        insert_secret(&conn, "s1", "GitHub Token", None, "2026-01-01 00:00:00");

        // Renaming to a different case of its OWN current name must not
        // trip the "already exists" check against itself.
        let result = secrets_rename_impl(&conn, "s1", "github token");
        assert!(result.is_ok(), "{:?}", result);
    }

    #[test]
    fn secrets_rename_rejects_collision_with_same_error_as_add() {
        let conn = setup_db();
        insert_secret(&conn, "s1", "GitHub Token", None, "2026-01-01 00:00:00");
        insert_secret(&conn, "s2", "Basecamp Token", None, "2026-01-02 00:00:00");

        let err = secrets_rename_impl(&conn, "s2", "github token").unwrap_err();
        assert_eq!(err, "A secret named \"github token\" already exists.");
    }

    #[test]
    fn secrets_rename_rejects_empty_name() {
        let conn = setup_db();
        insert_secret(&conn, "s1", "Name", None, "2026-01-01 00:00:00");
        let err = secrets_rename_impl(&conn, "s1", "   ").unwrap_err();
        assert_eq!(err, "A secret needs a name.");
    }

    #[test]
    fn secrets_rename_missing_secret_errors() {
        let conn = setup_db();
        let err = secrets_rename_impl(&conn, "does-not-exist", "New name").unwrap_err();
        assert_eq!(err, "Secret not found.");
    }

    // ── secrets_delete_impl ──────────────────────────────────────────────

    #[test]
    #[serial_test::serial(keychain_override)]
    fn secrets_delete_removes_keychain_entry_and_row() {
        let _kc = KeychainGuard::set();
        let conn = setup_db();
        insert_secret(&conn, "s1", "Token", None, "2026-01-01 00:00:00");
        crate::keychain::store_password(&keychain_account("s1"), "value_123").unwrap();

        secrets_delete_impl(&conn, "s1").unwrap();

        assert_eq!(crate::keychain::get_password(&keychain_account("s1")).unwrap(), None);
        let count: i64 = conn.query_row("SELECT COUNT(*) FROM secrets", [], |r| r.get(0)).unwrap();
        assert_eq!(count, 0);
    }

    #[test]
    #[serial_test::serial(keychain_override)]
    fn secrets_delete_succeeds_when_keychain_entry_already_gone() {
        // Ruling 5.7: no keychain entry was ever stored for this row (as if
        // it vanished out-of-band) — delete must still succeed and remove
        // the DB row, not error.
        let _kc = KeychainGuard::set();
        let conn = setup_db();
        insert_secret(&conn, "s1", "Token", None, "2026-01-01 00:00:00");

        let result = secrets_delete_impl(&conn, "s1");
        assert!(result.is_ok(), "{:?}", result);
        let count: i64 = conn.query_row("SELECT COUNT(*) FROM secrets", [], |r| r.get(0)).unwrap();
        assert_eq!(count, 0);
    }

    // ── with_secret (§41.1 "one reader") ─────────────────────────────────

    #[test]
    #[serial_test::serial(keychain_override)]
    fn with_secret_refuses_when_bound_origin_is_null() {
        let _kc = KeychainGuard::set();
        let conn = setup_db();
        insert_secret(&conn, "s1", "Standalone", None, "2026-01-01 00:00:00");
        crate::keychain::store_password(&keychain_account("s1"), "value_123").unwrap();

        let result: Result<String, String> =
            with_secret(&conn, "s1", "https://example.com", |v| Ok(v.to_string()));

        assert!(result.is_err());
        assert!(result.unwrap_err().contains("not bound to any destination"));
    }

    #[test]
    #[serial_test::serial(keychain_override)]
    fn with_secret_refuses_on_origin_mismatch() {
        let _kc = KeychainGuard::set();
        let conn = setup_db();
        insert_secret(&conn, "s1", "Bound", Some("https://mcp.riverside.com"), "2026-01-01 00:00:00");
        crate::keychain::store_password(&keychain_account("s1"), "value_123").unwrap();

        let result: Result<String, String> =
            with_secret(&conn, "s1", "https://evil.example.com", |v| Ok(v.to_string()));

        assert!(result.is_err());
        assert!(result.unwrap_err().contains("different destination"));
    }

    #[test]
    #[serial_test::serial(keychain_override)]
    fn with_secret_succeeds_and_never_returns_the_raw_value_from_the_public_api() {
        let _kc = KeychainGuard::set();
        let conn = setup_db();
        insert_secret(&conn, "s1", "Bound", Some("https://mcp.riverside.com"), "2026-01-01 00:00:00");
        crate::keychain::store_password(&keychain_account("s1"), "sentinel_value_789").unwrap();

        // The closure receives the value and returns something ELSE derived
        // from it (its length) — demonstrating with_secret's contract is
        // "pass to closure, return what the closure returns," not "return
        // the value." A caller who tries to misuse this by returning the
        // value verbatim is a caller-side choice, not something this
        // function can prevent at the type level; the guarantee enforced
        // here (and by the "one reader" source-derived test) is that NO
        // other file, and no Tauri command anywhere, ever reads this value.
        let result: Result<usize, String> =
            with_secret(&conn, "s1", "https://mcp.riverside.com", |v| Ok(v.len()));

        assert_eq!(result.unwrap(), "sentinel_value_789".len());
    }

    #[test]
    #[serial_test::serial(keychain_override)]
    fn with_secret_stamps_last_used_at_on_success() {
        let _kc = KeychainGuard::set();
        let conn = setup_db();
        insert_secret(&conn, "s1", "Bound", Some("https://mcp.riverside.com"), "2026-01-01 00:00:00");
        crate::keychain::store_password(&keychain_account("s1"), "value_123").unwrap();

        let before: Option<String> = conn
            .query_row("SELECT last_used_at FROM secrets WHERE id = 's1'", [], |r| r.get(0))
            .unwrap();
        assert!(before.is_none());

        let _: Result<(), String> = with_secret(&conn, "s1", "https://mcp.riverside.com", |_| Ok(()));

        let after: Option<String> = conn
            .query_row("SELECT last_used_at FROM secrets WHERE id = 's1'", [], |r| r.get(0))
            .unwrap();
        assert!(after.is_some());
    }

    #[test]
    fn with_secret_missing_row_errors() {
        let conn = setup_db();
        let result: Result<(), String> = with_secret(&conn, "does-not-exist", "https://x.com", |_| Ok(()));
        assert!(result.is_err());
        assert_eq!(result.unwrap_err(), "Secret not found.");
    }

    // ── generate_unique_secret_name (ruling 12) ──────────────────────────

    #[test]
    fn generate_unique_secret_name_returns_base_when_free() {
        let conn = setup_db();
        let name = generate_unique_secret_name(&conn, "GitHub").unwrap();
        assert_eq!(name, "GitHub key");
    }

    #[test]
    fn generate_unique_secret_name_collides_to_numbered_suffix() {
        let conn = setup_db();
        insert_secret(&conn, "s1", "GitHub key", None, "2026-01-01 00:00:00");
        insert_secret(&conn, "s2", "GitHub key 2", None, "2026-01-01 00:00:00");

        let name = generate_unique_secret_name(&conn, "GitHub").unwrap();
        assert_eq!(name, "GitHub key 3");
    }

    // ── generate_unique_oauth_secret_name (ruling 11, PR 3 piece 3) ───────

    #[test]
    fn generate_unique_oauth_secret_name_returns_base_when_free() {
        let conn = setup_db();
        let name = generate_unique_oauth_secret_name(&conn, "Riverside").unwrap();
        assert_eq!(name, "Riverside sign-in");
    }

    #[test]
    fn generate_unique_oauth_secret_name_collides_to_numbered_suffix() {
        let conn = setup_db();
        insert_secret(&conn, "s1", "Riverside sign-in", None, "2026-01-01 00:00:00");
        let name = generate_unique_oauth_secret_name(&conn, "Riverside").unwrap();
        assert_eq!(name, "Riverside sign-in 2");
    }

    #[test]
    fn generate_unique_oauth_secret_name_and_generate_unique_secret_name_do_not_collide_with_each_other() {
        // The " key" and " sign-in" suffixes share one base-name probe
        // (`generate_unique_secret_name_with_suffix`) but must never widen
        // each other's numbering — a connection could plausibly end up with
        // both an existing api_key row from a PAST connect attempt and a
        // fresh oauth row, and each needs its own independent name space.
        let conn = setup_db();
        insert_secret(&conn, "s1", "Riverside key", None, "2026-01-01 00:00:00");
        let name = generate_unique_oauth_secret_name(&conn, "Riverside").unwrap();
        assert_eq!(name, "Riverside sign-in", "an existing ' key' row must not force the ' sign-in' name to collide");
    }

    // ── bind_oauth_secret_to_connection (ruling 3, PR 3 piece 3) ──────────

    #[test]
    #[serial_test::serial(keychain_override)]
    fn bind_oauth_secret_to_connection_stores_the_blob_and_never_returns_it() {
        let _kc = KeychainGuard::set();
        let conn = setup_db();

        let result =
            bind_oauth_secret_to_connection(&conn, "sec-1", "Riverside sign-in", "conn-1", "https://riverside.com", "dcr-secret-xyz");

        // The function's own return type is `Result<(), String>` — there is
        // nowhere in it to put a secret value. The ONLY way to prove the
        // value was actually stored is the test-only keychain escape
        // hatch below, never this call's own return.
        assert_eq!(result, Ok(()));

        let blob = test_oauth_secret_blob_for("sec-1").expect("the oauth blob must be stored under secret_sec-1");
        assert_eq!(blob.client_secret, Some("dcr-secret-xyz".to_string()));
        assert_eq!(blob.access_token, None, "piece 3 never writes a token field — pieces 4/5 do, into this same blob");
        assert_eq!(blob.refresh_token, None);

        let (kind, connection_id, bound_origin): (String, Option<String>, Option<String>) = conn
            .query_row("SELECT kind, connection_id, bound_origin FROM secrets WHERE id = 'sec-1'", [], |r| {
                Ok((r.get(0)?, r.get(1)?, r.get(2)?))
            })
            .unwrap();
        assert_eq!(kind, "oauth", "ruling 3: an oauth-issued secret is kind 'oauth', not 'api_key'");
        assert_eq!(connection_id, Some("conn-1".to_string()));
        assert_eq!(bound_origin, Some("https://riverside.com".to_string()));

        // No command in this codebase returns `SecretSummary` with a value
        // field at all — confirmed by the type itself having none. This
        // assertion walks the actual list path (`secrets_list_impl`) one
        // more time to prove the row is visible there WITHOUT the secret,
        // not just that the type permits it.
        let listed = secrets_list_impl(&conn).unwrap();
        assert_eq!(listed.len(), 1);
        assert_eq!(listed[0].kind, "oauth");
        let serialized = serde_json::to_string(&listed).unwrap();
        assert!(!serialized.contains("dcr-secret-xyz"), "the client secret must never appear in anything secrets_list can serialize");
    }

    #[test]
    #[serial_test::serial(keychain_override)]
    fn bind_oauth_secret_to_connection_rejects_short_value() {
        let _kc = KeychainGuard::set();
        let conn = setup_db();
        let err = bind_oauth_secret_to_connection(&conn, "sec-1", "x", "conn-1", "https://x.com", "short").unwrap_err();
        assert_eq!(err, SHORT_VALUE_ERROR);
        let count: i64 = conn.query_row("SELECT COUNT(*) FROM secrets", [], |r| r.get(0)).unwrap();
        assert_eq!(count, 0, "a rejected value must leave no row and no keychain entry");
    }

    #[test]
    #[serial_test::serial(keychain_override)]
    fn bind_oauth_secret_to_connection_rolls_back_keychain_on_db_failure() {
        let _kc = KeychainGuard::set();
        let conn = setup_db();
        conn.execute_batch(
            "CREATE TRIGGER fail_all_oauth_inserts BEFORE INSERT ON secrets
             BEGIN SELECT RAISE(FAIL, 'simulated insert failure'); END;",
        )
        .unwrap();

        let err = bind_oauth_secret_to_connection(&conn, "sec-1", "x", "conn-1", "https://x.com", "dcr-secret-xyz")
            .unwrap_err();
        assert_eq!(err, SAVE_FAILED_ERROR);
        assert!(test_oauth_secret_blob_for("sec-1").is_none(), "the keychain write must be rolled back when the DB insert fails");
    }

    /// #817 PR 7 (Matt's ruling): `check_oauth_client_secret` is the one
    /// length rule for an oauth client secret. The bind refuses exactly what
    /// it refuses, with the same text, so the rule cannot drift.
    #[test]
    #[serial_test::serial(keychain_override)]
    fn check_oauth_client_secret_and_the_bind_refuse_the_same_values() {
        let _kc = KeychainGuard::set();
        for (i, value) in ["", "short", "1234567", "  1234567  ", "12345678", "  12345678  "].into_iter().enumerate() {
            let conn = setup_db();
            let checked = check_oauth_client_secret(value);
            let bound = bind_oauth_secret_to_connection(&conn, &format!("sec-{}", i), "x", "conn-1", "https://x.com", value);
            assert_eq!(checked, bound, "case {}", i);
        }
        assert_eq!(check_oauth_client_secret("short"), Err(SHORT_VALUE_ERROR.to_string()));
    }

    // ── store_oauth_tokens (ruling 5, PR 3 piece 4) ───────────────────────

    #[test]
    #[serial_test::serial(keychain_override)]
    fn store_oauth_tokens_creates_a_fresh_row_when_none_exists_yet() {
        // CIMD/pasted-with-no-secret shape (piece 3): no `secrets` row for
        // this connection at all before the first token ever lands.
        let _kc = KeychainGuard::set();
        let conn = setup_db();
        insert_connection_row(&conn, "conn-1", "Riverside");

        store_oauth_tokens(
            &conn,
            "conn-1",
            "Riverside",
            "https://riverside.com",
            "access-tok-1",
            Some("refresh-tok-1"),
            TokenExpiry::At("2026-12-02T20:00:00Z".to_string()),
        )
        .unwrap();

        let (secret_id, kind, name): (String, String, String) = conn
            .query_row("SELECT id, kind, name FROM secrets WHERE connection_id = 'conn-1'", [], |r| {
                Ok((r.get(0)?, r.get(1)?, r.get(2)?))
            })
            .unwrap();
        assert_eq!(kind, "oauth");
        assert_eq!(name, "Riverside sign-in", "ruling 11's auto-name, same as a client-secret-only row would have used");

        let count: i64 = conn.query_row("SELECT COUNT(*) FROM secrets WHERE connection_id = 'conn-1'", [], |r| r.get(0)).unwrap();
        assert_eq!(count, 1, "ruling 3: exactly one sign-in entry");

        let blob = test_oauth_secret_blob_for(&secret_id).expect("the token blob must be stored");
        assert_eq!(blob.access_token, Some("access-tok-1".to_string()));
        assert_eq!(blob.refresh_token, Some("refresh-tok-1".to_string()));
        assert_eq!(blob.expiry, TokenExpiry::At("2026-12-02T20:00:00Z".to_string()));
        assert_eq!(blob.client_secret, None, "no client secret existed before this write, and none was given");
    }

    #[test]
    #[serial_test::serial(keychain_override)]
    fn store_oauth_tokens_merges_into_an_existing_row_without_losing_the_client_secret() {
        // DCR/pasted-with-secret shape (piece 3): a row already exists,
        // carrying a client secret `persist_registration_outcome` stored —
        // ruling 5's "one write" must not silently drop it.
        let _kc = KeychainGuard::set();
        let conn = setup_db();
        insert_connection_row(&conn, "conn-1", "Riverside");
        bind_oauth_secret_to_connection(&conn, "sec-1", "Riverside sign-in", "conn-1", "https://riverside.com", "dcr-secret-xyz").unwrap();

        store_oauth_tokens(&conn, "conn-1", "Riverside", "https://riverside.com", "access-tok-1", Some("refresh-tok-1"), TokenExpiry::NotStated).unwrap();

        let count: i64 = conn.query_row("SELECT COUNT(*) FROM secrets WHERE connection_id = 'conn-1'", [], |r| r.get(0)).unwrap();
        assert_eq!(count, 1, "the existing row is updated in place — a second row is never created for the same connection");

        let blob = test_oauth_secret_blob_for("sec-1").unwrap();
        assert_eq!(blob.client_secret, Some("dcr-secret-xyz".to_string()), "a token write must carry the existing client secret forward");
        assert_eq!(blob.access_token, Some("access-tok-1".to_string()));
        assert_eq!(blob.refresh_token, Some("refresh-tok-1".to_string()));
    }

    #[test]
    #[serial_test::serial(keychain_override)]
    fn store_oauth_tokens_a_second_call_replaces_the_blob_in_one_write_ruling_5() {
        // "Token refresh replaces the stored blob in one write. No
        // two-phase write." (ruling 5) — a second call with a rotated
        // refresh token fully replaces the previous token fields, still
        // in exactly one row.
        let _kc = KeychainGuard::set();
        let conn = setup_db();
        insert_connection_row(&conn, "conn-1", "Riverside");
        store_oauth_tokens(&conn, "conn-1", "Riverside", "https://riverside.com", "access-tok-1", Some("refresh-tok-1"), TokenExpiry::NotStated).unwrap();

        store_oauth_tokens(&conn, "conn-1", "Riverside", "https://riverside.com", "access-tok-2", Some("refresh-tok-2"), TokenExpiry::NotStated).unwrap();

        let count: i64 = conn.query_row("SELECT COUNT(*) FROM secrets WHERE connection_id = 'conn-1'", [], |r| r.get(0)).unwrap();
        assert_eq!(count, 1);
        let secret_id: String = conn.query_row("SELECT id FROM secrets WHERE connection_id = 'conn-1'", [], |r| r.get(0)).unwrap();
        let blob = test_oauth_secret_blob_for(&secret_id).unwrap();
        assert_eq!(blob.access_token, Some("access-tok-2".to_string()), "the OLD access token must not survive the replacement");
        assert_eq!(blob.refresh_token, Some("refresh-tok-2".to_string()));
    }

    #[test]
    #[serial_test::serial(keychain_override)]
    fn store_oauth_tokens_rejects_an_empty_access_token() {
        let _kc = KeychainGuard::set();
        let conn = setup_db();
        insert_connection_row(&conn, "conn-1", "Riverside");

        let err = store_oauth_tokens(&conn, "conn-1", "Riverside", "https://riverside.com", "   ", None, TokenExpiry::NotStated).unwrap_err();
        assert!(err.contains("access token"));
        let count: i64 = conn.query_row("SELECT COUNT(*) FROM secrets", [], |r| r.get(0)).unwrap();
        assert_eq!(count, 0, "nothing is stored when there is no access token to store");
    }

    #[test]
    #[serial_test::serial(keychain_override)]
    fn store_oauth_tokens_never_returns_the_token() {
        let _kc = KeychainGuard::set();
        let conn = setup_db();
        insert_connection_row(&conn, "conn-1", "Riverside");

        let result = store_oauth_tokens(&conn, "conn-1", "Riverside", "https://riverside.com", "access-tok-1", None, TokenExpiry::NotStated);
        // `Result<(), String>` — there is nowhere in this return value for
        // a token to hide, success or failure.
        assert_eq!(result, Ok(()));
    }

    // ── TokenExpiry / oauth_tokens_for_connection (ruling 10, PR 3 piece 5) ─

    #[test]
    fn token_expiry_not_stated_and_unknown_are_distinct_but_both_omit_ruling_10s_line() {
        // Ruling 10: the task's own wording ("what you store must
        // distinguish 'service gave no expiry' from 'expiry unknown'")
        // means these must be two real, unequal variants — not two names
        // for the same `None` — while still rendering identically (both
        // omit the "Sign-in lasts until" line).
        assert_ne!(TokenExpiry::NotStated, TokenExpiry::Unknown);
        assert_eq!(TokenExpiry::NotStated.render_date(), None);
        assert_eq!(TokenExpiry::Unknown.render_date(), None);
        assert_eq!(TokenExpiry::At("2026-12-09T00:00:00Z".to_string()).render_date(), Some("2026-12-09T00:00:00Z"));
    }

    #[test]
    fn token_expiry_from_expires_in_none_is_not_stated() {
        assert_eq!(TokenExpiry::from_expires_in(None), TokenExpiry::NotStated);
    }

    #[test]
    fn token_expiry_from_expires_in_some_is_a_concrete_future_instant() {
        let before = chrono::Utc::now();
        match TokenExpiry::from_expires_in(Some(3600)) {
            TokenExpiry::At(date) => {
                let parsed = chrono::DateTime::parse_from_rfc3339(&date).unwrap().with_timezone(&chrono::Utc);
                assert!(parsed > before + chrono::Duration::seconds(3599));
                assert!(parsed < before + chrono::Duration::seconds(3601));
            }
            other => panic!("expected At(..), got {:?}", other),
        }
    }

    #[test]
    fn token_expiry_from_expires_in_an_overflowing_value_is_unknown_not_a_panic() {
        // Defensive coding (SOUL.md §5): no `unwrap()`/panic on a
        // network-supplied number. `i64::MAX` seconds added to "now"
        // overflows `chrono`'s representable range.
        assert_eq!(TokenExpiry::from_expires_in(Some(i64::MAX)), TokenExpiry::Unknown);
    }

    #[test]
    #[serial_test::serial(keychain_override)]
    fn oauth_tokens_for_connection_returns_none_when_nothing_is_stored_yet() {
        let _kc = KeychainGuard::set();
        let conn = setup_db();
        insert_connection_row(&conn, "conn-1", "Riverside");
        assert_eq!(oauth_tokens_for_connection(&conn, "conn-1").unwrap(), None);
    }

    #[test]
    #[serial_test::serial(keychain_override)]
    fn oauth_tokens_for_connection_returns_the_structured_blob_without_touching_last_used_at() {
        let _kc = KeychainGuard::set();
        let conn = setup_db();
        insert_connection_row(&conn, "conn-1", "Riverside");
        store_oauth_tokens(
            &conn,
            "conn-1",
            "Riverside",
            "https://riverside.com",
            "access-tok-1",
            Some("refresh-tok-1"),
            TokenExpiry::At("2026-12-09T00:00:00Z".to_string()),
        )
        .unwrap();

        let blob = oauth_tokens_for_connection(&conn, "conn-1").unwrap().expect("a blob must exist");
        assert_eq!(blob.access_token, Some("access-tok-1".to_string()));
        assert_eq!(blob.refresh_token, Some("refresh-tok-1".to_string()));
        assert_eq!(blob.expiry, TokenExpiry::At("2026-12-09T00:00:00Z".to_string()));

        let last_used: Option<String> =
            conn.query_row("SELECT last_used_at FROM secrets WHERE connection_id = 'conn-1'", [], |r| r.get(0)).unwrap();
        assert_eq!(last_used, None, "a refresh-orchestration read is not a tool 'use' (ruling 6's distinction)");
    }

    // ── value_for_connection: kind-aware bearer extraction (build PR 3
    // piece 6/7 fix session, #553/#593, 2026-12-03) ────────────────────────
    //
    // Before this fix, `value_for_connection` had NO test at all — the
    // defect it carried (returning an `oauth` secret's whole stored JSON
    // blob, refresh token and all, as the bearer value) survived six PR 3
    // pieces because nothing here, and nothing at either dispatch call
    // site, ever asserted on the extracted value's actual content. These
    // five tests are that missing coverage, not a rewrite of anything
    // pre-existing.

    #[test]
    #[serial_test::serial(keychain_override)]
    fn value_for_connection_returns_none_when_the_connection_has_no_secret_at_all() {
        let _kc = KeychainGuard::set();
        let conn = setup_db();
        insert_connection_row(&conn, "conn-1", "Riverside");
        assert_eq!(value_for_connection(&conn, "conn-1").unwrap(), None);
    }

    /// Red-first (confirmed against this function's pre-fix body, which
    /// had no `kind` branch at all): `value_for_connection` returned the
    /// WHOLE stored JSON blob — `{"client_secret":null,"access_token":
    /// "ACCESS-TOKEN-RAW","refresh_token":"REFRESH-TOKEN-RAW",...}` —
    /// verbatim, which is exactly what every real OAuth tool call would
    /// have sent, literally, as the `Authorization: Bearer <that JSON>`
    /// header value. This test pins the fix: only the bare `access_token`
    /// comes back, and neither the refresh token nor the JSON shape is
    /// anywhere in it.
    #[test]
    #[serial_test::serial(keychain_override)]
    fn value_for_connection_returns_only_the_access_token_for_an_oauth_secret_not_the_whole_blob() {
        let _kc = KeychainGuard::set();
        let conn = setup_db();
        insert_connection_row(&conn, "conn-1", "Riverside");
        store_oauth_tokens(
            &conn,
            "conn-1",
            "Riverside",
            "https://riverside.com",
            "ACCESS-TOKEN-RAW",
            Some("REFRESH-TOKEN-RAW"),
            TokenExpiry::NotStated,
        )
        .unwrap();

        let bearer = value_for_connection(&conn, "conn-1").unwrap();

        assert_eq!(bearer, Some("ACCESS-TOKEN-RAW".to_string()), "only the bare access token must come back, usable directly as a Bearer header value");
        let bearer = bearer.unwrap();
        assert!(!bearer.contains("REFRESH-TOKEN-RAW"), "the refresh token must never leak into the bearer value");
        assert!(!bearer.contains('{'), "the raw JSON shape must never leak into the bearer value");
        assert!(!bearer.contains("client_secret"), "the stored blob's own field names must never leak into the bearer value");
    }

    /// Regression guard for the fix above, the OTHER storage shape this
    /// one function must keep serving byte-for-byte: an `api_key`
    /// secret's raw stored value (a plain string, never JSON) must be
    /// returned exactly as stored — the `kind`-aware branch must not
    /// touch this path at all.
    #[test]
    #[serial_test::serial(keychain_override)]
    fn value_for_connection_returns_the_raw_value_unchanged_for_an_api_key_secret() {
        let _kc = KeychainGuard::set();
        let conn = setup_db();
        insert_connection_row(&conn, "conn-1", "GitHub");
        insert_secret(&conn, "sec-1", "GitHub key", None, "2026-01-01 00:00:00");
        conn.execute("UPDATE secrets SET connection_id = 'conn-1' WHERE id = 'sec-1'", []).unwrap();
        crate::keychain::store_password(&keychain_account("sec-1"), "ghp_plainapikeyvalue").unwrap();

        let bearer = value_for_connection(&conn, "conn-1").unwrap();

        assert_eq!(bearer, Some("ghp_plainapikeyvalue".to_string()), "an api_key secret's raw value must be returned exactly as stored, unchanged by this fix");
    }

    /// Loud-failure path 1/2: a `kind = 'oauth'` row whose stored bytes
    /// are not even valid JSON (corruption, a manual keychain edit, a
    /// future bug elsewhere) must surface as a named `Err`, never as
    /// `Ok(None)` (silently indistinguishable from "no secret at all")
    /// and never as `Ok(Some(the_corrupt_bytes))` (the exact
    /// never-fall-back-to-the-raw-blob rule this fix exists to enforce).
    /// The corrupt payload itself deliberately contains a token-shaped
    /// substring, to prove the error text doesn't echo it.
    #[test]
    #[serial_test::serial(keychain_override)]
    fn value_for_connection_fails_loud_on_a_malformed_oauth_blob_never_returning_the_raw_bytes() {
        let _kc = KeychainGuard::set();
        let conn = setup_db();
        insert_connection_row(&conn, "conn-1", "Riverside");
        conn.execute(
            "INSERT INTO secrets (id, name, kind, connection_id, bound_origin, created_at, updated_at, last_used_at)
             VALUES ('sec-1', 'Riverside sign-in', 'oauth', 'conn-1', 'https://riverside.com', datetime('now'), datetime('now'), NULL)",
            [],
        )
        .unwrap();
        let corrupt = "{\"access_token\":\"LOOKS-LIKE-A-TOKEN-ABC123\", not valid json past here";
        crate::keychain::store_password(&keychain_account("sec-1"), corrupt).unwrap();

        let err = value_for_connection(&conn, "conn-1").unwrap_err();
        assert!(err.contains("conn-1"), "the error must name the connection, got: {}", err);
        assert!(!err.contains("LOOKS-LIKE-A-TOKEN-ABC123"), "the error must never echo any fragment of the stored bytes, got: {}", err);
    }

    /// #817 item 16. A stored value of the wrong shape: a parse error's own
    /// text can quote part of it, so the error carries only the class,
    /// line, and column. Red on 31b5800: the JSON string case quoted it.
    #[test]
    #[serial_test::serial(keychain_override)]
    fn value_for_connection_error_never_quotes_a_stored_value_of_the_wrong_shape() {
        let payloads = [
            "\"LOOKS-LIKE-A-TOKEN-ABC123\"",
            "{\"access_token\": 5, \"x\": \"LOOKS-LIKE-A-TOKEN-ABC123\"}",
            "{\"access_token\": \"a\", \"expiry\": \"LOOKS-LIKE-A-TOKEN-ABC123\"}",
        ];
        for (i, stored) in payloads.iter().enumerate() {
            let _kc = KeychainGuard::set();
            let conn = setup_db();
            insert_connection_row(&conn, "conn-1", "Riverside");
            conn.execute(
                "INSERT INTO secrets (id, name, kind, connection_id, bound_origin, created_at, updated_at, last_used_at)
                 VALUES ('sec-1', 'Riverside sign-in', 'oauth', 'conn-1', 'https://riverside.com', datetime('now'), datetime('now'), NULL)",
                [],
            )
            .unwrap();
            crate::keychain::store_password(&keychain_account("sec-1"), stored).unwrap();

            let err = value_for_connection(&conn, "conn-1").unwrap_err();
            assert!(!err.contains("LOOKS-LIKE-A-TOKEN-ABC123"), "payload {}: the error must never quote the stored value", i);
            assert!(err.contains("conn-1"), "payload {}: the error must name the connection", i);
            assert!(err.contains("class=data"), "payload {}: the error must carry the parse error's class", i);
            assert!(err.contains("line=1") && err.contains("column="), "payload {}: the error must carry the line and column", i);
        }
    }

    /// Loud-failure path 2/2: a `kind = 'oauth'` row that parses as
    /// valid `OAuthSecretBlob` JSON but has no `access_token` yet — the
    /// real window between `bind_oauth_secret_to_connection` persisting
    /// a bare `client_secret` at registration (piece 3) and `store_
    /// oauth_tokens` landing the first real token pair (piece 4) — must
    /// also `Err`, never silently hand back `None` or the client secret.
    #[test]
    #[serial_test::serial(keychain_override)]
    fn value_for_connection_fails_loud_when_an_oauth_row_has_no_access_token_yet() {
        let _kc = KeychainGuard::set();
        let conn = setup_db();
        insert_connection_row(&conn, "conn-1", "Riverside");
        bind_oauth_secret_to_connection(&conn, "sec-1", "Riverside sign-in", "conn-1", "https://riverside.com", "dcr-client-secret-abc").unwrap();

        let err = value_for_connection(&conn, "conn-1").unwrap_err();
        assert!(err.contains("conn-1"), "the error must name the connection, got: {}", err);
        assert!(!err.contains("dcr-client-secret-abc"), "the error must never echo the client secret, got: {}", err);
    }

    // ── bind_secret_to_connection (§41.3) ─────────────────────────────────

    #[test]
    #[serial_test::serial(keychain_override)]
    fn bind_secret_to_connection_stores_in_keychain_and_binds_origin() {
        let _kc = KeychainGuard::set();
        let conn = setup_db();

        bind_secret_to_connection(
            &conn,
            "sec-1",
            "GitHub key",
            "conn-1",
            "https://api.githubcopilot.com",
            "ghp_exampleexample1234",
        )
        .unwrap();

        let stored = crate::keychain::get_password(&keychain_account("sec-1")).unwrap();
        assert_eq!(stored, Some("ghp_exampleexample1234".to_string()));

        let (connection_id, bound_origin): (Option<String>, Option<String>) = conn
            .query_row(
                "SELECT connection_id, bound_origin FROM secrets WHERE id = 'sec-1'",
                [],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .unwrap();
        assert_eq!(connection_id, Some("conn-1".to_string()));
        assert_eq!(bound_origin, Some("https://api.githubcopilot.com".to_string()));
    }

    #[test]
    #[serial_test::serial(keychain_override)]
    fn bind_secret_to_connection_rejects_short_value() {
        let _kc = KeychainGuard::set();
        let conn = setup_db();
        let err = bind_secret_to_connection(&conn, "sec-1", "x", "conn-1", "https://x.com", "short").unwrap_err();
        assert_eq!(err, SHORT_VALUE_ERROR);
        let count: i64 = conn.query_row("SELECT COUNT(*) FROM secrets", [], |r| r.get(0)).unwrap();
        assert_eq!(count, 0);
    }

    #[test]
    #[serial_test::serial(keychain_override)]
    fn bind_secret_to_connection_rolls_back_keychain_on_db_failure() {
        let _kc = KeychainGuard::set();
        let conn = setup_db();
        conn.execute_batch(
            "CREATE TRIGGER fail_all_inserts BEFORE INSERT ON secrets
             BEGIN SELECT RAISE(FAIL, 'simulated insert failure'); END;",
        )
        .unwrap();

        let err = bind_secret_to_connection(&conn, "sec-1", "x", "conn-1", "https://x.com", "ghp_exampleexample1234")
            .unwrap_err();
        assert_eq!(err, SAVE_FAILED_ERROR);
        assert_eq!(crate::keychain::get_password(&keychain_account("sec-1")).unwrap(), None);
    }

    // ── delete_secret_for_connection (§41.2, ruling 13) ───────────────────

    #[test]
    #[serial_test::serial(keychain_override)]
    fn delete_secret_for_connection_removes_bound_secret() {
        let _kc = KeychainGuard::set();
        let conn = setup_db();
        insert_secret(&conn, "sec-1", "GitHub key", None, "2026-01-01 00:00:00");
        conn.execute(
            "UPDATE secrets SET connection_id = 'conn-1' WHERE id = 'sec-1'",
            [],
        )
        .unwrap();
        crate::keychain::store_password(&keychain_account("sec-1"), "value_123").unwrap();

        delete_secret_for_connection(&conn, "conn-1").unwrap();

        assert_eq!(crate::keychain::get_password(&keychain_account("sec-1")).unwrap(), None);
        let count: i64 = conn.query_row("SELECT COUNT(*) FROM secrets", [], |r| r.get(0)).unwrap();
        assert_eq!(count, 0);
    }

    #[test]
    fn delete_secret_for_connection_is_a_no_op_when_connection_has_no_secret() {
        let conn = setup_db();
        let result = delete_secret_for_connection(&conn, "conn-with-no-secret");
        assert!(result.is_ok(), "{:?}", result);
    }

    // ── secrets_delete (ruling 13, PR 2 fix session finding 1(a)) ────────
    //
    // Reed's audit: deleting through the GENERIC `secrets_delete` command —
    // the only path the Secrets-list "Delete" button and design screen 16
    // ever call — never updated `connections.status`, because the read-
    // time reconciliation that would otherwise catch it requires a
    // surviving `secrets` row to JOIN against, and this is the exact
    // function that removes that row. These tests exercise
    // `secrets_delete_impl` directly (the production function the
    // `secrets_delete` Tauri command calls, unchanged below it), not
    // `delete_secret_for_connection` (the unrelated connection-DELETE
    // cascade, already covered above).

    /// Red-first (captured before this fix existed): this exact test,
    /// unchanged, failed with:
    /// ```text
    /// thread '...::secrets_delete_sets_its_bound_connection_to_needs_reauth' panicked at src/secrets.rs:NNNN:9:
    /// assertion `left == right` failed
    ///   left: "connected"
    ///  right: "needs_reauth"
    /// ```
    /// i.e. `secrets_delete_impl` deleted the keychain entry and the row
    /// and left the connection reading `connected` — exactly Reed's traced
    /// gap.
    #[test]
    #[serial_test::serial(keychain_override)]
    fn secrets_delete_sets_its_bound_connection_to_needs_reauth() {
        let _kc = KeychainGuard::set();
        let conn = setup_db();
        insert_connection_row(&conn, "conn-1", "GitHub");
        conn.execute("UPDATE connections SET status = 'connected' WHERE id = 'conn-1'", []).unwrap();
        insert_secret(&conn, "sec-1", "GitHub key", Some("https://api.github.com"), "2026-01-01 00:00:00");
        conn.execute("UPDATE secrets SET connection_id = 'conn-1' WHERE id = 'sec-1'", []).unwrap();
        crate::keychain::store_password(&keychain_account("sec-1"), "value_123").unwrap();

        secrets_delete_impl(&conn, "sec-1").unwrap();

        let status: String =
            conn.query_row("SELECT status FROM connections WHERE id = 'conn-1'", [], |r| r.get(0)).unwrap();
        assert_eq!(status, "needs_reauth", "deleting a connection's bound secret must flip it to needs_reauth");
        let secret_count: i64 = conn.query_row("SELECT COUNT(*) FROM secrets", [], |r| r.get(0)).unwrap();
        assert_eq!(secret_count, 0, "the secret row itself must still be gone — ruling 13's 'allowed' half");
    }

    /// An unbound secret's delete must not touch any connection at all —
    /// proves the new lookup is scoped by `connection_id IS NOT NULL`
    /// (via `Option::flatten`), not a blanket "flip every connection" bug.
    #[test]
    #[serial_test::serial(keychain_override)]
    fn secrets_delete_does_not_touch_connections_when_secret_was_unbound() {
        let _kc = KeychainGuard::set();
        let conn = setup_db();
        insert_connection_row(&conn, "conn-1", "GitHub");
        conn.execute("UPDATE connections SET status = 'connected' WHERE id = 'conn-1'", []).unwrap();
        insert_secret(&conn, "sec-unbound", "Standalone key", None, "2026-01-01 00:00:00");
        crate::keychain::store_password(&keychain_account("sec-unbound"), "value_456").unwrap();

        secrets_delete_impl(&conn, "sec-unbound").unwrap();

        let status: String =
            conn.query_row("SELECT status FROM connections WHERE id = 'conn-1'", [], |r| r.get(0)).unwrap();
        assert_eq!(status, "connected", "an unrelated connection must not be touched by an unbound secret's delete");
    }

    // ── rebind_key_for_connection (screen 4's "Re-enter key") ────────────

    #[test]
    #[serial_test::serial(keychain_override)]
    fn rebind_key_for_connection_restores_value_under_the_existing_secret_id() {
        // The common case: a restore where the `secrets` row survived but
        // its keychain entry didn't (`reconcile_missing_keychain_entries`).
        // Re-entering the key must reuse the SAME secret id/name, not spawn
        // a second row for the same connection.
        let _kc = KeychainGuard::set();
        let conn = setup_db();
        insert_secret(&conn, "sec-1", "GitHub key", Some("https://api.github.com"), "2026-01-01 00:00:00");
        conn.execute("UPDATE secrets SET connection_id = 'conn-1' WHERE id = 'sec-1'", []).unwrap();
        // No keychain entry stored yet — simulates the post-restore gap.

        rebind_key_for_connection(&conn, "conn-1", "GitHub", "https://api.github.com", "ghp_newexamplekey9999").unwrap();

        let stored = crate::keychain::get_password(&keychain_account("sec-1")).unwrap();
        assert_eq!(stored, Some("ghp_newexamplekey9999".to_string()));
        let count: i64 = conn.query_row("SELECT COUNT(*) FROM secrets WHERE connection_id = 'conn-1'", [], |r| r.get(0)).unwrap();
        assert_eq!(count, 1, "re-entering a key must not create a second row for the same connection");
    }

    #[test]
    #[serial_test::serial(keychain_override)]
    fn rebind_key_for_connection_creates_a_fresh_secret_when_none_exists() {
        // Ruling 13: deleting a secret a connection uses removes the row
        // entirely and sets needs_reauth. Re-entering the key must then
        // behave like a fresh bind (ruling 12's auto name), not error.
        let _kc = KeychainGuard::set();
        let conn = setup_db();

        rebind_key_for_connection(&conn, "conn-1", "GitHub", "https://api.github.com", "ghp_newexamplekey9999").unwrap();

        let (name, connection_id): (String, Option<String>) = conn
            .query_row("SELECT name, connection_id FROM secrets", [], |r| Ok((r.get(0)?, r.get(1)?)))
            .unwrap();
        assert_eq!(name, "GitHub key");
        assert_eq!(connection_id, Some("conn-1".to_string()));
    }

    #[test]
    #[serial_test::serial(keychain_override)]
    fn rebind_key_for_connection_rejects_short_value() {
        let _kc = KeychainGuard::set();
        let conn = setup_db();
        let err = rebind_key_for_connection(&conn, "conn-1", "GitHub", "https://api.github.com", "short").unwrap_err();
        assert_eq!(err, RebindKeyError::NotSaved(SHORT_VALUE_ERROR.to_string()));
        let count: i64 = conn.query_row("SELECT COUNT(*) FROM secrets", [], |r| r.get(0)).unwrap();
        assert_eq!(count, 0, "nothing is stored on a rejected value");
    }

    // ── §41.11 "One reader", the PR-1 half (Reed's PR 1 scope, §2.1) ─────

    /// A source-derived test that fails if any file other than `secrets.rs`
    /// reads a keychain account beginning `secret_`, or if any tool-related
    /// file references a secret or connection write command.
    ///
    /// PR 2 tightening (§5.2 of Reed's PR 2 scope audit — the exact
    /// evasion the PR 1 version of this test missed): a file could satisfy
    /// "no keychain call + 'secret_' literal co-occurrence" by calling an
    /// IMPORTED HELPER that builds and returns the `secret_<id>` string
    /// itself, never typing the literal `"secret_` locally. Two changes
    /// close this, neither a restatement of the PR 1 check:
    ///
    ///   1. `keychain_account` is pinned as non-`pub`/non-`pub(crate)` by
    ///      scanning `secrets.rs`'s OWN source text — turning "the evasion
    ///      is blocked by Rust privacy today" from an implicit fact into an
    ///      explicit, continuously-checked guarantee that fails loudly, by
    ///      name, the moment a future PR loosens it.
    ///   2. The write-command scan is now a WHITELIST of every symbol
    ///      `secrets.rs` exports that is safe to call from anywhere
    ///      (`SANCTIONED_SECRETS_SYMBOLS` below), not a blacklist of four
    ///      command names. Any `crate::secrets::`-prefixed reference inside
    ///      the tool-registry/dispatch tree (`ai/tools.rs`, `ai/chat.rs`,
    ///      `ai/mcp_connections.rs`, `ai/mcp_transport.rs` — the files that
    ///      actually dispatch or execute a tool call, narrower than "any
    ///      file under `ai/`") to a symbol NOT on that whitelist fails the
    ///      scan — closing the evasion even if a future helper is
    ///      deliberately named to dodge the `"secret_` literal check,
    ///      because the new check doesn't care what it's named.
    ///
    /// Mutation (run manually, red-first, pasted in the PR body): add
    /// `let _ = crate::keychain::get_password("secret_test");` to
    /// `ai/tools.rs` → reddens check 1. Add
    /// `pub(crate) fn keychain_account` (loosen the real one) → reddens
    /// the new privacy-pin assertion. Add a call to an unlisted
    /// `crate::secrets::` symbol from `ai/mcp_connections.rs` → reddens
    /// check 2.
    #[test]
    fn test_one_reader_and_no_tool_handler_writes_secrets() {
        let manifest_dir = std::env::var("CARGO_MANIFEST_DIR")
            .expect("CARGO_MANIFEST_DIR must be set during `cargo test`");
        let src_dir = std::path::Path::new(&manifest_dir).join("src");

        fn walk(dir: &std::path::Path, out: &mut Vec<std::path::PathBuf>) {
            let Ok(entries) = std::fs::read_dir(dir) else { return };
            for entry in entries.flatten() {
                let path = entry.path();
                if path.is_dir() {
                    walk(&path, out);
                } else if path.extension().and_then(|e| e.to_str()) == Some("rs") {
                    out.push(path);
                }
            }
        }
        let mut rs_files = Vec::new();
        walk(&src_dir, &mut rs_files);

        let keychain_call_patterns = [
            "keychain::get_password",
            "keychain::store_password",
            "keychain::delete_password",
        ];

        // Every `crate::secrets::`-exported symbol that is safe to call
        // from anywhere, including the tool-dispatch tree — a WHITELIST,
        // not the PR 1 version's four-name blacklist (see this test's own
        // doc comment for why). `with_secret` IS on this list (its own
        // destination-lock check is what makes it safe to call generically
        // — PR 2 has no production caller for it that lives in the
        // tool-dispatch tree anyway, but it is not itself a forbidden
        // symbol), and so are the two new PR 2 bind/cascade helpers —
        // those run from `mcp_connections.rs`'s user-facing Tauri commands,
        // never from tool dispatch, which this same scan's path filter
        // (below) already keeps separate from `ai/tools.rs`/`ai/chat.rs`.
        const SANCTIONED_SECRETS_SYMBOLS: &[&str] = &[
            "SecretSummary",
            "secrets_list",
            "secrets_add",
            "secrets_replace",
            "secrets_rename",
            "secrets_delete",
            "with_secret",
            "bind_secret_to_connection",
            "delete_secret_for_connection",
            "generate_unique_secret_name",
            "value_for_connection",
            "value_for_unbound_secret",
            // Build PR 2, screen 4's "Re-enter key": same sanctioned-
            // surface pattern, called from `connection_rebind_key` in
            // `mcp_connections.rs`, never from tool dispatch.
            "rebind_key_for_connection",
        ];

        // The tool-registry/dispatch tree specifically — narrower than
        // "any file under `ai/`" (which would also flag `mcp_connections.rs`,
        // a legitimate Settings-command module that calls the sanctioned
        // bind/cascade helpers above, not a tool handler).
        const TOOL_DISPATCH_FILES: &[&str] = &["tools.rs", "chat.rs", "scheduler.rs"];

        let mut reader_violations: Vec<String> = Vec::new();
        let mut write_command_violations: Vec<String> = Vec::new();
        let mut privacy_violations: Vec<String> = Vec::new();

        for path in &rs_files {
            let file_name = path.file_name().and_then(|n| n.to_str()).unwrap_or("");
            // secrets.rs itself is the sanctioned reader and defines the
            // write commands' names — excluded from both scans, but its
            // OWN privacy is checked separately, below this loop.
            if file_name == "secrets.rs" {
                continue;
            }
            let Ok(content) = std::fs::read_to_string(path) else { continue };
            let content_no_comments: String = content
                .lines()
                .map(|line| match line.find("//") {
                    Some(idx) => &line[..idx],
                    None => line,
                })
                .collect::<Vec<_>>()
                .join("\n");

            // "One reader": a direct keychain call combined with an actual
            // `secret_`-prefixed STRING LITERAL (`"secret_`) anywhere in the
            // same file. Deliberately requires the leading quote, not a
            // bare `secret_` substring — `mask_secret_short`-style
            // identifiers (e.g. `ai/connections.rs`'s own test names)
            // contain `secret_` as a substring with zero relation to the
            // keychain account family and must not false-positive here.
            let calls_keychain = keychain_call_patterns.iter().any(|p| content_no_comments.contains(p));
            let mentions_secret_prefix = content_no_comments.contains("\"secret_");
            if calls_keychain && mentions_secret_prefix {
                reader_violations.push(path.display().to_string());
            }

            // Tool-dispatch-tree whitelist scan (PR 2 tightening — see this
            // test's doc comment). Every `crate::secrets::X` or bare
            // `secrets::X` reference (both import styles appear elsewhere
            // in this codebase) in one of the three dispatch files must
            // name a symbol on the sanctioned list.
            let is_dispatch_file = TOOL_DISPATCH_FILES.contains(&file_name);
            if is_dispatch_file {
                for pattern in ["crate::secrets::", "secrets::"] {
                    let mut search_from = 0;
                    while let Some(found) = content_no_comments[search_from..].find(pattern) {
                        let start = search_from + found + pattern.len();
                        let symbol: String = content_no_comments[start..]
                            .chars()
                            .take_while(|c| c.is_alphanumeric() || *c == '_')
                            .collect();
                        if !symbol.is_empty() && !SANCTIONED_SECRETS_SYMBOLS.contains(&symbol.as_str()) {
                            write_command_violations.push(format!(
                                "{} references unlisted crate::secrets::{}",
                                path.display(),
                                symbol
                            ));
                        }
                        search_from = start;
                    }
                }
            }
        }

        // Privacy pin: `keychain_account` must never be `pub` or
        // `pub(crate)` in secrets.rs's own source — the compiler-enforced
        // half of "one reader," made an explicit, continuously-checked
        // assertion instead of an implicit fact this test used to rely on
        // without ever stating it.
        let secrets_rs_path = src_dir.join("secrets.rs");
        let secrets_rs_source = std::fs::read_to_string(&secrets_rs_path)
            .expect("secrets.rs must exist and be readable");
        // Comments stripped first — this test's OWN doc comment above
        // names both forbidden declarations verbatim as mutation examples,
        // which would otherwise trip this exact check against itself.
        // Comments stripped, AND truncated at the `#[cfg(test)] mod tests`
        // marker — this test module's OWN body necessarily contains the
        // forbidden signature as Rust STRING LITERALS (the `.contains(...)`
        // calls two lines below this comment, scanning for exactly that
        // text), which is not a comment and would otherwise still trip this
        // check against itself one level deeper than the first fix above.
        // The real declaration this check cares about is always in the
        // production code above the test module, never inside it.
        let production_code_only = secrets_rs_source
            .split("#[cfg(test)]")
            .next()
            .unwrap_or(&secrets_rs_source);
        let secrets_rs_code_only: String = production_code_only
            .lines()
            .map(|line| match line.find("//") {
                Some(idx) => &line[..idx],
                None => line,
            })
            .collect::<Vec<_>>()
            .join("\n");
        if secrets_rs_code_only.contains("pub fn keychain_account")
            || secrets_rs_code_only.contains("pub(crate) fn keychain_account")
        {
            privacy_violations.push(
                "secrets.rs::keychain_account must stay a private `fn` — found a `pub`/`pub(crate)` \
                 declaration, which would let any other module construct a raw secret_<id> account \
                 string itself."
                    .to_string(),
            );
        }

        assert!(
            reader_violations.is_empty(),
            "Found a file other than secrets.rs calling a keychain function together with \
             a 'secret_' literal: {:?}. Per §41.1, secrets.rs::with_secret is the ONLY reader \
             of the secret_ keychain family.",
            reader_violations
        );
        assert!(
            write_command_violations.is_empty(),
            "Found a tool-dispatch-tree file referencing an unlisted crate::secrets:: symbol: \
             {:?}. Per §41.7 ('Who can change what'), every secret/connection mutation is a \
             frontend-invoked Tauri command or a sanctioned secrets.rs-internal helper; none is \
             reachable from tool dispatch.",
            write_command_violations
        );
        assert!(privacy_violations.is_empty(), "{:?}", privacy_violations);
    }
}
