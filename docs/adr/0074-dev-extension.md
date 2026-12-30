# ADR-0074: Dev is a paid extension: a rented box behind one runner interface, one connected account, Pane carries the code, and only the user merges

**Status:** Proposed (Matt, 2026-12-29)
**Date:** 2026-12-29
**Author:** Matt Carano (decisions)
**Amended:** 2026-12-30 (Matt). Decision 1's price and unlock are replaced by a monthly subscription. See Amendment 2026-12-30 at the bottom of the file.
**Supersedes:** The parked Repo Workspace outline in `docs/spec/future.md` (2026-10-25)
**Related:** ADR-0064 (web tools, taint), ADR-0068 (Pane runtime), ADR-0071 (MCP client and secrets store, amended by Decision 9 below: box secrets, and a binding with no connection), ADR-0072 (one chat, one Desk), ADR-0073 (Books and the extension framework), §44 (`docs/spec/dev.md`)

## Context

Matt builds Pane with agents: one plans, one builds, one audits, and he merges. He wants Pane users to be able to do the same for their own long-term projects, tracked in #405 under the milestone "Dev extension". He is not a developer, and the first users he has in mind are people with an idea who are not developers either.

Pane agents cannot run code today. Pane's rule that agents cannot leave the Pane folder is what keeps user data private, and it must hold. The October outline put a sandbox on the user's own machine. On Dec 29, 2026, Matt ruled for a rented cloud box first, because a sandbox on every platform is a large build and a heavy ask of the user's machine.

A hand test that day (recorded on #405) showed that an agent in Pane can do coding work in a Fly.io Sprite and that the Sprite's network fence holds. It also showed that the providers' hosted MCP services are the wrong way in: Fly labels every changing tool as Deletes, which blocks all background jobs, and Pane's sign-in to GitHub's MCP service fails (#1364).

If we did not decide: agent code work would arrive as a set of MCP connections with no gate on merging, no fence, and no place on the Desk.

## Decision

1. **Dev is a paid extension,** on the framework and the subscription check it shares with Books (ADR-0073). $10 a month, its own subscription, through Stripe, with an online check. No refunds and no free trial, on any number of computers. When the subscription ends Dev locks (ADR-0073, Decision 4). Dev is built first.
2. **Code runs in a rented box, never on the user's machine.** One runner interface with six operations, one adapter for each provider, and Fly.io first. The user's own machine as a box can come later behind the same interface.
3. **Adapters talk to the providers' own APIs,** not to their hosted MCP services. The same holds for the code host.
4. **A box starts with every outbound site refused.** Only the library sites the user listed for that repo are allowed, and the rules are set before any code enters the box.
5. **Pane carries the code in and out. The box never holds a code-host sign-in.** The only path for code from an agent to the code host is Pane's submit function, which writes only to a branch Pane made for that card.
6. **One code-host account is connected,** and Pane says it should be one made for the agents. Pane offers no second connection.
7. **Only the user merges.** Merging uses a merge pass: obtained by a device-flow sign-in (a short code typed on GitHub), held in memory, used by one command behind the Merge button, never offered to an agent, and gone when Pane closes. The pass may belong to the connected account, when that account is the user's own. Pane refuses only a pass for an account that cannot merge in that repo, and then offers "Merge on GitHub". The pass stays separate from the stored connection sign-in, and no tool reaches either.
8. **The flow is fixed and run by app code:** plan, the user's go, build, checks, audit, and merge. Agents work inside a step and cannot change the order. Three failed rounds stop a card.
9. **Secrets can be given to a box,** as a new kind of secret bound to one repo. This amends ADR-0071, whose secrets are bound to one web address. The screen says that agents can read them and to use test keys only. It also adds a way for app code to bind a secret to an address with no connection row, for the box provider and the connected account. ADR-0071's text changes with build pieces 5 and 16, not now.
10. **Dev tools are confined by what they can do,** not by what the turn read. ADR-0071's same-source rule is for connection tools, and a rule like it would stop a Developer that had also read a web page or an attachment. No Dev tool can merge, write to the default branch, change labels, close an issue, or change the setup.
11. **GitHub first, through a GitHub App** whose passes expire, carry only the rights it asks for, and reach only repos it was installed on.
12. **Starting a project is done on the code host,** with Pane guiding and checking. Pane holds no owner rights.
13. **Publishing is not in Pane.**

## Consequences

### Positive
- The Pane folder rule is untouched. Nothing an agent runs is on the user's machine.
- An agent cannot merge, and cannot push to main, even where the code host does not protect main.
- A second box provider or code host is one adapter, not a new design.
- The existing job limits, notifications, and secrets store are reused.

### Negative
- The user pays a box provider and needs a code host account, and Pane recommends a second one for the agents.
- Setup has steps on the code host that a non-developer will find hard, above all protecting main.
- A large repo moves through the user's machine at the start of each job.
- Work stops when Pane is closed or the machine sleeps.
- It is a large build: nineteen pieces in this repository, plus a Stripe product, the Pane API check, two docs pages, and a GitHub App that Matt registers.

### Risks
- **Secrets in a box can be read by the agent** and can leak into a pull request, a comment, or a request to an allowed library site. Guard: test keys only, said on screen.
- **The merge pass is kept from agents by Pane's own code,** not by the code host. Guard: one command, a source-derived test that no tool can name it, and no storage.
- **A steered agent can write bad code into its own pull request.** Guard: the checks, the audit by a different agent, and the user's merge.
- **A free private GitHub repo cannot be protected.** There, Decision 5 is the only guard on main.
- **Preview is not verified on Fly,** and several GitHub and Fly behaviours are taken from their docs and not from a run. §44.27 lists them, and the build starts with those checks.
- **Pane cannot control the provider's environment,** only what it puts in the box.

## Alternatives Considered

- **A sandbox on the user's machine** (the October outline). Deferred: one backend for each platform, and a heavy load on the machine.
- **Checks and agents run by the code host** (#1291). Rejected by Matt: users must be able to use private models.
- **Connecting through the providers' hosted MCP services.** Rejected after the hand test, for the reasons in Context.
- **Giving the box a code-host sign-in so it pushes by itself.** Rejected: the agent could read it, and on a free private repo nothing else stops a push to main.
- **Connecting the user's own account as well.** Rejected by Matt: it invites people to hand their personal account to their agents.
- **A second pass with owner rights to create the repo and protect main from Pane.** Deferred: a large power for a step that happens once.
- **A plain OAuth sign-in with the `repo` scope.** Rejected: it reaches every repo the account can and does not expire.
- **A companion app or an editor extension.** Considered and set aside for the rented box.
- **Stages the user can change.** Deferred: fixed is simpler, and the audit is the safety.
- **Do nothing.** Pane agents stay unable to run code.

## References

- Related issues: #405, #1291, #1364, #1365, #1288, #1336, #1368, #1387, #1401
- Spec section: §44 (`docs/spec/dev.md`)
- Design: the Pane Dev canvas (22 large frames and 6 small), in `docs/design/dev/dev-design.html`
- Related ADRs: ADR-0064, ADR-0068, ADR-0071, ADR-0072, ADR-0073

## Amendment 2026-12-30: a monthly subscription through Stripe

Matt's rulings of Dec 30, 2026, recorded on #405, replace "$99 once, one key for one machine" in Decision 1 with $10 a month through Stripe and an online check (ADR-0073, Decisions 3 and 4; §43.8). The other rulings of that day are in the same two decisions, and Dev has no export button. The Dev checkout page on paneapp.ai and the `dev` product in a key service are not built. This record was still Proposed, so it is changed here and not superseded.
