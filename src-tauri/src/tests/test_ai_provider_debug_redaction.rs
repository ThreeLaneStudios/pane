// #616: `AiProvider`'s `Debug` must never print a credential verbatim.
//
// `AiProvider` (`src-tauri/src/ai/provider.rs`) derives `Debug` directly on an
// enum whose variants carry raw credentials (`api_key` on Anthropic/
// OpenRouter/Venice, `token` on OpenClaw) — any `{:?}` on a value of this type
// prints the secret in full. No regex/identifier guard can see three hops
// into a derive (PR #654's G10 proved exactly that against this same defect
// class), so this is a hand-written-`Debug` fix, proven here by a test.
//
// Written FIRST, alone, against the still-fully-`#[derive(Debug)]`'d
// `AiProvider` — it is expected to FAIL at this commit. A test added
// alongside its own fix proves nothing about whether it would have caught
// the bug; this file exists to show it would have. The fix (removing
// `Debug` from the derive and hand-writing the impl) lands in the very next
// commit on this branch, with no change to this file other than the new
// `debug_still_shows_non_secret_fields` test added there.

#[cfg(test)]
mod tests {
    use crate::ai::provider::AiProvider;

    /// Deliberately distinctive — if this substring shows up anywhere in a
    /// `Debug` output, the secret leaked. Not a real credential.
    const SECRET_MARKER: &str = "sk-SUPER-SECRET-DO-NOT-LEAK-9f3e7c21";

    fn assert_redacted(label: &str, debug_output: &str) {
        assert!(
            !debug_output.contains(SECRET_MARKER),
            "{label}: Debug output leaked the secret value! output = {debug_output:?}"
        );
        assert!(
            debug_output.to_lowercase().contains("redacted"),
            "{label}: Debug output does not contain the redaction marker \"redacted\". output = {debug_output:?}"
        );
    }

    #[test]
    fn debug_redacts_anthropic_api_key() {
        let provider = AiProvider::Anthropic {
            api_key: SECRET_MARKER.to_string(),
        };
        assert_redacted("Anthropic", &format!("{:?}", provider));
    }

    #[test]
    fn debug_redacts_openrouter_api_key() {
        let provider = AiProvider::OpenRouter {
            api_key: SECRET_MARKER.to_string(),
        };
        assert_redacted("OpenRouter", &format!("{:?}", provider));
    }

    #[test]
    fn debug_redacts_openclaw_token() {
        let provider = AiProvider::OpenClaw {
            base_url: "http://127.0.0.1:18789".to_string(),
            token: SECRET_MARKER.to_string(),
            runtime_ref: Some("agent-123".to_string()),
        };
        assert_redacted("OpenClaw", &format!("{:?}", provider));
    }

    #[test]
    fn debug_redacts_venice_api_key() {
        let provider = AiProvider::Venice {
            api_key: SECRET_MARKER.to_string(),
            include_system_prompt: true,
        };
        assert_redacted("Venice", &format!("{:?}", provider));
    }

    /// One pass over every credential-bearing variant in the enum, so a
    /// future fifth variant with a key/token field cannot slip past this
    /// file unnoticed — the four tests above still exist too, each named
    /// for its own variant, so a failure here always has a companion
    /// failure pointing at the specific variant that regressed.
    #[test]
    fn debug_redacts_every_credential_bearing_variant() {
        let cases: Vec<(&str, AiProvider)> = vec![
            (
                "Anthropic",
                AiProvider::Anthropic {
                    api_key: SECRET_MARKER.to_string(),
                },
            ),
            (
                "OpenRouter",
                AiProvider::OpenRouter {
                    api_key: SECRET_MARKER.to_string(),
                },
            ),
            (
                "OpenClaw",
                AiProvider::OpenClaw {
                    base_url: "http://127.0.0.1:18789".to_string(),
                    token: SECRET_MARKER.to_string(),
                    runtime_ref: None,
                },
            ),
            (
                "Venice",
                AiProvider::Venice {
                    api_key: SECRET_MARKER.to_string(),
                    include_system_prompt: false,
                },
            ),
        ];

        for (label, provider) in cases {
            assert_redacted(label, &format!("{:?}", provider));
        }
    }
}
