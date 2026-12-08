// Prevents additional console window on Windows in release, DO NOT REMOVE!!
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

/// Env vars to set before WebKit starts, given an env-getter.
///
/// On Linux, turns off WebKitGTK's DMABUF renderer, which paints a white
/// window on some graphics stacks. A value the user already set (any value,
/// including "0" or an empty string) is never overridden. Does nothing on
/// other platforms. `WEBKIT_DISABLE_COMPOSITING_MODE` is deliberately not
/// set: it costs CPU on every Linux user.
///
/// Tauri recommends setting this in `main()`:
/// https://v2.tauri.app/develop/debug/linux-graphics
// `main` only calls this on Linux, so other targets see it used by tests only.
#[cfg_attr(not(target_os = "linux"), allow(dead_code))]
fn linux_webkit_env_defaults(
    is_linux: bool,
    get: impl Fn(&str) -> Option<String>,
) -> Vec<(&'static str, &'static str)> {
    const DMABUF: &str = "WEBKIT_DISABLE_DMABUF_RENDERER";
    if is_linux && get(DMABUF).is_none() {
        vec![(DMABUF, "1")]
    } else {
        Vec::new()
    }
}

fn main() {
    // Must run before Tauri or WebKit initialise, so it is the first statement.
    #[cfg(target_os = "linux")]
    for (key, value) in linux_webkit_env_defaults(true, |k| std::env::var(k).ok()) {
        // The crate is edition 2021, where `set_var` is safe to call. Nothing
        // has spawned a thread yet (this is the first statement of `main`), so
        // there is no concurrent environment access.
        std::env::set_var(key, value);
        eprintln!("[STARTUP] Linux graphics default: {key}={value}");
    }

    // Bridge mode removed — discovery via GET /v1/agents on OpenClaw gateway (§22B)
    pane_lib::run();
}

#[cfg(test)]
mod tests {
    use super::*;

    fn no_env(_: &str) -> Option<String> {
        None
    }

    #[test]
    fn linux_unset_disables_dmabuf() {
        assert_eq!(
            linux_webkit_env_defaults(true, no_env),
            vec![("WEBKIT_DISABLE_DMABUF_RENDERER", "1")]
        );
    }

    #[test]
    fn linux_user_value_one_is_left_alone() {
        let get = |k: &str| (k == "WEBKIT_DISABLE_DMABUF_RENDERER").then(|| "1".to_string());
        assert!(linux_webkit_env_defaults(true, get).is_empty());
    }

    #[test]
    fn linux_user_value_zero_is_left_alone() {
        let get = |k: &str| (k == "WEBKIT_DISABLE_DMABUF_RENDERER").then(|| "0".to_string());
        assert!(linux_webkit_env_defaults(true, get).is_empty());
    }

    #[test]
    fn linux_user_value_other_is_left_alone() {
        let get = |k: &str| (k == "WEBKIT_DISABLE_DMABUF_RENDERER").then(|| "banana".to_string());
        assert!(linux_webkit_env_defaults(true, get).is_empty());
    }

    #[test]
    fn linux_empty_string_counts_as_set_and_is_left_alone() {
        let get = |k: &str| (k == "WEBKIT_DISABLE_DMABUF_RENDERER").then(String::new);
        assert!(linux_webkit_env_defaults(true, get).is_empty());
    }

    #[test]
    fn linux_never_sets_compositing_mode() {
        let pairs = linux_webkit_env_defaults(true, no_env);
        assert!(pairs.iter().all(|(k, _)| *k != "WEBKIT_DISABLE_COMPOSITING_MODE"));
    }

    #[test]
    fn non_linux_does_nothing() {
        assert!(linux_webkit_env_defaults(false, no_env).is_empty());
    }
}
