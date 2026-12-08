//! `pane-connections-changed`: the one app-internal event that says a
//! provider connection really changed (#740 PR 3a).
//!
//! `docs/spec/ai-integration.md` §28.6 is the authority. The commands that
//! change what `ai_list_runtime_connections` reports (a credential saved or
//! removed, an Ollama or OpenClaw endpoint saved, a runtime disconnected, or
//! OpenClaw agents reactivated by a re-pair) send this event once a change has
//! landed, including when a later step of the same call then fails, so a chat
//! surface can re-derive its read-only lock. A call that fails before any write,
//! or writes nothing, sends nothing.
//!
//! Deliberately NOT `pane-data-changed` (`refresh_event.rs`): that event's
//! listener in `syncStore.ts` queues a sync push on every emit, and
//! `docs/spec/data-refresh.md` §34.1 closes its entity and reason lists.
//!
//! The payload is exactly `{ "runtime_type": "<runtime>" }`. It never carries
//! a key, token, endpoint URL, error text, or any other user content.

use serde::Serialize;
use tauri::{Emitter, Runtime};

/// Event name. Tauri channel only; there is no DOM twin.
pub const EVENT_CONNECTIONS_CHANGED: &str = "pane-connections-changed";

/// The whole payload. A struct (not an open `json!` map) so a new field is a
/// visible type change, and the shape test below pins the key set.
#[derive(Debug, Clone, Serialize)]
pub struct ConnectionsChangedPayload<'a> {
    /// The runtime whose connection changed: one of `anthropic`,
    /// `openrouter`, `ollama`, `openclaw`, or `venice`.
    pub runtime_type: &'a str,
}

/// Send `pane-connections-changed` for `runtime_type`.
///
/// Call it only once a connection write has landed (directly, or through
/// `AnnounceOnExit`), never for a call that failed before any write or wrote
/// nothing, and after the DB lock is released. Generic over
/// `R: Runtime`, like `refresh_event::emit_data_changed`, so the commands that
/// call it stay testable against `tauri::test::mock_app()`.
///
/// An emit failure is logged and otherwise ignored: the connection change
/// itself already succeeded, and the command must still report that.
pub fn emit_connections_changed<R: Runtime>(app: &tauri::AppHandle<R>, runtime_type: &str) {
    eprintln!(
        "[CONNECTION_EVENT] Emitting {}: runtime_type={}",
        EVENT_CONNECTIONS_CHANGED, runtime_type
    );
    if let Err(e) = app.emit(EVENT_CONNECTIONS_CHANGED, ConnectionsChangedPayload { runtime_type }) {
        eprintln!(
            "[CONNECTION_EVENT] Failed to emit {} for runtime_type={}: {}",
            EVENT_CONNECTIONS_CHANGED, runtime_type, e
        );
    }
}

/// Sends `pane-connections-changed` once, when it is dropped, if it was armed.
///
/// For a command with several writes: create it before taking the DB lock
/// (so it drops after the lock guard), and call `arm` just before the first
/// connection write. From then on every exit, including an early `?` return
/// after a later step fails, sends the event exactly once, because the
/// connection may already have changed. A call that returns before `arm`
/// (validation, a failed connectivity check, a poisoned lock) sends nothing.
pub struct AnnounceOnExit<'a, R: Runtime> {
    app: &'a tauri::AppHandle<R>,
    runtime_type: String,
    armed: bool,
}

impl<'a, R: Runtime> AnnounceOnExit<'a, R> {
    /// A disarmed guard for `runtime_type`.
    pub fn new(app: &'a tauri::AppHandle<R>, runtime_type: &str) -> Self {
        Self { app, runtime_type: runtime_type.to_string(), armed: false }
    }

    /// Send the event when this guard drops. Calling it again changes nothing.
    pub fn arm(&mut self) {
        self.armed = true;
    }
}

impl<R: Runtime> Drop for AnnounceOnExit<'_, R> {
    fn drop(&mut self) {
        if self.armed {
            emit_connections_changed(self.app, &self.runtime_type);
        }
    }
}

/// Source scanner behind `test_every_connection_writer_emits_or_is_listed`.
#[cfg(test)]
mod source_scan {
    // ── Source scanner for the completeness test ────────────────────────
    //
    // Reads every `.rs` file under `src/`, blanks comments (and, for the
    // `code` view, string and char literal contents) without moving any
    // byte, finds each `fn` body by brace matching, and marks test-only
    // regions (`#[cfg(test)]` items, `#[test]` functions, and files
    // declared as `#[cfg(test)] mod name;`). Byte offsets line up across
    // every view, so a match in one view can be located in another.

    pub struct SourceFile {
        /// Path relative to `src/`, with `/` separators.
        pub rel: String,
        /// Comments blanked; string literals intact.
        pub nocomment: String,
        /// Comments and string/char literal contents blanked.
        pub code: String,
        /// (start, end, content) of every string literal (content only).
        pub strings: Vec<(usize, usize, String)>,
        /// (name, start, end) of every `fn` with a body.
        pub fns: Vec<(String, usize, usize)>,
        /// Byte ranges that are test-only.
        pub test_ranges: Vec<(usize, usize)>,
        /// The whole file is test-only.
        pub is_test_file: bool,
    }

