# §44 Dev

> **Status: DRAFT v1 (2026-12-29). Nothing in this section is built.** Written in the coordination session with Matt from his rulings of December 29 and 30, 2026. Tracking issue: #405. Milestone: Dev extension (also holds #1291, #1364, #1365, and #1368). Decisions: ADR-0074.
>
> §44.1 to §44.7 say what Dev is, record every ruling, and list the screens. §44.8 onward is the technical part. Where it says "not verified," the scope for that piece must check it before any code is written.
>
> **Design:** `docs/design/dev/dev-design.html` (22 large-screen frames and 6 small). The in-repo file is the reference. A working copy that Matt can edit is at https://claude.ai/artifact/UwQDacaQV2bWCZJtfHGyb7, a convenience that may not open for other readers. Every name and amount in the frames is made-up example data. Where a frame and this text disagree, this text wins.
>
> **Section ownership:** §44 lives in this file. It amends, by cross-reference only until each piece is built, the sections listed in §44.25.
>
> **What was checked.** The code facts below were read from the source at `95310b2`. The hand test (§44.6) is recorded on #405. GitHub and Fly behaviour was read from their docs, not run.

## 44.1 What Dev is

Dev is a paid extension for Pane. It lets a person have their agents build a software project over the long term, the way Pane itself is built: agents plan, write, and test the code, an auditor checks it, and the person says go and merges.

It is aimed first at people who have an idea and are not professional developers, and it also gives a developer a place to write code by hand.

The Dev button is in the left menu in every build, and once Dev is unlocked it opens the board on the Desk, beside the chat. Three things sit behind it:

- **A box.** A rented cloud machine where the code is built and tested. Nothing runs on the user's own machine, and Pane's rule that agents cannot leave the Pane folder is unchanged.
- **A code host.** Where the code, issues, pull requests, and checks live. GitHub first.
- **A crew.** One agent that plans and hands out work, one that builds, and one that audits.

