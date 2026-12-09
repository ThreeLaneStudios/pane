//! §41.7 and §41.9, build PR 4c-1 (#553): the per-run consent request data
//! layer. One `connection_consent_requests` row is a request for the user's
//! OK, raised when a background job's call on a connection is refused by
//! the job gate (`chat.rs`, `check_connection_job_gate`).
//!
//! This file holds the request writer and the value checks the spec lists.
//! 4c-2 adds the card's commands here, and 4c-3 calls the writer from the
//! gate's refusal branch. Until 4c-3 lands, nothing calls the writer in
//! production.
//!
//! Not a tool-dispatch file: no agent tool names anything here, and the
//! switch writer (`set_jobs_may_act`) stays in `mcp_connections.rs`.

use rusqlite::{params, Connection, OptionalExtension};

/// `reason` for an `acts` call refused because the connection's
/// "Background jobs may act here" switch is off.
pub const REASON_JOBS_MAY_ACT_OFF: &str = "jobs_may_act_off";
/// `reason` for a `deletes` call, which a background job is never allowed.
pub const REASON_DELETES_IN_JOB: &str = "deletes_in_job";
/// The valid `reason` values (§41.2, Rust-validated, no SQL CHECK).
pub const VALID_REASONS: [&str; 2] = [REASON_JOBS_MAY_ACT_OFF, REASON_DELETES_IN_JOB];

/// The user clicked Allow (or turned the switch on in Settings).
pub const RESOLUTION_ALLOWED: &str = "allowed";
/// The user clicked Not now.
pub const RESOLUTION_DISMISSED: &str = "dismissed";
/// A delete request closed by Pane when its job's next run starts or the
/// job is deleted (Matt's ruling 1 on Kitteh's scope, #553).
pub const RESOLUTION_SUPERSEDED: &str = "superseded";
/// The valid `resolution` values (§41.2, Rust-validated, no SQL CHECK). A
/// pending request has `resolved_at` and `resolution` both NULL.
pub const VALID_RESOLUTIONS: [&str; 3] = [RESOLUTION_ALLOWED, RESOLUTION_DISMISSED, RESOLUTION_SUPERSEDED];

/// At most this many requests per connection can be pending at once
/// (§41.7, Matt's ruling 5). Past it, the job is still refused and the
/// refusal is still logged, but no new row is written.
pub const MAX_PENDING_REQUESTS_PER_CONNECTION: i64 = 20;

/// The stored tool name is cut to this many characters (§41.2).
pub const TOOL_NAME_MAX_CHARS: usize = 64;

/// The tool's own name as the service calls it, reduced to `A-Z a-z 0-9 _ -`
/// and cut to 64 characters (§41.2, §41.9). The service picks this name, so
/// it is untrusted: markup, bidi controls, control characters, and spaces
/// are dropped, not replaced. Used for the stored `tool_name` and for the
/// tool name in the job gate's refusal text, so the two always agree.
pub fn sanitize_tool_name(raw: &str) -> String {
    raw.chars()
        .filter(|c| c.is_ascii_alphanumeric() || *c == '_' || *c == '-')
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
/// 4c-2 and 4c-3 call it before they close a request.
#[allow(dead_code)] // no production caller until 4c-2 (Allow, Not now) and 4c-3 (supersede); exercised by this file's tests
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
/// already has `MAX_PENDING_REQUESTS_PER_CONNECTION` pending requests. The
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
#[allow(dead_code)] // no production caller until 4c-3 wires it into the job gate's refusal branch; exercised by this file's tests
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
                    WHERE connection_id = ?2 AND resolved_at IS NULL) < ?9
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
            "[CONSENT] Request not written: connection={} already has {} pending requests (job={} run={} reason={})",
            connection_id, MAX_PENDING_REQUESTS_PER_CONNECTION, job_id, run_key, reason
        ),
    }
    Ok(None)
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
        assert_eq!(write(&conn, Some("run-20"), "job-2", "conn-linear", REASON_DELETES_IN_JOB), None, "the cap counts every pending request on the connection");
        assert_eq!(count(&conn, "connection_id = 'conn-linear'"), MAX_PENDING_REQUESTS_PER_CONNECTION);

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
}
