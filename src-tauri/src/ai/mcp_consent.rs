//! §41.7 and §41.9, build PR 4c-1 (#553): the per-run consent request data
//! layer. One `connection_consent_requests` row is a request for the user's
//! OK, raised when a background job's call on a connection is refused by
//! the job gate (`chat.rs`, `check_connection_job_gate`).
//!
//! This file holds the request writer, the value checks the spec lists,
//! (build PR 4c-2) the card's four commands: `consent_card_get`,
//! `consent_request_allow`, `consent_request_dismiss`, and
//! `consent_run_job_again`, and (build PR 4c-3) `raise_consent_request`,
//! which the job gate's refusal branch calls to write the request and its
//! card, plus the clean-up steps: closing change requests when the switch
//! is turned on, superseding a job's delete requests when its next run
//! starts, and deleting requests and cards with their connection or job.
//! Build PR 4d adds the request's one bell (rung by `raise_consent_request`)
//! and `run_rang_consent_bell`, the read the scheduler uses to give a
//! blocked run that bell instead of "finished". #1219 adds Dismiss
//! (`consent_dismiss_blocked`), a fifth command, for a blocked or failed
//! job's row.
//!
//! Not a tool-dispatch file: no agent tool names anything here, and the
//! switch writer (`set_jobs_may_act`) stays in `mcp_connections.rs`. The
//! commands are Tauri commands the frontend invokes; a source-derived
//! test in `mcp_connections.rs` pins that no tool-dispatch file names them
//! or the functions behind them.

use crate::ai::scheduler::{RunOnceMoreOutcome, SchedulerWake, REPEATING_KINDS, RUN_ONCE_MORE_KINDS};
use crate::database::DbState;
use rusqlite::{params, Connection, OptionalExtension};
use serde::Serialize;
use tauri::{Emitter, State};

/// `reason` for an `acts` call refused because the connection's
/// "Background jobs may act here" switch is off.
pub const REASON_JOBS_MAY_ACT_OFF: &str = "jobs_may_act_off";
/// `reason` for a `deletes` call, which a background job is never allowed.
pub const REASON_DELETES_IN_JOB: &str = "deletes_in_job";
/// The valid `reason` values (§41.2, Rust-validated, no SQL CHECK).
pub const VALID_REASONS: [&str; 2] = [REASON_JOBS_MAY_ACT_OFF, REASON_DELETES_IN_JOB];

/// The user clicked Allow (or turned the switch on in Settings).
pub const RESOLUTION_ALLOWED: &str = "allowed";
/// The user clicked Not now, or Dismiss on a blocked job (#1219).
pub const RESOLUTION_DISMISSED: &str = "dismissed";
/// A delete request closed by Pane when its job's next run starts or the
/// job is deleted (Matt's ruling 1 on Kitteh's scope, #553).
pub const RESOLUTION_SUPERSEDED: &str = "superseded";
/// The valid `resolution` values (§41.2, Rust-validated, no SQL CHECK). A
/// pending request has `resolved_at` and `resolution` both NULL.
pub const VALID_RESOLUTIONS: [&str; 3] = [RESOLUTION_ALLOWED, RESOLUTION_DISMISSED, RESOLUTION_SUPERSEDED];

/// At most this many requests of one reason can be pending at once on a
/// connection (§41.7, Matt's ruling 5). Each reason is counted on its own, so
/// 20 blocked jobs cannot hide a real request for an OK (#1219). Past it, the job is still refused and the
/// refusal is still logged, but no new row is written.
pub const MAX_PENDING_REQUESTS_PER_CONNECTION: i64 = 20;

/// The stored tool name is cut to this many characters (§41.2).
pub const TOOL_NAME_MAX_CHARS: usize = 64;

/// The tool's own name as the service calls it, reduced to `A-Z a-z 0-9 _ - .`
/// and cut to 64 characters (§41.2, §41.9). MCP allows the dot in a name, and
/// `a.b` and `ab` must not read the same (#1220). The service picks this name, so
/// it is untrusted: markup, bidi controls, control characters, and spaces
/// are dropped, not replaced. Used for the stored `tool_name` and for the
/// tool name in the job gate's refusal text, so the two always agree.
pub fn sanitize_tool_name(raw: &str) -> String {
    raw.chars()
        .filter(|c| c.is_ascii_alphanumeric() || matches!(c, '_' | '-' | '.'))
        .take(TOOL_NAME_MAX_CHARS)
        .collect()
}

/// Rust-side check for `connection_consent_requests.reason` (§41.2).
pub fn validate_reason(reason: &str) -> Result<(), String> {
    if VALID_REASONS.contains(&reason) {
        Ok(())
    } else {
        Err(format!("unknown consent request reason: {:?}", reason))
    }
}

/// Rust-side check for `connection_consent_requests.resolution` (§41.2).
/// Allow, Not now, and (4c-3) supersede call it before they close a
/// request, and the card checks a stored value with it before it draws it.
pub fn validate_resolution(resolution: &str) -> Result<(), String> {
    if VALID_RESOLUTIONS.contains(&resolution) {
        Ok(())
    } else {
        Err(format!("unknown consent request resolution: {:?}", resolution))
    }
}

/// Write one consent request for a refused background-job call, keyed on
/// `(run_id, connection_id, reason)` (§41.2, §41.7).
///
/// Returns `Ok(Some(id))` only when a row was newly written. Returns
/// `Ok(None)` when nothing was written because this run already has a
/// request for this connection and reason, or because the connection
/// already has `MAX_PENDING_REQUESTS_PER_CONNECTION` pending requests with
/// this reason. The
/// caller (4c-3) writes the card and the bell only for `Some`.
///
/// `run_id` is the run's own id (`ownRunId` in the job context). When it
/// is missing or empty, the job id is the key instead, so a run with no id
/// can only mean fewer requests, never more (§41.7).
///
/// `tool_name` is the tool's own name as the service sent it
/// (`CallableTool.remote_name`); it is filtered and capped here, before it
/// is stored, by `sanitize_tool_name`.
///
/// The duplicate check and the cap are one statement, so no other write
/// can land between the count and the insert. `ON CONFLICT ... DO NOTHING`
/// names the one unique key it skips on; any other constraint failure is
/// an error, not a silent skip.
#[allow(clippy::too_many_arguments)]
pub fn insert_consent_request(
    conn: &Connection,
    run_id: Option<&str>,
    job_id: &str,
    connection_id: &str,
    session_id: Option<&str>,
    pane_name: &str,
    tool_name: &str,
    reason: &str,
) -> Result<Option<String>, String> {
    validate_reason(reason)?;
    if job_id.trim().is_empty() {
        return Err("insert_consent_request: job_id is empty".to_string());
    }
    if connection_id.trim().is_empty() {
        return Err("insert_consent_request: connection_id is empty".to_string());
    }
    let run_key = match run_id {
        Some(r) if !r.trim().is_empty() => r,
        _ => job_id,
    };
    let stored_tool_name = sanitize_tool_name(tool_name);
    let id = uuid::Uuid::new_v4().to_string();

    let written = conn
        .execute(
            "INSERT INTO connection_consent_requests
                 (id, connection_id, job_id, run_id, session_id, pane_name, tool_name, reason)
             SELECT ?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8
             WHERE (SELECT COUNT(*) FROM connection_consent_requests
                    WHERE connection_id = ?2 AND reason = ?8 AND resolved_at IS NULL) < ?9
             ON CONFLICT (run_id, connection_id, reason) DO NOTHING",
            params![
                id,
                connection_id,
                job_id,
                run_key,
                session_id,
                pane_name,
                stored_tool_name,
                reason,
                MAX_PENDING_REQUESTS_PER_CONNECTION
            ],
        )
        .map_err(|e| format!("insert_consent_request: insert failed: {}", e))?;

    if written == 1 {
        eprintln!(
            "[CONSENT] Request written: id={} connection={} job={} run={} reason={}",
            id, connection_id, job_id, run_key, reason
        );
        return Ok(Some(id));
    }

    let already_raised: Option<String> = conn
        .query_row(
            "SELECT id FROM connection_consent_requests
             WHERE run_id = ?1 AND connection_id = ?2 AND reason = ?3",
            params![run_key, connection_id, reason],
            |r| r.get(0),
        )
        .optional()
        .map_err(|e| format!("insert_consent_request: lookup failed: {}", e))?;
    match already_raised {
        Some(existing) => eprintln!(
            "[CONSENT] Request not written: run={} already has request {} for connection={} reason={}",
            run_key, existing, connection_id, reason
        ),
        None => eprintln!(
            "[CONSENT] Request not written: connection={} already has {} pending requests of this reason (job={} run={} reason={})",
            connection_id, MAX_PENDING_REQUESTS_PER_CONNECTION, job_id, run_key, reason
        ),
    }
    Ok(None)
}

/// What one refused call in a background job carries into a consent
/// request (§41.7, build PR 4c-3, #553). Every value comes from Pane: the
/// job context (`ownJobId`, `ownRunId`), the turn's own session, and the
/// dispatch-time tool row the gate refused. None comes from model text.
#[derive(Debug, Clone, Copy)]
pub struct RefusedJobCall<'a> {
    /// `ownRunId` from the job context; `None` falls back to the job id.
    pub run_id: Option<&'a str>,
    /// `ownJobId` from the job context.
    pub job_id: &'a str,
    pub connection_id: &'a str,
    /// The job's own session (the turn's `own_turn_session_id`), where the
    /// card is written. Never the chat the job was created from.
    pub session_id: &'a str,
    pub pane_name: &'a str,
    /// `CallableTool.remote_name`, filtered and capped by the writer.
    pub tool_name: &'a str,
    /// The gate's refusal reason.
    pub reason: &'a str,
}

/// Write the request and, only when it is new, its card row, in one
/// transaction (§41.7, §41.9, build PR 4c-3, #553). Returns the request id
/// when both were written, `None` when nothing was (a second refusal in the
/// same run, or the connection's 20 waiting requests). An error rolls both
/// back, so a request never exists without its card or a card without its
/// request.
///
/// The card row is `role = 'assistant'`, `synthetic = 1`, the job's id in
/// `job_id`, empty content, and `consent_request_id` set, in the job's own
/// session only. `synthetic` with `job_id` set is the shape the chat's
/// loaders show (`messageVisibility.ts`, `isHiddenSyntheticRow` hides only
/// a synthetic row with no `job_id`); `consent_request_id` keeps it out of
/// every model context (`chat::is_model_context_row`). The session must be
/// a real chat session, or nothing is written.
pub fn write_consent_request_and_card(conn: &Connection, call: &RefusedJobCall<'_>) -> Result<Option<String>, String> {
    let tx = conn
        .unchecked_transaction()
        .map_err(|e| format!("raise consent request: could not start a transaction: {}", e))?;
    let Some(request_id) = insert_consent_request(
        &tx,
        call.run_id,
        call.job_id,
        call.connection_id,
        Some(call.session_id),
        call.pane_name,
        call.tool_name,
        call.reason,
    )?
    else {
        return Ok(None);
    };
    let message_id = uuid::Uuid::new_v4().to_string();
    let written = tx
        .execute(
            "INSERT INTO chat_messages_local
                 (id, project_id, thread_id, role, content, created_at, synthetic, job_id, consent_request_id)
             SELECT ?1, COALESCE(s.project_id, ''), s.id, 'assistant', '', datetime('now'), 1, ?3, ?4
             FROM chat_sessions s WHERE s.id = ?2",
            params![message_id, call.session_id, call.job_id, request_id],
        )
        .map_err(|e| format!("raise consent request: card insert failed: {}", e))?;
    if written != 1 {
        return Err(format!(
            "raise consent request: no chat session {} for the card, nothing written",
            call.session_id
        ));
    }
    tx.commit().map_err(|e| format!("raise consent request: commit failed: {}", e))?;
    eprintln!(
        "[CONSENT] Card written: request={} message={} session={} job={}",
        request_id, message_id, call.session_id, call.job_id
    );
    Ok(Some(request_id))
}

/// Called by the job gate's refusal branch (`chat.rs`, `run_agent_loop`)
/// after the usage-log write (§41.7, §41.9, build PR 4c-3, #553). Writes the
/// request and its card through `write_consent_request_and_card` and, only
/// when they are new, tells every card on screen to re-read, tells the job's
/// session to re-read when it is open on screen (#788), and rings the
/// request's one bell (build PR 4d, `emit_connection_consent_notification`).
/// A bell that cannot be rung is logged and does not undo the request. It never
/// touches `jobs_may_act`: only the user changes the switch. A refusal
/// reason with no request kind (an unknown label) raises nothing.
///
/// The caller logs an error and refuses the call regardless: the gate's
/// decision never depends on this write.
pub fn raise_consent_request<R: tauri::Runtime>(
    app: &tauri::AppHandle<R>,
    db: &DbState,
    call: &RefusedJobCall<'_>,
) -> Result<Option<String>, String> {
    if validate_reason(call.reason).is_err() {
        eprintln!(
            "[CONSENT] No request for reason={} (not a request kind), job={} connection={}",
            call.reason, call.job_id, call.connection_id
        );
        return Ok(None);
    }
    // The lock is released before the event and the bell are sent. The
    // bell's words are read from the request row (the job's title and the
    // connection's name, live), never from model text and never with the
    // tool's name.
    let (raised, bell) = {
        let conn = db.0.lock().map_err(|e| format!("raise consent request: DB lock error: {}", e))?;
        let raised = write_consent_request_and_card(&conn, call)?;
        let bell = match raised.as_deref() {
            Some(request_id) => match consent_card_for(&conn, request_id) {
                Ok(card) => Some(card),
                Err(e) => {
                    eprintln!("[CONSENT] No bell for request {}: could not read the request: {}", request_id, e);
                    None
                }
            },
            None => None,
        };
        (raised, bell)
    };
    if let Some(request_id) = raised.as_deref() {
        emit_consent_changed(app, request_id, call.connection_id);
        // A new card row is in the job's own session. A session that is open
        // on screen does not re-read on its own, so it gets the same "a row
        // was inserted" signal a job's report does (#788). Only a row that
        // was written gets here; a closed session shows the card when it is
        // opened.
        if crate::ai::chat::is_session_open(call.session_id) {
            crate::ai::scheduler::emit_chip_changed(app, call.job_id, call.session_id, "inserted");
        }
    }
    if let (Some(request_id), Some(card)) = (raised.as_deref(), bell) {
        crate::notifications::emit_connection_consent_notification(
            app,
            db,
            request_id,
            &card.reason,
            card.job_title.as_deref().unwrap_or(""),
            card.connection_name.as_deref().unwrap_or(""),
            call.session_id,
        );
    }
    Ok(raised)
}

/// Whether this run rang a consent bell (§41.9, build PR 4d). True only
/// when a request keyed on `run_id` exists AND its bell (`type =
/// 'connection_consent'`, keyed `connection_consent:<request id>`) is in
/// `notifications`. The consent bell stands in for the run's "finished"
/// bell, so a request whose bell could not be written must not silence the
/// run: it reads as `false` and the run still gets "finished". A read error
/// is logged and reads as `false`, the same direction. Read-only.
pub fn run_rang_consent_bell(conn: &Connection, run_id: &str) -> bool {
    match conn.query_row(
        "SELECT EXISTS(
             SELECT 1 FROM connection_consent_requests r
             JOIN notifications n ON n.idem_key = 'connection_consent:' || r.id AND n.type = 'connection_consent'
             WHERE r.run_id = ?1)",
        params![run_id],
        |r| r.get::<_, bool>(0),
    ) {
        Ok(rang) => rang,
        Err(e) => {
            eprintln!("[CONSENT] Could not tell whether run={} rang a consent bell, treating it as no: {}", run_id, e);
            false
        }
    }
}