Dev is built first (Matt, Dec 29, 2026). The extension framework, the tool filter by place, and the subscription check are built for Dev, and Books (§43) uses them later (#1336, #1392, and #1401).

## 44.2 What Dev does

**The flow (fixed in the first version)**
1. The user writes an issue in plain words, on the board or in the chat.
2. The agent writes a plan and posts it on the issue. The card shows "Plan ready, waiting for your go".
3. The user says go, with the Go button on the card or in the chat. Either way it shows in the chat and on the issue. Nothing is built before this.
4. The Developer works in the box, runs the tests, and submits. Pane puts the work on the agent's own branch and opens a pull request, without asking.
5. The Auditor checks the pull request. Fixes loop between the two.
6. The user can open a preview, view the changes, send it back, or merge. Only the user merges.

**Board**
- Columns: Backlog, To Do, In Progress, Review, and Done (a collapsed strip).
- A milestone picker with "All issues", each milestone with its progress, "No milestone", and "New milestone".
- Labels come from the code host and show as tags (for example BUG, FEATURE, and P0 to P2). Filters for repo and label, and a search box.
- New issue and New milestone windows. Issues and milestones made on the code host, by the user or an agent, show in Pane.
- An open card shows the issue and the plan's steps on the left, and a live activity list on the right: what each agent did, the brief it was given, the commands it ran, and a link to that agent's session.

**Pull requests**
- Two groups: "Waiting on you" and "In the works". Merged ones sit behind a link.
- Each row shows the checks, the audit, and what the auditor said. Rows update by themselves.
- Merge unlocks when the checks pass and the audit passed on the latest commit.
- **Open preview** runs that pull request's branch in a box with sample data and gives a link. Production is never touched.
- **View changes** shows the changed files with a plain-words line on what each change does.
- **Send back** puts the pull request into the chat box as a tag. The user types what is wrong. Pane posts those words on the pull request as a comment, and the agent fixes it on the same branch.
- **From others.** A pull request that Pane's agents did not make sits in its own group. It is not audited or previewed until the user presses "OK to check" on it, and its box is given none of the repo's secrets. A new push needs a new OK.
- **Merge** asks the user to sign in to the code host as themselves the first time after Pane is opened. After that it merges from Pane.

**Code**
- A file list, an editor with tabs, and a terminal that can be resized. The terminal has two tabs: the user's own, and the agent's, which is read only.
- Everything runs in the box, not on this machine.
- A branch is read only while an agent's job is running on it, and editable the rest of the time. The banner offers "Stop work" to edit now.

**Setup**
- First run is one page with four steps, one open at a time: where the code runs, the code host, the crew, and the first repo. Both sign-ins happen on the step itself, with no trip to Settings. The code-host sign-in shows a short code that the user types on GitHub.
- Crew: for each of the three jobs the user picks one of their own agents or a template, or creates a new agent.
- Repos: each repo has a list of library sites the box may download from, and a list of secrets the box is given.
- **Start a new project:** the user gives a name and what they are building, then does four steps on the code host that Pane checks and ticks off: create the repo with a README, so it has a main branch, install the "Pane Dev" app on it, invite the connected account, and protect the main branch. The agent then writes the starting files, the checks, and a starter rules doc as a first pull request.
- **Connect a repo you have:** the user installs "Pane Dev" on the repo, invites the connected account, and picks the repo. Pane fills the board and says what is missing.
- A workspace is one product. It holds one repo, or several that belong together, and has its own sessions and memory.

**Before it is bought**
- The Dev button is in every build. Until Dev is unlocked, clicking it shows what Dev does, a Subscribe button, a box to paste a code, and a "Manage subscription" link, the same way Books does.

## 44.3 Rulings

All by Matt on Dec 29, 2026, except where a row says otherwise.

| Topic | Ruling |
| --- | --- |
| Shape | An extension like Books: a menu icon, the chat on one side, the Desk on the other, with tabs. |
| Price | $10 a month, its own subscription, through Stripe (§43.8). A Books subscription does not unlock Dev. Changed by Matt on Dec 30, 2026. |
| Refunds | None. Cancel any time, and access lasts until the paid period ends. The same for Books. |
| When a subscription ends | Dev locks and shows the unlock page. No export button: the code and issues are on the code host, and the workspace is still there when the user subscribes again. Dec 30, 2026. |
| Computers and trial | A subscription works on any number of computers. No free trial. Dec 30, 2026. |
| Where code runs | A rented cloud box first. The user's own machine as a box comes later, behind the same interface. |
| Providers | Built to be as universal as possible. One runner interface with six operations and one adapter per provider. Fly.io is the provider in the first version. |
| Code host | Also an adapter. GitHub now. Others in this milestone only if their setup is the same and the GitHub work can be reused. |
| Accounts | One code-host account is connected to Pane. Pane offers no second connection. Which account it is is the user's choice: Pane says they should connect an account made for their agents, as Matt does for Pane's own development, and does not require it. |
| Owner rights | When the connected account has owner rights on a repo, Pane says once that its agents work through that account and recommends a separate one, with "Keep this one" and "Switch account". A recommendation, not a block. |
| Merging from Pane | Merging uses a merge pass, which is separate from the connection agents work through. The pass may belong to the connected account, when that account is the user's own. Pane refuses only a pass for an account that cannot merge in that repo, and then offers "Merge on GitHub". The pass stays separate from the stored connection sign-in, and no tool reaches either. The first time the user presses Merge after Pane is opened, they sign in to the code host as themselves. Pane gets a short-lived pass that only the Merge button can use. It is never saved, never offered to an agent as a tool, and never sent to the box, and it is gone when Pane closes. A user who skips the sign-in gets "Merge on GitHub", which takes them to that pull request's page in the browser. |
| GitHub sign-in | Through one GitHub App, "Pane Dev", that Matt registers once (#1368). Users install it on their repo and sign in with a short code typed on GitHub. Dev talks to GitHub's own API, not to its hosted MCP service, so #1364 and #1365 do not block Dev. |
| Fly sign-in | Dev talks to Fly's Sprites API. Whether the browser sign-in used in the hand test works there is checked in the first build piece. If not, the user pastes a Fly token. |
| Carrying the code | Pane carries the code into the box and makes the commit itself. The box never holds a code-host sign-in. |
| Start a new project | Done on the code host, with Pane guiding and checking. Four steps: create the repo with a README, so it has a main branch, install "Pane Dev" on it, invite the connected account, and protect the main branch (GitHub's branch protection). Pane accepts the invitation, finds the repo, checks each step, and ticks it off itself. The project cannot start until main is protected, except on a repo where GitHub does not offer it (next row). To start, protected means that changes arrive only by pull request (and, on a personal repo, with the one required approval). Required status checks are not needed to start. After the first pull request is merged, Pane reports "required checks" as missing, and the agent walks the user through adding them. The agent walks the user through any step in the chat. Pane holds no owner rights. The window asks for a name and what is being built, with no "kind" field: the agent works that out and says so in its first plan. A one-button version that does the steps in Pane can come later if users stumble. |
| Free private repos | GitHub does not offer branch protection on a private repo with its free plan. Dev allows such repos. Pane says so plainly and relies on its own guard: the box holds no code-host sign-in, and Pane pushes only to agent branches. |
| Connect a repo you have | The user installs "Pane Dev" on the repo, invites the connected account, and picks the repo in Pane. The board fills with its issues, pull requests, labels, and milestones. Pane says what is missing: no checks (the agent can add them), main not protected, or no rules doc (the agent writes a starter one). The agent reads the code first, posts what it learned, and changes nothing. |
| Pull requests from others | Not audited or previewed until the user presses "OK to check" on that commit, and then in a box with none of the repo's secrets. |
| Code tab commits | Code the user types in the Code tab is pushed through the connected account with the user's name as author. An agent's own work is authored by the connected account. |
| Rules doc | `AGENTS.md` at the top of the repo, the name other coding tools already read. Optional. It lives in the repo, and Pane keeps no copy. |
| Workspace | One product per workspace, with one or more repos. The chat belongs to the workspace. |
| Tabs | Board, Pull requests, and Code. No Milestones tab. |
| Columns | Backlog replaces Cabinet, because Cabinet is for documents, not issues. |
| Words | "Milestone" only. "Sprint" does not appear on screen. "Machine", never Mac, Linux, or Windows. |
| Labels | Made on the code host and picked up by Pane. |
| What agents may do without asking | Work in the box, submit to their own branch, and open a pull request. |
| What only the user does | Merge, add or remove labels, close an issue, and change anything on the main branch. "Human is the merge gate." |
| Flow | Fixed in the first version: plan, go, build, audit, merge. |
| Go | From the card or the chat. It must show in the chat, like Send back. |
| Send back | A small button, no window. The comment is posted by the connected account. |
| Loop stop | A job stops after three failed rounds (checks or audit) on the same pull request and asks the user. Fixed at three, with no new setting. |
| Box time | Pane stops the box when a job ends. Setup tells the user to set a spending limit at the provider. |
| Unsaved edits | If the user has uncommitted edits on a branch and an agent is about to start there, Pane asks the user to commit or discard them first. |
| Templates | Unlocking Dev is what shows the Developer and Auditor templates, which are held back from the template dropdown today (#1288). |
| Small screen | 1280 by 800 with the chat closed to a strip, as Books has it. Long pages scroll inside the Desk. |
| Preview | In this milestone. A preview link being seen by others is the user's responsibility. |
| Secrets in the box | In this milestone, chosen per repo. The screen warns that agents can read them and to use test keys only. |
| Code environment | In this milestone: editor and terminal. |
| The agent's branch | Read only while a job runs on it, editable otherwise. Automatic, with no "Take over" button. |
| Job limits | Reuse Pane Settings, AI behavior (checkpoint, no-progress timeout, job ceiling, and concurrent jobs). |
| Pane closed | Jobs pick up again when Pane reopens, if that is not too complicated to build. |
| Publishing | Not in Pane. The user's host publishes when the main branch changes. |
| Crew | Choose a template, one of the user's agents, or create a new one, in first-run setup and in Dev settings. |
| Notifications | Use Pane's existing notification system. |
| Errors | Plain messages with a next step. Two show at the top of the Desk (the box cannot start, and the code-host sign-in expired). The rest show on the pull request row or the card. |
| After merge | Review is the last stage. The user decides whether the work was tested by hand. |
| Guide | No Dev lesson in Pane Help. |
| Private models | The user's choice of model. Not a test item. |
| Running checks on GitHub (#1291) | Not the plan. Users must be able to use private models. |
| Order of work | Define, design, spec and decision record, scope, then dev. No dev has been approved. |

Also decided: Dev sessions cannot write notes, and other jobs in a Dev session are read only (§44.19).

## 44.4 Not in the first version

The user's own machine as a box, a second box provider, code hosts other than GitHub, changing the stages of the flow, publishing an app, previews for anything but web apps, a spending cap in dollars, a Dev lesson in Pane Help, and an OpenClaw agent as Developer or Auditor (Matt, Dec 29, 2026).

## 44.5 Known limits to state plainly

- **Pane must be open.** The agents run inside Pane on the user's machine. If Pane closes or the machine sleeps, work stops, even though the box is in the cloud.
- **Secrets given to the box can be read by the agent,** and so by the model provider. Everywhere else in Pane, agents never see secrets.
- **The box and the model are billed by their providers.** The $10 a month is not the whole cost. The unlock page says so.
- **A preview link is on the open internet** while it runs.
- **The merge pass is kept from agents by Pane's own code,** not by the code host. It is one small path, and it must be built and tested as a safety rule. When the connected account is the user's own, "only the user merges" is held by Pane's code alone.
- **On a free private GitHub repo, GitHub does not protect main.** Pane's own guard is the only one there.
- **Pane cannot control the provider's environment,** only what it puts in the box.
- **Code and issues go to whichever model provider the agent uses.**
- **The subscription check can be removed** by someone who builds from source, a code can be shared, and the remembered date can be changed, as with Books (§43.5).

## 44.6 What the hand test found (Dec 29, 2026, Fly.io Sprites)

Recorded in full on #405.

| Question | Result |
| --- | --- |
| Does Pane connect to Fly? | Yes, at `https://mcp.fly.io`. The older address in Fly's docs is being retired and fails on commands. |
| Can an agent do coding work in the box? | Yes on a small task: write a function with tests, break it, and fix it, in 5 tool calls. Not tried on a real repo. |
| Does the network fence hold? | Yes. Allowed sites answered, others did not resolve, and direct IP attempts failed. With the rules tool switched off in Pane, the agent could not change the rules. Not tested: other ports and protocols, and disguised requests. |
| Do Pane's safety rules get in the way? | Yes, from the spec (§41.7), not from a run. A turn that read from one connection cannot act on another. So Dev's tools are confined by what they can do (§44.19), and Pane carries the code itself (§44.12). |
| Does Pane connect to GitHub's hosted MCP service? | No. Sign-in fails at the last step (#1364), and there is no "use a key instead" route (#1365). Dev does not use that service (§44.12). |

Other findings: Fly labels every changing tool as Deletes, which blocks all background jobs; a new box has no network rules; the allowlist matches exact names only; a restricted token's box cap counts every box ever made. **Conclusion: the real build should talk to the provider's API, not its hosted MCP service.**

## 44.7 Screens

**The frames are the design.** Large screen: 1 Board; 2 Milestone picker open; 3 New issue; 4 New milestone; 5 Pull requests, with "From others"; 6 View changes; 7 Send back, in the chat; 8 Code; 9 A card being worked on; 10 A card waiting for go; 11 Setup: box, code host, and crew; 12 Setup, scrolled down: repos and secrets; 13 Start a new project; 14 When something goes wrong; 15 Code: the agent's branch, read only while it works; 16 Before it is unlocked; 17 to 19 First run, steps 1 to 3; 20 The empty board; 21 Sign in to merge; 22 Connect a repo you have. Small screen (1280 by 800, chat closed to a strip): Board, Pull requests, Code, a card, Setup, and the unlock page.

"Add a box" and "Add a code host" (frame 11 and small Setup) are drawn and not built in the first version (§44.3, §44.4).

**One frame may still change:** 17, if the check in §44.11 shows Fly needs a pasted token. Frame 17 also says "Pane asks only for permission to make, run, and remove its own boxes." That is not verified (§44.11).

**Rules for what is not drawn:** long pages scroll inside the Desk; a tab with nothing in it yet says how to start, as frame 20 does; the chat in the first-run frames is empty on a real first run.

---

# The technical part

## 44.8 Words

- **Workspace:** one product. It holds one or more repos, a crew, a box provider, and one connected code-host account.
- **Box:** one rented machine at the provider, made for one purpose (a job, a preview, or the user's Code tab) and removed after.
- **Runner:** the part of Pane that talks to a box provider. One adapter for each provider.
- **Code host:** where the repo lives. One adapter for each host.
- **Connected account:** the one code-host account Pane is signed in as. It should be an account made for the agents.
- **Merge pass:** the short-lived sign-in from the user's own account that only the Merge button uses.
- **Card:** one issue on the board, with its plan, branch, pull request, and activity.
- **Round:** one build or fix by the Developer followed by the checks and one audit.
- **Protected main:** GitHub's branch protection, or a ruleset, on the repo's default branch.

## 44.9 How Dev attaches

Dev reuses the framework and the subscription check it shares with Books (§43.7 and §43.8). Dev is built first (Matt, Dec 29, 2026): the framework (#1336) must be on `main` before the Dev view, the tool filter (#1392) before the Dev tables and sessions, and the subscription check (#1401) before the unlock page.

- **Registry:** a second row, `dev`, in `src-tauri/src/extensions/mod.rs`. The left menu shows its icon in every build.
- **Desk:** one more view, `dev`, in `src/lib/stores/deskViews.json`, and `canvas.deskViews.test.ts` changes in the same PR.
- **Locked:** the `dev` view shows the unlock page (frame 16) and nothing else. No Dev tool is offered to any agent, and no Dev command answers except the unlock ones.
- **Subscription:** Dev's own $10 a month subscription, checked as §43.8 says, with the same code box, privacy rule, cancel terms, and development-build switch. The code and the paid-through date are kept in the app's own support folder. After that date Pane checks when it opens, and Dev stays locked until the Pane API can be reached. No grace period, no free trial, and any number of computers. When the subscription ends Dev locks, with no export button. A Books subscription does not unlock Dev.
- **Code placement:** Rust in `src-tauri/src/dev/`, frontend in `src/lib/dev/`, each with the same separate license file the Books folders carry.
- **Outside this repository:** a $10 a month product for Dev in Stripe, with its payment page (Matt, no code). The Pane API check is the one Books uses, in `pane-ecom-backend` (§43.8). There is no checkout page on paneapp.ai. What §43.8 lists as not ruled or not verified is so for Dev too.

## 44.10 Places, sessions, and tools

- **A fourth kind of place.** A Dev session stores `dev:<workspace id>` in `chat_sessions.project_id`, as a Books session stores `books:<book id>`. No new column.
- **The session list** in Dev shows that workspace's sessions only.
- **Tools are offered by place** (the filter §43.9 adds). Dev tools are offered only in a Dev session of an unlocked Dev, and act only on that session's workspace.
- **In a Dev session** the agent is also offered the read tools Pane already has, `web_search`, `web_fetch`, and the two connection tools. It is not offered the tools that write notes, sheets, folders, or projects.
- **Dev sessions have a crew,** unlike Books. The workspace's crew setting names three agents: the one that plans (the session's own agent), the Developer, and the Auditor. The Developer and the Auditor must be different agents, checked by app code.
- **Context:** the workspace's repos, each repo's rules doc (§44.21), the crew, and the workspace's own memory.

## 44.11 The runner

One Rust trait, `Runner`, with six operations and one adapter for each provider.

| Operation | What it does |
| --- | --- |
| `create_box` | Makes a box and returns its id. |
| `set_network_rules` | Replaces the box's outbound rules with a list of allowed sites. Everything else is refused. |
| `write_file` | Puts bytes at a path in the box. |
| `read_file` | Returns bytes from a path in the box. |
| `run` | Runs one command and streams its output, with a time limit. |
| `destroy_box` | Removes the box. |

**Rules for every adapter**

1. **Rules before content.** `set_network_rules` runs straight after `create_box`, before any file is written or any command runs. A box whose rules could not be set is destroyed and the job does not start.
2. **Default deny.** The allowed list is the repo's library sites and nothing else. The code host is not on it (§44.12).
3. **One box for one purpose.** A job, a preview, and the user's Code tab each get their own box.
4. **Boxes are tracked.** Every box has a row in `dev_boxes`. On app start, and when a job ends in any way, a box whose purpose has ended is destroyed. Every way a job can end saves first when the box can be reached (§44.15), and then destroys the box.
5. **Output is capped and untrusted.** A command's output is cut at 50,000 characters with a note, as §41.4 does for tool results, and it taints the turn (§44.19).
6. **An adapter never falls back.** If the provider cannot be reached, the job fails with a plain reason. Nothing runs on the user's machine.

**The Fly adapter** talks to the Sprites REST API at `https://api.sprites.dev/v1`, not to Fly's hosted MCP service. The hand test showed why: the hosted service labels every changing tool as Deletes, and its address changed with stale docs.

- **Sign-in: browser if it works, a pasted token if not.** Fly documents a bearer token made on its dashboard for the Sprites API, and documents browser sign-in only for its CLI and its MCP service. Matt signed in to the MCP service through Pane's browser sign-in in the hand test. **Not verified:** whether a pass from that browser sign-in is accepted by the Sprites API. Piece 2 checks it. If it is, frame 17 stays as drawn. If not, the user makes a Sprites token on Fly's dashboard and pastes it into Pane, and frame 17 changes.
- **The token lives in the secrets store** (§41.1) as an `api_key` bound to `https://api.sprites.dev`, and only `secrets::with_secret` reads it. Piece 5 adds a way for app code to bind a secret to an address with no connection row, and piece 6 uses it. This amends §41.1 and ADR-0071.
- **No connection row.** The runner is not an MCP connection, so it has no tool labels and no background-jobs switch.
- **Commands** run over the exec endpoint. `tokio-tungstenite` and `reqwest` are already in `Cargo.toml`.
- **Not verified:** the exact endpoints for files and exec; whether a token can be limited to boxes Pane made; whether destroyed boxes count against a plan's limit (Fly's free plan allows 3 Sprites, and the hand test saw a cap that counted every Sprite ever made). If they do, the adapter keeps a small number of boxes and restores each to a clean checkpoint in place of making new ones. The trait does not change.

## 44.12 The code host

One Rust trait, `CodeHost`, with one adapter for each host. GitHub is the only adapter in the first version.

**Pane carries the code. The box never holds a code-host sign-in.**

- **In:** app code downloads the branch as an archive from the code host, writes it into the box, and records a baseline there.
- **Out:** when a job submits, app code asks the box which files changed, reads them, and creates the commit on the code host itself.
- **Why:** an agent runs code in the box, so it can read anything in the box. A sign-in kept there could push to any branch, and on a personal repo it could merge. With no sign-in in the box, the only path for code from an agent to the code host is Pane's own submit function. Agents also post issues and comments (§44.20).
- **The push guard.** That function writes only to a branch under `agent/` that Pane made for that card. It refuses the default branch and every other branch. User commits from the Code tab go to the user's own branch and never to the default branch.
- **Cost:** a large repo moves through the user's machine at the start of each job. **Not measured.** The scope sets a size limit and tests it on Pane's own repo.

**The GitHub adapter** talks to GitHub's REST API, not to GitHub's hosted MCP service. **So #1364 and #1365 do not block Dev.** They stay as bugs in connections.

- **Sign-in uses a GitHub App,** "Pane Dev", registered once by Matt under ThreeLaneStudios (#1368), with GitHub's device flow: Pane shows a short code, the browser opens GitHub, and the user types the code. Pane holds only the app's public client id, with no client secret and no server.
- **Why an App and not a plain OAuth sign-in:** an App's passes expire after 8 hours, carry only the rights the App asks for, and reach only repos the App was installed on. A plain OAuth sign-in with the `repo` scope reaches every repo the account can, and does not expire.
- **The App asks for:** contents (read and write), pull requests (read and write), issues (read and write), actions (read, to read check logs), commit statuses and checks (read), and workflows (write, so an agent can add checks).
- **One setup step for each repo:** its owner installs "Pane Dev" on it.
- **The connected account's sign-in** is kept in the secrets store as an `oauth` secret bound to `https://api.github.com`. It has no connection row: piece 5 adds a way for app code to bind a secret to an address with no connection row, and piece 6 uses it. This amends §41.1 and ADR-0071. **Not verified:** that §41.5's refresh code can be reused for a sign-in that is not an MCP connection.
- **Not verified, each by a run on a real repo:** that a pass for an invited account reaches a repo the App is installed on; creating a commit through the API with such a pass; accepting a repo invitation with one; the exact rights a merge needs.

**Reading whether main is protected.** GitHub's docs say anyone with read access can view a repo's rulesets, so the connected account can check. Pane looks for: changes arrive only by pull request, and status checks are required. On a personal repo it also looks for one required approval, because a collaborator there can merge pull requests, and nobody can approve their own. The owner still merges, since GitHub lets a personal repo's owner merge without an approval. To start a new project, Pane looks for changes arriving only by pull request (and, on a personal repo, the one required approval). Required status checks are not needed to start. After the first pull request is merged, Pane reports "required checks" as missing, the same way Connect a repo reports what is missing, and the agent walks the user through adding them. **Not verified by a run.** Repos protected with GitHub's older branch protection may not be readable this way.

**A free private repo cannot be protected.** GitHub's docs give protected branches and rulesets to public repos on the free plan, and to private repos only on paid plans. Dev allows such a repo (§44.3): the "protect main" step is shown as not available on this plan, and the project can start.

**Keeping the board current.** Pane asks the code host for changes every 30 seconds while a Dev view is open, and after every action it takes itself. It keeps the last answer in a small local cache so the board can show "what it last saw" when the code host cannot be reached. There are no webhooks, because Pane has no server.

## 44.13 Merging

- **The merge pass** is a second device-flow sign-in to the same GitHub App, by the user's own account.
- **It lives in memory only:** one value in the app's process, never written to disk, the keychain, the database, a log, or a backup. The refresh token GitHub sends with it is thrown away at once. It ends when Pane quits or after 8 hours.
- **One command uses it:** `dev_merge_pull_request`, a Tauri command the frontend calls when the user presses Merge. It is not a tool, and no tool-dispatch file may name it or the function behind it. A source-derived test pins that, as §41.7 does for its commands.
- **Pane checks who signed in.** The pass may belong to the connected account. Pane refuses only a pass for an account that cannot merge in that repo, and then offers "Merge on GitHub". The user still signs in for the pass and presses Merge. The pass stays separate from the stored connection sign-in, and no tool reaches either.
- **The merge names the commit.** The call carries the commit the user was shown, so a push that lands between looking and pressing cannot be merged by accident.
- **Before the button is live,** app code has seen the checks pass and the audit pass on that same commit.

## 44.14 Data

One migration (number given at build). All tables are local: never synced, never in a changeset, the same stance as the §41 and §43 tables.

| Table | Holds |
| --- | --- |
| `dev_workspaces` | Name, the box provider and its secret, the code host and the connected account's name, and the three crew agents. |
| `dev_repos` | Workspace, the host's repo id and name, default branch, library sites, the box secrets list, and what Pane last saw: protected or not, and the checks it found. |
| `dev_cards` | Repo, issue number, column, the plan and when it was approved, branch, pull request number, failed rounds, and whether it is stuck. |
| `dev_jobs` | Which `agent_jobs` row did which step for which card: plan, build, fix, or audit, and its round. |
| `dev_activity` | One row for each thing shown in a card's activity list: time, who, what, and the session it came from. |
| `dev_boxes` | Provider box id, what it is for, and when it was made. |
| `dev_host_cache` | The last answer from the code host for issues, pull requests, labels, milestones, and checks, with the time. |

The code host is the record for issues, pull requests, labels, milestones, and checks. Pane's own record is small: which column an open issue is in, the plan's approval, the rounds, and the activity.

## 44.15 The flow

App code runs the flow. Agents do the work inside each step and cannot change the order.

| Step | Who | What app code enforces |
| --- | --- | --- |
| Plan | The planning agent calls `dev_post_plan`. | The plan is posted on the issue. The card reads "Plan ready". |
| Go | The user. | Recorded by app code when the user sends the Go tag (frame 10). Typing "go" lets the agent call `dev_start_work`, which app code accepts only in a turn the user started, before anything untrusted was read in it, and only for the plan as posted. A job can never start work. The button is the certain route. |
| Hand off | The planning agent calls `dev_hand_off` with a brief. | Refused unless the plan is approved. App code makes the build job for the Developer, makes the box, and makes the branch name `agent/<issue>-<slug>`. |
| Build | The Developer, with the box tools. | The job is a row in `agent_jobs` (§36.3), so the checkpoint, the no-progress timeout, the job ceiling, and the concurrent jobs limit all apply unchanged. |
| Submit | The Developer calls `dev_submit`. | App code makes the commit and opens or updates the pull request (§44.12), and destroys the box. |
| Checks | The code host. | Pane reads the result for the pull request's latest commit. |
| Audit | The Auditor calls `dev_report_audit`. | The Auditor is never the agent that built it. The result is posted on the pull request and tied to the commit it read. |
| Fix | The Developer. | Started by app code when checks or the audit fail, with what failed. The failed round is counted. |
| Stop | App code. | After three failed rounds the card is marked stuck, the user is notified, and nothing more starts until the user sends it back or says to go on. |
| Send back | The user. | The user's words are posted on the pull request, and a fix job starts with them. The round count starts again. |
| Merge | The user, §44.13. | The issue closes through the pull request's "Fixes" line, and the card moves to Done. |

- **Jobs are made by app code,** each as a fresh job, not by one agent spawning another. So the spawn depth and chain limits of §36.4 are not what stops a loop. The round count is.
- **A receipt, not a wake.** When a step ends, a short receipt goes into the session it started from (§36.8). The planning agent is not woken to act.
- **Not verified:** that app code can make a job for a chosen agent outside the crew gate of §36.17 without a change to `create_job`.

**Go by button.** On Start (§44.21), app code makes a "Set up the project" issue and card. The button press is recorded as the go for it, and shows in the chat and on the issue, as any Go does. The first pull request is built on that card's `agent/` branch. The same holds for "Have my agent add checks" on Connect a repo: app code makes an issue and card, and the button press is the go.

**When a job ends early.** When a job stops at a limit, fails, or the user presses "Stop work", and the box can still be reached, app code saves the changed files to the agent's branch as one commit, through the same submit path and push guard, and then destroys the box. It does not start checks handling or an audit round, and it does not count as a round.

**When Pane was closed.** Today a job left running by a closed app becomes failed, with "Pane closed while this job was running" (§36.3.3). Dev adds one rule: on the next start, app code destroys that job's box and starts the same step again from the branch as last submitted. Work that was in the box and not submitted is lost. It does this once for a step, and the activity list shows both lines. **Not verified:** how a sleeping machine shows up to a running job.

## 44.16 Preview and pull requests from others

- **Open preview** is a user command. App code makes a box, puts the pull request's branch in it, sets the library sites, and runs the repo's preview command.
- **The command comes from the repo.** A small file, `.pane/dev.json`, holds the test command, the preview command, and its port. The agent writes it in a project's first pull request. With no preview command the button is hidden.
- **It closes itself** after 30 minutes with no requests, when the pull request is merged or closed, and when Pane quits.
- **The address.** Fly gives each Sprite an HTTPS address that can be kept private to the account or made public. **Not verified:** the default, whether the user's browser can open a private one, and the whole preview path on Fly. This is the least certain piece of the milestone.
- **Pull requests from others.** A pull request whose branch Pane did not make shows in its own group, "From others", with no audit and no preview. The user reads the changes and presses "OK to check" on it. Pane then audits and previews that commit in a box that is given none of the repo's secrets. A new push needs a new OK. "OK to check" is a user command with no tool for it.

## 44.17 The Code tab

- **New dependencies:** a code editor and a terminal for the frontend. Pane has neither today (its editor is for notes). The scope picks them.
- **The user's box** is made when the Code tab opens on a repo and branch, and removed after it has been idle.
- **The terminal** is a stream between the frontend and the box, carried by the Rust side, which adds the provider token inside `with_secret`. The token never reaches the frontend.
- **Nothing in the user's terminal goes to a model** unless the user pastes it into the chat.
- **Read only while a job runs on that branch.** The write and commit commands check for a running job on the card that owns the branch.
- **Commits** from the Code tab are made by app code through the connected account, with the user's name as author.
- **Unsaved edits:** when a job is about to start on a branch whose Code tab box holds uncommitted changes, app code asks the user to commit or discard first.

## 44.18 Secrets in the box

This is the second change to the secrets store (the first is binding a secret with no connection row, §44.11 and §44.12), and it needs an amendment to ADR-0071.

- **Today** a secret is bound to one web address and `with_secret` hands it only to a request for that address (§41.3). A box secret has no such address.
- **A new kind, `box_env`,** bound to one Dev repo. One new reader, `secrets::with_box_secret(secret_id, repo_id, f)`, refuses any other repo. The runner calls it to pass the value as an environment variable on a command. Pane writes it to no file.
- **A secret of another kind cannot be given to a box.** The user adds box secrets as their own entries. Settings, Secrets lists them with the repo they belong to.
- **Redaction:** every box secret's value is replaced in command output before it reaches a model, a chat row, or the activity list, in the forms §41.4 lists.
- **Stated plainly:** redaction does not stop an agent that wants the value. It runs code beside it. The screen says so, and says to use test keys only.

## 44.19 Safety rules

1. **What is untrusted:** command output, file contents from a repo, issue and pull request text, comments, and check logs. All of it is delimited as untrusted and taints the turn, with the workspace as the source (the source set §41.7 added).
2. **Dev tools are confined by what they can do, not by what the turn read.** A Developer has to read the repo and then submit, and §41.7's rule is for connection tools: a rule like it would stop a Developer that had also read a web page or an attachment. The guard is that no Dev tool can do anything outside the list in §44.20.
3. **Existing gates are unchanged.** In a tainted turn the tools that change existing Pane data are refused, and a connection tool that acts is refused when the turn read from the workspace.
4. **Build and audit jobs are offered no connection tools.**
5. **Any other job in a Dev session** (a scheduled job or a check-in) is offered Dev's read tools only.
6. **Only the user changes the setup.** Library sites, box secrets, the crew, the connected account, the box provider, repos, and network rules have user commands only. A source-derived test pins that no tool reaches them.
7. **What a steered agent can still do, accepted:** write bad code into its own pull request (the audit, the checks, and the user's merge are the guard); put a box secret into a pull request, a comment, or a request to an allowed library site; post comments in the workspace's repos; and use box time and model calls up to the job limits.

## 44.20 Agent tools

Offered only as §44.10 says.

- **Read:** `dev_list_cards`, `dev_get_card`, `dev_get_pull_request` (with checks and audit), `dev_get_diff`, `dev_read_file` and `dev_list_files` (a repo at a branch, through the code host).
- **Planning, in a turn the user started:** `dev_create_issue`, `dev_create_milestone`, `dev_post_plan`, `dev_start_work`, `dev_hand_off`, `dev_comment`, `dev_show` (a tab, a card, or a pull request).
- **Build and fix jobs:** `dev_run`, `dev_box_read_file`, `dev_box_write_file`, `dev_note`, `dev_submit`.
- **Audit jobs:** `dev_run` and `dev_box_read_file` in the Auditor's own box, and `dev_report_audit`.

**What only the user can do, with no tool for it:** merge, press Go, send back, stop work, open a preview, press "OK to check", press Start on a new project, press "Have my agent add checks", add or remove a label, close an issue, and everything in rule 6 of §44.19.

## 44.21 Starting and connecting a project

- **Start a new project** (frame 13): the user creates the repo with a README, so it has a main branch, installs "Pane Dev" on it, invites the connected account, and protects main. Pane accepts the invitation, finds the repo, and checks each step. To start, Pane looks for changes arriving only by pull request (and, on a personal repo, the one required approval, §44.12). Required status checks are not needed to start. After the first pull request is merged, Pane reports "required checks" as missing, the same way Connect a repo reports what is missing, and the agent walks the user through adding them.
  On Start, app code makes a "Set up the project" issue and card. The button press is recorded as the go for it, and shows in the chat and on the issue, as any Go does. Then one build job makes the first pull request on that card's `agent/` branch: starting files, the checks, `.pane/dev.json`, and the rules doc.
- **Starter labels** (bug, feature, and P0 to P2) are made by app code through the connected account. GitHub lets a collaborator make labels.
- **Connect a repo** (frame 22): the same install and invitation. Pane fills the board and reports what is missing. "Read the code first" is a planning job with read tools only, which posts what it learned. For "Have my agent add checks", app code makes an issue and card, and the button press is the go.
- **The rules doc** is `AGENTS.md` at the repo's root. It holds the project's own instructions for agents: how to run the tests, its conventions, and what to leave alone. Pane keeps no copy. The Developer's and the Auditor's briefs tell them to read it first when it is there.
- **Templates:** the Developer and Auditor Souls already written (#1288) show in the template dropdown once Dev is unlocked.

## 44.22 Notifications and messages

Dev uses Pane's notification system (§36.7) for three things: a pull request is waiting on the user, a card is stuck, and a job stopped at a limit. The eight messages in frame 14 are fixed strings shown where the frame says.

## 44.23 Tests the build must have

- **Two fakes:** a fake runner and a fake code host, so every flow runs in CI with a made-up repo and no network.
- **The push guard:** a submit to the default branch, to another card's branch, and to a branch Pane did not make are all refused, with a mutation that removes the guard.
- **The merge pass:** no tool-dispatch file names the merge command; the pass is written nowhere; a pass for an account that cannot merge is refused; a merge names the commit shown.
- **Rules before content:** a box whose rules were not set never receives a file or a command.
- **Boxes:** every way a job can end saves first when the box can be reached, then destroys its box; a box left by a closed app is destroyed at start.
- **The flow:** no hand-off before Go; a job cannot start work; the Auditor is never the Developer; three failed rounds stop the card; send back starts the count again.
- **Pull requests from others** are never audited or previewed without the user's OK for that commit, and their boxes are given no secrets.
- **Places:** no Dev tool is offered in Home, a project, or Books, or while Dev is locked.
- **Secrets:** a box secret is refused for another repo, and its value never appears in a model's context, a chat row, the activity list, or a log.
- **Subscription:** against a fake Pane API, an active Dev subscription unlocks Dev and a Books one does not; and after the paid-through date, an unreachable Pane API leaves Dev locked until it answers.
- **Matt's live test** is a real web app of his own, from an issue to a merge, on his own machine.

## 44.24 Build order

One issue each. Kitteh sets the pull requests for each piece. A piece marked sensitive touches the secrets store or a path in `scripts/ci-guards/core-paths.sh`.

| # | Piece |
| --- | --- |
| 1 | This spec, ADR-0074, and the frames, as a docs PR |
| 2 | The checks in §44.27, run by hand on a real repo and a real Fly account, with the results recorded on #405 |
| 3 | Dev as an extension: registry row, the `dev` Desk view, and the locked page (after the extension framework, #1336) |
| 4 | Dev as a place: sessions, the tool filter, and the tables (sensitive) |
| 5 | The runner: the trait, the fake, and the Fly adapter (sensitive) |
| 6 | The code host: the trait, the fake, the GitHub adapter's sign-in and read side, and the cache (sensitive) |
| 7 | Setup: first run, Dev settings, crew, repos, and library sites |
| 8 | Board, milestone picker, New issue, and New milestone |
| 9 | The flow: plan, Go, hand-off, the box tools, submit with the push guard, the card, and the activity list (sensitive) |
| 10 | Audit, rounds, the stop after three, notifications, and the messages (sensitive) |
| 11 | Pull requests, View changes, Send back, and "From others" |
| 12 | The merge pass and Merge (sensitive) |
| 13 | Start a new project and Connect a repo |
| 14 | Preview |
| 15 | The Code tab: editor, terminal, the user's box, and commits |
| 16 | Box secrets, with the ADR-0071 amendment (sensitive) |
| 17 | Picking up after Pane was closed (sensitive) |
| 18 | The Dev unlock page on the subscription check (after #1401), and the two templates (sensitive) |
| 19 | Small-screen pass and the journeys |

Pieces 3 to 12 give a loop Matt can run from an issue to a merge. Outside this repository: the Dev product in Stripe, the check in `pane-ecom-backend`, two docs pages (making an account for your agents, and publishing your app), and registering the "Pane Dev" GitHub App (#1368), which only Matt can do.

## 44.25 Changes to other sections

§44 amends these by cross-reference only. The pull request that builds a piece adds its note.

| Section | Change | Piece |
| --- | --- | --- |
| `ui-layout.md`, "App Shell Responsive Breakpoints" (`:192`) | A second extension icon | 3 |
| `home-views.md` §42.3 (`:59`) | The `dev` Desk view | 3 |
| `home-views.md` §42.8 (`:169`) and §42.9 (`:197`) | A fourth kind of place; Home and project sessions cannot read Dev | 4 |
| `runtime.md` §36.3 (`:161`) | Jobs made by the Dev flow; picking up after a close | 9, 17 |
| `runtime.md` §36.7 (`:500`) | Dev's notifications | 10 |
| `mcp-and-secrets.md` §41.1 and §41.3 (`:38`, `:99`) | Binding with no connection; the `box_env` kind | 5 and 6; 16 |
| `mcp-and-secrets.md` §41.7 (`:213`) | The workspace as a taint source | 9 |
| `ai-integration.md` §4 (`:23`) | Tools offered by place | 4 |
| `docs/security/threat-model.md` | Each line when it is true (as §41.10 does) | each build PR |

## 44.26 What this replaces

The parked Repo Workspace outline (`future.md`, 2026-10-25) had the code in a folder under `.pane/workspaces/`, a runner on the user's own machine, and a consent prompt on push. §44 keeps its one-interface idea and changes the rest: the box is rented, nothing runs on the user's machine, and the gate is the merge, not the push.

## 44.27 Not verified, checked, and sources

**Not verified** (each is named where it applies; piece 2 of the build order checks them): whether Fly's browser sign-in works for the Sprites API; the Sprites endpoints for files and exec; limiting a Fly token; whether destroyed Sprites count against a plan; the size of repo that can be carried through Pane; a GitHub App pass for an invited account; commits through the API; accepting an invitation; the rights a merge needs; reading protection set with GitHub's older branch protection; the protection recipe on a personal repo; reusing §41.5's refresh code; making jobs outside the crew gate; a sleeping machine; whether an agent can do real work on a real repo in the box; and the whole preview path.

Left open, for the scope of the piece named:

- **9 and 10:** each build and audit job rings the existing `job_done` bell (§36.7) and shows on the Jobs page with Run now and Edit. Are Dev jobs quiet and locked?
- **11:** frame 14 offers to bring a branch up to date with main. Carrying an archive (§44.12) has no way to merge main in.
- **12:** a repo with no checks. Does Merge ever unlock?
- **14 and 16:** do preview and audit boxes get the repo's secrets? A preview link can be public.
- **15:** frame 8 draws Run tests, Commit, and Open pull request. §44.17 does not say how the user's branch is made, or whether that pull request is audited.

**Checked on 2026-12-29:** §44 and ADR-0074 are free on `main`. Protected branches and rulesets are for public repos on GitHub's free plan and for private repos on paid plans. Anyone with read access can view a repo's rulesets. A collaborator on a personal repo can push and can merge pull requests. A GitHub App's user pass expires after 8 hours, carries only the rights both the user and the App have, and can be obtained by device flow. The Sprites API takes a bearer token made on Fly's dashboard. Fly bills Sprites by use, stops a Sprite that passes a spend limit, and enforces network rules outside the box.

**Sources read on 2026-12-29:** GitHub Docs (managing protected branches; managing rulesets; available rules for rulesets; generating a user access token for a GitHub App; refreshing user access tokens; permission levels for a personal account repository; REST endpoints for repository invitations), some in their Enterprise Server editions; Fly's `sprites.md`, `auth.md`, the Sprites API overview, and the Sprites 2.0 changelog. In this repository: `docs/spec/books.md` §43.7 to §43.9, `mcp-and-secrets.md` §41.1, §41.3, §41.4, §41.7, and §41.10, `runtime.md` §36.2.2, §36.3, §36.4, §36.16, and §36.17, `future.md`, `package.json`, and `src-tauri/Cargo.toml`.