    fn is_ident_byte(b: u8) -> bool {
        b.is_ascii_alphanumeric() || b == b'_'
    }

    /// Returns (nocomment, code, strings).
    pub fn lex(src: &str) -> (String, String, Vec<(usize, usize, String)>) {
        let b = src.as_bytes();
        let n = b.len();
        let mut nocomment = b.to_vec();
        let mut code = b.to_vec();
        let mut strings = Vec::new();
        let blank = |v: &mut Vec<u8>, from: usize, to: usize| {
            for x in v.iter_mut().take(to).skip(from) {
                if *x != b'\n' {
                    *x = b' ';
                }
            }
        };
        let mut i = 0;
        while i < n {
            let c = b[i];
            if c == b'/' && i + 1 < n && b[i + 1] == b'/' {
                let mut j = i;
                while j < n && b[j] != b'\n' {
                    j += 1;
                }
                blank(&mut nocomment, i, j);
                blank(&mut code, i, j);
                i = j;
                continue;
            }
            if c == b'/' && i + 1 < n && b[i + 1] == b'*' {
                let mut depth = 0usize;
                let mut j = i;
                while j < n {
                    if b[j] == b'/' && j + 1 < n && b[j + 1] == b'*' {
                        depth += 1;
                        j += 2;
                    } else if b[j] == b'*' && j + 1 < n && b[j + 1] == b'/' {
                        depth -= 1;
                        j += 2;
                        if depth == 0 {
                            break;
                        }
                    } else {
                        j += 1;
                    }
                }
                blank(&mut nocomment, i, j);
                blank(&mut code, i, j);
                i = j;
                continue;
            }
            // Raw string: r"..", r#".."#, br#".."# (the `r` must start a token).
            if c == b'r' && (i == 0 || !is_ident_byte(b[i - 1]) || (b[i - 1] == b'b' && (i < 2 || !is_ident_byte(b[i - 2])))) {
                let mut j = i + 1;
                let mut hashes = 0;
                while j < n && b[j] == b'#' {
                    hashes += 1;
                    j += 1;
                }
                if j < n && b[j] == b'"' {
                    let start = j + 1;
                    let mut k = start;
                    let end;
                    loop {
                        if k >= n {
                            end = n;
                            break;
                        }
                        if b[k] == b'"' && k + hashes < n && b[k + 1..k + 1 + hashes].iter().all(|x| *x == b'#') {
                            end = k;
                            break;
                        }
                        k += 1;
                    }
                    strings.push((start, end, src[start..end].to_string()));
                    blank(&mut code, start, end);
                    i = (end + 1 + hashes).min(n);
                    continue;
                }
            }
            if c == b'"' {
                let start = i + 1;
                let mut k = start;
                while k < n && b[k] != b'"' {
                    if b[k] == b'\\' {
                        k += 1;
                    }
                    k += 1;
                }
                let end = k.min(n);
                strings.push((start, end, src[start..end].to_string()));
                blank(&mut code, start, end);
                i = end + 1;
                continue;
            }
            if c == b'\'' {
                // Char literal or lifetime.
                if i + 1 < n && b[i + 1] == b'\\' {
                    // Skip the backslash and the escaped character, so `'\''`
                    // ends at its own closing quote.
                    let mut k = i + 3;
                    while k < n && b[k] != b'\'' {
                        k += 1;
                    }
                    blank(&mut code, i + 1, k);
                    i = k + 1;
                    continue;
                }
                if let Some(ch) = src[i + 1..].chars().next() {
                    let after = i + 1 + ch.len_utf8();
                    if after < n && b[after] == b'\'' {
                        blank(&mut code, i + 1, after);
                        i = after + 1;
                        continue;
                    }
                }
            }
            i += 1;
        }
        (
            String::from_utf8(nocomment).expect("blanking keeps UTF-8"),
            String::from_utf8(code).expect("blanking keeps UTF-8"),
            strings,
        )
    }

    /// Index of the `}` that closes the `{` at `open` (in the `code` view).
    pub fn matching_brace(code: &[u8], open: usize) -> Option<usize> {
        let mut depth = 0usize;
        for (k, &x) in code.iter().enumerate().skip(open) {
            if x == b'{' {
                depth += 1;
            } else if x == b'}' {
                depth -= 1;
                if depth == 0 {
                    return Some(k);
                }
            }
        }
        None
    }

    /// The `{..}` range of the item starting at `from`, or None when a `;`
    /// comes first (a bodiless item).
    fn item_body(code: &[u8], from: usize) -> Option<(usize, usize)> {
        let mut k = from;
        while k < code.len() {
            match code[k] {
                b'{' => return matching_brace(code, k).map(|e| (k, e)),
                b';' => return None,
                _ => k += 1,
            }
        }
        None
    }

