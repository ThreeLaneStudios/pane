# ADR-0071: Pane is an MCP client with one keychain-backed secrets store; agents use secrets and never see them

**Status:** Proposed (Matt, 2026-11-30)
**Date:** 2026-11-30
**Author:** Matt Carano (decisions)
**Supersedes:** None
**Related:** ADR-0044 (keychain credential storage), ADR-0064 (web tools, taint, net guard), ADR-0067 (explicit agent selection on the OC wire), ADR-0068 (Pane runtime), §41 (`docs/spec/mcp-and-secrets.md`)

## Context

Pane's agents can work on what is inside `~/Pane` and can read the web. They cannot act on the services where the user's work lives: Riverside, Basecamp, GitHub, mail. The Model Context Protocol is how those services now expose tools, and Matt ruled it the most important item after launch.

Acting on a service needs a credential, and Pane has no general place to keep one. ADR-0044 moved three fixed AI credentials into the keychain, and later work brought that family to seven; there is no store for a secret the user brings, and no screen that lists what is held.

Two existing protections do not reach this case. The agent is confined to `~/Pane`, which says nothing about what it may do on a remote service. Content taint (ADR-0064 D4) stops untrusted content from changing existing Pane data, which says nothing about posting, sending or deleting somewhere else.

If we did not decide: each integration (GitHub, Events, Mail) would invent its own token storage and its own Settings field, as the 2026-10-25 one-pager began to do for GitHub; MCP tools would arrive with no rule for what a poisoned email or transcript can make an agent do; and secrets would follow ADR-0044 Decision 4 into backup files as plain text by default.

## Decision

