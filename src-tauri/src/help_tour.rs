//! Pane Help (#1301): Guide, the Pane Help session, and tour progress
//! (`docs/spec/onboarding.md` §6.8).

use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use tauri::State;

use crate::agents::{self, CreateLocalAgentRequest};
use crate::ai::openrouter::split_system_cache_tail;
use crate::ai::provider::ChatMessage;
use crate::database::{self, DbState};
use crate::filesystem_policy::{ExistingKind, PaneFs, PaneRoot};
use crate::help::{self, Desk, HelpDoc, Lesson};

/// The `ai_settings` key that holds the tour.
pub(crate) const TOUR_KEY: &str = "help_tour";
/// The shape of the saved value. A value with another version is unreadable.
const VERSION: u32 = 1;
/// The `project_id` of a Home session.
const HOME: &str = "workspace";

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum TourStatus {
    Starting,
    Active,
    Done,
    Skipped,
}

#[derive(Debug, Serialize)]
pub struct HelpTourState {
    pub status: TourStatus,
    pub agent_id: String,
    pub session_id: Option<String>,
    pub lesson_id: String,
    pub lesson_number: usize,
    pub agent_name: String,
    pub agent_description: String,
    pub session_name: String,
    pub list_title: String,
    pub lesson_count: usize,
    /// The project a `project_board` lesson shows, or `None` when there is none.
    pub desk_project_id: Option<String>,
    pub lessons: Vec<HelpTourLesson>,
}

#[derive(Debug, Serialize)]
pub struct HelpTourLesson {
    pub id: String,
    pub number: usize,
    pub title: String,
    pub subtitle: String,
    pub desk: Desk,
    pub done: bool,
    pub current: bool,
}

#[derive(Debug, Serialize)]
pub struct HelpTourMessage {
    pub id: String,
    pub session_id: String,
    pub lesson_id: String,
    pub content: String,
}

/// What the `help_tour` row holds.
#[derive(Debug, Serialize, Deserialize)]
struct Tour {
    version: u32,
    status: TourStatus,
    agent_id: String,
    session_id: Option<String>,
    lesson_id: String,
    lesson_number: usize,
}

/// A saved setting, or `None` when there is no row. Unlike `get_ai_setting`, a
/// read that fails is an error, so it is never taken for "not set".
fn read_setting(conn: &Connection, key: &str) -> Result<Option<String>, String> {
    conn.query_row(
        "SELECT value FROM ai_settings WHERE key = ?1",
        params![key],
        |row| row.get(0),
    )
    .optional()
    .map_err(|e| format!("Failed to read setting '{key}': {e}"))
}

fn load_tour(conn: &Connection) -> Result<Option<Tour>, String> {
    let Some(value) = read_setting(conn, TOUR_KEY)? else {
        return Ok(None);
    };
    let tour: Tour = serde_json::from_str(&value)
        .map_err(|e| format!("The saved help tour cannot be read: {e}"))?;
    if tour.version != VERSION {
        return Err(format!(
            "The saved help tour cannot be read: unknown version {}",
            tour.version
        ));
    }
    Ok(Some(tour))
}

fn tour_json(tour: &Tour) -> Result<String, String> {
    serde_json::to_string(tour).map_err(|e| format!("Failed to encode the help tour: {e}"))
}

fn save_tour(conn: &Connection, tour: &Tour) -> Result<(), String> {
    database::set_ai_setting(conn, TOUR_KEY, &tour_json(tour)?)
}

/// Writes settings and runs `also` in one transaction. `config.json` is
/// rewritten only after the commit, so it never holds a value that was undone.
fn save_together(
    conn: &Connection,
    settings: &[(&str, &str)],
    also: impl FnOnce(&Connection) -> Result<(), String>,
) -> Result<(), String> {
    let tx = conn
        .unchecked_transaction()
        .map_err(|e| format!("Failed to begin the help tour save: {e}"))?;
    also(&tx)?;
    for (key, value) in settings {
        tx.execute(
            "INSERT OR REPLACE INTO ai_settings (key, value) VALUES (?1, ?2)",
            params![key, value],
        )
        .map_err(|e| format!("Failed to save setting '{key}': {e}"))?;
    }
    tx.commit()
        .map_err(|e| format!("Failed to commit the help tour save: {e}"))?;
    database::flush_ai_to_config_all_keys(conn)
}

/// The agent's `runtime_type`, or `None` when there is no such agent row.
fn agent_runtime(conn: &Connection, agent_id: &str) -> Result<Option<Option<String>>, String> {
    conn.query_row(
        "SELECT runtime_type FROM ai_agents WHERE id = ?1",
        params![agent_id],
        |row| row.get(0),
    )
    .optional()
    .map_err(|e| format!("Failed to read the help agent: {e}"))
}

fn is_openclaw(conn: &Connection, agent_id: &str) -> Result<bool, String> {
    Ok(agent_runtime(conn, agent_id)?.flatten().as_deref() == Some("openclaw"))
}

/// The lessons this tour's agent can follow, in file order.
fn applicable(doc: &HelpDoc, openclaw: bool) -> impl Iterator<Item = &Lesson> {
    doc.lessons
        .iter()
        .filter(move |lesson| !openclaw || lesson.applies_to_openclaw)
}

/// Lesson N. The saved id is what counts. The number is the fallback when an
/// update has removed that id.
fn current_lesson<'a>(doc: &'a HelpDoc, tour: &Tour, openclaw: bool) -> Result<&'a Lesson, String> {
    let at = doc
        .lessons
        .iter()
        .find(|lesson| lesson.id == tour.lesson_id)
        .map_or(tour.lesson_number, |lesson| lesson.number);
    applicable(doc, openclaw)
        .find(|lesson| lesson.number >= at)
        .or_else(|| applicable(doc, openclaw).last())
        .ok_or_else(|| "The lesson file has no lesson for this agent".to_string())
}

/// The newest project, not a folder or a system project, however it was made.
/// Times are compared as times: their spelling differs between writers.
fn newest_project(conn: &Connection) -> Result<Option<String>, String> {
    conn.query_row(
        "SELECT id FROM projects WHERE parent_id IS NULL AND COALESCE(is_system, 0) = 0 \
         ORDER BY julianday(created_at) DESC, rowid DESC LIMIT 1",
        [],
        |row| row.get(0),
    )
    .optional()
    .map_err(|e| format!("Failed to read the newest project: {e}"))
}

fn view(conn: &Connection, tour: Tour) -> Result<HelpTourState, String> {
    let doc = help::bundled()?;
    let openclaw = is_openclaw(conn, &tour.agent_id)?;
    let at = current_lesson(&doc, &tour, openclaw)?;
    let (lesson_id, lesson_number) = (at.id.clone(), at.number);
    let done = tour.status == TourStatus::Done;
    let lessons = applicable(&doc, openclaw)
        .map(|lesson| HelpTourLesson {
            id: lesson.id.clone(),
            number: lesson.number,
            title: lesson.title.clone(),
            subtitle: lesson.subtitle.clone(),
            desk: lesson.desk,
            done: done || lesson.number < lesson_number,
            current: !done && lesson.number == lesson_number,
        })
        .collect();
    Ok(HelpTourState {
        status: tour.status,
        agent_id: tour.agent_id,
        session_id: tour.session_id,
        lesson_id,
        lesson_number,
        lesson_count: doc.lessons.len(),
        desk_project_id: newest_project(conn)?,
        agent_name: doc.agent_name,
        agent_description: doc.agent_description,
        session_name: doc.session_name,
        list_title: doc.list_title,
        lessons,
    })
}

/// Whether there is a lesson list to open (`show_view`). It reads what
/// `help_tour_state` reads, so a tour the page cannot draw is an error here too.
pub(crate) fn has_tour(conn: &Connection) -> Result<bool, String> {
    let state = load_tour(conn)?.map(|tour| view(conn, tour)).transpose()?;
    Ok(state.is_some())
}