    /// Every occurrence of `word` in `text` that is not part of a longer
    /// identifier.
    pub fn find_word(text: &str, word: &str) -> Vec<usize> {
        let b = text.as_bytes();
        let mut out = Vec::new();
        let mut from = 0;
        while let Some(p) = text[from..].find(word) {
            let at = from + p;
            let before_ok = at == 0 || !is_ident_byte(b[at - 1]);
            let end = at + word.len();
            let after_ok = end >= b.len() || !is_ident_byte(b[end]) || !is_ident_byte(word.as_bytes()[word.len() - 1]);
            if before_ok && after_ok {
                out.push(at);
            }
            from = at + word.len().max(1);
        }
        out
    }

    pub fn parse(rel: &str, src: &str) -> SourceFile {
        let (nocomment, code, strings) = lex(src);
        let cb = code.as_bytes();
        let mut fns = Vec::new();
        for at in find_word(&code, "fn") {
            let mut k = at + 2;
            while k < cb.len() && cb[k].is_ascii_whitespace() {
                k += 1;
            }
            let name_start = k;
            while k < cb.len() && is_ident_byte(cb[k]) {
                k += 1;
            }
            if k == name_start {
                continue; // `fn(` pointer type
            }
            let name = code[name_start..k].to_string();
            if let Some((_, end)) = item_body(cb, k) {
                fns.push((name, at, end));
            }
        }
        let mut test_ranges = Vec::new();
        for marker in ["#[cfg(test)]", "#[test]", "#[tokio::test"] {
            let mut from = 0;
            while let Some(p) = code[from..].find(marker) {
                let at = from + p;
                if let Some((_, end)) = item_body(cb, at + marker.len()) {
                    test_ranges.push((at, end));
                }
                from = at + marker.len();
            }
        }
        SourceFile { rel: rel.to_string(), nocomment, code, strings, fns, test_ranges, is_test_file: false }
    }

    /// Files declared as `#[cfg(test)] mod name;` from `decl` (relative path).
    pub fn test_only_submodules(decl: &SourceFile) -> Vec<String> {
        let dir = match decl.rel.rfind('/') {
            Some(p) => decl.rel[..p + 1].to_string(),
            None => String::new(),
        };
        let file_stem = decl.rel.rsplit('/').next().unwrap_or("").trim_end_matches(".rs").to_string();
        // A `mod x;` in `a/b.rs` lives at `a/b/x.rs`; in `lib.rs`, `main.rs`
        // or `mod.rs` it lives next to the declaring file.
        let base = if file_stem == "lib" || file_stem == "main" || file_stem == "mod" {
            dir
        } else {
            format!("{}{}/", dir, file_stem)
        };
        let cb = decl.code.as_bytes();
        let mut out = Vec::new();
        let mut from = 0;
        while let Some(p) = decl.code[from..].find("#[cfg(test)]") {
            let mut k = from + p + "#[cfg(test)]".len();
            from = k;
            // Skip whitespace and any further attributes.
            loop {
                while k < cb.len() && cb[k].is_ascii_whitespace() {
                    k += 1;
                }
                if k < cb.len() && cb[k] == b'#' {
                    while k < cb.len() && cb[k] != b']' {
                        k += 1;
                    }
                    k += 1;
                } else {
                    break;
                }
            }
            let rest = &decl.code[k..];
            let rest = rest.strip_prefix("pub(crate) ").or_else(|| rest.strip_prefix("pub ")).unwrap_or(rest);
            if let Some(after) = rest.strip_prefix("mod ") {
                let name: String = after.chars().take_while(|c| c.is_alphanumeric() || *c == '_').collect();
                let tail = after[name.len()..].trim_start();
                if tail.starts_with(';') {
                    out.push(format!("{}{}.rs", base, name));
                    out.push(format!("{}{}/mod.rs", base, name));
                }
            }
        }
        out
    }

    pub fn load_tree(src_dir: &std::path::Path) -> Vec<SourceFile> {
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
        let mut paths = Vec::new();
        walk(src_dir, &mut paths);
        paths.sort();
        let mut files: Vec<SourceFile> = paths
            .iter()
            .map(|p| {
                let rel = p.strip_prefix(src_dir).expect("under src").to_string_lossy().replace('\\', "/");
                let text = std::fs::read_to_string(p).unwrap_or_else(|e| panic!("read {}: {}", rel, e));
                parse(&rel, &text)
            })
            .collect();
        // Mark test-only files, following `#[cfg(test)] mod x;` declarations
        // until nothing changes (a test-only file's own submodules are test-only).
        let mut test_files: std::collections::HashSet<String> = std::collections::HashSet::new();
        loop {
            let before = test_files.len();
            for f in &files {
                for t in test_only_submodules(f) {
                    test_files.insert(t);
                }
                if test_files.contains(&f.rel) {
                    let stem = f.rel.trim_end_matches(".rs").trim_end_matches("/mod");
                    for g in &files {
                        if g.rel.starts_with(&format!("{}/", stem)) {
                            test_files.insert(g.rel.clone());
                        }
                    }
                }
            }
            if test_files.len() == before {
                break;
            }
        }
        for f in &mut files {
            f.is_test_file = test_files.contains(&f.rel);
        }
        files
    }

