// Prevents additional console window on Windows in release, DO NOT REMOVE!!
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

fn main() {
    // Must run before Tauri or WebKit initialise, so it is the first statement.
    // See https://v2.tauri.app/develop/debug/linux-graphics
    #[cfg(target_os = "linux")]
    for (key, value) in
        pane_lib::linux_graphics::linux_webkit_env_defaults(true, |k| std::env::var(k).ok())
    {
        // The crate is edition 2021, where `set_var` is safe to call. Nothing
        // has spawned a thread yet (this is the first statement of `main`), so
        // there is no concurrent environment access.
        std::env::set_var(key, value);
        eprintln!("[STARTUP] Linux graphics default: {key}={value}");
    }

    // Bridge mode removed — discovery via GET /v1/agents on OpenClaw gateway (§22B)
    pane_lib::run();
}
