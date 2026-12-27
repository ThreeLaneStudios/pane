//! Pane Help (#1301): Guide, the Pane Help session, and tour progress
//! (`docs/spec/onboarding.md` §6.8).

use serde::{Deserialize, Serialize};
use tauri::State;

use crate::database::DbState;

/// The `ai_settings` key that holds the tour.
pub(crate) const TOUR_KEY: &str = "help_tour";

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
    pub lessons: Vec<HelpTourLesson>,
}

#[derive(Debug, Serialize)]
pub struct HelpTourLesson {
    pub id: String,
    pub number: usize,
    pub title: String,
    pub subtitle: String,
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

#[tauri::command]
pub fn help_tour_start(
    runtime_type: String,
    model: String,
    db: State<DbState>,
) -> Result<Option<HelpTourState>, String> {
    let _ = (runtime_type, model, db);
    Ok(None)
}

#[tauri::command]
pub fn help_tour_state(db: State<DbState>) -> Result<Option<HelpTourState>, String> {
    let _ = db;
    Ok(None)
}

#[tauri::command]
pub fn help_tour_next(
    expected_lesson_id: String,
    db: State<DbState>,
) -> Result<Option<HelpTourMessage>, String> {
    let _ = (expected_lesson_id, db);
    Ok(None)
}

#[tauri::command]
pub fn help_tour_skip(db: State<DbState>) -> Result<Option<HelpTourState>, String> {
    let _ = db;
    Ok(None)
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
        assert_eq!(invoke("help_tour_skip", none)["status"], "skipped");
        drop(f);
    }
}