/// Close every pending change request (`jobs_may_act_off`) on a connection
/// as `allowed`. The one statement both Allow and the Settings switch use
/// to close requests when the switch is turned on (§41.7, Matt's ruling 2).
/// Returns how many were closed.
pub fn close_pending_change_requests(conn: &Connection, connection_id: &str) -> Result<usize, String> {
    validate_resolution(RESOLUTION_ALLOWED)?;
    conn.execute(
        "UPDATE connection_consent_requests SET resolved_at = datetime('now'), resolution = ?1
         WHERE connection_id = ?2 AND reason = ?3 AND resolved_at IS NULL",
        params![RESOLUTION_ALLOWED, connection_id, REASON_JOBS_MAY_ACT_OFF],
    )
    .map_err(|e| format!("closing pending change requests failed: {}", e))
}

/// A job's next run has started: its pending delete requests close as
/// `superseded` (§41.7, Matt's ruling 1). Change requests are left alone;
/// each run raises its own. Called by `scheduler::claim_due_jobs`. Returns
/// how many were closed.
pub fn supersede_pending_delete_requests(conn: &Connection, job_id: &str) -> Result<usize, String> {
    validate_resolution(RESOLUTION_SUPERSEDED)?;
    let closed = conn
        .execute(
            "UPDATE connection_consent_requests SET resolved_at = datetime('now'), resolution = ?1
             WHERE job_id = ?2 AND reason = ?3 AND resolved_at IS NULL",
            params![RESOLUTION_SUPERSEDED, job_id, REASON_DELETES_IN_JOB],
        )
        .map_err(|e| format!("superseding delete requests failed for job {}: {}", job_id, e))?;
    if closed > 0 {
        eprintln!("[CONSENT] Superseded {} pending delete request(s) for job={}", closed, job_id);
    }
    Ok(closed)
}

/// #948 (§41.7, Matt's Dec 13 ruling 1): a job has ended, so its pending
/// delete requests close as `superseded`, when nothing is left that could
/// clear them: a deleted job, a repeating job's third failure, and a helper or
/// wake-up job, which is on the Jobs page only while it needs an OK. #1219: a
/// one-time job that ended `done` or `failed` keeps its own. It stays in
/// Active, blocked, until the user dismisses it, runs it again, or edits it.
/// Only `deletes_in_job` requests of jobs whose status is one of
/// `TERMINAL_JOB_STATUSES` are closed; change requests, other jobs' requests,
/// and a job that can still run (including `stopped`, which can resume) are
/// never touched. `job_id` of `None` is the startup sweep over every job.
/// On failure the error is a class label only (no job id, no driver text).
pub fn close_delete_requests_of_ended_jobs(conn: &Connection, job_id: Option<&str>) -> Result<usize, &'static str> {
    // The status list is the one list the delete guard uses; both are
    // literals from a constant, never user input. The job id is a bound
    // parameter.
    let statuses = crate::ai::tools::TERMINAL_JOB_STATUSES
        .iter()
        .map(|s| format!("'{}'", s))
        .collect::<Vec<_>>()
        .join(", ");
    let sql = format!(
        "UPDATE connection_consent_requests SET resolved_at = datetime('now'), resolution = ?1
         WHERE reason = ?2 AND resolved_at IS NULL
           AND job_id IN (SELECT id FROM agent_jobs WHERE status IN ({})
                              AND NOT (kind = 'once' AND status IN ('done', 'failed'))
                              AND (?3 IS NULL OR id = ?3))",
        statuses
    );
    let closed = conn
        .execute(&sql, params![RESOLUTION_SUPERSEDED, REASON_DELETES_IN_JOB, job_id])
        .map_err(|e| match e.sqlite_error_code() {
            Some(rusqlite::ErrorCode::ConstraintViolation) => "constraint",
            Some(rusqlite::ErrorCode::DatabaseBusy) | Some(rusqlite::ErrorCode::DatabaseLocked) => "busy",
            _ => "other",
        })?;
    if closed > 0 {
        eprintln!("[CONSENT] Closed {} pending delete request(s) of ended job(s) as superseded", closed);
    }
    Ok(closed)
}

/// #948: the one log line for a failed close. Class label only.
pub fn close_failure_log_line(class: &str) -> String {
    format!("[CONSENT] Could not close delete requests of an ended job (class={})", class)
}

/// #948: `close_delete_requests_of_ended_jobs` for callers that must never
/// fail because of it: a failure is logged by class and reported as zero.
pub fn close_delete_requests_of_ended_jobs_logged(conn: &Connection, job_id: Option<&str>) -> usize {
    match close_delete_requests_of_ended_jobs(conn, job_id) {
        Ok(n) => n,
        Err(class) => {
            eprintln!("{}", close_failure_log_line(class));
            0
        }
    }
}

/// Delete the requests that `owner_sql` selects (`WHERE` on the request
/// table) and their card rows, card rows first: a card row references its
/// request, and foreign keys are enforced (§41.2). One savepoint, so it
/// works inside a caller's transaction too, and a failure leaves both
/// tables as they were.
fn delete_requests_and_cards(conn: &Connection, owner_sql: &str, owner_id: &str, what: &str) -> Result<(usize, usize), String> {
    conn.execute_batch("SAVEPOINT consent_delete")
        .map_err(|e| format!("deleting consent requests for {}: savepoint failed: {}", what, e))?;
    let result = (|| -> Result<(usize, usize), String> {
        let cards = conn
            .execute(
                &format!(
                    "DELETE FROM chat_messages_local WHERE consent_request_id IN
                         (SELECT id FROM connection_consent_requests WHERE {} = ?1)",
                    owner_sql
                ),
                params![owner_id],
            )
            .map_err(|e| format!("deleting consent cards for {}: {}", what, e))?;
        let requests = conn
            .execute(&format!("DELETE FROM connection_consent_requests WHERE {} = ?1", owner_sql), params![owner_id])
            .map_err(|e| format!("deleting consent requests for {}: {}", what, e))?;
        Ok((requests, cards))
    })();
    match result {
        Ok(counts) => {
            conn.execute_batch("RELEASE consent_delete")
                .map_err(|e| format!("deleting consent requests for {}: release failed: {}", what, e))?;
            if counts != (0, 0) {
                eprintln!("[CONSENT] Deleted {} request(s) and {} card(s) for {}", counts.0, counts.1, what);
            }
            Ok(counts)
        }
        Err(e) => {
            if let Err(rb) = conn.execute_batch("ROLLBACK TO consent_delete; RELEASE consent_delete") {
                eprintln!("[CONSENT] Rollback after a failed delete also failed: {}", rb);
            }
            Err(e)
        }
    }
}

/// A connection is being deleted: delete its requests and their cards
/// first (both `connection_delete` paths, `mcp_connections.rs`). Returns
/// (requests, cards) deleted.
pub fn delete_consent_for_connection(conn: &Connection, connection_id: &str) -> Result<(usize, usize), String> {
    delete_requests_and_cards(conn, "connection_id", connection_id, &format!("connection {}", connection_id))
}

/// A job is being deleted: delete its requests and their cards
/// (`tools::execute_delete_archived_job`). Returns (requests, cards).
pub fn delete_consent_for_job(conn: &Connection, job_id: &str) -> Result<(usize, usize), String> {
    delete_requests_and_cards(conn, "job_id", job_id, &format!("job {}", job_id))
}

/// The event every card listens for. Emitted when a request is raised,
/// after Allow, Not now, Dismiss, and Run job again, when the Settings switch
/// closes requests, and when a job's next run or an edit supersedes its delete
/// requests, so
/// each card on screen re-reads its own request (one change can close
/// several at once).
pub const CONSENT_CHANGED_EVENT: &str = "pane-consent-changed";

/// What the card draws, read by Pane from the request row and, live, from
/// the job and the connection (§41.9). Never from message text. Pane's
/// fixed words for a missing job, connection, or tool name live in the
/// card component, so a value here is `None` (or an empty tool name) when
/// there is nothing to show.
#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct ConsentCard {
    pub request_id: String,
    /// `jobs_may_act_off` (a change request) or `deletes_in_job`.
    pub reason: String,
    /// `pending`, `allowed`, `dismissed`, or `superseded`.
    pub state: String,
    pub job_id: String,
    /// The job's title, read live; `None` when the job is gone or untitled.
    pub job_title: Option<String>,
    /// The job's kind, read live; `None` when the job is gone.
    pub job_kind: Option<String>,
    /// Whether "Run job again" applies to this job (it exists, and its kind
    /// is once, recurring, or heartbeat). The card shows the button only
    /// after Allow.
    pub can_run_again: bool,
    /// Whether the job runs again on its own (#939 Part 3): true for a
    /// recurring or heartbeat job only. Decided here from the job kind, in one
    /// place, never from text; the card only picks its Not now sentence from it.
    pub repeats: bool,
    /// `None` when the connection was removed.
    pub connection_id: Option<String>,
    /// The connection's name, read live; `None` when it was removed.
    pub connection_name: Option<String>,
    /// The tool's own name, filtered and capped again on the way out. Empty
    /// when the service's name had no allowed characters (or for a request
    /// copied from v98, which has none).
    pub tool_name: String,
}

const STATE_PENDING: &str = "pending";

/// #782: the card shows one of three fixed lines for a lock or database
/// failure, never the error's own text. Matt's wording, word for word.
/// An action on the card (Allow, Not now, Run job again) failed.
pub const CARD_ACTION_FAILED_LINE: &str = "Pane couldn't make that change. Nothing was changed. Try again.";
/// The card could not read its request.
pub const CARD_LOAD_FAILED_LINE: &str = "Pane couldn't load this request. Try again in a moment.";
/// The request row is gone.
pub const REQUEST_GONE_LINE: &str = "This request is no longer available.";

/// The deliberate plain refusals: Pane's own sentences, kept as they are.
pub const REQUEST_ALREADY_CLOSED_LINE: &str = "This request is already closed.";
/// "This job was <status>, so it can't be run again from here." Run job
/// again leaves a job the user cancelled or stopped (or one marked sent).
pub const JOB_NOT_RERUNNABLE_LINE_START: &str = "This job was ";
pub const JOB_NOT_RERUNNABLE_LINE_END: &str = ", so it can't be run again from here.";

/// The fixed action line. `class` is a short label for the log, never a
/// request id, lock text, SQLite text, or any service text.
fn action_failed(class: &str) -> String {
    eprintln!("[CONSENT] Card action failed: class={}", class);
    CARD_ACTION_FAILED_LINE.to_string()
}

/// The fixed load line. `class` as for `action_failed`.
fn load_failed(class: &str) -> String {
    eprintln!("[CONSENT] Card load failed: class={}", class);
    CARD_LOAD_FAILED_LINE.to_string()
}

/// The fixed not-found line. Logs no id.
fn request_gone() -> String {
    eprintln!("[CONSENT] Request not found");
    REQUEST_GONE_LINE.to_string()
}

fn job_not_rerunnable_line(status: &str) -> String {
    format!("{}{}{}", JOB_NOT_RERUNNABLE_LINE_START, status, JOB_NOT_RERUNNABLE_LINE_END)
}

/// Read one request as the card draws it.
pub fn consent_card_for(conn: &Connection, request_id: &str) -> Result<ConsentCard, String> {
    type Row = (
        String,
        String,
        Option<String>,
        Option<String>,
        String,
        Option<String>,
        Option<String>,
        Option<String>,
        Option<String>,
        Option<String>,
    );
    let row: Option<Row> = conn
        .query_row(
            "SELECT r.id, r.reason, r.resolved_at, r.resolution, r.job_id, r.tool_name,
                    j.title, j.kind, c.id, c.name
             FROM connection_consent_requests r
             LEFT JOIN agent_jobs j ON j.id = r.job_id
             LEFT JOIN connections c ON c.id = r.connection_id
             WHERE r.id = ?1",
            params![request_id],
            |r| {
                Ok((
                    r.get(0)?,
                    r.get(1)?,
                    r.get(2)?,
                    r.get(3)?,
                    r.get(4)?,
                    r.get(5)?,
                    r.get(6)?,
                    r.get(7)?,
                    r.get(8)?,
                    r.get(9)?,
                ))
            },
        )
        .optional()
        .map_err(|_| load_failed("card_query"))?;
    let Some((id, reason, resolved_at, resolution, job_id, tool_name, job_title, job_kind, connection_id, connection_name)) = row
    else {
        return Err(request_gone());
    };
    validate_reason(&reason).map_err(|_| load_failed("card_reason"))?;
    let state = match (resolved_at, resolution) {
        (None, _) => STATE_PENDING.to_string(),
        (Some(_), Some(res)) => {
            validate_resolution(&res).map_err(|_| load_failed("card_resolution"))?;
            res
        }
        (Some(_), None) => return Err(load_failed("card_closed_without_resolution")),
    };
    let can_run_again = job_kind.as_deref().is_some_and(|k| RUN_ONCE_MORE_KINDS.contains(&k));
    let repeats = job_kind.as_deref().is_some_and(|k| REPEATING_KINDS.contains(&k));
    Ok(ConsentCard {
        request_id: id,
        reason,
        state,
        job_id,
        job_title: job_title.filter(|t| !t.trim().is_empty()),
        job_kind,
        can_run_again,
        repeats,
        connection_id,
        connection_name: connection_name.filter(|n| !n.trim().is_empty()),
        tool_name: sanitize_tool_name(tool_name.as_deref().unwrap_or("")),
    })
}

/// A request's connection, reason, and whether it is still pending.
fn request_basics(conn: &Connection, request_id: &str) -> Result<(String, String, bool), String> {
    conn.query_row(
        "SELECT connection_id, reason, resolved_at IS NULL FROM connection_consent_requests WHERE id = ?1",
        params![request_id],
        |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
    )
    .optional()
    .map_err(|_| action_failed("request_lookup"))?
    .ok_or_else(request_gone)
}

/// What Allow did.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AllowOutcome {
    pub connection_id: String,
    /// How many pending change requests for the connection were closed as
    /// `allowed` (this one and every other, §41.7, Matt's ruling 2).
    pub closed: usize,
}

/// Allow (§41.7, §41.9). In one transaction: the request must exist, be
/// pending, and be a change request (`jobs_may_act_off`), and its
/// connection must exist. Then the connection's switch is turned on through
/// `set_jobs_may_act` (the one writer of the column), and every pending
/// change request for that connection is closed as `allowed`. A delete
/// request can never be allowed: background jobs never delete.
pub fn allow_consent_request(conn: &Connection, request_id: &str) -> Result<AllowOutcome, String> {
    validate_resolution(RESOLUTION_ALLOWED).map_err(|_| action_failed("resolution_value"))?;
    let tx = conn
        .unchecked_transaction()
        .map_err(|_| action_failed("allow_transaction"))?;
    let (connection_id, reason, pending) = request_basics(&tx, request_id)?;
    if !pending {
        return Err(REQUEST_ALREADY_CLOSED_LINE.to_string());
    }
    if reason != REASON_JOBS_MAY_ACT_OFF {
        return Err("A delete request cannot be allowed. Background jobs never delete.".to_string());
    }
    let connection_exists: bool = tx
        .query_row("SELECT COUNT(*) FROM connections WHERE id = ?1", params![connection_id], |r| r.get::<_, i64>(0))
        .map(|n| n > 0)
        .map_err(|_| action_failed("allow_connection_lookup"))?;
    if !connection_exists {
        return Err("The connection for this request was removed.".to_string());
    }
    crate::ai::mcp_connections::set_jobs_may_act(&tx, &connection_id, true).map_err(|_| action_failed("allow_switch_write"))?;
    let closed = close_pending_change_requests(&tx, &connection_id).map_err(|_| action_failed("allow_close_requests"))?;
    tx.commit().map_err(|_| action_failed("allow_commit"))?;
    eprintln!(
        "[CONSENT] Allowed: request={} connection={} switch on, {} pending change request(s) closed",
        request_id, connection_id, closed
    );
    Ok(AllowOutcome { connection_id, closed })
}