    impl SourceFile {
        pub fn is_test_at(&self, pos: usize) -> bool {
            self.is_test_file || self.test_ranges.iter().any(|(s, e)| *s <= pos && pos <= *e)
        }

        /// Innermost `fn` containing `pos`.
        pub fn enclosing_fn(&self, pos: usize) -> Option<&(String, usize, usize)> {
            self.fns.iter().filter(|(_, s, e)| *s <= pos && pos <= *e).max_by_key(|(_, s, _)| *s)
        }

        /// Argument text of the call whose `(` follows `name_end` (nocomment view).
        pub fn call_args(&self, name_end: usize) -> Option<&str> {
            let cb = self.code.as_bytes();
            let mut k = name_end;
            while k < cb.len() && cb[k].is_ascii_whitespace() {
                k += 1;
            }
            if k >= cb.len() || cb[k] != b'(' {
                return None;
            }
            let open = k;
            let mut depth = 0usize;
            while k < cb.len() {
                match cb[k] {
                    b'(' => depth += 1,
                    b')' => {
                        depth -= 1;
                        if depth == 0 {
                            return Some(&self.nocomment[open + 1..k]);
                        }
                    }
                    _ => {}
                }
                k += 1;
            }
            None
        }

        /// Positions of calls to `name` (not its definition).
        pub fn calls(&self, name: &str) -> Vec<usize> {
            find_word(&self.code, name)
                .into_iter()
                .filter(|&at| {
                    let before = self.code[..at].trim_end();
                    !before.ends_with("fn") && self.call_args(at + name.len()).is_some()
                })
                .collect()
        }
    }

    // ── What counts as a connection write ───────────────────────────────

    /// Credential helpers whose call changes a provider's `connected`.
    pub const CREDENTIAL_WRITE_CALLS: &[&str] =
        &["write_provider_key", "write_venice_key", "delete_venice_key", "write_gateway_token"];
    /// Key-store accounts that hold a provider credential.
    pub const PROVIDER_ACCOUNTS: &[&str] = &[
        "KEYCHAIN_ACCOUNT_PROVIDER_KEY",
        "KEYCHAIN_ACCOUNT_ANTHROPIC_KEY",
        "KEYCHAIN_ACCOUNT_OPENROUTER_KEY",
        "KEYCHAIN_ACCOUNT_GATEWAY_TOKEN",
        "KEYCHAIN_ACCOUNT_VENICE_KEY",
    ];
    /// `ai_settings` keys that `connected` reads (`RuntimeSettingsSnapshot`:
    /// `endpoint` for OpenClaw, `ollama_endpoint` for Ollama, and the
    /// legacy plaintext `api_key` fallback in `CredentialDbSnapshot`).
    pub const CONNECTION_SETTING_KEYS: &[&str] = &["endpoint", "ollama_endpoint", "api_key"];

    /// (position, description) of every non-test connection write in `f`.
    pub fn connection_writes(f: &SourceFile) -> Vec<(usize, String)> {
        let mut out = Vec::new();
        for name in CREDENTIAL_WRITE_CALLS {
            for at in f.calls(name) {
                out.push((at, format!("calls {}", name)));
            }
        }
        for name in ["delete_password", "store_password"] {
            for at in f.calls(name) {
                let args = f.call_args(at + name.len()).unwrap_or("");
                if let Some(acct) = PROVIDER_ACCOUNTS.iter().find(|a| find_word(args, a).len() > 0) {
                    out.push((at, format!("calls {} on {}", name, acct)));
                }
            }
        }
        for at in f.calls("set_ai_setting") {
            let args = f.call_args(at + "set_ai_setting".len()).unwrap_or("");
            for key in CONNECTION_SETTING_KEYS {
                if args.contains(&format!("\"{}\"", key)) {
                    out.push((at, format!("set_ai_setting({})", key)));
                }
            }
        }
        for (start, _, content) in &f.strings {
            let norm = content.split_whitespace().collect::<Vec<_>>().join(" ").to_uppercase();
            if let Some(p) = norm.find("UPDATE AI_AGENTS SET ") {
                let set_clause = &norm[p..];
                let set_clause = match set_clause.find(" WHERE ") {
                    Some(w) => &set_clause[..w],
                    None => set_clause,
                };
                if find_word(set_clause, "IS_ACTIVE").len() > 0 {
                    out.push((*start, "SQL sets ai_agents.is_active".to_string()));
                }
            }
            // A SET fragment built at run time, e.g. `update_agent`'s
            // `format!("is_active = ?{}", ..)`.
            if norm.starts_with("IS_ACTIVE =") || norm.starts_with("IS_ACTIVE=") {
                out.push((*start, "SQL fragment sets is_active".to_string()));
            }
            if norm.contains("AI_SETTINGS") && (norm.contains("DELETE") || norm.contains("INSERT") || norm.contains("UPDATE")) {
                for key in CONNECTION_SETTING_KEYS {
                    if norm.contains(&format!("'{}'", key.to_uppercase())) {
                        out.push((*start, format!("SQL writes ai_settings.{}", key)));
                    }
                }
            }
        }
        out.retain(|(at, _)| !f.is_test_at(*at));
        out.sort();
        out
    }