/// Saves a lesson as an assistant message in the tour's session, attributed to
/// the session's agent. A message already saved under `id` is left as it is.
fn insert_lesson_message(
    conn: &Connection,
    id: &str,
    session_id: &str,
    content: &str,
) -> Result<(), String> {
    let (project_id, agent_id): (String, Option<String>) = conn
        .query_row(
            "SELECT project_id, agent_id FROM chat_sessions WHERE id = ?1",
            params![session_id],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .map_err(|e| format!("Failed to read the help session: {e}"))?;
    // Not `INSERT OR IGNORE`: the chat search trigger runs before an ignored
    // row too, and would corrupt the index for the row already there.
    conn.execute(
        "INSERT INTO chat_messages_local (id, project_id, thread_id, role, content, created_at, agent_id) \
         SELECT ?1, ?2, ?3, 'assistant', ?4, datetime('now'), ?5 \
         WHERE NOT EXISTS (SELECT 1 FROM chat_messages_local WHERE id = ?1)",
        params![id, project_id, session_id, content, agent_id],
    )
    .map_err(|e| format!("Failed to save the lesson message: {e}"))?;
    Ok(())
}

fn message_id(session_id: &str, lesson_id: &str) -> String {
    format!("help-{session_id}-{lesson_id}")
}

/// The workspace folder name of the agent the tour holds.
fn guide_folder(agent_id: &str) -> Result<String, String> {
    Ok(uuid::Uuid::parse_str(agent_id)
        .map_err(|e| format!("The saved help agent id is not valid: {e}"))?
        .simple()
        .to_string()
        .to_uppercase())
}

/// The workspace folder name of a `starting` tour, or `None` when no start is
/// waiting to be finished. The launch integrity check leaves that folder for the
/// start to finish (`docs/spec/agents.md` §24.13).
pub(crate) fn starting_tour_folder(conn: &Connection) -> Result<Option<String>, String> {
    match load_tour(conn)? {
        Some(tour) if tour.status == TourStatus::Starting => guide_folder(&tour.agent_id).map(Some),
        _ => Ok(None),
    }
}

/// Creates Guide under the id the tour row already holds.
fn create_guide(
    conn: &Connection,
    doc: &HelpDoc,
    agent_id: &str,
    runtime_type: &str,
    model: &str,
) -> Result<(), String> {
    // `create_local_agent_impl` accepts "openclaw", and those rows come only
    // from the gateway import.
    if runtime_type == "openclaw" {
        return Err("The help tour cannot create an OpenClaw agent".to_string());
    }
    let workspace_path = guide_folder(agent_id)?;
    // One folder, one agent.
    let taken: bool = conn
        .query_row(
            "SELECT EXISTS(SELECT 1 FROM ai_agents WHERE workspace_path = ?1)",
            params![workspace_path],
            |row| row.get(0),
        )
        .map_err(|e| format!("Failed to check the help agent's folder: {e}"))?;
    if taken {
        return Err("The help agent's folder already belongs to another agent".to_string());
    }
    let request = CreateLocalAgentRequest {
        name: doc.agent_name.clone(),
        model: Some(model.to_string()),
        description: Some(doc.agent_description.clone()),
        runtime_type: runtime_type.to_string(),
        make_default: false,
    };
    agents::create_local_agent_impl(
        conn,
        &request,
        &database::get_pane_root(),
        agent_id,
        &workspace_path,
    )?;
    Ok(())
}

/// The saved session, else one this agent already has under the lesson file's
/// session name, else a new Home session that becomes the active one.
fn find_or_create_session(conn: &Connection, doc: &HelpDoc, tour: &Tour) -> Result<String, String> {
    let found: Option<String> = conn
        .query_row(
            "SELECT id FROM chat_sessions \
             WHERE id = ?1 OR (project_id = ?2 AND agent_id = ?3 AND title = ?4) \
             ORDER BY id IS ?1 DESC, created_at LIMIT 1",
            params![tour.session_id, HOME, tour.agent_id, doc.session_name],
            |row| row.get(0),
        )
        .optional()
        .map_err(|e| format!("Failed to look for the help session: {e}"))?;
    match found {
        Some(id) => Ok(id),
        None => crate::ai::chat::create_session_internal_titled(
            conn,
            HOME,
            &tour.agent_id,
            "user",
            true,
            None,
            &doc.session_name,
        )
        .map(|session| session.id),
    }
}

/// Finishes a `starting` tour, creating only what is missing. `create_with` is
/// the provider and model for a Guide that has no row yet. The tour becomes
/// `active`, and setup is marked complete, together and last.
fn finish_start(
    conn: &Connection,
    mut tour: Tour,
    create_with: Option<(&str, &str)>,
) -> Result<Tour, String> {
    let doc = help::bundled()?;
    if agent_runtime(conn, &tour.agent_id)?.is_none() {
        let (runtime_type, model) = create_with
            .ok_or_else(|| "The help agent has not been created".to_string())?;
        create_guide(conn, &doc, &tour.agent_id, runtime_type, model)?;
    }

    let openclaw = is_openclaw(conn, &tour.agent_id)?;
    // An OpenClaw agent keeps its own Soul. Guide's is written only into an
    // empty file, so an edit is never overwritten.
    if !openclaw {
        let soul = crate::notes::read_agent_system_file(conn, &tour.agent_id, "SOUL.md")?;
        if soul.map_or(true, |text| text.trim().is_empty()) {
            crate::notes::write_agent_system_file(conn, &tour.agent_id, "SOUL.md", help::GUIDE_SOUL)?;
        }
    }

    let session_id = find_or_create_session(conn, &doc, &tour)?;
    tour.session_id = Some(session_id.clone());
    save_tour(conn, &tour)?;

    let lesson = current_lesson(&doc, &tour, openclaw)?;
    insert_lesson_message(
        conn,
        &message_id(&session_id, &lesson.id),
        &session_id,
        &lesson.message(),
    )?;

    tour.status = TourStatus::Active;
    save_together(
        conn,
        &[
            (TOUR_KEY, &tour_json(&tour)?),
            ("greeting_sent", "true"),
            ("onboarding_completed", "true"),
        ],
        |_| Ok(()),
    )?;
    eprintln!("[HELP-TOUR] Started: agent={}, session={session_id}", tour.agent_id);
    Ok(tour)
}

/// Run at launch, before the setup checks: finishes a start that was cut off
/// after its agent was saved. With no agent row, the checks show setup again.
pub(crate) fn resume_interrupted_start(conn: &Connection) -> Result<(), String> {
    let Some(tour) = load_tour(conn)? else {
        return Ok(());
    };
    if tour.status != TourStatus::Starting || agent_runtime(conn, &tour.agent_id)?.is_none() {
        return Ok(());
    }
    eprintln!("[HELP-TOUR] Resuming an interrupted start");
    finish_start(conn, tour, None)?;
    Ok(())
}

fn setup_completed(conn: &Connection) -> Result<bool, String> {
    let completed = read_setting(conn, "onboarding_completed")?;
    Ok(completed.is_some_and(|value| value.trim_matches('"') == "true"))
}

/// Removes the folder a cut-off start left, only if it holds nothing: an empty
/// or missing `SOUL.md` and `MEMORY.md`, an empty `logs`, and the generated
/// `IDENTITY.md`. A folder an agent holds, or one with anything else, is kept.
/// Files are removed one at a time, so nothing else can be deleted with them.
fn remove_empty_guide_folder(conn: &Connection, folder: &str) -> Result<(), String> {
    let held: bool = conn
        .query_row(
            "SELECT EXISTS(SELECT 1 FROM ai_agents WHERE workspace_path = ?1)",
            params![folder],
            |row| row.get(0),
        )
        .map_err(|e| format!("Failed to check the help agent's folder: {e}"))?;
    if held {
        return Ok(());
    }
    let pane_fs = PaneFs::from_pane_root(database::get_pane_root())
        .map_err(|e| format!("Filesystem policy error: {e}"))?;
    let relative = PaneFs::relative_from_names([folder])
        .map_err(|e| format!("Invalid help agent folder: {e}"))?;
    let dir = match pane_fs.authorize_existing(PaneRoot::System, &relative, ExistingKind::Directory) {
        Ok(dir) => dir,
        Err(e) if e.is_not_found() => return Ok(()),
        Err(e) => return Err(format!("Failed to authorize the help agent's folder: {e}")),
    };
    let read_error = |e: std::io::Error| format!("Failed to read the help agent's folder: {e}");
    let mut files = Vec::new();
    // Non-recursive removals, so `logs` goes before the folder that holds it.
    let mut dirs = Vec::new();
    for entry in std::fs::read_dir(dir.as_path()).map_err(read_error)? {
        let entry = entry.map_err(read_error)?;
        let kind = entry.file_type().map_err(read_error)?;
        let name = entry.file_name().to_string_lossy().to_string();
        let empty = match name.as_str() {
            "IDENTITY.md" => kind.is_file(),
            "SOUL.md" | "MEMORY.md" => {
                kind.is_file() && entry.metadata().map_err(read_error)?.len() == 0
            }
            "logs" => {
                kind.is_dir()
                    && std::fs::read_dir(entry.path())
                        .map_err(read_error)?
                        .next()
                        .is_none()
            }
            _ => false,
        };
        if !empty {
            eprintln!("[HELP-TOUR] Keeping folder {folder}: it has content");
            return Ok(());
        }
        if kind.is_dir() {
            dirs.push(relative.join(name));
        } else {
            files.push(name);
        }
    }
    for name in files {
        pane_fs
            .remove_file(PaneRoot::System, &relative.join(name))
            .map_err(|e| format!("Failed to remove the help agent's folder: {e}"))?;
    }
    dirs.push(relative);
    for path in &dirs {
        pane_fs
            .remove_dir(PaneRoot::System, path)
            .map_err(|e| format!("Failed to remove the help agent's folder: {e}"))?;
    }
    eprintln!("[HELP-TOUR] Removed the empty folder {folder}");
    Ok(())
}

/// Forgets a `starting` tour that has no agent row. A folder that cannot be
/// removed is reported and does not stop the start.
fn drop_unstarted_tour(conn: &Connection, tour: &Tour) -> Result<(), String> {
    eprintln!("[HELP-TOUR] Dropping an unfinished start: agent={}", tour.agent_id);
    // An imported agent's id need not name a folder, and then there is none.
    if let Ok(folder) = guide_folder(&tour.agent_id) {
        if let Err(e) = remove_empty_guide_folder(conn, &folder) {
            eprintln!("[HELP-TOUR] {e}");
        }
    }
    conn.execute("DELETE FROM ai_settings WHERE key = ?1", params![TOUR_KEY])
        .map_err(|e| format!("Failed to drop the unfinished help tour: {e}"))?;
    database::flush_ai_to_config_all_keys(conn)
}

/// The seven start rules of §6.8, in order.
fn start(conn: &Connection, runtime_type: &str, model: &str) -> Result<Option<Tour>, String> {
    let model = model.trim();
    let create_with = Some((runtime_type, model));
    // 1 and 2: a tour that exists is finished if it was cut off, else left alone.
    if let Some(tour) = load_tour(conn)? {
        if tour.status != TourStatus::Starting {
            return Ok(Some(tour));
        }
        let no_agent = agent_runtime(conn, &tour.agent_id)?.is_none();
        // With no agent row, a start cannot be finished once setup is complete,
        // or by an OpenClaw start, which creates no agent. The rules below apply.
        if no_agent && (setup_completed(conn)? || runtime_type == "openclaw") {
            drop_unstarted_tour(conn, &tour)?;
        } else {
            if no_agent && model.is_empty() {
                return Err("Choose a model for the help agent".to_string());
            }
            return finish_start(conn, tour, create_with).map(Some);
        }
    }
    // 3: an existing install.
    if setup_completed(conn)? {
        return Ok(None);
    }
    // 4: an OpenClaw default agent is used as it is.
    let openclaw_default = match agents::resolve_designated_default_agent_id(conn)? {
        Some(id) if is_openclaw(conn, &id)? => Some(id),
        _ => None,
    };
    let agent_id = match openclaw_default {
        Some(id) => id,
        None => {
            // 5: an install that already has agents, even when OpenClaw was just paired.
            let has_agents: bool = conn
                .query_row("SELECT EXISTS(SELECT 1 FROM ai_agents)", [], |row| row.get(0))
                .map_err(|e| format!("Failed to look for agents: {e}"))?;
            if has_agents {
                return Ok(None);
            }
            // 6
            if runtime_type == "openclaw" {
                return Err("There is no OpenClaw agent to open the help session with".to_string());
            }
            // 7. The request is checked before anything is saved.
            if model.is_empty() {
                return Err("Choose a model for the help agent".to_string());
            }
            if !matches!(runtime_type, "openrouter" | "anthropic" | "ollama" | "venice") {
                return Err(format!("Invalid runtime_type: '{runtime_type}'"));
            }
            uuid::Uuid::new_v4().to_string()
        }
    };
    let doc = help::bundled()?;
    let openclaw = is_openclaw(conn, &agent_id)?;
    let first = applicable(&doc, openclaw)
        .next()
        .ok_or_else(|| "The lesson file has no lesson for this agent".to_string())?;
    let tour = Tour {
        version: VERSION,
        status: TourStatus::Starting,
        agent_id,
        session_id: None,
        lesson_id: first.id.clone(),
        lesson_number: first.number,
    };
    // Saved before anything is created, so a cut-off start can be finished.
    save_tour(conn, &tour)?;
    finish_start(conn, tour, create_with).map(Some)
}

/// Advances only when `expected_lesson_id` is the current lesson of an active tour.
fn next(conn: &Connection, expected_lesson_id: &str) -> Result<Option<HelpTourMessage>, String> {
    let Some(mut tour) = load_tour(conn)? else {
        return Ok(None);
    };
    if tour.status != TourStatus::Active {
        return Ok(None);
    }
    let doc = help::bundled()?;
    let openclaw = is_openclaw(conn, &tour.agent_id)?;
    let current = current_lesson(&doc, &tour, openclaw)?;
    if current.id != expected_lesson_id {
        return Ok(None);
    }
    let Some(lesson) = applicable(&doc, openclaw).find(|lesson| lesson.number > current.number)
    else {
        tour.status = TourStatus::Done;
        save_tour(conn, &tour)?;
        return Ok(None);
    };
    let session_id = tour
        .session_id
        .clone()
        .ok_or_else(|| "The help tour has no session".to_string())?;
    let message = HelpTourMessage {
        id: message_id(&session_id, &lesson.id),
        session_id,
        lesson_id: lesson.id.clone(),
        content: lesson.message(),
    };
    tour.lesson_id = lesson.id.clone();
    tour.lesson_number = lesson.number;
    save_together(conn, &[(TOUR_KEY, &tour_json(&tour)?)], |tx| {
        insert_lesson_message(tx, &message.id, &message.session_id, &message.content)
    })?;
    Ok(Some(message))
}

/// The Pane Help lesson block for `session_id`, or `None` when it gets none:
/// only the tour's saved session does, once the tour has started (§6.8). All
/// but the two framing sentences comes from the lesson file.
fn lesson_block(conn: &Connection, session_id: &str) -> Result<Option<String>, String> {
    let Some(tour) = load_tour(conn)? else {
        return Ok(None);
    };
    if tour.status == TourStatus::Starting || tour.session_id.as_deref() != Some(session_id) {
        return Ok(None);
    }
    let doc = help::bundled()?;
    let openclaw = is_openclaw(conn, &tour.agent_id)?;
    let mut block = String::from(
        "\n\n## Pane Help lesson doc\n\nThis is the Pane Help session. Answer questions about Pane from this doc only.",
    );
    for lesson in applicable(&doc, openclaw) {
        block.push_str(&format!(
            "\n\n### Lesson {}: {}\n\n{}",
            lesson.number,
            lesson.title,
            lesson.message()
        ));
    }
    if tour.status == TourStatus::Active {
        let lesson = current_lesson(&doc, &tour, openclaw)?;
        block.push_str(&format!(
            "\n\n## Current lesson\n\nThe user is on lesson {} of {}: {}. Asking a question does not move the lesson. Only the Next button does.",
            lesson.number,
            doc.lessons.len(),
            lesson.title
        ));
    }
    Ok(Some(block))
}

/// Tells the AI which Pane Help lesson the user is on: puts the lesson block
/// into the built system message, ahead of the clock paragraph. It is added
/// after the builder so that no lesson line is moved as workspace context is.
/// A tour that cannot be read is logged and the messages are sent as built.
pub(crate) fn add_lesson_block(conn: &Connection, session_id: &str, messages: &mut [ChatMessage]) {
    let block = match lesson_block(conn, session_id) {
        Ok(Some(block)) => block,
        Ok(None) => return,
        Err(e) => {
            eprintln!("[HELP-TOUR] The lesson doc was left out of the prompt: {e}");
            return;
        }
    };
    let Some(system) = messages.iter_mut().find(|message| message.role == "system") else {
        eprintln!("[HELP-TOUR] The lesson doc was left out of the prompt: no system message");
        return;
    };
    let (head, tail) = split_system_cache_tail(&system.content);
    let content = format!("{head}{block}{}", tail.unwrap_or_default());
    eprintln!("[HELP-TOUR] Lesson doc added: chars={}", block.chars().count());
    system.content = content;
}

fn lock<'a>(db: &'a State<DbState>) -> Result<std::sync::MutexGuard<'a, database::DbConn>, String> {
    db.0.lock()
        .map_err(|e| format!("The help tour could not open the database: {e}"))
}

