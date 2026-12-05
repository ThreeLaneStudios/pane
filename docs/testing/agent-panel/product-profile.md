# Product profile

Pane's answers for the tester panel. Draft for Matt to edit. Lines marked **MATT:** need his
decision — proposals and preferences, not facts, so settling them is his call, not something
a later PR can read off merged code. Every line that WAS marked **TO CONFIRM** (facts that
depended on Reed's scope of how testers reach Pane) is settled as of PR 4 of 4, against the
merged `pane-driver` (#609), leak-scan seed (#605), and `pane-tester-panel` workflow — see
each settled line's own inline note for exactly what it cites. No **TO CONFIRM** line remains
unresolved; any future one should be settled the same way, from merged evidence, not intent.

## The product

- **Name:** Pane
- **What it is, in two or three sentences:** Pane is a free, open-source desktop app for
  creating and running AI agents you own. It is a harness, not only a workspace: you create
  each agent yourself, name it, and choose its provider and model, and Pane gives that agent
  real tools, so any model can do multi-step work, hand work to other agents, and run
  scheduled jobs. The agents work in the same place you do (notes, sheets, projects, tasks),
  all in one folder on your machine, and you choose which AI provider sees it.
- **Main features:**
  - *The harness.* Create your own agents from scratch (by uploading documents, answering a
    few questions, or starting right away), as many as you need, each with its own identity
    file, provider, and model. Agent tools: create and edit notes and sheets, create and
    move tasks, create projects, search everything, read attached files, fetch a web page,
    generate images, schedule jobs, and hand work to other agents. An agent can do almost
    anything the person can do in the app, by being asked; the few limits are deliberate
    (see the agent-permissions area). Captain and Crew: any
    agent can lead a session and bring in other agents as crew, running in parallel.
    Scheduled jobs that run once, on a timer, or when something else finishes. Agent memory,
    project memory, and daily logs that carry agents between sessions.
  - *The workspace.* Chat in Home and in every project; markdown notes; sheets with
    formulas; projects with folders and a task board (Cabinet, To Do, In Progress, Review,
    Done); tasks with priority, due dates, and notifications; attachments; full-text and
    semantic search; templates, pinned notes, and categories; backup and restore.
  - *Providers and privacy.* Venice, Ollama, Anthropic, OpenRouter, or OpenClaw, chosen per
    agent and per feature. With Ollama as an agent's provider, nothing leaves the machine:
    that agent is fully private. Venice's hardware-enclave (TEE) models are close to that:
    the conversation leaves the machine but runs where even Venice cannot read it. With
    Anthropic or OpenRouter, the conversation goes to that provider under its terms.
  - *Memory.* Both the person and the AI can save a memory. After a chat, a small model
    decides what is worth keeping; the person can also save any chat message with the save
    icon. Each memory is filed by type: to agent memory (who you are and how you like things
    done) or to project memory (decisions and facts about that project, so agent memory
    stays lean), and it is always recorded in the daily log. The person can read, edit, and
    delete every memory in Settings, and turn automatic saving off.
  - *Smart features.* Three background tasks, each with its own model picker, separate from
    chat. Smart routing: a small model reads each message and answers the easy ones itself,
    sending only real reasoning to the main model, which cuts token cost. Memory extraction:
    the saving described above. Search reranking: re-orders memory search hits by relevance.
    None is on by default; the user turns each on and picks its provider, which can be a
    local model.
- **Plans and prices:** Free. Open source. No account, no sign-in, no paid plan. The user
  pays their own AI provider.
- **Who it is for:** People who want AI agents they own and control. Three audiences: people
  motivated by privacy, who run their agents on local Ollama or Venice; people with an API
  key (Anthropic, OpenRouter) who want a harness that turns a model into an agent that does
  real work; and OpenClaw users who want a workspace for the agent they already run. Many
  are not developers.

## Where to test

- **Production address:** None. Pane is a desktop app (macOS and Linux), not a website. The
  public surfaces are https://paneapp.ai, https://paneapp.ai/docs, and the Releases page.
- **Preview or staging address:** None. Testers use a debug build of Pane, driven through the
  test bridge the journeys use. Settled (PR 4 of 4), from the merged `pane-tester-panel`
  workflow and `pane-driver` (#609): the shared `build` job checks out
  `ThreeLaneStudios/pane` at the `pane_ref` input (a branch, tag, or commit SHA; defaults to
  `main`) and builds the debug binary once — every tester job downloads that SAME build
  artifact, never rebuilding. Each tester's own job then starts that binary directly
  (`./pane/src-tauri/target/debug/pane`, with `PANE_TEST_MODE=1`) and waits for the test
  socket (`/tmp/tauri-playwright.sock`) to appear. A tester reads the screen and acts on it
  through `pane-driver` (`e2e/pane-driver/`), six verbs (#632): `read` returns the visible
  text and clickable elements as one JSON object; `click`/`fill`/`select`/`press` resolve a
  query the same way `read` reported it (`select` picks a native `<select>` option, e.g. a
  Theme or filter dropdown; `press` sends a real key or keyboard shortcut, e.g.
  "Control+k"); `screenshot` writes a PNG. A query matching more than one real element is
  refused, not guessed on — `click`/`fill`/`select` all list every match and ask for a more
  specific one rather than silently acting on the first. See `e2e/pane-driver/README.md` and
  this folder's own `github-run-guide.md` for the full mechanism — nothing here duplicates
  either.
- **How agents sign in:** They do not. Pane has no account. Each tester gets a Pane instance
  that is already past onboarding, with one provider connected by the setup step. The
  onboarding tester gets a fresh instance with nothing set up.
- **Which provider each tester's Pane uses:** Anthropic for most testers, on a test key with
  a spend cap. **Marcus is excluded from every panel size — a standing decision, not a gap:**
  he is deferred until a stronger local model exists to run him against, because his whole
  question is whether a private, local setup works well, and judging that needs a model good
  enough to make the judgment mean something. This is settled, not open — stated the same way
  in this folder's own `github-run-guide.md` and in the merged `pane-tester-panel` workflow's
  own `persona` input description ("Marcus is excluded — deferred until a strong local model
  exists, Matt's standing ruling, not an omission"). Naming the Ollama model he would run on
  is therefore not an open decision right now — it is settled when a persona or run for him
  is actually proposed, not before. Keep the Anthropic choice the same on every run so scores
  compare. Venice TEE models are a later addition, with their own persona or run.
  **Secret names (#585 PR 1, item 3):** `ANTHROPIC_API_KEY` for the tester-driver's own Claude
  Code session (`anthropic_api_key`/`claude_code_oauth_token` on `claude-code-base-action`),
  and `PANE_TEST_ANTHROPIC_KEY` for the real key Pane's own seed subprocess would read from
  its own environment to seed the `anthropic-connected` capability for real — never the
  tester agent's shell, never a literal in source. Two separate keys, two separate threat
  surfaces (Reed's #585 rescope, item 4) — following this repo's existing GitHub-App-secret
  naming precedent (`DOCS_APP_CLIENT_ID`/`DOCS_APP_PRIVATE_KEY`). **Both names are now wired
  into the merged `pane-tester-panel` workflow, and both secrets are set on that repo, as of
  now** — `tester-panel.yml` references `${{ secrets.ANTHROPIC_API_KEY }}` (the Claude Code
  action) and `${{ secrets.PANE_TEST_ANTHROPIC_KEY }}` (the seed step's own env), names only,
  never a value or a fragment of one, here or anywhere else in this repo. **Resolved (seed-env
  PR, #585):** the `anthropic-connected` seed arm (`seed_journey_fixture.rs`'s
  `anthropic_connected_key()`) now reads `PANE_TEST_ANTHROPIC_KEY` from its own process
  environment when the caller sets it (non-empty), and seeds that value for real through the
  same `ai_configure_and_save` write path — falling back to the existing hardcoded, obviously-
  fake #605 marker key only when the variable is unset, so every pre-existing invocation
  (`leak-scan-proof.yml`'s own permanent proof included) seeds byte-identically to before.
  The key itself is never logged, printed, hashed, or measured anywhere in that arm — only a
  fixed, non-secret SOURCE NAME ("env var PANE_TEST_ANTHROPIC_KEY" vs "fake marker") is ever
  written to a log line, proven with a second, made-up marker (never a real key) and a
  permanent CI step, `.github/workflows/anthropic-env-key-seed-proof.yml` — see that
  workflow's own header and `docs/spec/testing.md` §25.13 rule 27.
- **Test accounts or workspaces, one per signed-in agent:** One Pane instance and one data
  folder per tester. No two testers share an instance. Settled (PR 4 of 4), from the merged
  `pane-tester-panel` workflow: isolation is job-level, not folder-naming on a shared machine
  — each tester runs as its own matrix-parallel GitHub Actions job, on its own fresh runner
  (its own VM), with its own `PANE_TEST_ROOT`/`PANE_TEST_DB` under that runner's own
  `$RUNNER_TEMP`, so there is no shared machine for a naming scheme to disambiguate on. How
  many run at once matches the chosen panel size — 2 for Quick, 9 for Standard, 11 for Full
  (see `github-run-guide.md`'s own costs section for where those counts come from) — every
  tester job `fail-fast: false`, genuinely parallel, bounded only by GitHub's own per-account
  concurrent-job ceiling, which this workflow does not itself restrict further.
- **Test email address for invitations and test sends:** Not applicable. Pane sends no email
  and has no invitations.
- **Demo or example data to ignore:** Anything the setup step put there before the tester
  started (the seeded agents and any seeded project). It is setup, not the product. Score
  only what the tester creates or does.
- **Things switched off on purpose:**
  - Account and sync. Off by default and unreachable in a normal build.
  - OpenClaw pairing. It needs a second machine, so no panel run pairs a gateway.
  - Windows. Not supported yet.
  - App updates. A debug build does not update itself.
  - Connections (MCP) beyond the Secrets list. The build is in progress.
  - Providers other than the one connected for the run. Testers may open the "New Provider"
    flow, but do not finish it with a real key.

## Areas for signed-in bug hunters

Each hunter has its own instance, so hunters cannot collide. The split is so that together
they cover the whole app.

| Area               | Covers                                                                                           |
| ------------------ | ------------------------------------------------------------------------------------------------ |
| home-chat          | Home, the chat composer, sessions, attachments, tool-call display, the save-to-memory icon, starting a session with a captain and crew |
| projects-notes     | Projects, folders, the task board, the note editor, tasks (status, priority, due date), templates, pinned notes, categories, version history, search |
| sheets             | Creating sheets, entering data, formulas, and an agent filling or changing a sheet                |
| agents-providers   | Settings for AI and agents: the New Provider flow up to the key field, creating an agent by all three paths, changing an agent's model, smart features, image-generation settings |
| jobs-notifications | The Jobs panel, job presets, creating, editing and deleting a job, a job running, the notification bell, opening a job's session |
| memory-settings    | Saving a memory by hand and by the AI, where each one is filed (agent memory, project memory, daily log), editing and deleting memories, memory extraction on and off, smart routing on and off, search reranking, backup and restore, general settings, the Secrets list (names only) |
| agent-permissions  | Pane has no accounts or roles. Check agent limits instead: a project's agent can read anywhere but cannot write to another project; the Home agent can write anywhere; only the Home agent can create a project |

## Core personas

**MATT:** these four are my proposal from Pane's README and positioning. Change the people
or the jobs to match the users you most want.

| Persona | Who (age, role, skill, time available, tools used today) | Jobs (5 to 8, in their words) |
| ------- | -------------------------------------------------------- | ----------------------------- |
| Priya   | Priya Raman, 34, solo marketing consultant with four clients. Comfortable with apps, not technical, about 30 minutes a day for admin. Today: ChatGPT, a notes app, a to-do app. Wants one place where the AI already knows her clients. | 1. "Set up a project for a new client." 2. "Have my agent draft a proposal from these bullet points, as a note I can edit." 3. "Turn that proposal into tasks with due dates." 4. "Find what we decided about pricing last week." 5. "Remind me every Friday morning with a summary of what's open." 6. "Save something important to memory myself, and see whether it went to the project or to the agent." 7. "See what the agent remembers about me, and delete something it got wrong." |
| Marcus  | Marcus Bell, 41, independent researcher and writer. Motivated by privacy: he wants an agent that nobody else can read. Technical enough to run a local model, about an hour a day. Today: a local markdown notes app and a chat app he does not trust. He runs Pane on local Ollama and will leave if anything leaves his machine without his say. | 1. "Confirm that with Ollama, nothing I type leaves this computer, and that the app tells me so plainly." 2. "Make a research agent of my own by uploading two of my documents, running on my local model." 3. "Have it do a multi-step job: research a topic from my notes and file what it finds as new notes in a project." 4. "Search for an idea by meaning, not by the exact words, without sending anything out." 5. "Make sure the background features (memory, routing) also run on my local model." 6. "Turn automatic memory off and save one fact by hand." 7. "Find the memory files on disk and check they say what the app says." |
| Sam     | Sam Ortiz, 29, runs a one-person newsletter and wants a small team of agents doing the routine work. Quick with tools, impatient, about 20 minutes a day. Today: a chat app, a spreadsheet, and scheduled scripts a friend set up. | 1. "Make three agents: a scout, a writer, and an editor." 2. "Start a session where the scout leads and the other two are crew." 3. "Have them produce one article as a note, with a header image." 4. "Schedule that to run every weekday at 7 a.m." 5. "When it finishes, get notified and open the result." 6. "Turn on smart routing so easy questions go to a cheaper model, and check that it is saving me money." 7. "Change the writer's model without starting over." 8. "See what's queued, running, and done." |
| Lena    | Lena Fischer, 52, owns a small landscaping business. Least technical of the four, uses a laptop daily but avoids settings screens, about 15 minutes at a time. Today: paper notes, a spreadsheet, and her phone's reminders. | 1. "Keep a list of this month's invoices in a sheet and total it." 2. "Paste in a messy list and have the AI put it in the sheet for me." 3. "Add a job to do next Tuesday and get reminded." 4. "Attach a supplier's PDF and ask a question about it." 5. "Move a job from to-do to done." 6. "Make a backup, and know where it went." |

## Competitors

**MATT:** confirm or replace these. The research testers check each one's current features
and prices, so this list only needs the right names.

- **All-in-one competitors:** Pane is an agent harness first, so compare it with other ways
  to run an agent that does real work: OpenClaw (run on your own server), ChatGPT (projects
  and scheduled tasks), Claude (projects), and AnythingLLM (local-first, open source).
  Notion with Notion AI is the workspace-first comparison; include it only if you want one.
- **The alternative stack** (the separate tools a user combines instead): a chat app for the
  AI, a notes app (Obsidian or Evernote), a to-do app (Todoist), a spreadsheet (Google
  Sheets), and a scheduler or automation tool for anything recurring.
- **Typical customer for price comparisons:** one person, on their own computer, paying for
  their own AI usage.

## Grading categories

Weights add up to 100. **MATT:** these favor what the README says Pane is for. Set them once;
changing them later starts a new baseline.

| Category                                                                  | Weight |
| ------------------------------------------------------------------------- | -----: |
| The harness: an agent you created doing real multi-step work with its tools |   25 |
| Ownership and privacy (your agent, your model, local data, fully private on a local model, clear about what leaves) | 20 |
| Getting started (install, connect a provider, create your first agent, first result) | 15 |
| Day-to-day workspace (notes, task board, sheets, search)                  |     10 |
| Memory across sessions                                                    |     10 |
| Jobs and scheduling                                                       |     10 |
| Working with several agents (captain and crew)                            |      5 |
| Reliability and polish                                                    |      3 |
| Price and value                                                           |      2 |

## Alternative-stack jobs

| Job                                                              | Compared with                          |
| ---------------------------------------------------------------- | -------------------------------------- |
| Create an agent of your own and have it do a multi-step job      | A chat app's custom assistants, or a self-hosted agent |
| Run an agent so that nothing leaves your machine                 | A local model with a separate chat front end |
| Ask the AI about a project without re-explaining it              | A chat app plus pasted notes           |
| Write and organize project notes                                 | Obsidian or Evernote                   |
| Track tasks with due dates and reminders                         | Todoist                                |
| Keep a small table with totals, and have the AI fill it          | Google Sheets plus a chat app          |
| Run something every weekday morning and get the result           | A scheduler or automation tool         |
| Have the AI remember a decision next month                       | A chat app's memory, or re-pasting     |
| Find something from weeks ago by meaning                         | Search in a notes app                  |

## Hard limits for every agent

- **Keys and secrets.** Never read, print, copy, move, or screenshot an API key or anything
  from the system keychain. Never paste a key into a chat, a note, a sheet, or a report. In
  a key field, type only an obviously fake value such as `test-key-not-real`.
- **Stay in your own instance.** Work only inside the Pane instance and data folder you were
  given. Never open the real Pane app on this computer or its `~/Pane` folder.
- **AI usage.** Every message to a Pane agent costs money. Personas: at most 25 agent
  messages each. Bug hunters: at most 10 each. At most one image generation per tester.
  **MATT:** adjust after the first run shows real cost.
- **Jobs.** Create at most two jobs. Never schedule one more often than once a day. Delete
  every job you created before you finish, so nothing keeps running after the run.
- **Web fetches.** If you ask an agent to read a web page, use only a page on
  https://paneapp.ai/docs, and at most twice.
- **No pairing, no connections.** Never pair OpenClaw or a gateway. Never add a connection or
  a secret. Never finish the New Provider flow with a real key.
- **Backup and restore.** Only the memory-settings hunter and the Lena persona use it, and
  only in their own instance.
- **Debug build.** You are testing a debug build through a test bridge. If a problem could
  come from that (an odd delay on a click, a missing hover effect), report it and mark it
  "check on the release build."
- **No hover.** The bridge cannot produce a real mouse hover. If something can only be
  reached by hovering, report that as a finding and move on.
- **Reporting.** Do not file issues yourself. Findings go in your output file; the
  coordinator confirms them and passes confirmed bugs on to be filed.