    // ── The policy every writer must be on ──────────────────────────────

    #[derive(Clone, Copy, PartialEq, Eq, Debug)]
    pub enum Rule {
        /// A command that must call `emit_connections_changed` itself.
        Emits,
        /// Writes, but only on behalf of its callers: every non-test caller
        /// is then scanned as a writer too.
        Delegates,
        /// Writes, needs no event; the reason says why.
        Exempt,
    }

    /// `rel::fn` key of the writer at `pos`, `rel::<top-level>` outside any fn.
    fn writer_key(f: &SourceFile, pos: usize) -> String {
        match f.enclosing_fn(pos) {
            Some((name, _, _)) => format!("{}::{}", f.rel, name),
            None => format!("{}::<top-level>", f.rel),
        }
    }

    /// Every violation of `policy` in `files`, empty when complete.
    pub fn evaluate(files: &[SourceFile], policy: &[(&str, Rule, &str)]) -> Vec<String> {
        use std::collections::BTreeMap;
        let rule_of = |key: &str| policy.iter().find(|(k, _, _)| *k == key).map(|(_, r, _)| *r);
        let mut writers: BTreeMap<String, Vec<String>> = BTreeMap::new();
        for f in files {
            for (pos, what) in connection_writes(f) {
                let list = writers.entry(writer_key(f, pos)).or_default();
                if !list.contains(&what) {
                    list.push(what);
                }
            }
        }
        // Follow `Delegates` entries to their callers until nothing new appears.
        let mut followed: std::collections::BTreeSet<String> = Default::default();
        loop {
            let pending: Vec<String> = writers
                .keys()
                .filter(|k| rule_of(k) == Some(Rule::Delegates) && !followed.contains(*k))
                .cloned()
                .collect();
            if pending.is_empty() {
                break;
            }
            for key in pending {
                followed.insert(key.clone());
                let name = key.rsplit("::").next().unwrap_or("").to_string();
                for f in files {
                    for at in f.calls(&name) {
                        if f.is_test_at(at) {
                            continue;
                        }
                        let caller = writer_key(f, at);
                        let what = format!("calls {}", name);
                        let list = writers.entry(caller.clone()).or_default();
                        if caller != key && !list.contains(&what) {
                            list.push(what);
                        }
                    }
                }
            }
        }
        let mut violations = Vec::new();
        for (key, whats) in &writers {
            match rule_of(key) {
                None => violations.push(format!(
                    "{} changes a provider connection ({}) but neither emits `pane-connections-changed` \
                     nor is on the policy list with a reason",
                    key,
                    whats.join(", ")
                )),
                Some(Rule::Emits) => {
                    let (rel, name) = key.rsplit_once("::").expect("key has ::");
                    let f = files.iter().find(|f| f.rel == rel).expect("writer file exists");
                    let within = |calls: Vec<usize>, s: usize, e: usize| calls.iter().any(|at| s <= *at && *at <= e);
                    let emits = f.fns.iter().filter(|(n, _, _)| n == name).any(|(_, s, e)| {
                        within(f.calls("emit_connections_changed"), *s, *e)
                            || (within(find_word(&f.code, "AnnounceOnExit"), *s, *e) && within(f.calls("arm"), *s, *e))
                    });
                    if !emits {
                        violations.push(format!(
                            "{} changes a provider connection ({}) and is listed as an emit site, \
                             but does not call emit_connections_changed or arm an AnnounceOnExit",
                            key,
                            whats.join(", ")
                        ));
                    }
                }
                Some(Rule::Delegates) | Some(Rule::Exempt) => {}
            }
        }
        for (key, _, _) in policy {
            if !writers.contains_key(*key) {
                violations.push(format!("policy entry {} matches no connection writer (stale entry)", key));
            }
        }
        violations
    }
}

#[cfg(test)]
mod tests {
    use super::source_scan::*;
    use super::*;
    use tauri::Listener;