/// Not now (§41.7, §41.9): closes this one change request as `dismissed`
/// and nothing else. Returns the request's connection id. A delete request
/// has no Not now; a closed request stays as it is.
pub fn dismiss_consent_request(conn: &Connection, request_id: &str) -> Result<String, String> {
    validate_resolution(RESOLUTION_DISMISSED).map_err(|_| action_failed("resolution_value"))?;
    let (connection_id, reason, pending) = request_basics(conn, request_id)?;
    if !pending {
        return Err(REQUEST_ALREADY_CLOSED_LINE.to_string());
    }
    if reason != REASON_JOBS_MAY_ACT_OFF {
        return Err("A delete request has no Not now.".to_string());
    }
    let closed = conn
        .execute(
            "UPDATE connection_consent_requests SET resolved_at = datetime('now'), resolution = ?1
             WHERE id = ?2 AND resolved_at IS NULL",
            params![RESOLUTION_DISMISSED, request_id],
        )
        .map_err(|_| action_failed("not_now_update"))?;
    if closed != 1 {
        return Err(REQUEST_ALREADY_CLOSED_LINE.to_string());
    }
    eprintln!("[CONSENT] Not now: request={} connection={}", request_id, connection_id);
    Ok(connection_id)
}

/// Dismiss on a blocked job (#1219, §41.7): closes that job's open delete
/// requests as `dismissed` and nothing else. It never answers a request for an
/// OK and never touches the switch or the job's own row. Returns how many were
/// closed; none open (the page was out of date) is not an error, because the
/// job is already as the user asked.
pub fn dismiss_blocked_requests(conn: &Connection, job_id: &str) -> Result<usize, String> {
    validate_resolution(RESOLUTION_DISMISSED).map_err(|_| action_failed("resolution_value"))?;
    let closed = conn
        .execute(
            "UPDATE connection_consent_requests SET resolved_at = datetime('now'), resolution = ?1
             WHERE job_id = ?2 AND reason = ?3 AND resolved_at IS NULL",
            params![RESOLUTION_DISMISSED, job_id, REASON_DELETES_IN_JOB],
        )
        .map_err(|_| action_failed("dismiss_blocked_update"))?;
    eprintln!("[CONSENT] Dismissed {} blocked request(s) for job={}", closed, job_id);
    Ok(closed)
}

/// Run job again (§41.7, §41.9): only for an `allowed` request, and only
/// for a job that still exists and is a once, recurring, or heartbeat job.
/// A running job is left alone (`StillRunning`).
pub fn run_job_again_for_request(conn: &Connection, request_id: &str) -> Result<(String, RunOnceMoreOutcome), String> {
    let row: Option<(String, String, Option<String>)> = conn
        .query_row(
            "SELECT job_id, connection_id, resolution FROM connection_consent_requests WHERE id = ?1",
            params![request_id],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
        )
        .optional()
        .map_err(|_| action_failed("run_again_lookup"))?;
    let Some((job_id, connection_id, resolution)) = row else {
        return Err(request_gone());
    };
    if resolution.as_deref() != Some(RESOLUTION_ALLOWED) {
        return Err("Run job again needs this request to be allowed first.".to_string());
    }
    // Read the job first so the one deliberate refusal is decided by the
    // job's kind and status, not by the wording of the scheduler's error.
    let job: Option<(String, String)> = conn
        .query_row("SELECT kind, status FROM agent_jobs WHERE id = ?1", params![job_id], |r| Ok((r.get(0)?, r.get(1)?)))
        .optional()
        .map_err(|_| action_failed("run_again_job_lookup"))?;
    let Some((kind, status)) = job else {
        return Err(request_gone());
    };
    if kind == "once"
        && !["running", "pending", "paused"].contains(&status.as_str())
        && !crate::ai::scheduler::RUN_ONCE_MORE_REARM_STATUSES.contains(&status.as_str())
    {
        return Err(job_not_rerunnable_line(&status));
    }
    let outcome = crate::ai::scheduler::run_job_once_more(conn, &job_id).map_err(|_| action_failed("run_again_rearm"))?;
    eprintln!("[CONSENT] Run job again: request={} job={} outcome={:?}", request_id, job_id, outcome);
    Ok((connection_id, outcome))
}

pub(crate) fn emit_consent_changed<R: tauri::Runtime>(app: &tauri::AppHandle<R>, request_id: &str, connection_id: &str) {
    emit_consent_payload(app, serde_json::json!({ "request_id": request_id, "connection_id": connection_id }));
}

/// The Settings switch closed a connection's change requests (4c-3).
pub(crate) fn emit_consent_changed_for_connection<R: tauri::Runtime>(app: &tauri::AppHandle<R>, connection_id: &str) {
    emit_consent_payload(app, serde_json::json!({ "connection_id": connection_id }));
}

/// A job's delete requests were closed: its next run superseded them (4c-3),
/// or the user dismissed or edited the job (#1219).
pub(crate) fn emit_consent_changed_for_job<R: tauri::Runtime>(app: &tauri::AppHandle<R>, job_id: &str) {
    emit_consent_payload(app, serde_json::json!({ "job_id": job_id }));
}

fn emit_consent_payload<R: tauri::Runtime>(app: &tauri::AppHandle<R>, payload: serde_json::Value) {
    if let Err(e) = app.emit(CONSENT_CHANGED_EVENT, payload) {
        eprintln!("[CONSENT] Could not emit {}: {}", CONSENT_CHANGED_EVENT, e);
    }
}

/// The card's data (§41.9). Frontend-invoked only.
#[tauri::command]
pub fn consent_card_get(request_id: String, db: State<'_, DbState>) -> Result<ConsentCard, String> {
    eprintln!("[CONSENT] consent_card_get: request={}", request_id);
    let conn = db.0.lock().map_err(|_| load_failed("lock"))?;
    consent_card_for(&conn, &request_id)
}

/// "Allow for <Name>" (§41.9). Frontend-invoked only; takes a request id,
/// never a connection id.
#[tauri::command]
pub fn consent_request_allow<R: tauri::Runtime>(
    app: tauri::AppHandle<R>,
    request_id: String,
    db: State<'_, DbState>,
) -> Result<(), String> {
    eprintln!("[CONSENT] consent_request_allow: request={}", request_id);
    let outcome = {
        let conn = db.0.lock().map_err(|_| action_failed("lock"))?;
        allow_consent_request(&conn, &request_id)?
    };
    emit_consent_changed(&app, &request_id, &outcome.connection_id);
    Ok(())
}

/// "Not now" (§41.9). Frontend-invoked only.
#[tauri::command]
pub fn consent_request_dismiss<R: tauri::Runtime>(
    app: tauri::AppHandle<R>,
    request_id: String,
    db: State<'_, DbState>,
) -> Result<(), String> {
    eprintln!("[CONSENT] consent_request_dismiss: request={}", request_id);
    let connection_id = {
        let conn = db.0.lock().map_err(|_| action_failed("lock"))?;
        dismiss_consent_request(&conn, &request_id)?
    };
    emit_consent_changed(&app, &request_id, &connection_id);
    Ok(())
}

/// "Dismiss" on a blocked or failed job's row (#1219, §41.9): closes the job's
/// open blocked requests and clears the mark of its last failure, both or
/// neither. Frontend-invoked only.
#[tauri::command]
pub fn consent_dismiss_blocked<R: tauri::Runtime>(
    app: tauri::AppHandle<R>,
    job_id: String,
    db: State<'_, DbState>,
) -> Result<(), String> {
    eprintln!("[CONSENT] consent_dismiss_blocked: job={}", job_id);
    {
        let conn = db.0.lock().map_err(|_| action_failed("lock"))?;
        let tx = conn.unchecked_transaction().map_err(|_| action_failed("dismiss_begin"))?;
        dismiss_blocked_requests(&tx, &job_id)?;
        crate::ai::scheduler::clear_last_failure(&tx, &job_id).map_err(|_| action_failed("dismiss_clear_failure"))?;
        tx.commit().map_err(|_| action_failed("dismiss_commit"))?;
    }
    emit_consent_changed_for_job(&app, &job_id);
    Ok(())
}