/// Logs a command's failure and hands it on to the caller.
fn logged<T>(command: &str, result: Result<T, String>) -> Result<T, String> {
    result.inspect_err(|e| eprintln!("[HELP-TOUR] {command} failed: {e}"))
}

/// Starts the tour on a new install, or finishes a start that was cut off.
/// Takes no key: the provider is already saved. Returns `None` on an existing
/// install.
#[tauri::command]
pub fn help_tour_start(
    runtime_type: String,
    model: String,
    db: State<DbState>,
) -> Result<Option<HelpTourState>, String> {
    eprintln!("[HELP-TOUR] help_tour_start: runtime_type={runtime_type}, model={model}");
    let conn = lock(&db)?;
    logged(
        "help_tour_start",
        start(&conn, &runtime_type, &model)
            .and_then(|tour| tour.map(|tour| view(&conn, tour)).transpose()),
    )
}

/// The tour and the lessons that apply to it, or `None` when there is no tour.
#[tauri::command]
pub fn help_tour_state(db: State<DbState>) -> Result<Option<HelpTourState>, String> {
    eprintln!("[HELP-TOUR] help_tour_state");
    let conn = lock(&db)?;
    logged(
        "help_tour_state",
        load_tour(&conn).and_then(|tour| tour.map(|tour| view(&conn, tour)).transpose()),
    )
}

/// Saves the next lesson's message and returns it. Returns `None` when nothing
/// was sent: the last lesson (the tour is then done), a lesson id that is not
/// the current one, or no active tour.
#[tauri::command]
pub fn help_tour_next(
    expected_lesson_id: String,
    db: State<DbState>,
) -> Result<Option<HelpTourMessage>, String> {
    eprintln!("[HELP-TOUR] help_tour_next: expected_lesson_id={expected_lesson_id}");
    let conn = lock(&db)?;
    logged("help_tour_next", next(&conn, &expected_lesson_id))
}