    /// Every function in `src/` that changes what `ai_list_runtime_connections`
    /// reports (`connected`, or the `is_active` of the agents it lists), and
    /// what it owes. `test_every_connection_writer_emits_or_is_listed` fails
    /// when a writer is missing from this list, when an `Emits` entry does not
    /// call `emit_connections_changed`, or when an entry no longer matches a
    /// writer. A new writer means deciding, here, whether it needs the event.
    const CONNECTION_WRITER_POLICY: &[(&str, Rule, &str)] = &[
        // The five emit sites (#740 PR 3a scope, section 1).
        ("ai/connections.rs::ai_configure_and_save", Rule::Emits,
         "Settings and onboarding save a key, token, or endpoint"),
        ("ai/connections.rs::ai_disconnect_runtime", Rule::Emits,
         "Disconnect on a provider card; OpenClaw and Venice also deactivate their agents"),
        ("ai/connections.rs::save_venice_key", Rule::Emits,
         "Venice key save"),
        ("ai/connections.rs::remove_venice_key", Rule::Emits,
         "Venice key removal"),
        ("ai/ingest.rs::reimport_oc_agents", Rule::Emits,
         "OpenClaw re-pair reactivates the old agents (runs after ai_configure_and_save saved the token)"),
        // Helpers that write on behalf of their callers. Each caller is scanned.
        ("ai/connections.rs::ai_disconnect_runtime_tracked", Rule::Delegates,
         "the disconnect logic; reports whether a change landed, so the command can emit on a later failure"),
        ("sync_client.rs::sync_re_import", Rule::Delegates,
         "re-pair import; sets is_active = 1 on the OpenClaw agents it updates"),
        ("ai/credential_migration.rs::write_provider_key", Rule::Delegates,
         "the Anthropic/OpenRouter key-store primitive"),
        ("ai/credential_migration.rs::write_venice_key", Rule::Delegates,
         "the Venice key-store primitive"),
        ("ai/credential_migration.rs::delete_venice_key", Rule::Delegates,
         "the Venice key-store primitive"),
        ("ai/credential_migration.rs::write_gateway_token", Rule::Delegates,
         "the OpenClaw gateway-token key-store primitive"),
        // Writers that need no event, and why.
        ("notes.rs::set_ai_setting", Rule::Exempt,
         "generic settings command; its `api_key` branch stores the OpenClaw gateway token and \
          the `endpoint`/`ollama_endpoint` keys feed `connected`, but no frontend caller passes \
          any of those three keys (connections are saved through ai_configure_and_save). \
          Named as a follow-up in #740 PR 3a"),
        ("agents.rs::update_agent", Rule::Exempt,
         "a person deactivating or reactivating an agent is the 'agent' lock, not a connection \
          change; named as a follow-up in the #740 PR 3 scope, section 8"),
        ("agents.rs::reactivate_agent", Rule::Exempt,
         "same as update_agent; no frontend caller"),
        ("migrations.rs::migrate_pane_gateway_rows", Rule::Exempt,
         "schema migration; runs at launch before any window listens"),
        ("migrations.rs::migrate_v79", Rule::Exempt,
         "schema migration; runs at launch before any window listens"),
        ("migrations.rs::migrate_v80", Rule::Exempt,
         "schema migration; runs at launch before any window listens"),
        ("migrations.rs::migrate_v82_keychain_slot_split", Rule::Exempt,
         "schema migration; runs at launch before any window listens"),
        ("migrations.rs::migrate_v82_ollama_endpoint_backfill", Rule::Exempt,
         "schema migration; runs at launch before any window listens"),
        ("migrations.rs::migrate_v83", Rule::Exempt,
         "schema migration; runs at launch before any window listens"),
    ];

    /// Collect every `pane-connections-changed` and `pane-data-changed`
    /// payload `handle` sees.
    pub(crate) fn capture_events<R: tauri::Runtime>(
        handle: &tauri::AppHandle<R>,
    ) -> (
        std::sync::Arc<std::sync::Mutex<Vec<serde_json::Value>>>,
        std::sync::Arc<std::sync::Mutex<usize>>,
    ) {
        let fired: std::sync::Arc<std::sync::Mutex<Vec<serde_json::Value>>> = Default::default();
        let fired2 = fired.clone();
        handle.listen(EVENT_CONNECTIONS_CHANGED, move |event| {
            let payload: serde_json::Value =
                serde_json::from_str(event.payload()).expect("payload must be valid JSON");
            fired2.lock().unwrap().push(payload);
        });
        let data_changed: std::sync::Arc<std::sync::Mutex<usize>> = Default::default();
        let data_changed2 = data_changed.clone();
        handle.listen(crate::refresh_event::EVENT_DATA_CHANGED, move |_| {
            *data_changed2.lock().unwrap() += 1;
        });
        (fired, data_changed)
    }

    #[test]
    fn test_event_name_is_pane_connections_changed_and_not_data_changed() {
        assert_eq!(EVENT_CONNECTIONS_CHANGED, "pane-connections-changed");
        assert_ne!(EVENT_CONNECTIONS_CHANGED, crate::refresh_event::EVENT_DATA_CHANGED);
    }

