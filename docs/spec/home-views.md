# §42 Home: views from chat

> **Status: DRAFT v1 (2026-12-12). Nothing in this section is built.** Written in the coordination session with Matt from his rulings on #799 (Dec 10 and Dec 12, 2026), Kitteh's source read on that issue, and the design he approved on Dec 12. Decisions: ADR-0072.
>
> **Design:** `docs/design/home/home-views-design.html` (nine frames, approved 2026-12-12). Editable source: https://claude.ai/artifact/7bqKzVXm5ETUTeH3SdDqny. Where a frame and this text disagree, this text wins.
>
> **Section ownership:** §42 lands in this new file. It amends, by cross-reference only: §4.8.3 (`ai-integration.md`), the Home layout text in `ui-layout.md`, §30.3 (`sessions.md`), §36.5.3 (`runtime.md`), and §41's taint table (`mcp-and-secrets.md`).

## 42.1 What this is

On Home, the user asks an agent for a view and it opens in a panel to the right of the chat: what is due today, one project's cards, a note, or a sheet. The view is the real thing, live and editable. The panel also opens by itself when the agent creates a note or a sheet from Home.

Rules that hold for everything below (Matt, #799):

1. **Home only.** To work inside a board, the user goes to the project.
2. **Only what a user can already open** (§4.8.3's #3043 ruling). No screen is invented for the panel.
3. **Nothing lives in Home.** The panel is a window onto data that lives in a project.
4. **No typed commands and no new buttons** (§4.8.3's #3044 ruling stands). A model that cannot call tools cannot open a view.
5. **Nothing hardcoded.** The set of views is a declared list, not a chain of special cases.
6. **Additive.** The left menu, every page, and every existing navigation tool behave as they do today.

## 42.2 The tool: `show_in_panel`

A new Pane tool in `get_pane_tools()`, `ToolAccess::Read`.

- **Parameters:** `view` (required, an enum drawn from `PANEL_VIEWS`, §42.3) and the parameters that view accepts.
- **What it does:** resolves the parameters (a project by name or id through the existing `resolve_project_id`, a note by id), and on success records a panel action for the frontend. It reads nothing else and changes no data.
- **Result string, always truthful.** On success it names what is showing ("Showing Due today for 2026-12-12."). On a rejection it says why ("No project named X.", "That note no longer exists.", "Only one view can be shown per reply. Already showing Due today."). It never reports success for a view that did not open, the rule §4.8.3 set for navigation.
- **How the frontend learns of it:** the stream's final event gains a `panel` field beside the existing `navigate` field. It is its own slot. It does not reuse `navigate_action`, so a reply may both navigate and open a view only where a later rule allows it, and today's navigation behavior is untouched.
- **One per reply.** The first successful `show_in_panel` call in a reply wins. Later calls in the same reply are rejected with the line above.
- **Only on Home.** In a project chat the tool returns "Views open in the panel on Home." and records nothing. The agent's instructions say: on Home, show things in the panel; elsewhere, use navigation.
- **Still in the same chat.** The frontend opens the view only if the user is still in the session that produced it, the same guard `handleNavigateFromStream` uses.
- **Every provider.** The tool has no runtime filter, like the navigation family, so it is offered to Anthropic, OpenRouter, Venice, Ollama, and OpenClaw agents alike. For OpenClaw the call is dispatched in Pane, and nothing changes on the gateway.
- **Background jobs.** In a proactive turn the tool is offered and does nothing, returning "Not available in a background job." (§36.5.3). It joins `NAV_TOOLS`.
- **Taint.** As a reads tool it is allowed after a turn has read untrusted content, and it is never a member of `MUTATE_EXISTING_TOOLS` (§41 cross-reference). Edits the user then makes in the panel are the user's own actions.
- **Pins that move when it is built:** the tool count in `tools.rs` (44 today), the length of `NAV_TOOLS` (9 today), and the generated tool section of the agent prompt. `MUTATE_EXISTING_TOOLS` stays at 23.

## 42.3 The view list

`PANEL_VIEWS` is declared once in Rust (it feeds the tool's schema) and once in TypeScript (it maps each view to its component). A parity test reads both source files and fails if the ids or the parameter names differ, with an injection proof that the comparison can fail, following `canvas.showViewParity.test.ts`.

| View | Shows | Parameters | The user-reachable place it shows |
|---|---|---|---|
| `due_today` | Tasks and task-list items due on one date, from every project | `date` (optional, `YYYY-MM-DD`, default today in local time) | The Due Today block in a note (§31.2) |
| `project_cards` | One project's cards, grouped by status | `project` (required, name or id), `include_cabinet` (optional, default false) | The project's board |
| `note` | One note or one sheet, in the editor | `note_id` (required) | The note or sheet page |

Each entry carries: its id, a label, its parameters, the place it shows, and whether it has a project page ("Open in project", §42.5). A view may be added only with a real user-reachable place in that column.

Out of this version, by ruling: All Tasks in the panel, a full Kanban board on Home, generated images, job results, and views from Extensions. They use the same list when they come.

## 42.4 The three views

**Shared.** A view loads its own data and subscribes to data changes through `subscribeDataChanged` (§34), so a change made by the user, by an agent, or on a project page shows without a reload. It writes through the same commands as the place it shows. A view's content scrolls inside the panel, under a fixed panel header.

### 42.4.1 `due_today`

- **Data:** the existing `get_due_today_items(date)` query: tasks from `notes` and task-list items from `subtasks` whose due date equals the date. Exact date only: overdue items are not included, as in the block.
- **Order and groups:** Tasks, then Task-list items, then Done, each with a count, each sorted A to Z. This keeps the block's order (§31.2.6) with the two done groups shown as one.
- **A row shows:** a checkbox, the title, for a task-list item the note it belongs to ("in <note>"), the project's name with the color dot of the project's category, and the due date as a pill.
- **Ticking** marks the real task or task-list item done through `update_note` or `update_subtask`, the same calls the block makes. It is the same item, so it is done everywhere.
- **The date pill** changes the item's due date.
- **Clicking a title** opens that note in the panel (§42.4.3) with a back arrow to this list.
- **Live.** Unlike the in-note block, which is anchored to its stored date and does not refresh by itself (§31.2.3), this view follows data changes. The block is unchanged.
- The query gains the category color for each row. No schema change.

### 42.4.2 `project_cards`

- **A new, simple list over the board's data.** It does not mount `KanbanBoard.svelte`. That component reads the page's state in many places and has a history of save and remount loops (#2050, #2929, #2951), and Matt ruled that the board's content is what matters here.
- **Groups:** To Do, In Progress, Review, Done, each headed by its status dot, name, count, and a small arrow that collapses it. Cabinet is included only when `include_cabinet` is true.
- **Cards** use the existing card component and design, three to a row, wrapping downward. A section with more cards grows down, and the panel scrolls. Cards do not scroll sideways.
- **Clicking a card** opens it in the panel as its note or sheet (§42.4.3) with a back arrow to the cards. The user stays on Home.
- **Status changes** happen in the opened card's own status control, or by asking the agent. Back on the cards, the card is in its new group. The project's board shows the same change.
- **No dragging** in this version.

### 42.4.3 `note`

- **The real editor.** A small wrapper loads the note, sets it as the active note, mounts the existing `Editor` with its title row (Folder, status, priority, due date), toolbar, and footer, and clears the active note when the view closes. A sheet is the same view: `Editor` already switches to the sheet grid by note type, with its own toolbar and formula bar.
- **One editor at a time.** The editor reads a single active-note slot. On Home no other editor is mounted, so the panel owns it. Opening a second note replaces the first.
- **Leaving with unsaved edits** follows the editor's existing save path before the view closes or is replaced. No edit is dropped.
- **A wide sheet** scrolls sideways inside the panel, with its column headers and row numbers in view as on the sheet page.
- **While an agent is writing into the open note**, the footer shows "Your agent is writing". The text itself arrives through the normal data-change path.

## 42.5 The panel

- **Place.** The last column of Home, right of the chat. It exists only while a view is open. With no view open, Home has no empty panel: the chat is centered as today.
- **Size.** While a view is open the chat column is 600px wide and the panel takes the rest (about 60% of Home at 1728px). Below 1200px wide, the panel covers the chat until it is closed.
- **Header.** An icon for the kind of view; a title (for a note or sheet, its project and folder; for cards, the project's name; for due today, "Due today" with the date and counts); "Open in project" for views that have a project page; and a close button. A back arrow appears when the view was opened from another view (§42.4.1, §42.4.2). "Open in project" navigates to the note, sheet, or board in its project, which leaves Home.
- **One view at a time.** A new view replaces the current one. The panel stays open until the user closes it or another view replaces it. Sending a message does not close it. Switching session or leaving Home closes it.
- **Motion.** Opening: the panel slides in 56px from the right and fades in over 0.22s, and its edge shows a teal line that fades over 0.7s (the Softer level Matt chose). Closing: the reverse slide and fade over 0.18s, after which the panel is unmounted. Plain CSS, in line with the app's existing 0.15s to 0.25s transitions. With `prefers-reduced-motion: reduce` there is no animation.
- **Keyboard.** Escape closes the panel when focus is inside it. The close button and the header controls are real buttons.
- **Zoom.** The app-wide zoom applies. A zoom that scales only the panel is #890, later.

## 42.6 Opening by itself, and telling the agent what is open

- **Automatic open.** When a turn in a Home chat creates a note (`create_note`) or a sheet (`create_sheet`), Pane records a `note` panel action for it, as if the agent had called `show_in_panel`. The first such create in a reply wins, and an explicit `show_in_panel` call in the same reply takes priority over it. It never fires in a proactive turn or outside Home. Edits to an existing note do not open the panel: the agent calls the tool when showing it helps.
- **Where a new note goes.** Unchanged: `create_note` and `create_sheet` need a real project, and Home is refused. When the user names no project, the agent asks which project to use or offers to create one (only the Home agent can create projects). There is no Home inbox.
- **What the agent is told.** Each message sent from a Home chat carries the panel's current view in the request context: the view id and its parameters, and for a `note` view the same `noteId` and `noteTitle` fields a note page sends today. The context assembler names it in one line ("The user has <view> open in the Home panel."). With no view open, nothing is added.

## 42.7 History chips

- A reply that opened a view shows one chip under it: the view's icon and label, and "Showing" while that view is the one open, or "Open" otherwise.
- **Clicking a chip** opens that view again, live, through the same path as a fresh call. A chip is never a snapshot.
- **Derived, not stored.** The chip is drawn from the reply's saved tool call (`show_in_panel` and its arguments, or the create call for an automatic open) and the view list. No column and no migration. It is drawn from Pane-controlled data, never from the reply's text, the rule the consent card set.
- **If the target is gone** (a deleted note or project), the chip is dimmed, reads "No longer available", and does nothing.
- OpenClaw replies: UNKNOWN whether a Pane tool call made in an OpenClaw turn is saved on the row the same way. The build's scope must confirm it from the ingest code, and if it is not, say what the chip does there.

## 42.8 Home layout

Replaces, for Home, the three-column arrangement described in `ui-layout.md` and `runtime.md` (menu, Jobs panel, chat, Sessions drawer).

- **Columns, left to right:** the menu rail (unchanged), the Jobs panel, the chat, and, while a view is open, the view panel.
- **Sessions leave the right column.** `SessionsDrawer` is no longer mounted on Home. Its functions move to the session switcher (§42.9).
- **Jobs panel: open or collapsed.** Open is today's panel with a collapse arrow at the left of its header. Collapsed is a 48px strip with an expand arrow, the Jobs icon, and the count of active jobs. The user's choice is remembered. Opening a view collapses the panel; closing the view returns it to the user's last choice. Expanding the strip while a view is open shows the Jobs panel over the chat until it is collapsed again. A job that needs the user's OK still shows on the strip.
- **The menu** is unchanged: pinned open it pushes the page over (#771), and by hover it overlays. A pinned menu and a view both fit at 1728px; the chat column keeps its 600px and the panel gives up the width.
- **Narrow windows.** The existing rules below 900px and below 1200px (C64, C65) still hold. Below 1200px the view panel covers the chat (§42.5).
- **Settings still has no chat**, and project pages are unchanged.

## 42.9 Session switcher (Home only)

- **A control inside the Home composer**, left of Send: the current session's captain (initials in the agent's ring), the session's name, and an arrow. Beside it, "+ New session".
- **Clicking it** opens a list above the composer with: search, each session's name, last activity and created date, and its captain's initials; the current session marked; "Hidden (N)" at the bottom; and "+ New session".
- **Each row's "…" menu** has Rename and Hide (hide stays reversible), the two actions the drawer has today.
- **"+ New session"** opens the existing `NewSessionSheet` (captain and crew), unchanged.
- **Data and commands are unchanged:** `list_sessions`, `switch_session`, `rename_session`, `hide_session`, `unhide_session`, and `create_session_with_crew` (§30, §36). Job sessions stay out of the list, as today.
- **Project chats keep their own session control.** This switcher is not added to them.
- **The composer** keeps today's behavior: it grows with the message up to its existing cap, then scrolls.

## 42.10 Not in this section

Dragging cards; a full Kanban board on Home; accept and reject for agent edits (dropped, Matt, Dec 12); back and forward through earlier views; All Tasks in the panel; generated images, job results, and Extension views in the panel; agent-written pages; panel-only zoom (#890); and a fix for `navigate_kanban` (#800).

## 42.11 Tests and proofs

Written red first. Each is named so an audit can find it.

- **Tool:** offered to every runtime; `ToolAccess::Read`; not in `MUTATE_EXISTING_TOOLS` (count stays 23); allowed in a tainted turn; a no-op in a proactive turn; rejected outside Home; the second call in a reply rejected with the truthful line; an unknown project or note rejected with a visible error and no `panel` action.
- **Parity:** `PANEL_VIEWS` ids and parameter names match across Rust and TypeScript, with an injection proof.
- **Never silent:** a pure `decidePanelAction` (modeled on `decideNavigationAction`) returns a concrete action or a visible error for every input, and is shared by the component and its test.
- **Automatic open:** fires for `create_note` and `create_sheet` in a Home turn; does not fire in a project chat or a proactive turn; loses to an explicit call in the same reply.
- **Views:** each loads, patches on a data-changed event without remounting an open editor, and writes through the existing command. `due_today` ticking calls `update_note` or `update_subtask`. The existing Kanban, All Tasks, Editor, and sheet tests stay green and their components' default behavior is unchanged.
- **Layout:** with no view open, Home's menu and Jobs widths are as today; #771's pinned-menu test and the C64 and C65 rules still pass; Settings has no chat.
- **Motion:** the reduced-motion rule is present, and the closed panel is unmounted. jsdom has no layout, so the look is proven by Matt's live check: Home with a job present, the menu pinned and unpinned, a narrow window, and reduced motion on.
- **Guards:** no `window.addEventListener` for a Tauri-emitted event in a component (G7), no native `confirm`, no emoji in the interface, no hardcoded view names outside the two declared lists.

## 42.12 Build order

One pull request each, after this docs PR merges. Each piece gets Kitteh's scope on #799 and Matt's go before it starts. One kind of work per piece.

1. This section, ADR-0072, the design file, and the cross-references (docs only).
2. The tool: `show_in_panel`, the Rust view list, the `panel` field, and the automatic open (core path: `src-tauri/src/ai/`).
3. The TypeScript view list, the parity test, and `decidePanelAction`.
4. Wiring from the chat to the panel state, and the panel's view in the request context.
5. Home layout: the panel with its motion, the Jobs strip, and the session switcher.
6. `due_today` in the panel.
7. `project_cards` in the panel.
8. `note` (and sheet) in the panel.
9. History chips.

Later, tracked in the same milestone: panel zoom (#890).

## 42.13 Open, for Matt

1. **More than one view asked for in one reply.** This draft shows the first and tells the agent so (§42.2). The alternative is to show the last.
2. **Below 1200px wide**, this draft has the panel cover the chat (§42.5). The alternative is to shrink the chat column further.
3. **Expanding Jobs while a view is open** shows the Jobs panel over the chat (§42.8). The alternative is to close the view.
4. **The automatic open** covers a new note or sheet only (§42.6). The alternative is to also open on an edit to an existing note.