/// Ends an active tour early and keeps its lesson. Any other tour is unchanged.
#[tauri::command]
pub fn help_tour_skip(db: State<DbState>) -> Result<Option<HelpTourState>, String> {
    eprintln!("[HELP-TOUR] help_tour_skip");
    let conn = lock(&db)?;
    let skip = || -> Result<Option<HelpTourState>, String> {
        let Some(mut tour) = load_tour(&conn)? else {
            return Ok(None);
        };
        if tour.status == TourStatus::Active {
            tour.status = TourStatus::Skipped;
            save_tour(&conn, &tour)?;
        }
        view(&conn, tour).map(Some)
    };
    logged("help_tour_skip", skip())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::help::{parse, HelpDoc, Lesson, GUIDE_SOUL, LESSONS_MD};
    use crate::keychain::test_support::KeychainGuard;
    use rusqlite::{params, Connection};
    use serial_test::serial;
    use std::path::PathBuf;
    use tauri::Manager;
    use tempfile::TempDir;

    const MODEL: &str = "test-model";
    const RUNTIME: &str = "anthropic";

    /// A fresh install: migrated database, and a scratch Pane root.
    struct Fixture {
        app: tauri::App<tauri::test::MockRuntime>,
        root: TempDir,
    }

    impl Fixture {
        fn new() -> Self {
            let root = TempDir::new().expect("scratch Pane root");
            std::env::set_var("PANE_TEST_ROOT", root.path());
            let conn = Connection::open_in_memory().expect("in-memory db");
            crate::migrations::run_migrations(&conn).expect("fresh-install migrations");
            let app = tauri::test::mock_app();
            app.manage(DbState::new(conn));
            Fixture { app, root }
        }

        fn db(&self) -> State<'_, DbState> {
            self.app.state::<DbState>()
        }

        fn sql(&self, sql: &str) {
            self.db().0.lock().unwrap().execute_batch(sql).expect("test sql");
        }

        fn count(&self, sql: &str) -> i64 {
            self.db()
                .0
                .lock()
                .unwrap()
                .query_row(sql, [], |r| r.get(0))
                .expect("count")
        }

        fn text(&self, sql: &str) -> Option<String> {
            use rusqlite::OptionalExtension;
            self.db()
                .0
                .lock()
                .unwrap()
                .query_row(sql, [], |r| r.get::<_, Option<String>>(0))
                .optional()
                .expect("query")
                .flatten()
        }

        fn setting(&self, key: &str) -> Option<String> {
            self.text(&format!("SELECT value FROM ai_settings WHERE key = '{key}'"))
        }

        fn put_setting(&self, key: &str, value: &str) {
            crate::database::set_ai_setting(&self.db().0.lock().unwrap(), key, value).unwrap();
        }

        fn start(&self) -> Result<Option<HelpTourState>, String> {
            help_tour_start(RUNTIME.into(), MODEL.into(), self.db())
        }

        fn state(&self) -> HelpTourState {
            help_tour_state(self.db()).unwrap().expect("a tour")
        }

        fn next(&self, id: &str) -> Option<HelpTourMessage> {
            help_tour_next(id.into(), self.db()).unwrap()
        }

        fn launch(&self) -> Result<bool, String> {
            crate::notes::should_show_onboarding(self.db())
        }

        fn soul_path(&self) -> PathBuf {
            let workspace = self.text("SELECT workspace_path FROM ai_agents").expect("agent");
            self.root
                .path()
                .join(".pane/system")
                .join(workspace)
                .join("SOUL.md")
        }

        fn seed_agent(&self, id: &str, runtime_type: &str, runtime_ref: Option<&str>) {
            self.db()
                .0
                .lock()
                .unwrap()
                .execute(
                    "INSERT INTO ai_agents (id, name, slug, role, is_default, is_active, workspace_path,
                        source, runtime_ref, runtime_type, created_at, updated_at)
                     VALUES (?1, ?1, ?1, 'main', 1, 1, ?1, 'import', ?2, ?3, datetime('now'), datetime('now'))",
                    params![id, runtime_ref, runtime_type],
                )
                .expect("seed agent");
        }

        /// Exactly one Guide, one session, and one lesson 1, with the tour active.
        fn assert_started_once(&self) {
            assert_eq!(self.count("SELECT COUNT(*) FROM ai_agents"), 1);
            assert_eq!(self.count("SELECT COUNT(*) FROM chat_sessions"), 1);
            assert_eq!(self.count("SELECT COUNT(*) FROM chat_messages_local"), 1);
            // The chat search index still matches the table.
            self.sql("INSERT INTO chat_fts(chat_fts, rank) VALUES('integrity-check', 1);");
            assert_eq!(self.state().status, TourStatus::Active);
            assert_eq!(self.setting("onboarding_completed").as_deref(), Some("true"));
            assert_eq!(self.setting("greeting_sent").as_deref(), Some("true"));
            assert_eq!(std::fs::read_to_string(self.soul_path()).unwrap(), GUIDE_SOUL);
        }

        fn assert_nothing_created(&self) {
            assert_eq!(self.count("SELECT COUNT(*) FROM chat_sessions"), 0);
            assert_eq!(self.count("SELECT COUNT(*) FROM chat_messages_local"), 0);
            assert_eq!(self.setting("onboarding_completed"), None);
            assert_eq!(self.setting("greeting_sent"), None);
        }

        /// Makes the next write matched by `on` fail.
        fn break_write(&self, on: &str) {
            self.sql(&format!(
                "CREATE TRIGGER broken BEFORE {on} BEGIN SELECT RAISE(ABORT, 'disk says no'); END;"
            ));
        }

        fn repair(&self) {
            self.sql("DROP TRIGGER broken;");
        }
    }

    fn doc() -> HelpDoc {
        parse(LESSONS_MD).unwrap()
    }

    fn expected_message(lesson: &Lesson) -> String {
        format!("{}\n\n**Try it:** {}", lesson.guide_says, lesson.try_it)
    }

    #[test]
    #[serial(pane_test_root)]
    fn help_tour_start_creates_guide_the_session_and_lesson_one() {
        let f = Fixture::new();
        let doc = doc();
        let state = f.start().unwrap().expect("a new install gets a tour");

        f.assert_started_once();
        let agent = |column: &str| f.text(&format!("SELECT CAST({column} AS TEXT) FROM ai_agents"));
        assert_eq!(agent("id"), Some(state.agent_id.clone()));
        assert_eq!(agent("name"), Some(doc.agent_name.clone()));
        assert_eq!(agent("description"), Some(doc.agent_description.clone()));
        assert_eq!(agent("model").as_deref(), Some(MODEL));
        assert_eq!(agent("runtime_type").as_deref(), Some(RUNTIME));
        assert_eq!(agent("is_default").as_deref(), Some("1"));

        let session = |column: &str| f.text(&format!("SELECT CAST({column} AS TEXT) FROM chat_sessions"));
        assert_eq!(session("id"), state.session_id);
        assert_eq!(session("title"), Some(doc.session_name.clone()));
        assert_eq!(session("project_id").as_deref(), Some("workspace"));
        assert_eq!(session("agent_id"), Some(state.agent_id.clone()));
        assert_eq!(session("is_active").as_deref(), Some("1"));

        let message = |column: &str| f.text(&format!("SELECT {column} FROM chat_messages_local"));
        assert_eq!(message("role").as_deref(), Some("assistant"));
        assert_eq!(message("thread_id"), state.session_id);
        assert_eq!(message("project_id").as_deref(), Some("workspace"));
        assert_eq!(message("agent_id"), Some(state.agent_id.clone()));
        assert_eq!(message("content"), Some(expected_message(&doc.lessons[0])));

        assert_eq!(state.lesson_id, doc.lessons[0].id);
        assert_eq!(state.lesson_number, 1);
        assert_eq!(state.session_name, doc.session_name);
        assert_eq!(state.list_title, doc.list_title);
        assert_eq!(state.lesson_count, doc.lessons.len());
        assert_eq!(state.lessons.len(), doc.lessons.len());
        assert!(state.lessons[0].current && !state.lessons[0].done);
        assert_eq!(state.lessons.iter().filter(|l| l.current || l.done).count(), 1);
    }

    /// The state as the page gets it.
    fn sent(f: &Fixture) -> serde_json::Value {
        serde_json::to_value(f.state()).unwrap()
    }

    /// A project row, or a folder when `parent` is given.
    fn project(f: &Fixture, id: &str, parent: Option<&str>, is_system: bool, created_at: &str) {
        f.db()
            .0
            .lock()
            .unwrap()
            .execute(
                "INSERT INTO projects (id, name, parent_id, is_system, owner_id, created_at, updated_at)
                 VALUES (?1, ?1, ?2, ?3, 'user_local', ?4, ?4)",
                params![id, parent, is_system, created_at],
            )
            .expect("project row");
    }

    fn desk_project(f: &Fixture) -> serde_json::Value {
        let state = sent(f);
        let object = state.as_object().expect("an object");
        object.get("desk_project_id").expect("desk_project_id is sent").clone()
    }

    #[test]
    #[serial(pane_test_root)]
    fn help_tour_state_sends_each_lessons_desk_as_the_approved_table_has_it() {
        let f = Fixture::new();
        f.start().unwrap();
        let state = sent(&f);
        let desks: Vec<(u64, &str)> = state["lessons"]
            .as_array()
            .unwrap()
            .iter()
            .map(|l| (l["number"].as_u64().unwrap(), l["desk"].as_str().unwrap_or("")))
            .collect();
        assert_eq!(
            desks,
            [
                (1, "lessons"),
                (2, "all_projects"),
                (3, "project_board"),
                (4, "project_board"),
                (5, "lessons"),
                (6, "unchanged"),
                (7, "unchanged"),
                (8, "lessons"),
                (9, "unchanged"),
                (10, "jobs"),
                (11, "lessons"),
                (12, "lessons"),
            ]
        );
    }

    #[test]
    #[serial(pane_test_root)]
    fn help_tour_desk_project_is_the_newest_top_level_project() {
        let f = Fixture::new();
        f.start().unwrap();
        // None yet, as when lesson 2 was skipped.
        assert_eq!(desk_project(&f), serde_json::Value::Null);

        // Inserted out of order, with names that sort the other way.
        project(&f, "b-newest", None, false, "2026-12-27T10:00:00+00:00");
        project(&f, "z-old", None, false, "2026-12-27T08:00:00+00:00");
        // A folder and a system project made later do not count.
        project(&f, "folder", Some("z-old"), false, "2026-12-27T12:00:00+00:00");
        project(&f, "system", None, true, "2026-12-27T13:00:00+00:00");
        assert_eq!(desk_project(&f), "b-newest");

        // Renamed: the same project.
        f.sql("UPDATE projects SET name = 'Renamed' WHERE id = 'b-newest'");
        assert_eq!(desk_project(&f), "b-newest");

        // Deleted: the next newest, then none.
        f.sql("DELETE FROM projects WHERE id = 'b-newest'");
        assert_eq!(desk_project(&f), "z-old");
        f.sql("DELETE FROM projects WHERE parent_id = 'z-old'; DELETE FROM projects WHERE id = 'z-old'");
        assert_eq!(desk_project(&f), serde_json::Value::Null);
    }

    #[test]
    #[serial(pane_test_root)]
    fn help_tour_desk_project_compares_times_not_their_spelling() {
        let f = Fixture::new();
        f.start().unwrap();
        // `datetime('now')` writes a space, the app a `T`: as text the earlier one sorts last.
        project(&f, "earlier", None, false, "2026-12-27T08:00:00.123456789+00:00");
        project(&f, "later", None, false, "2026-12-27 09:00:00");
        assert_eq!(desk_project(&f), "later");
    }

    #[test]
    #[serial(pane_test_root)]
    fn help_tour_prompt_holds_no_desk_lines() {
        let (f, session_id) = started();
        let block = added(&f, &session_id);
        assert!(LESSONS_MD.contains("- **Desk:** project_board"));
        for banned in ["Desk:", "project_board", "all_projects", "unchanged"] {
            assert!(!block.contains(banned), "{banned}");
        }
        let lesson_two = f.next(&doc().lessons[0].id).expect("lesson 2");
        assert!(!lesson_two.content.contains("Desk:"));
    }

    #[test]
    #[serial(pane_test_root)]
    fn help_tour_start_twice_changes_nothing_and_keeps_an_edited_soul() {
        let f = Fixture::new();
        let first = f.start().unwrap().expect("tour");
        std::fs::write(f.soul_path(), "My own Guide.").unwrap();

        let second = f.start().unwrap().expect("the same tour");

        assert_eq!(second.agent_id, first.agent_id);
        assert_eq!(second.session_id, first.session_id);
        assert_eq!(f.count("SELECT COUNT(*) FROM ai_agents"), 1);
        assert_eq!(f.count("SELECT COUNT(*) FROM chat_sessions"), 1);
        assert_eq!(f.count("SELECT COUNT(*) FROM chat_messages_local"), 1);
        assert_eq!(std::fs::read_to_string(f.soul_path()).unwrap(), "My own Guide.");
    }

    #[test]
    #[serial(pane_test_root)]
    fn help_tour_start_leaves_a_skipped_tour_alone() {
        let f = Fixture::new();
        f.start().unwrap();
        help_tour_skip(f.db()).unwrap();

        let state = f.start().unwrap().expect("tour");

        assert_eq!(state.status, TourStatus::Skipped);
        assert_eq!(f.count("SELECT COUNT(*) FROM chat_messages_local"), 1);
    }

    /// Start fails at one write, leaves setup unfinished, and both a second start
    /// and the next launch finish it with nothing made twice.
    fn fails_then_resumes(on: &str) {
        for by_launch in [false, true] {
            let f = Fixture::new();
            let _kc = KeychainGuard::set();
            f.break_write(on);

            let error = f.start().expect_err("start must report the failed write");
            assert!(error.contains("disk says no"), "{on}: {error}");
            assert_eq!(f.setting("onboarding_completed"), None, "{on}");
            assert_eq!(f.setting("greeting_sent"), None, "{on}");
            assert_eq!(f.state().status, TourStatus::Starting, "{on}");

            let agent_made = f.count("SELECT COUNT(*) FROM ai_agents") == 1;
            if by_launch && agent_made {
                let error = f.launch().expect_err("a failed resume reaches the caller");
                assert!(error.contains("disk says no"), "{on}: {error}");
                assert_eq!(f.state().status, TourStatus::Starting, "{on}");
                assert_eq!(f.setting("onboarding_completed"), None, "{on}");
            }
            f.repair();
            if by_launch && agent_made {
                assert!(!f.launch().unwrap(), "{on}: setup is finished");
            } else {
                f.start().unwrap();
            }
            f.assert_started_once();
        }
    }

    #[test]
    #[serial(pane_test_root, keychain_override)]
    fn help_tour_resumes_after_the_agent_could_not_be_saved() {
        fails_then_resumes("INSERT ON ai_agents");
    }

    #[test]
    #[serial(pane_test_root, keychain_override)]
    fn help_tour_resumes_after_the_session_could_not_be_saved() {
        fails_then_resumes("INSERT ON chat_sessions");
    }

    #[test]
    #[serial(pane_test_root, keychain_override)]
    fn help_tour_resumes_after_the_session_id_could_not_be_saved() {
        fails_then_resumes(
            "INSERT ON ai_settings WHEN NEW.key = 'help_tour' AND instr(NEW.value, '\"session_id\":\"') > 0",
        );
    }

    #[test]
    #[serial(pane_test_root, keychain_override)]
    fn help_tour_resumes_after_lesson_one_could_not_be_saved() {
        fails_then_resumes("INSERT ON chat_messages_local");
    }

    #[test]
    #[serial(pane_test_root, keychain_override)]
    fn help_tour_resumes_after_setup_could_not_be_marked_complete() {
        fails_then_resumes("INSERT ON ai_settings WHEN NEW.key = 'onboarding_completed'");
    }

    #[test]
    #[serial(pane_test_root, keychain_override)]
    fn help_tour_resumes_after_the_soul_could_not_be_written() {
        let f = Fixture::new();
        let _kc = KeychainGuard::set();
        f.break_write("INSERT ON chat_sessions");
        f.start().expect_err("interrupted");
        f.repair();
        std::fs::remove_file(f.soul_path()).unwrap();
        std::fs::create_dir(f.soul_path()).unwrap();

        f.launch().expect_err("SOUL.md cannot be read");
        assert_eq!(f.state().status, TourStatus::Starting);
        assert_eq!(f.setting("onboarding_completed"), None);

        std::fs::remove_dir(f.soul_path()).unwrap();
        assert!(!f.launch().unwrap());
        f.assert_started_once();
    }

    #[test]
    #[serial(pane_test_root)]
    fn help_tour_start_saves_nothing_when_the_tour_row_cannot_be_written() {
        let f = Fixture::new();
        f.break_write("INSERT ON ai_settings WHEN NEW.key = 'help_tour'");

        f.start().expect_err("start must report the failed write");

        assert_eq!(f.count("SELECT COUNT(*) FROM ai_agents"), 0);
        f.assert_nothing_created();
    }

    #[test]
    #[serial(pane_test_root, keychain_override)]
    fn help_tour_launch_with_no_agent_row_shows_setup_again() {
        let f = Fixture::new();
        let _kc = KeychainGuard::set();
        f.break_write("INSERT ON ai_agents");
        f.start().expect_err("interrupted before Guide was saved");
        f.repair();

        assert!(f.launch().unwrap());

        assert_eq!(f.state().status, TourStatus::Starting);
        assert_eq!(f.count("SELECT COUNT(*) FROM ai_agents"), 0);
        f.assert_nothing_created();
    }

    /// Pin: passes on the stub commands too. It holds what start must not do.
    #[test]
    #[serial(pane_test_root)]
    fn help_tour_existing_installs_get_no_guide_and_no_tour() {
        let completed = Fixture::new();
        completed.put_setting("onboarding_completed", "true");
        assert!(completed.start().unwrap().is_none());
        assert_eq!(completed.count("SELECT COUNT(*) FROM ai_agents"), 0);

        let with_agent = Fixture::new();
        with_agent.seed_agent("mine", "openrouter", None);
        assert!(with_agent.start().unwrap().is_none());
        assert_eq!(with_agent.count("SELECT COUNT(*) FROM ai_agents"), 1);

        for f in [completed, with_agent] {
            assert_eq!(f.setting(TOUR_KEY), None);
            assert_eq!(f.count("SELECT COUNT(*) FROM chat_sessions"), 0);
            assert_eq!(f.count("SELECT COUNT(*) FROM chat_messages_local"), 0);
            assert!(help_tour_state(f.db()).unwrap().is_none());
        }
    }

    #[test]
    #[serial(pane_test_root)]
    fn help_tour_openclaw_uses_the_default_agent_and_skips_its_lessons() {
        let f = Fixture::new();
        f.seed_agent("oc-main", "openclaw", Some("main"));
        let doc = doc();
        let applies: Vec<usize> = doc
            .lessons
            .iter()
            .filter(|l| l.applies_to_openclaw)
            .map(|l| l.number)
            .collect();
        assert!(applies.len() < doc.lessons.len(), "a lesson is marked no");

        // The provider passed in does not matter: the default agent is OpenClaw.
        let mut state = f.start().unwrap().expect("tour");

        assert_eq!(state.agent_id, "oc-main");
        assert_eq!(f.count("SELECT COUNT(*) FROM ai_agents"), 1);
        assert_eq!(f.text("SELECT agent_id FROM chat_sessions").as_deref(), Some("oc-main"));
        assert!(!f.root.path().join(".pane/system/oc-main/SOUL.md").exists());
        assert_eq!(state.lesson_count, doc.lessons.len());
        assert_eq!(state.lessons.iter().map(|l| l.number).collect::<Vec<_>>(), applies);

        let mut seen = vec![state.lesson_number];
        while let Some(message) = f.next(&state.lesson_id) {
            state = f.state();
            assert_eq!(message.lesson_id, state.lesson_id);
            seen.push(state.lesson_number);
        }
        assert_eq!(seen, applies);
        assert_eq!(f.state().status, TourStatus::Done);
    }

    #[test]
    #[serial(pane_test_root)]
    fn help_tour_openclaw_without_an_openclaw_agent_is_an_error() {
        let f = Fixture::new();

        let error = help_tour_start("openclaw".into(), MODEL.into(), f.db())
            .expect_err("there is no agent to use");

        assert!(error.contains("OpenClaw"), "{error}");
        assert_eq!(f.count("SELECT COUNT(*) FROM ai_agents"), 0);
        assert_eq!(f.setting(TOUR_KEY), None);
        f.assert_nothing_created();
    }

    /// #1327: agents exist and the default is not OpenClaw, so this is an
    /// existing install even when OpenClaw was just paired: no tour, no error.
    #[test]
    #[serial(pane_test_root)]
    fn help_tour_openclaw_start_with_its_own_default_gets_no_tour() {
        let f = Fixture::new();
        f.seed_agent("mine", "openrouter", None);
        // `seed_agent` always makes the default, so the imported row is inserted here.
        f.sql(
            "INSERT INTO ai_agents (id, name, slug, role, is_default, is_active, workspace_path,
                source, runtime_ref, runtime_type, created_at, updated_at)
             VALUES ('oc-main', 'oc-main', 'oc-main', 'main', 0, 1, 'oc-main', 'import', 'main',
                'openclaw', datetime('now'), datetime('now'))",
        );

        let started = help_tour_start("openclaw".into(), String::new(), f.db())
            .expect("an existing install is not an error");

        assert!(started.is_none());
        assert_eq!(f.setting(TOUR_KEY), None);
        assert_eq!(f.count("SELECT COUNT(*) FROM ai_agents"), 2);
        assert_eq!(f.text("SELECT id FROM ai_agents WHERE is_default = 1").as_deref(), Some("mine"));
        f.assert_nothing_created();
    }

    fn check_integrity(f: &Fixture) {
        crate::ai::ingest::verify_agents_integrity_with_path(
            &f.db().0.lock().unwrap(),
            f.root.path().to_path_buf(),
        );
    }

    /// A start cut off between Guide's folder and its row (#1316): the next
    /// launch leaves the folder alone, shows setup, and a later start finishes.
    #[test]
    #[serial(pane_test_root, keychain_override)]
    fn help_tour_interrupted_before_the_agent_row_can_still_be_finished() {
        let f = Fixture::new();
        let _kc = KeychainGuard::set();
        f.break_write("INSERT ON ai_agents");
        f.start().expect_err("interrupted");
        f.repair();

        check_integrity(&f);

        assert_eq!(f.count("SELECT COUNT(*) FROM ai_agents"), 0, "no recovered row");
        assert!(f.launch().unwrap(), "setup is shown again");
        f.start().unwrap().expect("tour");
        f.assert_started_once();
    }

    /// The names of the agent folders on disk.
    fn agent_folders(f: &Fixture) -> Vec<String> {
        std::fs::read_dir(f.root.path().join(".pane/system"))
            .unwrap()
            .map(|entry| entry.unwrap().file_name().to_string_lossy().to_string())
            .collect()
    }

    /// Leaves a `starting` tour with Guide's folder written and no agent row.
    fn interrupted_before_the_row() -> (Fixture, String) {
        let f = Fixture::new();
        f.break_write("INSERT ON ai_agents");
        f.start().expect_err("interrupted");
        f.repair();
        let folders = agent_folders(&f);
        assert_eq!(folders.len(), 1, "{folders:?}");
        (f, folders[0].clone())
    }

    /// An agent folder with a `SOUL.md` and no row, as a damaged database leaves.
    fn orphan_folder(f: &Fixture, name: &str) {
        let dir = f.root.path().join(".pane/system").join(name);
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(dir.join("SOUL.md"), "").unwrap();
    }

    fn recovered(f: &Fixture, folder: &str) -> i64 {
        f.count(&format!(
            "SELECT COUNT(*) FROM ai_agents WHERE workspace_path = '{folder}' AND source = 'recovered'"
        ))
    }

    /// Pin: passes before #1316 too. A folder another agent holds is never given
    /// a second one.
    #[test]
    #[serial(pane_test_root)]
    fn help_tour_never_makes_a_second_agent_for_guides_folder() {
        let (f, folder) = interrupted_before_the_row();
        // Another agent holds the folder.
        f.seed_agent(&folder, RUNTIME, None);

        let error = f.start().expect_err("the folder is already an agent's");

        assert!(error.contains("folder"), "{error}");
        assert_eq!(f.count("SELECT COUNT(*) FROM ai_agents"), 1);
        assert_eq!(f.state().status, TourStatus::Starting);
        f.assert_nothing_created();
    }

    #[test]
    #[serial(pane_test_root)]
    fn help_tour_starting_folder_is_named_only_while_a_start_is_waiting() {
        let f = Fixture::new();
        let folder = || starting_tour_folder(&f.db().0.lock().unwrap());
        assert_eq!(folder(), Ok(None), "no tour");

        f.break_write("INSERT ON ai_agents");
        f.start().expect_err("interrupted");
        f.repair();
        assert_eq!(folder(), Ok(Some(agent_folders(&f)[0].clone())));

        f.start().unwrap();
        assert_eq!(folder(), Ok(None), "active");
        help_tour_skip(f.db()).unwrap();
        assert_eq!(folder(), Ok(None), "skipped");

        f.put_setting(TOUR_KEY, "not json");
        assert!(folder().unwrap_err().contains("cannot be read"));
        f.put_setting(
            TOUR_KEY,
            r#"{"version":1,"status":"starting","agent_id":"nope","session_id":null,"lesson_id":"x","lesson_number":1}"#,
        );
        assert!(folder().unwrap_err().contains("id is not valid"));
    }

    #[test]
    #[serial(pane_test_root)]
    fn help_tour_finishing_after_a_cut_before_the_row_keeps_an_edited_soul() {
        let (f, folder) = interrupted_before_the_row();
        let soul = f.root.path().join(".pane/system").join(folder).join("SOUL.md");
        std::fs::write(&soul, "My own Guide.").unwrap();

        check_integrity(&f);
        f.start().unwrap().expect("tour");

        assert_eq!(std::fs::read_to_string(soul).unwrap(), "My own Guide.");
    }

    /// Pin: passes before #1316 too. Only the tour's own folder is left alone.
    #[test]
    #[serial(pane_test_root)]
    fn help_tour_starting_still_recovers_another_orphan_folder() {
        let (f, _) = interrupted_before_the_row();
        let other = "0123456789ABCDEF0123456789ABCDEF";
        orphan_folder(&f, other);

        check_integrity(&f);

        assert_eq!(recovered(&f, other), 1);
    }

    /// Pin: passes before #1316 too. A finished start whose row is lost is
    /// recovered from its folder.
    #[test]
    #[serial(pane_test_root)]
    fn help_tour_active_folder_with_no_row_is_still_recovered() {
        let f = Fixture::new();
        f.start().unwrap();
        let folder = agent_folders(&f)[0].clone();
        f.sql("DELETE FROM chat_messages_local; DELETE FROM chat_sessions; DELETE FROM ai_agents;");

        check_integrity(&f);

        assert_eq!(recovered(&f, &folder), 1);
    }

    /// Pin: passes before #1316 too. A tour row that cannot be read does not
    /// stop recovery.
    #[test]
    #[serial(pane_test_root)]
    fn help_tour_unreadable_row_does_not_stop_recovery() {
        let (f, folder) = interrupted_before_the_row();
        f.put_setting(TOUR_KEY, "not json");

        check_integrity(&f);

        assert_eq!(recovered(&f, &folder), 1);
    }

    #[test]
    #[serial(pane_test_root)]
    fn help_tour_never_creates_an_openclaw_agent_row() {
        let f = Fixture::new();
        f.seed_agent("oc-main", "openclaw", Some("main"));
        f.break_write("INSERT ON chat_sessions");
        f.start().expect_err("interrupted");
        f.repair();
        // The agent the tour was bound to is gone before the start is finished.
        f.sql("DELETE FROM ai_agents;");

        let error = help_tour_start("openclaw".into(), MODEL.into(), f.db())
            .expect_err("there is nothing to bind to");

        assert!(error.contains("OpenClaw"), "{error}");
        assert_eq!(f.count("SELECT COUNT(*) FROM ai_agents"), 0);
        f.assert_nothing_created();
    }

    #[test]
    #[serial(pane_test_root)]
    fn help_tour_start_refuses_a_missing_model_or_unknown_provider() {
        for (runtime, model) in [(RUNTIME, "  "), ("nonsense", MODEL)] {
            let f = Fixture::new();

            help_tour_start(runtime.into(), model.into(), f.db()).expect_err("bad request");

            assert_eq!(f.count("SELECT COUNT(*) FROM ai_agents"), 0);
            f.assert_nothing_created();
        }
    }

    fn guide_dir(f: &Fixture, folder: &str) -> PathBuf {
        f.root.path().join(".pane/system").join(folder)
    }

    /// #1305: setup finished some other way, so the cut-off start is dropped.
    /// Guide is not made later, by a start or by the launch integrity check.
    #[test]
    #[serial(pane_test_root)]
    fn help_tour_leftover_starting_tour_is_dropped_once_setup_is_complete() {
        for model in [MODEL, ""] {
            let (f, folder) = interrupted_before_the_row();
            f.put_setting("onboarding_completed", "true");

            let started = help_tour_start(RUNTIME.into(), model.into(), f.db()).unwrap();

            assert!(started.is_none());
            assert_eq!(f.setting(TOUR_KEY), None);
            assert!(!guide_dir(&f, &folder).exists(), "the empty folder is removed");
            check_integrity(&f);
            assert_eq!(f.count("SELECT COUNT(*) FROM ai_agents"), 0);
            assert_eq!(f.count("SELECT COUNT(*) FROM chat_sessions"), 0);
        }
    }

    /// #1305: a cut-off start, then OpenClaw. The unusable row is dropped and
    /// the session is bound to the OpenClaw agent.
    #[test]
    #[serial(pane_test_root)]
    fn help_tour_interrupted_start_then_openclaw_binds_the_openclaw_agent() {
        let (f, folder) = interrupted_before_the_row();
        f.seed_agent("oc-main", "openclaw", Some("main"));

        let state = help_tour_start("openclaw".into(), String::new(), f.db())
            .unwrap()
            .expect("tour");

        assert_eq!(state.agent_id, "oc-main");
        assert_eq!(state.status, TourStatus::Active);
        assert_eq!(f.count("SELECT COUNT(*) FROM ai_agents"), 1);
        assert_eq!(f.count("SELECT COUNT(*) FROM chat_sessions"), 1);
        assert_eq!(f.count("SELECT COUNT(*) FROM chat_messages_local"), 1);
        assert!(!guide_dir(&f, &folder).exists(), "the empty folder is removed");
    }

    /// #1305: with no OpenClaw agent the start still fails, but the unusable row
    /// is gone, so the next start with a provider works.
    #[test]
    #[serial(pane_test_root)]
    fn help_tour_interrupted_start_then_openclaw_with_no_agent_recovers() {
        let (f, _) = interrupted_before_the_row();

        let error = help_tour_start("openclaw".into(), String::new(), f.db())
            .expect_err("there is no agent to use");

        assert!(error.contains("no OpenClaw agent"), "{error}");
        assert_eq!(f.setting(TOUR_KEY), None);
        f.start().unwrap().expect("tour");
        f.assert_started_once();
    }

    /// #1305: a folder that holds anything is never removed.
    #[test]
    #[serial(pane_test_root)]
    fn help_tour_dropping_a_start_keeps_a_folder_with_content() {
        for file in ["SOUL.md", "MEMORY.md", "RULES.md", "logs/2026-01-01.md"] {
            let (f, folder) = interrupted_before_the_row();
            let path = guide_dir(&f, &folder).join(file);
            std::fs::write(&path, "Mine.").unwrap();
            f.put_setting("onboarding_completed", "true");

            assert!(f.start().unwrap().is_none());

            assert_eq!(f.setting(TOUR_KEY), None, "{file}");
            assert_eq!(std::fs::read_to_string(&path).unwrap(), "Mine.");
            assert!(guide_dir(&f, &folder).join("IDENTITY.md").exists(), "{file}");
        }
    }

    /// #1305: a folder another agent holds is left as it is.
    #[test]
    #[serial(pane_test_root)]
    fn help_tour_dropping_a_start_keeps_another_agents_folder() {
        let (f, folder) = interrupted_before_the_row();
        f.seed_agent(&folder, RUNTIME, None);
        f.put_setting("onboarding_completed", "true");

        assert!(f.start().unwrap().is_none());

        assert_eq!(f.setting(TOUR_KEY), None);
        assert!(guide_dir(&f, &folder).join("SOUL.md").exists());
    }

    #[test]
    #[serial(pane_test_root)]
    fn help_tour_next_advances_once_for_each_lesson_id() {
        let f = Fixture::new();
        f.start().unwrap();
        let doc = doc();

        assert!(f.next("not-a-lesson").is_none());
        assert_eq!(f.state().lesson_number, 1);

        let message = f.next(&doc.lessons[0].id).expect("lesson 2");
        assert_eq!(message.content, expected_message(&doc.lessons[1]));
        assert_eq!(message.lesson_id, doc.lessons[1].id);
        assert_eq!(
            f.text(&format!("SELECT content FROM chat_messages_local WHERE id = '{}'", message.id)),
            Some(message.content.clone())
        );
        assert_eq!(f.count("SELECT COUNT(*) FROM chat_messages_local WHERE role = 'assistant'"), 2);

        // Sent twice.
        assert!(f.next(&doc.lessons[0].id).is_none());
        let state = f.state();
        assert_eq!(state.lesson_number, 2);
        assert!(state.lessons[0].done && state.lessons[1].current);
        assert_eq!(f.count("SELECT COUNT(*) FROM chat_messages_local"), 2);
    }

    #[test]
    #[serial(pane_test_root)]
    fn help_tour_next_on_the_last_lesson_sets_done() {
        let f = Fixture::new();
        f.start().unwrap();
        let doc = doc();

        for lesson in &doc.lessons {
            assert_eq!(f.state().lesson_id, lesson.id);
            let message = f.next(&lesson.id);
            assert_eq!(message.is_none(), lesson.number == doc.lessons.len());
        }

        let state = f.state();
        assert_eq!(state.status, TourStatus::Done);
        assert!(state.lessons.iter().all(|l| l.done && !l.current));
        assert_eq!(
            f.count("SELECT COUNT(*) FROM chat_messages_local"),
            doc.lessons.len() as i64
        );
    }

    #[test]
    #[serial(pane_test_root)]
    fn help_tour_next_keeps_state_and_message_together() {
        for on in [
            "INSERT ON chat_messages_local",
            "INSERT ON ai_settings WHEN NEW.key = 'help_tour'",
        ] {
            let f = Fixture::new();
            let id = f.start().unwrap().expect("tour").lesson_id;
            f.break_write(on);

            let error = help_tour_next(id.clone(), f.db()).expect_err("the write failed");

            assert!(error.contains("disk says no"), "{error}");
            assert_eq!(f.state().lesson_id, id, "{on}");
            assert_eq!(f.count("SELECT COUNT(*) FROM chat_messages_local"), 1, "{on}");
            f.repair();
            assert!(f.next(&id).is_some());
        }
    }

    #[test]
    #[serial(pane_test_root)]
    fn help_tour_skip_keeps_the_lesson_and_stops_next() {
        let f = Fixture::new();
        let first = f.start().unwrap().expect("tour").lesson_id;
        f.next(&first).expect("lesson 2");
        let second = f.state().lesson_id;

        let skipped = help_tour_skip(f.db()).unwrap().expect("tour");

        assert_eq!(skipped.status, TourStatus::Skipped);
        assert_eq!(skipped.lesson_id, second);
        assert_eq!(f.state().status, TourStatus::Skipped);
        assert!(f.next(&second).is_none());
        assert_eq!(f.count("SELECT COUNT(*) FROM chat_messages_local"), 2);
    }

    #[test]
    #[serial(pane_test_root)]
    fn help_tour_skip_leaves_a_done_tour_done_and_a_starting_tour_starting() {
        let done = Fixture::new();
        done.start().unwrap();
        for lesson in &doc().lessons {
            done.next(&lesson.id);
        }
        assert_eq!(help_tour_skip(done.db()).unwrap().unwrap().status, TourStatus::Done);

        let starting = Fixture::new();
        starting.break_write("INSERT ON chat_sessions");
        starting.start().expect_err("interrupted");
        starting.repair();
        assert_eq!(
            help_tour_skip(starting.db()).unwrap().unwrap().status,
            TourStatus::Starting
        );
        let id = starting.state().lesson_id;
        assert!(starting.next(&id).is_none());
    }

    /// Pin: passes on the stub commands too. It holds what start must not do.
    #[test]
    #[serial(pane_test_root)]
    fn help_tour_commands_return_nothing_when_there_is_no_tour() {
        let f = Fixture::new();
        assert!(help_tour_state(f.db()).unwrap().is_none());
        assert!(help_tour_skip(f.db()).unwrap().is_none());
        assert!(f.next(&doc().lessons[0].id).is_none());
        assert_eq!(f.setting(TOUR_KEY), None);
    }

    #[test]
    #[serial(pane_test_root)]
    fn help_tour_has_tour_says_whether_there_is_a_lesson_list_to_show() {
        let f = Fixture::new();
        let has = |f: &Fixture| has_tour(&f.db().0.lock().unwrap());
        assert_eq!(has(&f), Ok(false));

        f.start().expect("start");
        assert_eq!(has(&f), Ok(true));
        help_tour_skip(f.db()).expect("skip");
        assert_eq!(has(&f), Ok(true), "a skipped tour still has its list");

        f.sql("UPDATE ai_settings SET value = 'not json' WHERE key = 'help_tour'");
        assert!(has(&f).unwrap_err().contains("cannot be read"));
    }

    #[test]
    #[serial(pane_test_root)]
    fn help_tour_unreadable_state_is_an_error_everywhere() {
        for bad in [
            "",
            "not json",
            r#"{"version":99,"status":"active","agent_id":"a","session_id":null,"lesson_id":"x","lesson_number":1}"#,
        ] {
            let f = Fixture::new();
            f.sql(&format!(
                "INSERT INTO ai_settings (key, value) VALUES ('help_tour', '{bad}')"
            ));

            assert!(help_tour_state(f.db()).is_err(), "state: {bad}");
            assert!(help_tour_skip(f.db()).is_err(), "skip: {bad}");
            assert!(help_tour_next("x".into(), f.db()).is_err(), "next: {bad}");
            assert!(f.start().is_err(), "start: {bad}");
            assert!(f.launch().is_err(), "launch: {bad}");

            assert_eq!(f.setting(TOUR_KEY).as_deref(), Some(bad));
            assert_eq!(f.count("SELECT COUNT(*) FROM ai_agents"), 0);
            f.assert_nothing_created();
        }
    }

    #[test]
    #[serial(pane_test_root)]
    fn help_tour_keeps_its_place_when_an_update_removes_the_lesson_id() {
        let f = Fixture::new();
        let first = f.start().unwrap().expect("tour").lesson_id;
        f.next(&first).expect("lesson 2");
        f.sql(&format!(
            "UPDATE ai_settings SET value = replace(value, '{}', 'gone') WHERE key = 'help_tour'",
            doc().lessons[1].id
        ));

        let state = f.state();

        assert_eq!(state.lesson_number, 2);
        assert_eq!(state.lesson_id, doc().lessons[1].id);
        assert!(state.lessons[1].current);
    }

    /// The names a frontend caller will use, sent through Tauri's own handler.
    #[test]
    #[serial(pane_test_root)]
    fn help_tour_commands_answer_through_the_invoke_handler() {
        let f = Fixture::new();
        let app = tauri::test::mock_builder()
            .invoke_handler(tauri::generate_handler![
                help_tour_start,
                help_tour_state,
                help_tour_next,
                help_tour_skip
            ])
            .build(tauri::test::mock_context(tauri::test::noop_assets()))
            .expect("mock app");
        let conn = Connection::open_in_memory().unwrap();
        crate::migrations::run_migrations(&conn).unwrap();
        app.manage(DbState::new(conn));
        let webview = tauri::WebviewWindowBuilder::new(&app, "main", Default::default())
            .build()
            .expect("webview");
        let invoke = |cmd: &str, args: serde_json::Value| -> serde_json::Value {
            tauri::test::get_ipc_response(
                &webview,
                tauri::webview::InvokeRequest {
                    cmd: cmd.into(),
                    callback: tauri::ipc::CallbackFn(0),
                    error: tauri::ipc::CallbackFn(1),
                    url: "tauri://localhost".parse().unwrap(),
                    body: args.into(),
                    headers: Default::default(),
                    invoke_key: tauri::test::INVOKE_KEY.to_string(),
                },
            )
            .unwrap_or_else(|e| panic!("{cmd}: {e}"))
            .deserialize()
            .unwrap()
        };
        let none = serde_json::json!({});

        assert!(invoke("help_tour_state", none.clone()).is_null());
        let started = invoke(
            "help_tour_start",
            serde_json::json!({ "runtimeType": RUNTIME, "model": MODEL }),
        );
        assert_eq!(started["status"], "active");
        let message = invoke(
            "help_tour_next",
            serde_json::json!({ "expectedLessonId": started["lesson_id"] }),
        );
        assert_eq!(message["lesson_id"], doc().lessons[1].id.as_str());
        let state = invoke("help_tour_state", none.clone());
        assert_eq!(state["lessons"][1]["desk"], "all_projects");
        assert!(state.as_object().unwrap().contains_key("desk_project_id"));
        assert_eq!(invoke("help_tour_skip", none)["status"], "skipped");
        drop(f);
    }

    // ---- #1302: tell the AI which lesson the user is on ----

    const OTHER: &str = "another-session";

    /// The system message and one question, as the chat builds them.
    fn built(db_context: &str) -> Vec<ChatMessage> {
        let question = ChatMessage {
            role: "user".into(),
            content: "What is a job?".into(),
            tool_calls: None,
            tool_call_id: None,
            content_blocks: None,
            attachment_ids: None,
            id: None,
        };
        crate::ai::chat::build_messages_with_context_for_runtime(
            "You are Guide.",
            &[question],
            db_context,
            false,
            &[],
            RUNTIME,
        )
    }

    const CONTEXT: &str = "Currently viewing note: Plan\nThe first line.\n\nProjects: one";

    /// What the lesson function makes of one built request for `session_id`,
    /// with the request as it was.
    fn told(f: &Fixture, session_id: &str) -> (Vec<ChatMessage>, Vec<ChatMessage>) {
        let before = built(CONTEXT);
        let mut after = before.clone();
        add_lesson_block(&f.db().0.lock().unwrap(), session_id, &mut after);
        (before, after)
    }

    fn wire(messages: &[ChatMessage]) -> String {
        serde_json::to_string(messages).unwrap()
    }

    /// The text the block adds to the system message of `session_id`.
    fn added(f: &Fixture, session_id: &str) -> String {
        let (before, after) = told(f, session_id);
        let (head, tail) = crate::ai::openrouter::split_system_cache_tail(&before[0].content);
        let tail = tail.expect("rule 24");
        let rest = after[0].content.strip_prefix(head).expect("the head is unchanged");
        let block = rest.strip_suffix(tail).expect("rule 24 is still last");
        assert_eq!(wire(&before[1..]), wire(&after[1..]), "only the system message changes");
        block.to_string()
    }

    /// The approved text, with everything but the two framing sentences read
    /// from the lesson file.
    fn expected_block(openclaw: bool, current: Option<usize>) -> String {
        let doc = doc();
        let mut block = String::from(
            "\n\n## Pane Help lesson doc\n\nThis is the Pane Help session. Answer questions about Pane from this doc only.",
        );
        for lesson in doc.lessons.iter().filter(|l| !openclaw || l.applies_to_openclaw) {
            block += &format!(
                "\n\n### Lesson {}: {}\n\n{}",
                lesson.number,
                lesson.title,
                expected_message(lesson)
            );
        }
        if let Some(number) = current {
            block += &format!(
                "\n\n## Current lesson\n\nThe user is on lesson {number} of {}: {}. Asking a question does not move the lesson. Only the Next button does.",
                doc.lessons.len(),
                doc.lessons[number - 1].title
            );
        }
        block
    }

    fn started() -> (Fixture, String) {
        let f = Fixture::new();
        let session = f.start().unwrap().expect("tour").session_id.expect("session");
        (f, session)
    }

    #[test]
    #[serial(pane_test_root)]
    fn help_tour_prompt_holds_the_whole_doc_and_the_current_lesson() {
        let (f, session) = started();
        assert_eq!(added(&f, &session), expected_block(false, Some(1)));

        f.next(&doc().lessons[0].id).expect("lesson two");
        assert_eq!(added(&f, &session), expected_block(false, Some(2)));
    }

    #[test]
    #[serial(pane_test_root)]
    fn help_tour_prompt_keeps_the_doc_and_drops_the_number_after_skip_or_done() {
        let (f, session) = started();
        help_tour_skip(f.db()).unwrap();
        assert_eq!(added(&f, &session), expected_block(false, None));

        let (f, session) = started();
        for lesson in &doc().lessons {
            f.next(&lesson.id);
        }
        assert_eq!(f.state().status, TourStatus::Done);
        assert_eq!(added(&f, &session), expected_block(false, None));
    }

    #[test]
    #[serial(pane_test_root)]
    fn help_tour_prompt_for_openclaw_leaves_out_its_skipped_lessons() {
        let f = Fixture::new();
        f.seed_agent("oc-main", "openclaw", Some("main"));
        let session = f.start().unwrap().expect("tour").session_id.expect("session");
        assert!(doc().lessons.iter().any(|l| !l.applies_to_openclaw));

        assert_eq!(added(&f, &session), expected_block(true, Some(1)));
    }

    #[test]
    #[serial(pane_test_root)]
    fn help_tour_prompt_goes_only_to_the_saved_session_id() {
        let (f, session) = started();
        // Same agent and same title: still not the tour's session.
        f.sql(&format!(
            "INSERT INTO chat_sessions (id, project_id, agent_id, title, is_active)
             SELECT '{OTHER}', project_id, agent_id, title, 0 FROM chat_sessions"
        ));
        assert!(!added(&f, &session).is_empty());

        let (before, after) = told(&f, OTHER);
        assert_eq!(wire(&before), wire(&after));
    }

    #[test]
    #[serial(pane_test_root)]
    fn help_tour_prompt_is_unchanged_with_no_tour_or_a_starting_one() {
        let (f, session) = started();
        assert!(!added(&f, &session).is_empty());
        let saved = f.setting(TOUR_KEY).expect("tour row");

        f.put_setting(TOUR_KEY, &saved.replace("\"active\"", "\"starting\""));
        let (before, after) = told(&f, &session);
        assert_eq!(wire(&before), wire(&after), "starting");

        f.sql("DELETE FROM ai_settings WHERE key = 'help_tour'");
        let (before, after) = told(&f, &session);
        assert_eq!(wire(&before), wire(&after), "no tour");
    }

    #[test]
    #[serial(pane_test_root)]
    fn help_tour_prompt_with_an_unreadable_row_is_sent_as_built() {
        let (f, session) = started();
        assert!(!added(&f, &session).is_empty());
        f.put_setting(TOUR_KEY, "not json");

        let error = lesson_block(&f.db().0.lock().unwrap(), &session)
            .expect_err("the failure is reported, to be logged");
        assert!(error.contains("cannot be read"), "{error}");
        let (before, after) = told(&f, &session);
        assert_eq!(wire(&before), wire(&after));
    }

    #[test]
    #[serial(pane_test_root)]
    fn help_tour_prompt_with_no_system_message_is_left_alone() {
        let (f, session) = started();
        assert!(lesson_block(&f.db().0.lock().unwrap(), &session).unwrap().is_some());

        let mut messages = built(CONTEXT).split_off(1);
        let before = wire(&messages);
        add_lesson_block(&f.db().0.lock().unwrap(), &session, &mut messages);
        assert_eq!(wire(&messages), before);
    }

    #[test]
    #[serial(pane_test_root)]
    fn help_tour_prompt_holds_no_build_material() {
        let (f, session) = started();
        let block = added(&f, &session);
        assert!(block.contains("## Pane Help lesson doc"), "{block}");
        for banned in ["On the Desk", "Build notes"] {
            assert!(!block.contains(banned), "block holds {banned:?}");
        }
    }
}