    /// The payload is exactly `{ "runtime_type": <runtime> }`: one key, a
    /// string, no secret, no endpoint, no error text. And it goes out on its
    /// own channel only, never on `pane-data-changed` (which queues a sync push).
    #[test]
    fn test_emit_connections_changed_fires_once_with_exact_payload() {
        for rt in ["anthropic", "openrouter", "ollama", "openclaw", "venice"] {
            let app = tauri::test::mock_app();
            let (fired, data_changed) = capture_events(app.handle());

            emit_connections_changed(app.handle(), rt);

            let events = fired.lock().unwrap();
            assert_eq!(events.len(), 1, "{}: must fire exactly once, got {:?}", rt, *events);
            assert_eq!(events[0], serde_json::json!({ "runtime_type": rt }));
            let keys: Vec<&String> = events[0].as_object().expect("payload is an object").keys().collect();
            assert_eq!(keys, vec!["runtime_type"], "{}: payload key set must be exactly [runtime_type]", rt);
            assert_eq!(*data_changed.lock().unwrap(), 0, "{}: must not fire pane-data-changed", rt);
        }
    }

    /// The completeness check (#740 PR 3a scope, section 2): every non-test
    /// function under `src/` that changes a provider connection either calls
    /// `emit_connections_changed` or is on `CONNECTION_WRITER_POLICY` with a
    /// reason. See `source_scan::connection_writes` for what counts.
    #[test]
    fn test_every_connection_writer_emits_or_is_listed() {
        let manifest_dir = std::env::var("CARGO_MANIFEST_DIR")
            .expect("CARGO_MANIFEST_DIR must be set during `cargo test`");
        let files = load_tree(&std::path::Path::new(&manifest_dir).join("src"));
        assert!(
            files.iter().any(|f| f.rel == "ai/connections.rs"),
            "the scan must see ai/connections.rs; it read {} files",
            files.len()
        );
        let violations = evaluate(&files, CONNECTION_WRITER_POLICY);
        assert!(violations.is_empty(), "connection writers out of policy:\n{}", violations.join("\n"));
    }

    // ── Fixtures: the scan itself can fail ──────────────────────────────

    fn fixture(rel: &str, src: &str) -> Vec<SourceFile> {
        vec![parse(rel, src)]
    }

    #[test]
    fn test_scan_flags_an_unlisted_writer() {
        let files = fixture(
            "ai/new_provider.rs",
            "pub fn save_new_key(conn: &Connection, key: &str) -> Result<(), String> {\n\
                 crate::ai::credential_migration::write_provider_key(conn, \"anthropic\", key)\n\
             }\n",
        );
        let v = evaluate(&files, &[]);
        assert_eq!(v.len(), 1, "{:?}", v);
        assert!(v[0].starts_with("ai/new_provider.rs::save_new_key "), "{:?}", v);
    }

    #[test]
    fn test_scan_flags_an_emit_site_that_does_not_emit() {
        let src = "pub fn save_it(conn: &Connection) -> Result<(), String> {\n\
                       conn.execute(\"UPDATE ai_agents SET is_active = 1 WHERE runtime_type = 'venice'\", [])?;\n\
                       Ok(())\n\
                   }\n";
        let policy: &[(&str, Rule, &str)] = &[("x.rs::save_it", Rule::Emits, "fixture")];
        let v = evaluate(&fixture("x.rs", src), policy);
        assert_eq!(v.len(), 1, "{:?}", v);
        assert!(v[0].contains("does not call emit_connections_changed"), "{:?}", v);

        let fixed = src.replace("Ok(())", "emit_connections_changed(&app, \"venice\");\n Ok(())");
        assert!(evaluate(&fixture("x.rs", &fixed), policy).is_empty());
    }

    #[test]
    fn test_scan_follows_a_delegating_helper_to_its_callers() {
        let src = "fn helper(conn: &Connection) { crate::database::set_ai_setting(conn, \"ollama_endpoint\", \"\").ok(); }\n\
                   pub fn command_a() { helper(&c); emit_connections_changed(&app, \"ollama\"); }\n\
                   pub fn command_b() { helper(&c); }\n";
        let policy: &[(&str, Rule, &str)] = &[
            ("x.rs::helper", Rule::Delegates, "fixture"),
            ("x.rs::command_a", Rule::Emits, "fixture"),
        ];
        let v = evaluate(&fixture("x.rs", src), policy);
        assert_eq!(v.len(), 1, "{:?}", v);
        assert!(v[0].starts_with("x.rs::command_b "), "{:?}", v);
    }