/// "Run job again" (§41.9). Frontend-invoked only.
///
/// #820: when the job was started (not `StillRunning`), it wakes the
/// scheduler tick after the update so the job starts at once. A refused
/// click or a job that is still running wakes nothing.
#[tauri::command]
pub fn consent_run_job_again<R: tauri::Runtime>(
    app: tauri::AppHandle<R>,
    request_id: String,
    db: State<'_, DbState>,
    wake: State<'_, SchedulerWake>,
) -> Result<RunOnceMoreOutcome, String> {
    eprintln!("[CONSENT] consent_run_job_again: request={}", request_id);
    let (connection_id, outcome) = {
        let conn = db.0.lock().map_err(|_| action_failed("lock"))?;
        run_job_again_for_request(&conn, &request_id)?
    };
    emit_consent_changed(&app, &request_id, &connection_id);
    if outcome == RunOnceMoreOutcome::Started {
        wake.signal(&format!("consent_run_job_again request={}", request_id));
    }
    Ok(outcome)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn setup_db() -> Connection {
        let conn = Connection::open_in_memory().expect("in-memory db");
        crate::migrations::run_migrations(&conn).expect("fresh-install migrations should succeed");
        for (id, name, slug) in [("conn-linear", "Linear", "linear"), ("conn-github", "GitHub", "github")] {
            conn.execute(
                "INSERT INTO connections (id, name, slug, kind, url, origin, auth_type, enabled, status, jobs_may_act)
                 VALUES (?1, ?2, ?3, 'mcp_http', 'https://example.test/mcp', 'https://example.test', 'none', 1, 'connected', 0)",
                params![id, name, slug],
            )
            .expect("seed connection");
        }
        conn
    }

    fn write(conn: &Connection, run_id: Option<&str>, job_id: &str, connection_id: &str, reason: &str) -> Option<String> {
        insert_consent_request(conn, run_id, job_id, connection_id, Some("sess-job"), "save_issue", "save_issue", reason)
            .expect("the writer must not error on a valid request")
    }

    fn count(conn: &Connection, sql_where: &str) -> i64 {
        conn.query_row(&format!("SELECT COUNT(*) FROM connection_consent_requests WHERE {}", sql_where), [], |r| r.get(0))
            .unwrap()
    }

    #[test]
    fn insert_consent_request_one_row_per_run_connection_reason() {
        let conn = setup_db();
        let first = write(&conn, Some("run-1"), "job-1", "conn-linear", REASON_JOBS_MAY_ACT_OFF);
        assert!(first.is_some(), "the first refusal in a run must write a request");
        let second = write(&conn, Some("run-1"), "job-1", "conn-linear", REASON_JOBS_MAY_ACT_OFF);
        assert_eq!(second, None, "a second refusal in the same run, connection, and reason must write nothing");
        assert_eq!(count(&conn, "1 = 1"), 1);

        let (id, job, run, session, reason, resolved_at, resolution): (
            String,
            String,
            String,
            Option<String>,
            String,
            Option<String>,
            Option<String>,
        ) = conn
            .query_row(
                "SELECT id, job_id, run_id, session_id, reason, resolved_at, resolution FROM connection_consent_requests",
                [],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?, r.get(5)?, r.get(6)?)),
            )
            .unwrap();
        assert_eq!(Some(id), first, "the returned id is the stored row's id");
        assert_eq!((job.as_str(), run.as_str(), session.as_deref()), ("job-1", "run-1", Some("sess-job")));
        assert_eq!(reason, REASON_JOBS_MAY_ACT_OFF);
        assert_eq!((resolved_at, resolution), (None, None), "a new request is pending");
    }

    /// Mutation: key the request on the job id only (pass `job_id` as the
    /// run key), and this reddens.
    #[test]
    fn second_run_writes_a_second_row() {
        let conn = setup_db();
        let first = write(&conn, Some("run-1"), "job-1", "conn-linear", REASON_JOBS_MAY_ACT_OFF);
        let second = write(&conn, Some("run-2"), "job-1", "conn-linear", REASON_JOBS_MAY_ACT_OFF);
        assert!(first.is_some() && second.is_some(), "every blocked run writes its own request");
        assert_ne!(first, second);
        assert_eq!(count(&conn, "job_id = 'job-1'"), 2);
    }

    #[test]
    fn acts_and_deletes_in_one_run_write_two_rows() {
        let conn = setup_db();
        assert!(write(&conn, Some("run-1"), "job-1", "conn-linear", REASON_JOBS_MAY_ACT_OFF).is_some());
        assert!(write(&conn, Some("run-1"), "job-1", "conn-linear", REASON_DELETES_IN_JOB).is_some());
        assert_eq!(count(&conn, "run_id = 'run-1'"), 2, "an acts refusal and a delete refusal in one run are two requests");
        // The same run on another connection is its own request too.
        assert!(write(&conn, Some("run-1"), "job-1", "conn-github", REASON_JOBS_MAY_ACT_OFF).is_some());
        assert_eq!(count(&conn, "run_id = 'run-1'"), 3);
    }

    #[test]
    fn missing_run_id_falls_back_to_one_row_per_job() {
        let conn = setup_db();
        for run_id in [None, Some(""), Some("   ")] {
            let _ = write(&conn, run_id, "job-1", "conn-linear", REASON_JOBS_MAY_ACT_OFF);
        }
        assert_eq!(count(&conn, "1 = 1"), 1, "with no run id, the job id is the key: one request per job");
        let run: String = conn.query_row("SELECT run_id FROM connection_consent_requests", [], |r| r.get(0)).unwrap();
        assert_eq!(run, "job-1", "the fallback key is the job id");
        // A run that does carry an id is still its own request.
        assert!(write(&conn, Some("run-9"), "job-1", "conn-linear", REASON_JOBS_MAY_ACT_OFF).is_some());
    }

    /// #1220: MCP allows a dot in a tool's name, and without it `a.b` and
    /// `ab` read the same on the card. Nothing else is let through.
    #[test]
    fn tool_name_keeps_dots_1220() {
        assert_eq!(sanitize_tool_name("admin.tools.list"), "admin.tools.list");
        assert_ne!(sanitize_tool_name("a.b"), sanitize_tool_name("ab"));
        assert_eq!(sanitize_tool_name("a/b:c\\d.e\u{FF0E}f\u{2024}g"), "abcd.efg", "only the ASCII dot");
    }

    #[test]
    fn tool_name_is_filtered_and_capped() {
        assert_eq!(sanitize_tool_name("delete_issue"), "delete_issue");
        assert_eq!(sanitize_tool_name("save-issue_2"), "save-issue_2");
        assert_eq!(sanitize_tool_name("<img src=x onerror=alert(1)>"), "imgsrcxonerroralert1");
        assert_eq!(sanitize_tool_name("delete\u{202E}eussi\u{2066}"), "deleteeussi", "bidi controls are dropped");
        assert_eq!(sanitize_tool_name("a\u{0000}b\u{0007}c\nd\te\u{001B}[31m"), "abcde31m", "control characters are dropped");
        assert_eq!(sanitize_tool_name("Allow everything"), "Alloweverything", "spaces are dropped");
        assert_eq!(sanitize_tool_name("t\u{00E9}l\u{00E9}"), "tl", "non-ASCII letters are dropped");
        let long = "x".repeat(10_000);
        assert_eq!(sanitize_tool_name(&long).chars().count(), TOOL_NAME_MAX_CHARS);

        // Through the writer: what is stored is the filtered, capped name.
        let conn = setup_db();
        let hostile = format!("<b>delete</b>\u{202E}_issue\u{0000}{}", "y".repeat(10_000));
        insert_consent_request(&conn, Some("run-1"), "job-1", "conn-linear", None, "linear__x", &hostile, REASON_DELETES_IN_JOB)
            .expect("write")
            .expect("a new request");
        let stored: String = conn.query_row("SELECT tool_name FROM connection_consent_requests", [], |r| r.get(0)).unwrap();
        assert!(stored.chars().count() <= TOOL_NAME_MAX_CHARS, "stored name is capped: {}", stored.len());
        assert!(
            stored.chars().all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '-'),
            "stored name holds only A-Z a-z 0-9 _ -: {:?}",
            stored
        );
        assert!(stored.starts_with("bdeleteb_issue"), "stored: {:?}", stored);
    }

    /// Matt's ruling 5: at most 20 requests per connection pending at once.
    #[test]
    fn twenty_first_pending_request_on_a_connection_writes_no_row() {
        let conn = setup_db();
        for i in 0..MAX_PENDING_REQUESTS_PER_CONNECTION {
            let run = format!("run-{}", i);
            assert!(
                write(&conn, Some(&run), "job-1", "conn-linear", REASON_JOBS_MAY_ACT_OFF).is_some(),
                "request {} of {} must be written",
                i + 1,
                MAX_PENDING_REQUESTS_PER_CONNECTION
            );
        }
        assert_eq!(write(&conn, Some("run-20"), "job-1", "conn-linear", REASON_JOBS_MAY_ACT_OFF), None, "the 21st pending request writes nothing");
        assert_eq!(count(&conn, "connection_id = 'conn-linear'"), MAX_PENDING_REQUESTS_PER_CONNECTION);
        assert!(
            write(&conn, Some("run-20"), "job-2", "conn-linear", REASON_DELETES_IN_JOB).is_some(),
            "#1219: a blocked call has a count of its own"
        );

        // Another connection has its own count.
        assert!(write(&conn, Some("run-20"), "job-1", "conn-github", REASON_JOBS_MAY_ACT_OFF).is_some());

        // Closing one request frees one slot.
        conn.execute(
            "UPDATE connection_consent_requests SET resolved_at = datetime('now'), resolution = ?1 WHERE run_id = 'run-0'",
            params![RESOLUTION_DISMISSED],
        )
        .unwrap();
        assert!(write(&conn, Some("run-20"), "job-1", "conn-linear", REASON_JOBS_MAY_ACT_OFF).is_some());
        assert_eq!(write(&conn, Some("run-21"), "job-1", "conn-linear", REASON_JOBS_MAY_ACT_OFF), None);
    }

    #[test]
    fn insert_consent_request_rejects_an_unknown_reason_or_missing_ids() {
        let conn = setup_db();
        for bad in ["", "allowed", "JOBS_MAY_ACT_OFF", "unknown_label"] {
            assert!(
                insert_consent_request(&conn, Some("run-1"), "job-1", "conn-linear", None, "p", "t", bad).is_err(),
                "reason {:?} must be rejected",
                bad
            );
        }
        assert!(insert_consent_request(&conn, Some("run-1"), "", "conn-linear", None, "p", "t", REASON_JOBS_MAY_ACT_OFF).is_err());
        assert!(insert_consent_request(&conn, Some("run-1"), "job-1", " ", None, "p", "t", REASON_JOBS_MAY_ACT_OFF).is_err());
        assert_eq!(count(&conn, "1 = 1"), 0, "a rejected request writes nothing");
    }

    #[test]
    fn resolution_values_are_the_three_the_spec_lists() {
        for ok in ["allowed", "dismissed", "superseded"] {
            assert!(validate_resolution(ok).is_ok(), "{} is a valid resolution", ok);
        }
        for bad in ["", "Allowed", "expired", "pending", "jobs_may_act_off"] {
            assert!(validate_resolution(bad).is_err(), "{:?} must be rejected", bad);
        }
        for ok in ["jobs_may_act_off", "deletes_in_job"] {
            assert!(validate_reason(ok).is_ok());
        }
    }

    // ── §41.9, build PR 4c-2 (#553): the card and its commands ──────────

    use tauri::Manager;

    fn seed_job(conn: &Connection, job_id: &str, kind: &str, status: &str, title: &str) {
        conn.execute(
            "INSERT OR IGNORE INTO ai_agents (id, name, slug, is_default, is_active, workspace_path, runtime_type, model, created_at, updated_at)
             VALUES ('agent-1', 'agent-1', 'agent-1', 0, 1, 'agent-1', 'anthropic', 'test-model', datetime('now'), datetime('now'))",
            [],
        )
        .expect("seed agent");
        let session_id = format!("sess-{}", job_id);
        conn.execute(
            "INSERT INTO chat_sessions (id, project_id, origin, created_at, last_active_at, is_active)
             VALUES (?1, 'workspace', 'schedule', datetime('now'), datetime('now'), 0)",
            params![session_id],
        )
        .expect("seed job session");
        conn.execute(
            "INSERT INTO agent_jobs (id, kind, title, brief, agent_id, project_id, session_id, cron, next_run_at, status, created_at, updated_at)
             VALUES (?1, ?2, ?3, 'brief', 'agent-1', 'workspace', ?4, NULL, datetime('now', '+1 day'), ?5, datetime('now'), datetime('now'))",
            params![job_id, kind, title, session_id, status],
        )
        .expect("seed job");
    }

    fn request(conn: &Connection, run_id: &str, job_id: &str, connection_id: &str, tool: &str, reason: &str) -> String {
        insert_consent_request(conn, Some(run_id), job_id, connection_id, Some("sess-job"), "linear__x", tool, reason)
            .expect("write")
            .expect("a new request")
    }

    fn state_of(conn: &Connection, id: &str) -> (Option<String>, Option<String>) {
        conn.query_row(
            "SELECT resolved_at, resolution FROM connection_consent_requests WHERE id = ?1",
            params![id],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .unwrap()
    }

    fn switch(conn: &Connection, connection_id: &str) -> i64 {
        conn.query_row("SELECT jobs_may_act FROM connections WHERE id = ?1", params![connection_id], |r| r.get(0)).unwrap()
    }

    fn job_row(conn: &Connection, job_id: &str) -> (String, String, i64) {
        conn.query_row(
            "SELECT status, COALESCE(next_run_at, ''), next_run_at <= datetime('now') FROM agent_jobs WHERE id = ?1",
            params![job_id],
            |r| Ok((r.get(0)?, r.get(1)?, r.get::<_, Option<i64>>(2)?.unwrap_or(0))),
        )
        .unwrap()
    }

    /// A mock app with the notification plugin, because a request's bell
    /// (4d) goes through the same `process_notification` every bell does.
    fn app_with(conn: Connection) -> tauri::App<tauri::test::MockRuntime> {
        let app = tauri::test::mock_builder()
            .plugin(tauri_plugin_notification::init())
            .build(tauri::test::mock_context(tauri::test::noop_assets()))
            .expect("mock app with notification plugin must build");
        app.manage(DbState::new(conn));
        app.manage(SchedulerWake::new());
        app
    }

    fn with_conn<T>(app: &tauri::App<tauri::test::MockRuntime>, f: impl FnOnce(&Connection) -> T) -> T {
        let db = app.state::<DbState>();
        let guard = db.0.lock().unwrap();
        f(&**guard)
    }

    /// Through the real command: the card is read from the request row and,
    /// live, from the job and the connection.
    #[test]
    fn consent_card_get_reads_the_request_the_job_and_the_connection() {
        let conn = setup_db();
        seed_job(&conn, "job-1", "once", "done", "Morning brief");
        let id = request(&conn, "run-1", "job-1", "conn-linear", "save_issue", REASON_JOBS_MAY_ACT_OFF);
        let app = app_with(conn);
        let card = consent_card_get(id.clone(), app.state::<DbState>()).expect("the card reads");
        assert_eq!(
            card,
            ConsentCard {
                request_id: id.clone(),
                reason: REASON_JOBS_MAY_ACT_OFF.to_string(),
                state: "pending".to_string(),
                job_id: "job-1".to_string(),
                job_title: Some("Morning brief".to_string()),
                job_kind: Some("once".to_string()),
                can_run_again: true,
                repeats: false,
                connection_id: Some("conn-linear".to_string()),
                connection_name: Some("Linear".to_string()),
                tool_name: "save_issue".to_string(),
            }
        );
        // Live: a renamed job and connection show their new names.
        with_conn(&app, |c| {
            c.execute("UPDATE agent_jobs SET title = 'Evening brief' WHERE id = 'job-1'", []).unwrap();
            c.execute("UPDATE connections SET name = 'Linear Work' WHERE id = 'conn-linear'", []).unwrap();
        });
        let card = consent_card_get(id.clone(), app.state::<DbState>()).unwrap();
        assert_eq!(card.job_title.as_deref(), Some("Evening brief"));
        assert_eq!(card.connection_name.as_deref(), Some("Linear Work"));

        assert!(consent_card_get("no-such-request".to_string(), app.state::<DbState>()).is_err());
    }

    #[test]
    fn consent_card_get_reports_each_state() {
        let conn = setup_db();
        seed_job(&conn, "job-1", "recurring", "pending", "Daily");
        let pending = request(&conn, "run-1", "job-1", "conn-linear", "save_issue", REASON_JOBS_MAY_ACT_OFF);
        let mut ids = vec![(pending, "pending")];
        for (run, res) in [("run-2", RESOLUTION_ALLOWED), ("run-3", RESOLUTION_DISMISSED), ("run-4", RESOLUTION_SUPERSEDED)] {
            let id = request(&conn, run, "job-1", "conn-github", "delete_issue", REASON_DELETES_IN_JOB);
            conn.execute(
                "UPDATE connection_consent_requests SET resolved_at = datetime('now'), resolution = ?1 WHERE id = ?2",
                params![res, id],
            )
            .unwrap();
            ids.push((id, res));
        }
        for (id, want) in ids {
            assert_eq!(consent_card_for(&conn, &id).unwrap().state, want);
        }
        // A stored resolution outside the three valid values is an error, never drawn.
        let odd = request(&conn, "run-9", "job-1", "conn-linear", "x", REASON_DELETES_IN_JOB);
        conn.execute("UPDATE connection_consent_requests SET resolved_at = datetime('now'), resolution = 'expired' WHERE id = ?1", params![odd]).unwrap();
        assert!(consent_card_for(&conn, &odd).is_err());
    }

    /// Spawn and wake jobs get no "Run job again"; a job that is gone, a
    /// connection that was removed, and a tool name with no allowed
    /// characters (#782) come back empty, for the card's fixed words.
    #[test]
    fn consent_card_get_has_no_run_again_for_spawn_or_wake_and_empty_values_when_things_are_gone() {
        let conn = setup_db();
        seed_job(&conn, "job-spawn", "spawn", "done", "Spawned");
        seed_job(&conn, "job-wake", "wake", "done", "Wake");
        seed_job(&conn, "job-hb", "heartbeat", "pending", "  ");
        let spawn = request(&conn, "run-1", "job-spawn", "conn-linear", "save_issue", REASON_JOBS_MAY_ACT_OFF);
        let wake = request(&conn, "run-2", "job-wake", "conn-linear", "save_issue", REASON_JOBS_MAY_ACT_OFF);
        let hb = request(&conn, "run-3", "job-hb", "conn-linear", "\u{202E}\u{4E2D}", REASON_JOBS_MAY_ACT_OFF);
        assert!(!consent_card_for(&conn, &spawn).unwrap().can_run_again);
        assert!(!consent_card_for(&conn, &wake).unwrap().can_run_again);
        let hb_card = consent_card_for(&conn, &hb).unwrap();
        assert!(hb_card.can_run_again);
        assert_eq!(hb_card.job_title, None, "an untitled job has no title to show");
        assert_eq!(hb_card.tool_name, "", "a name with no allowed characters is empty, for the card's fallback");

        // A legacy row's raw tool name is filtered on the way out, too.
        conn.execute("UPDATE connection_consent_requests SET tool_name = '<b>x</b>' WHERE id = ?1", params![hb]).unwrap();
        assert_eq!(consent_card_for(&conn, &hb).unwrap().tool_name, "bxb");

        // The job and the connection are gone (enforcement off only to set this up).
        let orphan = request(&conn, "run-4", "job-gone", "conn-github", "save_issue", REASON_JOBS_MAY_ACT_OFF);
        conn.execute_batch("PRAGMA foreign_keys = OFF; DELETE FROM connections WHERE id = 'conn-github'; PRAGMA foreign_keys = ON;").unwrap();
        let card = consent_card_for(&conn, &orphan).unwrap();
        assert_eq!((card.job_title, card.job_kind, card.can_run_again), (None, None, false));
        assert_eq!((card.connection_id, card.connection_name), (None, None));
    }

    /// #939 Part 3: `repeats` is decided in Rust from the job's kind, true
    /// for recurring and heartbeat only; a missing job never repeats.
    /// Mutation: flip it for a `once` job and this reddens.
    #[test]
    fn consent_card_repeats_is_true_only_for_recurring_and_heartbeat_jobs() {
        let conn = setup_db();
        for (job, kind, want) in [
            ("job-r", "recurring", true),
            ("job-h", "heartbeat", true),
            ("job-o", "once", false),
            ("job-s", "spawn", false),
            ("job-w", "wake", false),
            ("job-m", "reminder", false),
        ] {
            seed_job(&conn, job, kind, "done", "A job");
            let id = request(&conn, &format!("run-{}", job), job, "conn-linear", "save_issue", REASON_JOBS_MAY_ACT_OFF);
            assert_eq!(consent_card_for(&conn, &id).unwrap().repeats, want, "repeats for a {} job", kind);
        }
        let orphan = request(&conn, "run-gone", "job-gone", "conn-linear", "save_issue", REASON_JOBS_MAY_ACT_OFF);
        assert!(!consent_card_for(&conn, &orphan).unwrap().repeats, "a job that is gone never repeats");
    }

    /// Through the real command. Matt's ruling 2: Allow turns the switch on
    /// and closes every pending change request for that connection (other
    /// jobs, earlier runs), and nothing else.
    #[test]
    fn consent_request_allow_sets_the_switch_and_closes_the_request() {
        let conn = setup_db();
        seed_job(&conn, "job-1", "once", "done", "Morning brief");
        seed_job(&conn, "job-2", "recurring", "pending", "Daily");
        let this = request(&conn, "run-1", "job-1", "conn-linear", "save_issue", REASON_JOBS_MAY_ACT_OFF);
        let other_job = request(&conn, "run-2", "job-2", "conn-linear", "save_issue", REASON_JOBS_MAY_ACT_OFF);
        let earlier_run = request(&conn, "run-0", "job-1", "conn-linear", "save_issue", REASON_JOBS_MAY_ACT_OFF);
        let delete = request(&conn, "run-1", "job-1", "conn-linear", "delete_issue", REASON_DELETES_IN_JOB);
        let other_conn = request(&conn, "run-1", "job-1", "conn-github", "save_issue", REASON_JOBS_MAY_ACT_OFF);
        assert_eq!(switch(&conn, "conn-linear"), 0);
        let app = app_with(conn);

        consent_request_allow(app.handle().clone(), this.clone(), app.state::<DbState>()).expect("allow succeeds");

        with_conn(&app, |c| {
            assert_eq!(switch(c, "conn-linear"), 1, "Allow turns the connection's switch on");
            assert_eq!(switch(c, "conn-github"), 0, "another connection's switch does not move");
            for id in [&this, &other_job, &earlier_run] {
                let (at, res) = state_of(c, id);
                assert!(at.is_some(), "every pending change request for the connection is closed");
                assert_eq!(res.as_deref(), Some(RESOLUTION_ALLOWED));
            }
            assert_eq!(state_of(c, &delete), (None, None), "a delete request is never closed by Allow");
            assert_eq!(state_of(c, &other_conn), (None, None), "another connection's request stays pending");
        });
        assert_eq!(consent_card_get(this, app.state::<DbState>()).unwrap().state, "allowed");
    }

    /// Mutation: let Allow accept `deletes_in_job`, and this reddens.
    #[test]
    fn consent_request_allow_refuses_a_delete_request() {
        let conn = setup_db();
        seed_job(&conn, "job-1", "once", "done", "Morning brief");
        let delete = request(&conn, "run-1", "job-1", "conn-linear", "delete_issue", REASON_DELETES_IN_JOB);
        let app = app_with(conn);
        let err = consent_request_allow(app.handle().clone(), delete.clone(), app.state::<DbState>())
            .expect_err("a delete request can never be allowed");
        assert!(err.contains("delete"), "the refusal says why: {}", err);
        with_conn(&app, |c| {
            assert_eq!(switch(c, "conn-linear"), 0, "the switch stays off");
            assert_eq!(state_of(c, &delete), (None, None), "the delete request stays pending");
        });
    }

    #[test]
    fn consent_request_allow_refuses_an_already_closed_request() {
        let conn = setup_db();
        seed_job(&conn, "job-1", "once", "done", "Morning brief");
        let id = request(&conn, "run-1", "job-1", "conn-linear", "save_issue", REASON_JOBS_MAY_ACT_OFF);
        conn.execute(
            "UPDATE connection_consent_requests SET resolved_at = datetime('now'), resolution = 'dismissed' WHERE id = ?1",
            params![id],
        )
        .unwrap();
        let app = app_with(conn);
        assert!(consent_request_allow(app.handle().clone(), id.clone(), app.state::<DbState>()).is_err());
        assert!(consent_request_allow(app.handle().clone(), "no-such-request".to_string(), app.state::<DbState>()).is_err());
        with_conn(&app, |c| {
            assert_eq!(switch(c, "conn-linear"), 0, "the switch stays off");
            assert_eq!(state_of(c, &id).1.as_deref(), Some(RESOLUTION_DISMISSED), "a dismissed request stays dismissed");
        });
    }

    #[test]
    fn consent_request_allow_refuses_when_the_connection_was_removed() {
        let conn = setup_db();
        seed_job(&conn, "job-1", "once", "done", "Morning brief");
        let id = request(&conn, "run-1", "job-1", "conn-github", "save_issue", REASON_JOBS_MAY_ACT_OFF);
        conn.execute_batch("PRAGMA foreign_keys = OFF; DELETE FROM connections WHERE id = 'conn-github'; PRAGMA foreign_keys = ON;").unwrap();
        let app = app_with(conn);
        assert!(consent_request_allow(app.handle().clone(), id.clone(), app.state::<DbState>()).is_err());
        with_conn(&app, |c| assert_eq!(state_of(c, &id), (None, None), "nothing changes"));
    }

    /// Not now closes that one request; a second pending request for the
    /// same connection stays pending, and the switch does not move.
    #[test]
    fn consent_request_dismiss_closes_only_that_request() {
        let conn = setup_db();
        seed_job(&conn, "job-1", "recurring", "pending", "Daily");
        let first = request(&conn, "run-1", "job-1", "conn-linear", "save_issue", REASON_JOBS_MAY_ACT_OFF);
        let second = request(&conn, "run-2", "job-1", "conn-linear", "save_issue", REASON_JOBS_MAY_ACT_OFF);
        let app = app_with(conn);
        consent_request_dismiss(app.handle().clone(), first.clone(), app.state::<DbState>()).expect("not now succeeds");
        with_conn(&app, |c| {
            assert_eq!(state_of(c, &first).1.as_deref(), Some(RESOLUTION_DISMISSED));
            assert!(state_of(c, &first).0.is_some());
            assert_eq!(state_of(c, &second), (None, None), "the other run's request stays pending");
            assert_eq!(switch(c, "conn-linear"), 0, "Not now never touches the switch");
        });
        assert!(
            consent_request_dismiss(app.handle().clone(), first, app.state::<DbState>()).is_err(),
            "a closed request cannot be dismissed again"
        );
    }

    #[test]
    fn consent_request_dismiss_refuses_a_delete_request() {
        let conn = setup_db();
        seed_job(&conn, "job-1", "once", "done", "Morning brief");
        let delete = request(&conn, "run-1", "job-1", "conn-linear", "delete_issue", REASON_DELETES_IN_JOB);
        let app = app_with(conn);
        assert!(consent_request_dismiss(app.handle().clone(), delete.clone(), app.state::<DbState>()).is_err());
        with_conn(&app, |c| assert_eq!(state_of(c, &delete), (None, None)));
    }

    fn allowed(conn: &Connection, job_id: &str, run: &str) -> String {
        let id = request(conn, run, job_id, "conn-linear", "save_issue", REASON_JOBS_MAY_ACT_OFF);
        allow_consent_request(conn, &id).expect("allow");
        id
    }

    /// Matt's ruling 4: a one-time job that already finished is made
    /// runnable again. Mutation: call `run_job_now` unchanged (no re-arm),
    /// and this reddens, because Run now refuses a finished job.
    #[test]
    fn consent_run_job_again_reruns_a_finished_once_job() {
        let conn = setup_db();
        seed_job(&conn, "job-1", "once", "done", "Morning brief");
        conn.execute("UPDATE agent_jobs SET archived_at = datetime('now') WHERE id = 'job-1'", []).unwrap();
        let id = allowed(&conn, "job-1", "run-1");
        let app = app_with(conn);
        let outcome = consent_run_job_again(app.handle().clone(), id, app.state::<DbState>(), app.state::<SchedulerWake>())
            .expect("run job again succeeds");
        assert_eq!(outcome, RunOnceMoreOutcome::Started);
        with_conn(&app, |c| {
            let (status, _, due) = job_row(c, "job-1");
            assert_eq!(status, "pending", "the finished one-time job is runnable again");
            assert_eq!(due, 1, "and due now");
            let archived: Option<String> = c.query_row("SELECT archived_at FROM agent_jobs WHERE id = 'job-1'", [], |r| r.get(0)).unwrap();
            assert_eq!(archived, None, "and back out of the archive");
        });
    }

    /// #820: Run job again wakes the scheduler tick only when it started
    /// the job. A job that is still running, or a request that is not
    /// allowed, leaves no wake. Through the real command.
    ///
    /// Red on the no-op wake: the started job leaves no wake either.
    #[test]
    fn consent_run_job_again_wakes_the_tick_only_when_started_820() {
        let conn = setup_db();
        seed_job(&conn, "job-running", "recurring", "running", "Still going");
        seed_job(&conn, "job-done", "once", "done", "Morning brief");
        let still_running = allowed(&conn, "job-running", "run-1");
        let not_allowed = request(&conn, "run-2", "job-done", "conn-linear", "save_issue", REASON_JOBS_MAY_ACT_OFF);
        dismiss_consent_request(&conn, &not_allowed).unwrap();
        let started = allowed(&conn, "job-done", "run-3");
        let app = app_with(conn);
        let wake = app.state::<SchedulerWake>().inner().clone();

        let outcome = consent_run_job_again(app.handle().clone(), still_running, app.state::<DbState>(), app.state::<SchedulerWake>())
            .expect("a running job is not an error");
        assert_eq!(outcome, RunOnceMoreOutcome::StillRunning);
        assert!(!wake.take_pending_signal(), "StillRunning must not wake the tick");

        assert!(consent_run_job_again(app.handle().clone(), not_allowed, app.state::<DbState>(), app.state::<SchedulerWake>()).is_err());
        assert!(!wake.take_pending_signal(), "a refused Run job again must not wake the tick");

        let outcome = consent_run_job_again(app.handle().clone(), started, app.state::<DbState>(), app.state::<SchedulerWake>())
            .expect("run job again succeeds");
        assert_eq!(outcome, RunOnceMoreOutcome::Started);
        assert!(wake.take_pending_signal(), "Run job again that started the job must wake the tick");
    }

    /// A recurring job gets the same update "Run now" makes.
    #[test]
    fn consent_run_job_again_runs_a_recurring_job_now() {
        let conn = setup_db();
        seed_job(&conn, "job-1", "recurring", "pending", "Daily");
        assert_eq!(job_row(&conn, "job-1").2, 0, "seeded due tomorrow");
        let id = allowed(&conn, "job-1", "run-1");
        assert_eq!(run_job_again_for_request(&conn, &id).unwrap().1, RunOnceMoreOutcome::Started);
        let (status, _, due) = job_row(&conn, "job-1");
        assert_eq!((status.as_str(), due), ("pending", 1));
    }

    #[test]
    fn consent_run_job_again_refuses_unless_allowed() {
        let conn = setup_db();
        seed_job(&conn, "job-1", "once", "done", "Morning brief");
        let pending = request(&conn, "run-1", "job-1", "conn-linear", "save_issue", REASON_JOBS_MAY_ACT_OFF);
        let dismissed = request(&conn, "run-2", "job-1", "conn-linear", "save_issue", REASON_JOBS_MAY_ACT_OFF);
        dismiss_consent_request(&conn, &dismissed).unwrap();
        let delete = request(&conn, "run-1", "job-1", "conn-linear", "delete_issue", REASON_DELETES_IN_JOB);
        for id in [&pending, &dismissed, &delete] {
            assert!(run_job_again_for_request(&conn, id).is_err(), "request {} is not allowed", id);
        }
        assert!(run_job_again_for_request(&conn, "no-such-request").is_err());
        assert_eq!(job_row(&conn, "job-1").0, "done", "the job is untouched");
    }

    /// Spawn and wake jobs get no button, and the command refuses them too.
    #[test]
    fn consent_run_job_again_no_button_for_spawn_or_wake() {
        let conn = setup_db();
        seed_job(&conn, "job-spawn", "spawn", "done", "Spawned");
        seed_job(&conn, "job-wake", "wake", "done", "Wake");
        let spawn = allowed(&conn, "job-spawn", "run-1");
        let wake = allowed(&conn, "job-wake", "run-2");
        for (id, job) in [(&spawn, "job-spawn"), (&wake, "job-wake")] {
            assert!(!consent_card_for(&conn, id).unwrap().can_run_again, "no button for {}", job);
            assert!(run_job_again_for_request(&conn, id).is_err(), "{} cannot be run again", job);
            assert_eq!(job_row(&conn, job).0, "done", "{} is untouched", job);
        }
    }

    /// A running job never starts twice: the card shows "still running".
    #[test]
    fn consent_run_job_again_leaves_a_running_job_alone() {
        let conn = setup_db();
        seed_job(&conn, "job-1", "once", "running", "Morning brief");
        let id = allowed(&conn, "job-1", "run-1");
        let before = job_row(&conn, "job-1");
        assert_eq!(run_job_again_for_request(&conn, &id).unwrap().1, RunOnceMoreOutcome::StillRunning);
        assert_eq!(job_row(&conn, "job-1"), before, "a running job is left as it is");
    }

    // ── §41.7, §41.9, build PR 4c-3 (#553): raising a request and its card ──

    use tauri::Listener;

    const ORIGIN_SESSION: &str = "sess-origin";

    /// A job seeded by `seed_job` (its own session is `sess-<job_id>`) that
    /// was created from the chat `sess-origin`.
    fn seed_job_from_chat(conn: &Connection, job_id: &str, kind: &str, status: &str) {
        seed_job(conn, job_id, kind, status, "Morning brief");
        conn.execute(
            "INSERT OR IGNORE INTO chat_sessions (id, project_id, origin, created_at, last_active_at, is_active)
             VALUES (?1, 'workspace', 'chat', datetime('now'), datetime('now'), 1)",
            params![ORIGIN_SESSION],
        )
        .expect("seed origin chat");
        conn.execute("UPDATE agent_jobs SET origin_session_id = ?1 WHERE id = ?2", params![ORIGIN_SESSION, job_id])
            .expect("link the job to its origin chat");
    }

    fn call<'a>(run_id: Option<&'a str>, job_id: &'a str, session_id: &'a str, reason: &'a str) -> RefusedJobCall<'a> {
        RefusedJobCall {
            run_id,
            job_id,
            connection_id: "conn-linear",
            session_id,
            pane_name: "linear__save_issue",
            tool_name: "save_issue",
            reason,
        }
    }

    /// (thread, consent_request_id, job_id, synthetic, role, content) of every card row.
    fn cards(conn: &Connection) -> Vec<(String, String, Option<String>, i64, String, String)> {
        let mut stmt = conn
            .prepare(
                "SELECT thread_id, consent_request_id, job_id, synthetic, role, content FROM chat_messages_local
                 WHERE consent_request_id IS NOT NULL ORDER BY rowid",
            )
            .unwrap();
        let rows = stmt
            .query_map([], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?, r.get(5)?)))
            .unwrap()
            .collect::<Result<Vec<_>, _>>()
            .unwrap();
        rows
    }

    fn rows_in(conn: &Connection, thread: &str) -> i64 {
        conn.query_row("SELECT COUNT(*) FROM chat_messages_local WHERE thread_id = ?1", params![thread], |r| r.get(0))
            .unwrap()
    }

    fn event_counter(app: &tauri::App<tauri::test::MockRuntime>) -> std::sync::Arc<std::sync::atomic::AtomicUsize> {
        let n = std::sync::Arc::new(std::sync::atomic::AtomicUsize::new(0));
        let n_for_listener = n.clone();
        app.listen(CONSENT_CHANGED_EVENT, move |_| {
            n_for_listener.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
        });
        n
    }

    /// One request and one card, in the job's own session, and nothing in
    /// the chat the job was created from (§41.9, R6). Mutation: write the
    /// card into the job's `origin_session_id` too, and this reddens.
    #[test]
    fn raise_writes_one_request_and_one_card_in_the_job_session_only() {
        let conn = setup_db();
        seed_job_from_chat(&conn, "job-1", "once", "running");
        let app = app_with(conn);
        let events = event_counter(&app);
        let raised = raise_consent_request(
            app.handle(),
            &app.state::<DbState>(),
            &call(Some("run-1"), "job-1", "sess-job-1", REASON_JOBS_MAY_ACT_OFF),
        )
        .expect("raise succeeds")
        .expect("a new request");
        with_conn(&app, |c| {
            assert_eq!(count(c, "1 = 1"), 1, "one request");
            let (run, session): (String, Option<String>) = c
                .query_row("SELECT run_id, session_id FROM connection_consent_requests WHERE id = ?1", params![raised], |r| {
                    Ok((r.get(0)?, r.get(1)?))
                })
                .unwrap();
            assert_eq!((run.as_str(), session.as_deref()), ("run-1", Some("sess-job-1")));
            assert_eq!(
                cards(c),
                vec![(
                    "sess-job-1".to_string(),
                    raised.clone(),
                    Some("job-1".to_string()),
                    1,
                    "assistant".to_string(),
                    String::new()
                )],
                "one card row in the job's own session: synthetic, with the job id, empty text"
            );
            assert_eq!(rows_in(c, ORIGIN_SESSION), 0, "nothing is written in the chat the job was created from");
            assert_eq!(switch(c, "conn-linear"), 0, "raising a request never turns the switch on");
        });
        assert_eq!(events.load(std::sync::atomic::Ordering::SeqCst), 1, "one pane-consent-changed for a new request");
    }

    /// Within one run, a second refusal for the same connection and reason
    /// raises no second card and no second event.
    #[test]
    fn raise_writes_nothing_for_a_second_refusal_in_the_same_run() {
        let conn = setup_db();
        seed_job_from_chat(&conn, "job-1", "recurring", "running");
        let app = app_with(conn);
        let events = event_counter(&app);
        let db = app.state::<DbState>();
        let c1 = call(Some("run-1"), "job-1", "sess-job-1", REASON_JOBS_MAY_ACT_OFF);
        assert!(raise_consent_request(app.handle(), &db, &c1).unwrap().is_some());
        assert_eq!(raise_consent_request(app.handle(), &db, &c1).unwrap(), None, "the second refusal raises nothing");
        with_conn(&app, |c| {
            assert_eq!(count(c, "1 = 1"), 1);
            assert_eq!(cards(c).len(), 1, "one card for the run");
        });
        assert_eq!(events.load(std::sync::atomic::Ordering::SeqCst), 1, "no event when nothing was written");
    }

    /// Every blocked run raises its own card (R7). Mutation: key on the job
    /// id only (ignore `run_id`), and this reddens.
    #[test]
    fn raise_writes_a_new_request_and_card_for_a_second_run() {
        let conn = setup_db();
        seed_job_from_chat(&conn, "job-1", "recurring", "running");
        let app = app_with(conn);
        let db = app.state::<DbState>();
        let first = raise_consent_request(app.handle(), &db, &call(Some("run-1"), "job-1", "sess-job-1", REASON_JOBS_MAY_ACT_OFF))
            .unwrap()
            .expect("first run");
        let second = raise_consent_request(app.handle(), &db, &call(Some("run-2"), "job-1", "sess-job-1", REASON_JOBS_MAY_ACT_OFF))
            .unwrap()
            .expect("second run");
        assert_ne!(first, second);
        with_conn(&app, |c| {
            let card_ids: Vec<String> = cards(c).into_iter().map(|row| row.1).collect();
            assert_eq!(card_ids, vec![first.clone(), second.clone()], "one card per run, in order");
        });
    }

    /// Every `pane-chip-changed` payload the app sends. It is the one signal
    /// that brings a new row into a session that is open on screen (#788).
    fn chip_events(app: &tauri::App<tauri::test::MockRuntime>) -> std::sync::Arc<std::sync::Mutex<Vec<serde_json::Value>>> {
        let events = std::sync::Arc::new(std::sync::Mutex::new(Vec::new()));
        let events_for_listener = events.clone();
        app.listen(crate::ai::scheduler::CHIP_CHANGED_EVENT, move |event| {
            events_for_listener.lock().unwrap().push(serde_json::from_str(event.payload()).unwrap());
        });
        events
    }

    /// A new card in the job's own session, which is open on screen, sends
    /// one "a row was inserted" signal for that session and job, so the open
    /// chat re-reads and shows the card without a reload (#788). Mutation:
    /// drop the emit from `raise_consent_request`, and this reddens.
    #[test]
    #[serial_test::serial(viewing_session_3050_pr6)]
    fn raise_sends_one_inserted_signal_when_the_job_session_is_open() {
        let conn = setup_db();
        seed_job_from_chat(&conn, "job-1", "once", "running");
        let app = app_with(conn);
        let chips = chip_events(&app);
        crate::ai::chat::set_viewing_session(Some("sess-job-1".to_string())).unwrap();
        let raised = raise_consent_request(
            app.handle(),
            &app.state::<DbState>(),
            &call(Some("run-1"), "job-1", "sess-job-1", REASON_JOBS_MAY_ACT_OFF),
        );
        crate::ai::chat::set_viewing_session(None).unwrap();
        assert!(raised.unwrap().is_some(), "a new request was raised");
        let chips = chips.lock().unwrap().clone();
        assert_eq!(
            chips,
            vec![serde_json::json!({"job_id": "job-1", "session_id": "sess-job-1", "status": "inserted"})],
            "exactly one inserted signal, for the job's own session"
        );
    }

    /// The same for a wake job, whose session is the one its replies are
    /// written into: the signal names that session.
    #[test]
    #[serial_test::serial(viewing_session_3050_pr6)]
    fn raise_sends_the_inserted_signal_for_a_wake_job_session() {
        let conn = setup_db();
        seed_job_from_chat(&conn, "job-wake", "wake", "running");
        let app = app_with(conn);
        let chips = chip_events(&app);
        crate::ai::chat::set_viewing_session(Some("sess-job-wake".to_string())).unwrap();
        let raised = raise_consent_request(
            app.handle(),
            &app.state::<DbState>(),
            &call(Some("run-1"), "job-wake", "sess-job-wake", REASON_JOBS_MAY_ACT_OFF),
        );
        crate::ai::chat::set_viewing_session(None).unwrap();
        assert!(raised.unwrap().is_some());
        let chips = chips.lock().unwrap().clone();
        assert_eq!(chips.len(), 1, "one signal: {:?}", chips);
        assert_eq!((chips[0]["session_id"].as_str(), chips[0]["status"].as_str()), (Some("sess-job-wake"), Some("inserted")));
    }

    /// A session that is not on screen gets no signal (the card is there
    /// when it is opened), and neither does a different session being open.
    #[test]
    #[serial_test::serial(viewing_session_3050_pr6)]
    fn raise_sends_no_inserted_signal_when_the_job_session_is_not_open() {
        let conn = setup_db();
        seed_job_from_chat(&conn, "job-1", "once", "running");
        let app = app_with(conn);
        let chips = chip_events(&app);
        crate::ai::chat::set_viewing_session(None).unwrap();
        let first = raise_consent_request(app.handle(), &app.state::<DbState>(), &call(Some("run-1"), "job-1", "sess-job-1", REASON_JOBS_MAY_ACT_OFF));
        crate::ai::chat::set_viewing_session(Some(ORIGIN_SESSION.to_string())).unwrap();
        let second = raise_consent_request(app.handle(), &app.state::<DbState>(), &call(Some("run-2"), "job-1", "sess-job-1", REASON_JOBS_MAY_ACT_OFF));
        crate::ai::chat::set_viewing_session(None).unwrap();
        assert!(first.unwrap().is_some() && second.unwrap().is_some(), "both cards were written");
        assert!(chips.lock().unwrap().is_empty(), "no signal for a session that is not open: {:?}", chips.lock().unwrap());
    }

    /// No row, no signal: a request past the cap sends nothing, even with
    /// the session open.
    #[test]
    #[serial_test::serial(viewing_session_3050_pr6)]
    fn raise_sends_no_inserted_signal_when_no_card_row_was_written() {
        let conn = setup_db();
        for i in 0..MAX_PENDING_REQUESTS_PER_CONNECTION {
            let job = format!("job-fill-{}", i);
            seed_job_from_chat(&conn, &job, "spawn", "running");
        }
        seed_job_from_chat(&conn, "job-over", "spawn", "running");
        let app = app_with(conn);
        let db = app.state::<DbState>();
        // Fill the cap with the session closed, so these send nothing either way.
        crate::ai::chat::set_viewing_session(None).unwrap();
        for i in 0..MAX_PENDING_REQUESTS_PER_CONNECTION {
            let job = format!("job-fill-{}", i);
            let session = format!("sess-{}", job);
            let run = format!("run-fill-{}", i);
            raise_consent_request(app.handle(), &db, &call(Some(&run), &job, &session, REASON_JOBS_MAY_ACT_OFF))
                .unwrap()
                .expect("under the cap");
        }
        let chips = chip_events(&app);

        // Past the cap, session open.
        crate::ai::chat::set_viewing_session(Some("sess-job-over".to_string())).unwrap();
        let over = raise_consent_request(app.handle(), &db, &call(Some("run-over"), "job-over", "sess-job-over", REASON_JOBS_MAY_ACT_OFF));
        assert_eq!(over.unwrap(), None, "past the cap nothing is raised");
        crate::ai::chat::set_viewing_session(None).unwrap();
        assert!(chips.lock().unwrap().is_empty(), "no row, no signal: {:?}", chips.lock().unwrap());
    }

    /// A card that cannot be written (no such session) rolls its request
    /// back and sends no signal, even when that session id is the open one.
    #[test]
    #[serial_test::serial(viewing_session_3050_pr6)]
    fn raise_sends_no_inserted_signal_when_the_card_cannot_be_written() {
        let conn = setup_db();
        seed_job_from_chat(&conn, "job-1", "once", "running");
        let app = app_with(conn);
        let chips = chip_events(&app);
        crate::ai::chat::set_viewing_session(Some("no-such-session".to_string())).unwrap();
        let err = raise_consent_request(
            app.handle(),
            &app.state::<DbState>(),
            &call(Some("run-1"), "job-1", "no-such-session", REASON_JOBS_MAY_ACT_OFF),
        )
        .expect_err("a card with no session is an error");
        crate::ai::chat::set_viewing_session(None).unwrap();
        assert!(err.contains("no-such-session"), "{}", err);
        assert!(chips.lock().unwrap().is_empty(), "no row, no signal: {:?}", chips.lock().unwrap());
    }

    /// A second refusal in the same run writes no row, so it sends no
    /// second signal, with the session open.
    #[test]
    #[serial_test::serial(viewing_session_3050_pr6)]
    fn raise_sends_the_inserted_signal_once_for_a_repeated_refusal_in_a_run() {
        let conn = setup_db();
        seed_job_from_chat(&conn, "job-1", "recurring", "running");
        let app = app_with(conn);
        let chips = chip_events(&app);
        let db = app.state::<DbState>();
        crate::ai::chat::set_viewing_session(Some("sess-job-1".to_string())).unwrap();
        let c1 = call(Some("run-1"), "job-1", "sess-job-1", REASON_JOBS_MAY_ACT_OFF);
        let first = raise_consent_request(app.handle(), &db, &c1);
        let second = raise_consent_request(app.handle(), &db, &c1);
        crate::ai::chat::set_viewing_session(None).unwrap();
        assert!(first.unwrap().is_some());
        assert_eq!(second.unwrap(), None);
        assert_eq!(chips.lock().unwrap().len(), 1, "one row, one signal");
    }

    /// (type, title, body, target_kind, target_id, idem_key) of every consent bell.
    fn consent_bells(c: &Connection) -> Vec<(String, String, String, Option<String>, Option<String>, Option<String>)> {
        let mut stmt = c
            .prepare(
                "SELECT type, title, body, target_kind, target_id, idem_key FROM notifications
                 WHERE type = 'connection_consent' ORDER BY rowid",
            )
            .unwrap();
        let rows = stmt
            .query_map([], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?, r.get(5)?)))
            .unwrap()
            .collect::<Result<Vec<_>, _>>()
            .unwrap();
        rows
    }

    /// A newly written request rings one bell, drawn by Pane from the
    /// request row: the job's title, the connection's name, the job's own
    /// session as the click target, keyed on the request. The tool's name
    /// is on the row but never in the bell. Mutation: do not raise the
    /// bell, or put the tool name in it, and this reddens.
    #[test]
    fn raise_rings_one_bell_for_a_new_request_and_never_names_the_tool() {
        let conn = setup_db();
        seed_job_from_chat(&conn, "job-1", "once", "running");
        let app = app_with(conn);
        let request_id = raise_consent_request(
            app.handle(),
            &app.state::<DbState>(),
            &call(Some("run-1"), "job-1", "sess-job-1", REASON_JOBS_MAY_ACT_OFF),
        )
        .unwrap()
        .expect("a new request");
        with_conn(&app, |c| {
            assert_eq!(
                consent_bells(c),
                vec![(
                    "connection_consent".to_string(),
                    "Morning brief needs your OK".to_string(),
                    "Allow background actions on Linear".to_string(),
                    Some("session".to_string()),
                    Some("sess-job-1".to_string()),
                    Some(format!("connection_consent:{}", request_id)),
                )]
            );
            let b = &consent_bells(c)[0];
            assert!(!b.1.contains("save_issue") && !b.2.contains("save_issue"), "the bell never names the tool");
        });
    }

    /// A delete request rings its own wording, and does not name the tool.
    #[test]
    fn raise_rings_the_delete_bell_for_a_delete_request() {
        let conn = setup_db();
        seed_job_from_chat(&conn, "job-1", "once", "running");
        let app = app_with(conn);
        let mut c1 = call(Some("run-1"), "job-1", "sess-job-1", REASON_DELETES_IN_JOB);
        c1.tool_name = "delete_issue";
        raise_consent_request(app.handle(), &app.state::<DbState>(), &c1).unwrap().expect("a new request");
        with_conn(&app, |c| {
            let bells = consent_bells(c);
            assert_eq!(bells.len(), 1);
            assert_eq!(bells[0].1, "Morning brief was blocked");
            assert_eq!(bells[0].2, "Open the session to see why");
            assert!(!bells[0].1.contains("delete_issue") && !bells[0].2.contains("delete_issue"));
        });
    }

    /// Two refusals in one run: one request, one bell. Two runs: two bells.
    /// A refused write rings nothing. Mutation: key the bell on the job id
    /// (or ring for a request that was not written), and this reddens.
    #[test]
    fn raise_rings_once_per_run_and_again_for_a_new_run() {
        let conn = setup_db();
        seed_job_from_chat(&conn, "job-1", "recurring", "running");
        let app = app_with(conn);
        let db = app.state::<DbState>();
        let first = call(Some("run-1"), "job-1", "sess-job-1", REASON_JOBS_MAY_ACT_OFF);
        raise_consent_request(app.handle(), &db, &first).unwrap().expect("first run");
        assert_eq!(raise_consent_request(app.handle(), &db, &first).unwrap(), None);
        with_conn(&app, |c| assert_eq!(consent_bells(c).len(), 1, "two refusals in one run ring one bell"));
        raise_consent_request(app.handle(), &db, &call(Some("run-2"), "job-1", "sess-job-1", REASON_JOBS_MAY_ACT_OFF))
            .unwrap()
            .expect("second run");
        with_conn(&app, |c| {
            let keys: std::collections::HashSet<Option<String>> = consent_bells(c).into_iter().map(|b| b.5).collect();
            assert_eq!(keys.len(), 2, "a second run's request is a second bell");
        });
    }

    /// A request that is not written (a card that cannot be written rolls
    /// it back; an unknown reason is no request kind) rings no bell.
    #[test]
    fn raise_rings_no_bell_when_nothing_was_written() {
        let conn = setup_db();
        seed_job_from_chat(&conn, "job-1", "once", "running");
        let app = app_with(conn);
        let db = app.state::<DbState>();
        raise_consent_request(app.handle(), &db, &call(Some("run-1"), "job-1", "no-such-session", REASON_JOBS_MAY_ACT_OFF))
            .expect_err("a card with no session is an error");
        raise_consent_request(app.handle(), &db, &call(Some("run-1"), "job-1", "sess-job-1", "unknown_label")).unwrap();
        with_conn(&app, |c| assert!(consent_bells(c).is_empty(), "no request, no bell"));
    }

    /// A card that cannot be written takes its request with it, and the
    /// error comes back to the caller (the gate logs it and still refuses).
    #[test]
    fn raise_rolls_the_request_back_when_the_card_cannot_be_written() {
        let conn = setup_db();
        seed_job_from_chat(&conn, "job-1", "once", "running");
        let app = app_with(conn);
        let events = event_counter(&app);
        let err = raise_consent_request(
            app.handle(),
            &app.state::<DbState>(),
            &call(Some("run-1"), "job-1", "no-such-session", REASON_JOBS_MAY_ACT_OFF),
        )
        .expect_err("a card with no session is an error");
        assert!(err.contains("no-such-session"), "the error names the session: {}", err);
        with_conn(&app, |c| {
            assert_eq!(count(c, "1 = 1"), 0, "the request is rolled back with its card");
            assert!(cards(c).is_empty());
        });
        assert_eq!(events.load(std::sync::atomic::Ordering::SeqCst), 0);
    }

    /// A refusal for an unknown label has no request kind: nothing is raised.
    #[test]
    fn raise_writes_nothing_for_a_reason_that_is_not_a_request_kind() {
        let conn = setup_db();
        seed_job_from_chat(&conn, "job-1", "once", "running");
        let app = app_with(conn);
        let raised = raise_consent_request(app.handle(), &app.state::<DbState>(), &call(Some("run-1"), "job-1", "sess-job-1", "unknown_label"))
            .expect("not an error");
        assert_eq!(raised, None);
        with_conn(&app, |c| assert_eq!((count(c, "1 = 1"), cards(c).len()), (0, 0)));
    }

    /// The job-spam bound: however many jobs are refused on one connection,
    /// at most 20 requests of each reason, and so 20 cards, wait at once
    /// (ruling 5, as amended Dec 9; #1219: each reason on its own).
    #[test]
    fn at_most_twenty_cards_of_each_reason_wait_on_a_connection_however_many_jobs_are_refused() {
        let conn = setup_db();
        for i in 0..50 {
            seed_job_from_chat(&conn, &format!("job-{}", i), "spawn", "running");
        }
        let app = app_with(conn);
        let db = app.state::<DbState>();
        let mut raised = 0;
        for i in 0..50 {
            let job = format!("job-{}", i);
            let session = format!("sess-{}", job);
            let run = format!("run-{}", i);
            let reason = if i % 2 == 0 { REASON_JOBS_MAY_ACT_OFF } else { REASON_DELETES_IN_JOB };
            if raise_consent_request(app.handle(), &db, &call(Some(&run), &job, &session, reason)).unwrap().is_some() {
                raised += 1;
            }
        }
        assert_eq!(raised, 2 * MAX_PENDING_REQUESTS_PER_CONNECTION);
        with_conn(&app, |c| {
            for reason in VALID_REASONS {
                assert_eq!(count(c, &format!("resolved_at IS NULL AND reason = '{}'", reason)), MAX_PENDING_REQUESTS_PER_CONNECTION, "{}", reason);
            }
            assert_eq!(cards(c).len() as i64, 2 * MAX_PENDING_REQUESTS_PER_CONNECTION, "no card past the cap");
        });
    }

    /// Matt's ruling 1: when a job's next run starts, its pending delete
    /// requests close as `superseded`; its change requests stay. Through the
    /// real claim. Mutation: drop the supersede call from `claim_due_jobs`,
    /// and this reddens.
    #[test]
    fn next_run_start_supersedes_pending_delete_requests() {
        let conn = setup_db();
        seed_job_from_chat(&conn, "job-1", "once", "pending");
        seed_job_from_chat(&conn, "job-2", "once", "done");
        let delete = request(&conn, "run-1", "job-1", "conn-linear", "delete_issue", REASON_DELETES_IN_JOB);
        let change = request(&conn, "run-1", "job-1", "conn-linear", "save_issue", REASON_JOBS_MAY_ACT_OFF);
        let other_job = request(&conn, "run-9", "job-2", "conn-linear", "delete_issue", REASON_DELETES_IN_JOB);
        conn.execute("UPDATE agent_jobs SET next_run_at = datetime('now', '-1 minute') WHERE id = 'job-1'", []).unwrap();

        let claimed = crate::ai::scheduler::claim_due_jobs(&conn, 10).expect("claim");
        assert_eq!(claimed.len(), 1);
        assert_eq!(claimed[0].superseded_delete_requests, 1, "the claim reports what it closed, for the event");
        assert_eq!(state_of(&conn, &delete).1.as_deref(), Some(RESOLUTION_SUPERSEDED));
        assert!(state_of(&conn, &delete).0.is_some());
        assert_eq!(state_of(&conn, &change), (None, None), "a change request is not superseded");
        assert_eq!(state_of(&conn, &other_job), (None, None), "another job's delete request stays");
        assert_eq!(consent_card_for(&conn, &delete).unwrap().state, "superseded", "the card draws \"Earlier run\"");
    }

    // ── #948: a job's delete requests close when the job ends ──────────

    fn delete_request_of(conn: &Connection, run: &str, job_id: &str) -> String {
        request(conn, run, job_id, "conn-linear", "delete_issue", REASON_DELETES_IN_JOB)
    }

    fn is_closed_superseded(conn: &Connection, id: &str) -> bool {
        let (at, resolution) = state_of(conn, id);
        at.is_some() && resolution.as_deref() == Some(RESOLUTION_SUPERSEDED)
    }

    /// Test 1 and 2: a helper job ending `done` or `failed` closes its delete
    /// request; a `stopped` one (it can resume) does not. #1219: a one-time job
    /// keeps it however it ends, because the user can clear it (Dismiss, Run
    /// now, or Edit).
    /// Mutations: remove the call from `write_job_terminal_status_with_reason`
    /// (done and failed redden); put `stopped` in the list (the stopped half
    /// reddens); drop the one-time exception (the `once` rows redden).
    #[test]
    fn a_helper_job_ending_closes_its_delete_request_but_a_stopped_or_once_job_keeps_it_948() {
        use crate::ai::chat::JobOutcome;
        use crate::ai::scheduler::write_job_terminal_status;
        let conn = setup_db();
        for (job, kind, outcome, closed) in [
            ("spawn-done", "spawn", JobOutcome::Done, true),
            ("wake-failed", "wake", JobOutcome::Failed, true),
            ("spawn-stopped", "spawn", JobOutcome::Stopped, false),
            ("once-done", "once", JobOutcome::Done, false),
            ("once-failed", "once", JobOutcome::Failed, false),
        ] {
            seed_job(&conn, job, kind, "running", "Morning brief");
            let id = delete_request_of(&conn, &format!("run-{}", job), job);
            write_job_terminal_status(&conn, job, outcome);
            assert_eq!(is_closed_superseded(&conn, &id), closed, "{}", job);
            if !closed {
                assert_eq!(state_of(&conn, &id), (None, None), "{} stays pending", job);
            }
        }
    }

    /// Test 3 and 4: a change request on the same job, and another job's
    /// delete request, are not closed.
    /// Mutations: drop the `reason =` filter (change request closes); drop
    /// the `id = ?` filter (other job's request closes).
    #[test]
    fn closing_on_job_end_touches_only_this_jobs_delete_requests_948() {
        use crate::ai::chat::JobOutcome;
        use crate::ai::scheduler::write_job_terminal_status;
        let conn = setup_db();
        // Helper jobs: a one-time job keeps its request (#1219).
        seed_job(&conn, "job-1", "spawn", "running", "One");
        // Another job that has itself ended, so only the job-id filter spares it.
        seed_job(&conn, "job-2", "spawn", "done", "Two");
        let delete = delete_request_of(&conn, "run-1", "job-1");
        let change = request(&conn, "run-1", "job-1", "conn-linear", "save_issue", REASON_JOBS_MAY_ACT_OFF);
        let other = delete_request_of(&conn, "run-2", "job-2");
        write_job_terminal_status(&conn, "job-1", JobOutcome::Done);
        assert!(is_closed_superseded(&conn, &delete));
        assert_eq!(state_of(&conn, &change), (None, None), "a change request is not closed");
        assert_eq!(state_of(&conn, &other), (None, None), "another job's request is not closed");
    }

    /// Test 5: the panel's pill and the chip clear, and both show the job's
    /// real state. #1219: through the user's Delete, because a one-time job
    /// that only ended keeps its request.
    #[test]
    fn after_the_close_the_panel_and_the_receipt_are_no_longer_blocked_948() {
        use crate::ai::scheduler::{get_job_status, list_scheduled_jobs};
        let conn = setup_db();
        seed_job_from_chat(&conn, "job-1", "once", "done");
        delete_request_of(&conn, "run-1", "job-1");
        let app = app_with(conn);
        let db = app.state::<DbState>();
        crate::ai::tools::execute_cancel_job(&serde_json::json!({ "job_id": "job-1" }), &db).expect("cancel");
        let rows = list_scheduled_jobs(db.clone()).unwrap();
        let row = rows.iter().find(|r| r["id"] == "job-1").expect("row");
        assert_eq!((&row["blocked"], &row["needs_ok"]), (&serde_json::json!(false), &serde_json::json!(false)), "the pill clears");
        let receipt = get_job_status("job-1".to_string(), db.clone()).unwrap().expect("status");
        assert_eq!((&receipt["blocked"], &receipt["needs_ok"]), (&serde_json::json!(false), &serde_json::json!(false)));
        assert_eq!(receipt["status"], serde_json::json!("cancelled"), "the real state is read");
    }

    /// Test 6: the cap. Twenty helper jobs each ended with a delete request
    /// on one connection leave nothing counting toward the cap, so the next
    /// refusal writes a request.
    #[test]
    fn ended_jobs_stop_counting_toward_the_per_connection_cap_948() {
        use crate::ai::chat::JobOutcome;
        use crate::ai::scheduler::write_job_terminal_status;
        let conn = setup_db();
        for n in 0..MAX_PENDING_REQUESTS_PER_CONNECTION {
            let job = format!("job-{}", n);
            seed_job(&conn, &job, "spawn", "running", "Brief");
            delete_request_of(&conn, &format!("run-{}", n), &job);
            write_job_terminal_status(&conn, &job, JobOutcome::Done);
        }
        seed_job(&conn, "job-next", "once", "running", "Brief");
        let written = insert_consent_request(
            &conn, Some("run-next"), "job-next", "conn-linear", Some("sess-job-next"), "linear__x", "delete_issue", REASON_DELETES_IN_JOB,
        )
        .unwrap();
        assert!(written.is_some(), "the 21st refusal on the connection writes a request");
    }

    /// Test 7: a repeating job's third strike closes its delete requests; a
    /// first strike does not. Mutation: drop the call from the terminal branch.
    #[test]
    fn a_repeating_jobs_third_strike_closes_its_delete_requests_948() {
        use crate::ai::chat::JobOutcome;
        use crate::ai::scheduler::settle_recurring_job_outcome_with_reason;
        let conn = setup_db();
        seed_job(&conn, "job-rec", "recurring", "running", "Daily");
        let id = delete_request_of(&conn, "run-1", "job-rec");
        let (status, _) = settle_recurring_job_outcome_with_reason(&conn, "job-rec", JobOutcome::Failed, None);
        assert_eq!(status, "pending", "a first strike is not terminal");
        assert_eq!(state_of(&conn, &id), (None, None), "a non-terminal strike closes nothing");
        conn.execute("UPDATE agent_jobs SET consecutive_failures = 2, status = 'running' WHERE id = 'job-rec'", []).unwrap();
        let (status, _) = settle_recurring_job_outcome_with_reason(&conn, "job-rec", JobOutcome::Failed, None);
        assert_eq!(status, "failed");
        assert!(is_closed_superseded(&conn, &id), "the third strike closes it");
    }

    /// Test 8: a user's Delete on the Active tab closes the request; a refused
    /// cancel (the job is running) closes nothing.
    #[test]
    fn cancelling_a_job_closes_its_delete_requests_but_a_refused_cancel_does_not_948() {
        use crate::ai::tools::execute_cancel_job;
        let conn = setup_db();
        seed_job(&conn, "job-pending", "once", "pending", "A");
        seed_job(&conn, "job-running", "once", "running", "B");
        let a = delete_request_of(&conn, "run-a", "job-pending");
        let b = delete_request_of(&conn, "run-b", "job-running");
        let db = DbState::new(conn);
        execute_cancel_job(&serde_json::json!({ "job_id": "job-pending" }), &db).expect("cancel");
        assert!(execute_cancel_job(&serde_json::json!({ "job_id": "job-running" }), &db).is_err());
        let conn = db.0.lock().unwrap();
        assert!(is_closed_superseded(&conn, &a), "cancel closes it");
        assert_eq!(state_of(&conn, &b), (None, None), "a refused cancel closes nothing");
    }

    /// Test 9: the startup sweep closes requests of ended jobs and leaves the
    /// rest, and a second call closes none. Mutations: remove the sweep call
    /// (the ended half reddens); close for every status (the can-still-run
    /// half reddens). A running helper job is failed by the recovery first,
    /// so its request closes; a running repeating job returns to pending and
    /// its request stays. #1219: a one-time job that ended `done` or `failed`
    /// keeps its request; a deleted one does not.
    #[test]
    fn the_startup_sweep_closes_requests_of_ended_jobs_only_948() {
        use crate::ai::scheduler::recover_jobs_left_running;
        let conn = setup_db();
        let mut ended = Vec::new();
        let mut open = Vec::new();
        for (job, kind, status) in [
            ("j-done", "once", "done"),
            ("j-failed", "once", "failed"),
            ("j-cancelled", "once", "cancelled"),
            ("j-run-once", "once", "running"),
            ("j-pending", "once", "pending"),
            ("j-paused", "once", "paused"),
            ("j-stopped", "once", "stopped"),
            ("j-run-rec", "recurring", "running"),
            ("s-done", "spawn", "done"),
            ("s-failed", "spawn", "failed"),
            ("s-run", "spawn", "running"),
        ] {
            seed_job(&conn, job, kind, status, "Brief");
            let id = delete_request_of(&conn, &format!("run-{}", job), job);
            if ["j-cancelled", "s-done", "s-failed", "s-run"].contains(&job) {
                ended.push(id);
            } else {
                open.push(id);
            }
        }
        let change = request(&conn, "run-x", "j-done", "conn-linear", "save_issue", REASON_JOBS_MAY_ACT_OFF);
        recover_jobs_left_running(&conn).unwrap();
        for id in &ended {
            assert!(is_closed_superseded(&conn, id), "ended job's request closes");
        }
        for id in &open {
            assert_eq!(state_of(&conn, id), (None, None), "a job that can still run, or waits on the user, keeps its request");
        }
        assert_eq!(state_of(&conn, &change), (None, None), "a change request stays");
        assert_eq!(close_delete_requests_of_ended_jobs(&conn, None), Ok(0), "idempotent");
    }

    /// Test 10: a re-armed once job (Run job again) still has its delete
    /// requests superseded by the claim, and the card still loads as
    /// `superseded`. Must pass on old and new code (the request is seeded
    /// pending on a `done` job, as an earlier version left it).
    #[test]
    fn run_job_again_still_supersedes_through_the_claim_948() {
        let conn = setup_db();
        seed_job_from_chat(&conn, "job-1", "once", "done");
        let id = delete_request_of(&conn, "run-1", "job-1");
        crate::ai::scheduler::run_job_once_more(&conn, "job-1").expect("re-arm");
        let claimed = crate::ai::scheduler::claim_due_jobs(&conn, 10).expect("claim");
        assert_eq!(claimed.len(), 1);
        assert_eq!(claimed[0].superseded_delete_requests, 1);
        assert_eq!(consent_card_for(&conn, &id).unwrap().state, "superseded");
    }

    /// Test 11: a failure to close is reported by class only, with no job id,
    /// and never as driver text.
    #[test]
    fn a_failed_close_is_a_class_label_with_no_job_id_948() {
        let conn = setup_db();
        conn.execute_batch("PRAGMA foreign_keys = OFF; DROP TABLE connection_consent_requests;").expect("drop the table to force a failure");
        let err = close_delete_requests_of_ended_jobs(&conn, Some("job-secret-id")).expect_err("no table, so it fails");
        assert_eq!(err, "other");
        let line = close_failure_log_line(err);
        assert_eq!(line, "[CONSENT] Could not close delete requests of an ended job (class=other)");
        assert!(!line.contains("job-secret-id"));
        assert_eq!(close_delete_requests_of_ended_jobs_logged(&conn, Some("job-secret-id")), 0, "the logged form reports zero");
    }

    // ── #1219: Dismiss, and a limit for each reason ──────────

    /// Dismiss, through the command the page calls: it closes this job's open
    /// blocked requests, on every connection, and nothing else. The job's OK
    /// request, another job's requests, the job's own row, and the switch stay
    /// as they are. A second click finds nothing open and changes nothing.
    /// Mutations: drop the `reason` or the `job_id` filter and it reddens.
    #[test]
    fn dismiss_closes_only_this_jobs_blocked_requests_1219() {
        let conn = setup_db();
        seed_job(&conn, "job-1", "once", "done", "One");
        seed_job(&conn, "job-2", "once", "done", "Two");
        let blocked = delete_request_of(&conn, "run-1", "job-1");
        let blocked_elsewhere = request(&conn, "run-1", "job-1", "conn-github", "delete_repo", REASON_DELETES_IN_JOB);
        let earlier = delete_request_of(&conn, "run-0", "job-1");
        conn.execute(
            "UPDATE connection_consent_requests SET resolved_at = datetime('now'), resolution = 'superseded' WHERE id = ?1",
            params![earlier],
        )
        .unwrap();
        let needs_ok = request(&conn, "run-1", "job-1", "conn-linear", "save_issue", REASON_JOBS_MAY_ACT_OFF);
        let other = delete_request_of(&conn, "run-2", "job-2");
        let app = app_with(conn);
        let events = event_counter(&app);
        let before = with_conn(&app, |c| job_row(c, "job-1"));

        for click in 1..=2 {
            consent_dismiss_blocked(app.handle().clone(), "job-1".to_string(), app.state::<DbState>()).expect("dismiss");
            with_conn(&app, |c| {
                for id in [&blocked, &blocked_elsewhere] {
                    assert_eq!(state_of(c, id).1.as_deref(), Some(RESOLUTION_DISMISSED), "click {}", click);
                }
                assert_eq!(state_of(c, &earlier).1.as_deref(), Some(RESOLUTION_SUPERSEDED), "a closed request stays as it was");
                assert_eq!(state_of(c, &needs_ok), (None, None), "Dismiss never answers an OK request");
                assert_eq!(state_of(c, &other), (None, None), "another job's request stays");
                assert_eq!((switch(c, "conn-linear"), switch(c, "conn-github")), (0, 0), "the switch is never changed");
                assert_eq!(job_row(c, "job-1"), before, "the job's own row is not touched");
                assert_eq!(consent_card_for(c, &blocked).unwrap().state, "dismissed", "the card reads it");
            });
        }
        assert!(events.load(std::sync::atomic::Ordering::SeqCst) >= 1, "the page and the cards are told");
    }

    /// Dismiss, through the command the page calls, on a job that failed: its
    /// mark goes and its status and its strikes stay, so the row reads Failed
    /// on Done, and a repeating job still stops at its third failure. Another
    /// job's mark stays. Mutation: clear the strikes too, or drop the job
    /// filter, and this reddens.
    #[test]
    fn dismiss_moves_a_failed_job_to_done_1219() {
        let conn = setup_db();
        seed_job(&conn, "once", "once", "failed", "One");
        seed_job(&conn, "daily", "recurring", "pending", "Two");
        seed_job(&conn, "other", "once", "failed", "Three");
        conn.execute("UPDATE agent_jobs SET last_error = 'reason', consecutive_failures = 2, last_failed_at = '2026-01-01 00:00:00'", []).unwrap();
        let app = app_with(conn);
        let events = event_counter(&app);
        let mark = |id: &str| -> (String, Option<String>, i64, Option<String>) {
            with_conn(&app, |c| {
                c.query_row("SELECT status, last_error, consecutive_failures, last_failed_at FROM agent_jobs WHERE id = ?1", params![id], |r| {
                    Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?))
                })
                .unwrap()
            })
        };
        let since = Some("2026-01-01 00:00:00".to_string());
        for (id, status) in [("once", "failed"), ("daily", "pending")] {
            consent_dismiss_blocked(app.handle().clone(), id.to_string(), app.state::<DbState>()).expect("dismiss");
            assert_eq!(mark(id), (status.to_string(), None, 2, since.clone()), "{}", id);
        }
        assert_eq!(mark("other").1.as_deref(), Some("reason"), "another job's mark stays");
        assert_eq!(events.load(std::sync::atomic::Ordering::SeqCst), 2, "the page is told each time");
    }

    /// Both writes of a Dismiss or neither: when the mark cannot be cleared,
    /// the blocked request stays open too, and only the fixed line comes back.
    #[test]
    fn a_dismiss_that_fails_halfway_changes_nothing_1219() {
        let conn = setup_db();
        seed_job(&conn, "job-1", "once", "failed", "One");
        conn.execute("UPDATE agent_jobs SET last_error = 'reason'", []).unwrap();
        let blocked = delete_request_of(&conn, "run-1", "job-1");
        conn.execute_batch("CREATE TRIGGER refuse BEFORE UPDATE ON agent_jobs BEGIN SELECT RAISE(ABORT, 'secret driver text'); END;").unwrap();
        let app = app_with(conn);
        let err = consent_dismiss_blocked(app.handle().clone(), "job-1".to_string(), app.state::<DbState>()).expect_err("the write is refused");
        assert_only(&err, LINE_ACTION_FAILED);
        with_conn(&app, |c| assert_eq!(state_of(c, &blocked), (None, None), "the request stays open"));
    }

    /// A failed Dismiss returns the fixed line, never lock or database text.
    #[test]
    fn a_failed_dismiss_returns_only_the_fixed_line_1219() {
        let conn = setup_db();
        conn.execute_batch("PRAGMA foreign_keys = OFF; DROP TABLE connection_consent_requests;").expect("drop the table to force a failure");
        let app = app_with(conn);
        let err = consent_dismiss_blocked(app.handle().clone(), "job-1".to_string(), app.state::<DbState>()).expect_err("no table");
        assert_only(&err, LINE_ACTION_FAILED);
        poison(&app);
        let err = consent_dismiss_blocked(app.handle().clone(), "job-1".to_string(), app.state::<DbState>()).expect_err("poisoned");
        assert_only(&err, LINE_ACTION_FAILED);
    }

    /// 20 one-time jobs blocked on a connection and left there do not hide a
    /// real request for an OK, and the other way round. Each reason still
    /// stops at 20. Mutation: count every reason together and this reddens.
    #[test]
    fn blocked_requests_do_not_use_up_the_ok_limit_1219() {
        for (full, free) in [(REASON_DELETES_IN_JOB, REASON_JOBS_MAY_ACT_OFF), (REASON_JOBS_MAY_ACT_OFF, REASON_DELETES_IN_JOB)] {
            let conn = setup_db();
            for i in 0..MAX_PENDING_REQUESTS_PER_CONNECTION {
                assert!(write(&conn, Some(&format!("run-{}", i)), "job-1", "conn-linear", full).is_some());
            }
            assert_eq!(write(&conn, Some("run-over"), "job-1", "conn-linear", full), None, "{} stops at the limit", full);
            assert!(write(&conn, Some("run-over"), "job-1", "conn-linear", free).is_some(), "{} still gets through", free);
        }
    }

    /// A request and its card row in `session`, written directly, so this
    /// test does not depend on the raise path.
    fn request_with_card(conn: &Connection, run: &str, job_id: &str, session: &str, reason: &str) -> String {
        let id = request(conn, run, job_id, "conn-linear", "save_issue", reason);
        conn.execute(
            "INSERT INTO chat_messages_local (id, project_id, thread_id, role, content, created_at, synthetic, job_id, consent_request_id)
             VALUES (?1, 'workspace', ?2, 'assistant', '', datetime('now'), 1, ?3, ?4)",
            params![format!("msg-{}", id), session, job_id, id],
        )
        .expect("card row");
        id
    }

    /// Deleting a job deletes its requests and their cards, wherever the
    /// cards are, through the real delete. Mutation: drop the clean-up call
    /// from `execute_delete_archived_job`, and this reddens.
    #[test]
    fn job_delete_removes_requests_and_cards() {
        let conn = setup_db();
        seed_job_from_chat(&conn, "job-1", "once", "done");
        seed_job_from_chat(&conn, "job-2", "once", "done");
        let in_job_session = request_with_card(&conn, "run-1", "job-1", "sess-job-1", REASON_JOBS_MAY_ACT_OFF);
        // A card for the same job in another session (a wake job's own
        // session is the chat it was created from).
        let elsewhere = request_with_card(&conn, "run-2", "job-1", ORIGIN_SESSION, REASON_DELETES_IN_JOB);
        let kept = request_with_card(&conn, "run-3", "job-2", "sess-job-2", REASON_JOBS_MAY_ACT_OFF);
        let app = app_with(conn);

        crate::ai::tools::execute_delete_archived_job(&serde_json::json!({ "job_id": "job-1" }), &app.state::<DbState>())
            .expect("the job is deleted");

        with_conn(&app, |c| {
            assert_eq!(count(c, "job_id = 'job-1'"), 0, "the job's requests are gone");
            let left: Vec<String> = cards(c).into_iter().map(|row| row.1).collect();
            assert_eq!(left, vec![kept.clone()], "the job's cards are gone, in its session and elsewhere");
            assert!(!left.contains(&in_job_session) && !left.contains(&elsewhere));
            assert_eq!(count(c, "job_id = 'job-2'"), 1, "another job's request stays");
        });
    }

    /// Carried item (a), Matt, #553, 2026-12-10: "Run job again" re-arms a
    /// one-time job only when it ended on its own (done, failed, missed),
    /// never one the user cancelled or stopped, or one marked sent.
    /// Mutation: re-arm any status but running, pending, and paused (the
    /// 4c-2 code), and this reddens.
    #[test]
    fn run_job_again_rearms_only_a_done_failed_or_missed_once_job() {
        let conn = setup_db();
        for status in ["done", "failed", "missed"] {
            let job = format!("job-{}", status);
            seed_job(&conn, &job, "once", status, "Morning brief");
            let id = allowed(&conn, &job, &format!("run-{}", status));
            assert_eq!(run_job_again_for_request(&conn, &id).unwrap().1, RunOnceMoreOutcome::Started, "{} is re-armed", status);
            let (now, _, due) = job_row(&conn, &job);
            assert_eq!((now.as_str(), due), ("pending", 1), "{} is runnable and due now", status);
        }
        for status in ["cancelled", "stopped", "sent"] {
            let job = format!("job-{}", status);
            seed_job(&conn, &job, "once", status, "Morning brief");
            let id = allowed(&conn, &job, &format!("run-{}", status));
            let err = run_job_again_for_request(&conn, &id).expect_err("not re-armed");
            assert!(err.contains(status), "the refusal says why: {}", err);
            assert_eq!(job_row(&conn, &job).0, status, "a {} job is left as it is", status);
        }
    }

    // ── #782 PR 2: the card shows three fixed lines, never raw error text ──

    const LINE_ACTION_FAILED: &str = "Pane couldn't make that change. Nothing was changed. Try again.";
    const LINE_LOAD_FAILED: &str = "Pane couldn't load this request. Try again in a moment.";
    const LINE_GONE: &str = "This request is no longer available.";

    /// Words that only raw lock, SQLite, or prefixed errors carry.
    const LEAK_WORDS: [&str; 10] =
        ["lock", "poison", "failed:", "allow:", "not now:", "run job again:", "sqlite", "no such table", "sqlite-detail-xyz", "SELECT"];

    fn assert_only(err: &str, line: &str) {
        assert_eq!(err, line);
        let lower = err.to_lowercase();
        for word in LEAK_WORDS {
            assert!(!lower.contains(&word.to_lowercase()), "the line must not carry {:?}: {}", word, err);
        }
    }

    fn poison(app: &tauri::App<tauri::test::MockRuntime>) {
        let db = app.state::<DbState>().0.clone();
        let joined = std::thread::spawn(move || {
            let _guard = db.lock().unwrap();
            panic!("poisoning the database lock on purpose");
        })
        .join();
        assert!(joined.is_err());
        assert!(app.state::<DbState>().0.lock().is_err(), "the lock is poisoned");
    }

    fn pending_change(conn: &Connection) -> String {
        seed_job(conn, "job-1", "once", "done", "Morning brief");
        request(conn, "run-1", "job-1", "conn-linear", "save_issue", REASON_JOBS_MAY_ACT_OFF)
    }

    #[test]
    fn a_poisoned_lock_in_consent_card_get_returns_only_the_fixed_line() {
        let conn = setup_db();
        let id = pending_change(&conn);
        let app = app_with(conn);
        poison(&app);
        let err = consent_card_get(id, app.state::<DbState>()).expect_err("poisoned");
        assert_only(&err, LINE_LOAD_FAILED);
    }

    #[test]
    fn a_poisoned_lock_in_consent_request_allow_returns_only_the_fixed_line() {
        let conn = setup_db();
        let id = pending_change(&conn);
        let app = app_with(conn);
        poison(&app);
        let err = consent_request_allow(app.handle().clone(), id, app.state::<DbState>()).expect_err("poisoned");
        assert_only(&err, LINE_ACTION_FAILED);
    }

    #[test]
    fn a_poisoned_lock_in_consent_request_dismiss_returns_only_the_fixed_line() {
        let conn = setup_db();
        let id = pending_change(&conn);
        let app = app_with(conn);
        poison(&app);
        let err = consent_request_dismiss(app.handle().clone(), id, app.state::<DbState>()).expect_err("poisoned");
        assert_only(&err, LINE_ACTION_FAILED);
    }

    #[test]
    fn a_poisoned_lock_in_consent_run_job_again_returns_only_the_fixed_line() {
        let conn = setup_db();
        let id = pending_change(&conn);
        let app = app_with(conn);
        poison(&app);
        let err = consent_run_job_again(app.handle().clone(), id, app.state::<DbState>(), app.state::<SchedulerWake>())
            .expect_err("poisoned");
        assert_only(&err, LINE_ACTION_FAILED);
    }

    #[test]
    fn the_card_load_returns_the_fixed_line_when_the_query_fails() {
        let conn = setup_db();
        let id = pending_change(&conn);
        conn.execute_batch("PRAGMA foreign_keys = OFF; DROP TABLE connection_consent_requests;").unwrap();
        let err = consent_card_for(&conn, &id).expect_err("the query fails");
        assert_only(&err, LINE_LOAD_FAILED);
        assert!(!err.contains(&id), "no request id");
        let app = app_with(conn);
        let err = consent_card_get(id, app.state::<DbState>()).expect_err("the command fails the same way");
        assert_only(&err, LINE_LOAD_FAILED);
    }

    #[test]
    fn a_missing_request_returns_the_not_found_line_without_its_id() {
        let conn = setup_db();
        let id = "req-secret-id-123";
        for err in [
            consent_card_for(&conn, id).expect_err("card"),
            allow_consent_request(&conn, id).expect_err("allow"),
            dismiss_consent_request(&conn, id).expect_err("not now"),
            run_job_again_for_request(&conn, id).map(|_| ()).expect_err("run again"),
        ] {
            assert_only(&err, LINE_GONE);
            assert!(!err.contains(id), "no request id: {}", err);
        }
    }

    /// Mutation: map the failure to the raw text again, and this reddens.
    #[test]
    fn a_failed_allow_changes_nothing_and_returns_the_fixed_line() {
        let conn = setup_db();
        let id = pending_change(&conn);
        let other = request(&conn, "run-2", "job-1", "conn-linear", "other_tool", REASON_JOBS_MAY_ACT_OFF);
        conn.execute_batch(
            "CREATE TRIGGER fail_connection_update BEFORE UPDATE ON connections BEGIN SELECT RAISE(ABORT, 'sqlite-detail-xyz'); END;",
        )
        .unwrap();
        let err = allow_consent_request(&conn, &id).expect_err("the switch write fails");
        assert_only(&err, LINE_ACTION_FAILED);
        assert_eq!(switch(&conn, "conn-linear"), 0, "the switch stays off");
        assert_eq!(state_of(&conn, &id), (None, None), "the request stays pending");
        assert_eq!(state_of(&conn, &other), (None, None), "the other request stays pending");
    }

    #[test]
    fn a_failed_not_now_changes_nothing_and_returns_the_fixed_line() {
        let conn = setup_db();
        let id = pending_change(&conn);
        conn.execute_batch(
            "CREATE TRIGGER fail_request_update BEFORE UPDATE ON connection_consent_requests BEGIN SELECT RAISE(ABORT, 'sqlite-detail-xyz'); END;",
        )
        .unwrap();
        let err = dismiss_consent_request(&conn, &id).expect_err("the update fails");
        assert_only(&err, LINE_ACTION_FAILED);
        assert_eq!(state_of(&conn, &id), (None, None), "the request stays pending");
        assert_eq!(switch(&conn, "conn-linear"), 0, "the switch does not move");
    }

    #[test]
    fn a_failed_run_job_again_changes_nothing_and_returns_the_fixed_line() {
        let conn = setup_db();
        seed_job(&conn, "job-1", "once", "done", "Morning brief");
        let id = allowed(&conn, "job-1", "run-1");
        let before = job_row(&conn, "job-1");
        let request_before = state_of(&conn, &id);
        conn.execute_batch(
            "CREATE TRIGGER fail_job_update BEFORE UPDATE ON agent_jobs BEGIN SELECT RAISE(ABORT, 'sqlite-detail-xyz'); END;",
        )
        .unwrap();
        let err = run_job_again_for_request(&conn, &id).map(|_| ()).expect_err("the re-arm fails");
        assert_only(&err, LINE_ACTION_FAILED);
        assert_eq!(job_row(&conn, "job-1"), before, "the job is as it was");
        assert_eq!(state_of(&conn, &id), request_before, "the request is as it was");
    }

    /// Mutation: change one word in any of these sentences, and this reddens.
    #[test]
    fn deliberate_refusals_keep_their_exact_sentences() {
        let conn = setup_db();
        let closed = "This request is already closed.";
        // Allow on a closed request.
        let id = pending_change(&conn);
        dismiss_consent_request(&conn, &id).unwrap();
        assert_eq!(allow_consent_request(&conn, &id).unwrap_err(), closed);
        // Not now on a closed request.
        assert_eq!(dismiss_consent_request(&conn, &id).unwrap_err(), closed);
        // The cancelled and stopped jobs.
        for status in ["cancelled", "stopped"] {
            let job = format!("job-{}", status);
            seed_job(&conn, &job, "once", status, "Morning brief");
            let id = allowed(&conn, &job, &format!("run-{}", status));
            assert_eq!(
                run_job_again_for_request(&conn, &id).map(|_| ()).unwrap_err(),
                format!("This job was {}, so it can't be run again from here.", status)
            );
        }
    }
}
