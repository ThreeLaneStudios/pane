pub mod provider;
pub mod credential_migration;
pub mod anthropic;
pub mod ollama;
pub mod openrouter;
// #3097: `commands.rs` (46,056 lines) split by responsibility — see
// `docs/architecture-cheat-sheet.md` "AI backend module map" for the
// file -> responsibility -> spec-section table.
pub mod chat;
pub mod ingest;
pub mod scheduler;
pub mod runtime_constants;
pub mod connections;
pub mod canonical_format;
pub mod tools;
pub mod adapter;
pub mod extraction_worker;
pub mod audit_markers;
pub mod context_budget;
pub mod memory_router;
pub mod consolidator;
pub mod runtime_resolution;
pub mod net_guard;
pub mod web;
pub mod image_gen;
// §41, build PR 2 (#553): connections (CRUD, destination lock, taint's
// same-service rule, usage log) and the MCP wire client the two new agent
// tools (`connection_tools_search`/`connection_tool_call`) dispatch into.
pub mod mcp_connections;
pub mod mcp_transport;
// Build PR 3 piece 3 (#553): client registration (DCR, CIMD, pasted) —
// the writer of `oauth_meta.client_id` and the connection's one sign-in
// entry's `client_secret` field. Not a tool-dispatch file (no entry in
// `secrets.rs`'s `TOOL_DISPATCH_FILES`), same category as
// `mcp_connections.rs`/`mcp_transport.rs` above.
pub mod mcp_oauth;
// Build PR 4c-1 (#553): the per-run consent request writer (§41.7, §41.9);
// 4c-2 adds the card's commands here. Not a tool-dispatch file.
pub mod mcp_consent;
#[cfg(test)]
mod tests;
#[cfg(test)]
mod memory_integration_test;