1. **Pane is an MCP client over streamable HTTP.** Local (stdio) servers are not supported until Pane has a sandbox for them. Private, loopback and tailnet addresses are refused by the existing net guard (ADR-0064 D7).
2. **One secrets store for everything agents' tools use.** It is not MCP-specific. A GitHub token is an ordinary entry. AI provider keys are not part of it: they belong to agent setup and stay under ADR-0044.
3. **Keychain only, one reader.** Values live in the OS keychain under a new account family, `secret_<uuid>`. One function in one module reads them. Nothing else may.
4. **Write-only.** Once saved, a value cannot be read back by the user or by an agent. It can be replaced or deleted. No command returns it, masked or not.
5. **Agents use secrets and never see them.** Pane attaches the credential to the outgoing request. No tool returns a secret, no tool parameter names one, and a secret echoed back by a service is removed before the result reaches the model, the chat history, a notification or a log.
6. **Destination lock.** A secret is bound to one origin (scheme, host, port) and is sent nowhere else. Redirects are not followed. Changing a connection's origin deletes its secret.
7. **Only the user changes connections and secrets.** Every create, edit, delete, relabel and switch is a frontend command. None is reachable from a tool call.
8. **Not in backups.** The `secret_` family is never exported. A restore onto another machine shows each connection as needing sign-in. This deliberately differs from ADR-0044 Decision 4; bringing the `ai_*` accounts into line is a separate issue. **Done by #555 (2026-12-12):** ADR-0044 Addendum C limits the backup export to `sync_master_key`, so the `ai_*` accounts are now in line.
9. **Tools are found and called on demand.** Agents get a short directory of connected services and two tools, search and call, instead of every service's full tool list on every request. All of a service's tools are available by default, with an off switch per tool.
10. **Every tool carries a label: reads, acts, or deletes.** Prefilled from the service's hint, unknown treated as acts, editable by the user. A service's hint can tighten a label later and never loosen it. A label the user made looser than the service's lasts only as long as the tool it was chosen for: if the service changes the tool's description or schema, or makes its hint stricter, the service's label comes back and the tool is flagged (amended 2026-12-25, Matt's ruling on #1220).
11. **Taint remembers its source.** Service-authored text (tool descriptions and results) is untrusted and taints the turn, like a web page. A tainted turn still cannot change existing Pane data. In addition, it cannot use an acting or deleting tool on any service other than the one its untrusted content came from.
12. **Background jobs act only where the user said they may.** One switch per connection, off by default. Tools labelled deletes always wait for the user in a background job. A blocked job raises a Pane-drawn card with an Allow button in the job's own session, and a bell notification that opens that session; there is no popup.
13. **Any agent in any session may use a connection, OpenClaw agents included.** The call runs in Pane with Pane's secret; nothing new crosses the gateway wire (ADR-0067).
14. **OAuth without a Pane server.** Authorization code with PKCE and a loopback redirect. Pane identifies itself with one static public file on paneapp.ai where the service supports that, and falls back to dynamic registration (deprecated upstream, used only when the service's authorization server does not support that file), then to a client id the user pastes.
15. **No prompt on use.** No Touch ID or password prompt gates a secret; unattended jobs must be able to run. No rule in code blocks any kind of secret; what goes in is the user's choice.
16. **Protocol support is not hand-maintained.** Pane speaks both generations of the protocol through the official Rust SDK and accepts whichever version a service negotiates within a generation. Protocol updates arrive as dependency updates, and a new major version of that SDK must raise a pull request or an issue automatically; the mechanism is chosen and proven in the pull request that adds it. (Matt, 2026-11-30, on Reed's build scope.)
17. **The network guard runs per connection, not per call.** A service's address is one the user chose and its secret is bound to that one origin, a narrower case than a web page the agent picks. (Matt, 2026-11-30.)

## Consequences

### Positive
- One model for every future integration. GitHub, Events and Mail consume the store and the connection table; none adds a credential mechanism.
- An agent that is tricked cannot leak a secret it never held, cannot redirect it, and cannot carry instructions from one service into actions on another within a turn.
- The user can see every stored secret by name and where each one goes.
- Request cost and tool-choice quality do not degrade as services are connected.

### Negative
- A job cannot read from one service and act on another in the same run. It stops and asks. This is the price of decision 11 and is the first thing to revisit after the live test.
- Any turn that uses a connection cannot edit an existing note in that same turn (it can create one). Same two-turn pattern web research already has.
- After a restore onto a new machine every service must be reconnected.
- Search-then-call is one more step for the model; weaker local models may handle it poorly.
- The taint mechanism grows from one flag to a flag plus a source set.

### Risks
- **A dishonest or compromised service.** It holds the credential the user gave it and can mislabel its tools. Pane's gates defend against injected content, not against the service itself. Stated in the threat model.
- **Data sent out through a reads tool.** A tainted turn can still call reads tools, so content could steer an agent to place data in a search argument. Accepted, same class as the `web_fetch` residual.
- **Tool descriptions as an injection channel.** They are length-capped, delimited, taint the turn, and changes after connect are flagged, but the model does read them.
- **Content an OpenClaw agent reads on its own side** is invisible to Pane and does not taint. Existing boundary (§36.5.2), now with more reachable through it.
- **The protocol moves.** The July 2026 revision replaced the handshake and sessions. Pane follows it through the official SDK (Decision 16); a breaking revision still needs one reviewed SDK upgrade.

## Alternatives Considered

- **A separate token mechanism per integration** (the 2026-10-25 one-pager's two GitHub keychain tokens). Rejected: several stores, several screens, several sets of rules to audit.
- **Let agents read secrets and pass them as arguments.** Rejected: a single injected instruction would exfiltrate a credential.
- **Secrets encrypted in SQLite.** Rejected for the reason ADR-0044 gives: the key would live in the keychain anyway.
- **Include secrets in backups, as ADR-0044 Decision 4 does.** Rejected by Matt: a backup file should never be able to leak a credential.
- **Send every tool with every request.** Rejected: one service publishes about 140 tools.
- **Block all acting tools after any untrusted read, same service included.** Rejected: it stops "find the clips, then cut them", the first use case.
- **A switch per tool for background jobs.** Rejected in favour of one switch per connection; fewer decisions for the user, and deletes are held regardless.
- **Touch ID or a password prompt on use.** Rejected: values are write-only so there is little to protect, not every Mac has Touch ID, and a prompt breaks unattended jobs.
- **Ship local (stdio) servers now, unsandboxed.** Rejected: a local server runs with the user's full permissions outside `~/Pane`.
- **A hand-built protocol client.** Rejected by Matt: Pane would be maintaining protocol versions by hand.

## References

- Spec section: §41 (`docs/spec/mcp-and-secrets.md`)
- Related issues: #423 (agent browser), #553 (tracking issue), #555 (provider keys out of backups); the original MCP scope note of 2026-10-29 lives in the old repository
- Related ADRs: ADR-0044, ADR-0064, ADR-0067, ADR-0068
- Amends in effect: extends ADR-0064 D4's taint with a source; departs from ADR-0044 Decision 4 for the `secret_` family only