    #[test]
    fn test_scan_catches_each_kind_of_write() {
        let cases = [
            "fn f() { crate::ai::credential_migration::write_venice_key(&c, k); }",
            "fn f() { crate::ai::credential_migration::delete_venice_key(); }",
            "fn f() { crate::ai::credential_migration::write_gateway_token(&c, k); }",
            "fn f() { crate::keychain::delete_password(crate::ai::credential_migration::KEYCHAIN_ACCOUNT_OPENROUTER_KEY); }",
            "fn f() { crate::keychain::store_password(KEYCHAIN_ACCOUNT_GATEWAY_TOKEN, t); }",
            "fn f() { crate::database::set_ai_setting(&c, \"endpoint\", e); }",
            "fn f() { let _ = c.execute(\"DELETE FROM ai_settings WHERE key = 'ollama_endpoint'\", []); }",
            "fn f() { c.execute(\"UPDATE ai_agents SET name = ?1, is_active=1 WHERE id = ?2\", p); }",
            "fn f() { parts.push(format!(\"is_active = ?{}\", i)); }",
        ];
        for src in cases {
            let v = evaluate(&fixture("x.rs", src), &[]);
            assert_eq!(v.len(), 1, "must flag: {} -> {:?}", src, v);
        }
    }

    #[test]
    fn test_scan_ignores_reads_comments_and_test_code() {
        let src = "// crate::ai::credential_migration::write_provider_key(conn, \"anthropic\", key)\n\
                   fn read() { c.query_row(\"SELECT id FROM ai_agents WHERE is_active = 1\", [], f); }\n\
                   fn other_key() { crate::database::set_ai_setting(&c, \"internal_endpoint\", e); }\n\
                   fn other_account() { crate::keychain::delete_password(KEYCHAIN_ACCOUNT_BRAVE_KEY); }\n\
                   #[cfg(test)]\n\
                   mod tests { fn t() { write_provider_key(&c, \"anthropic\", \"k\"); } }\n\
                   #[test]\n\
                   fn t2() { c.execute(\"UPDATE ai_agents SET is_active = 0\", []); }\n";
        assert!(evaluate(&fixture("x.rs", src), &[]).is_empty());
    }

    #[test]
    fn test_scan_flags_a_stale_policy_entry() {
        let policy: &[(&str, Rule, &str)] = &[("x.rs::gone", Rule::Exempt, "fixture")];
        let v = evaluate(&fixture("x.rs", "fn gone() {}"), policy);
        assert_eq!(v.len(), 1, "{:?}", v);
        assert!(v[0].contains("stale entry"), "{:?}", v);
    }

    #[test]
    fn test_scan_lexer_keeps_braces_in_strings_and_chars_out_of_fn_bodies() {
        let src = "fn a() { let s = \"}\"; let c = '}'; let q = '\\''; let r = r#\"}\"#; }\n\
                   fn b() { write_venice_key(&c, k); }\n";
        let f = parse("x.rs", src);
        let names: Vec<&str> = f.fns.iter().map(|(n, _, _)| n.as_str()).collect();
        assert_eq!(names, vec!["a", "b"]);
        let v = evaluate(&[f], &[]);
        assert_eq!(v.len(), 1, "{:?}", v);
        assert!(v[0].starts_with("x.rs::b "), "{:?}", v);
    }

    #[test]
    fn test_scan_accepts_an_armed_announce_guard_and_rejects_an_unarmed_one() {
        let policy: &[(&str, Rule, &str)] = &[("x.rs::save_it", Rule::Emits, "fixture")];
        let armed = "pub fn save_it() -> Result<(), String> {\n\
                         let mut announce = AnnounceOnExit::new(&app, \"venice\");\n\
                         announce.arm();\n\
                         write_venice_key(&c, k)?;\n\
                         Ok(())\n\
                     }\n";
        assert!(evaluate(&fixture("x.rs", armed), policy).is_empty());
        let unarmed = armed.replace("announce.arm();", "");
        let v = evaluate(&fixture("x.rs", &unarmed), policy);
        assert_eq!(v.len(), 1, "{:?}", v);
    }

    #[test]
    fn test_announce_on_exit_sends_once_only_when_armed() {
        let app = tauri::test::mock_app();
        let (fired, data_changed) = capture_events(app.handle());
        {
            let _unarmed = AnnounceOnExit::new(app.handle(), "venice");
        }
        assert!(fired.lock().unwrap().is_empty(), "a guard that was never armed sends nothing");
        {
            let mut guard = AnnounceOnExit::new(app.handle(), "venice");
            guard.arm();
            guard.arm();
            assert!(fired.lock().unwrap().is_empty(), "nothing is sent before the guard drops");
        }
        let events = fired.lock().unwrap();
        assert_eq!(*events, vec![serde_json::json!({ "runtime_type": "venice" })]);
        assert_eq!(*data_changed.lock().unwrap(), 0);
    }

    #[test]
    fn test_announce_on_exit_sends_on_an_early_error_return() {
        fn fails_after_arming<R: tauri::Runtime>(app: &tauri::AppHandle<R>) -> Result<(), String> {
            let mut guard = AnnounceOnExit::new(app, "ollama");
            guard.arm();
            Err::<(), String>("later step failed".to_string())?;
            Ok(())
        }
        let app = tauri::test::mock_app();
        let (fired, _) = capture_events(app.handle());
        assert!(fails_after_arming(app.handle()).is_err());
        assert_eq!(*fired.lock().unwrap(), vec![serde_json::json!({ "runtime_type": "ollama" })]);
    }
}
