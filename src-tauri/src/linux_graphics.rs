//! Linux graphics defaults applied before WebKit starts (#756).

/// Env vars to set before WebKit starts, given an env-getter.
///
/// On Linux, turns off WebKitGTK's DMABUF renderer, which paints a white
/// window on some graphics stacks. A value the user already set (any value,
/// including "0" or an empty string) is never overridden. Does nothing on
/// other platforms. `WEBKIT_DISABLE_COMPOSITING_MODE` is deliberately not
/// set: it costs CPU for every Linux user.
///
/// Tauri recommends setting this in `main()`:
/// https://v2.tauri.app/develop/debug/linux-graphics
pub fn linux_webkit_env_defaults(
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
