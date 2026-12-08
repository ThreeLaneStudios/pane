// Prevents additional console window on Windows in release, DO NOT REMOVE!!
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

/// Env vars to set before WebKit starts (stub, see tests).
#[allow(dead_code)]
fn linux_webkit_env_defaults(
    _is_linux: bool,
    _get: impl Fn(&str) -> Option<String>,
) -> Vec<(&'static str, &'static str)> {
    Vec::new()
}

fn main() {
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
