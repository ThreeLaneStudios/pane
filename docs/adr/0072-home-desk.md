# ADR-0072: Home shows views on the Desk, a panel beside the chat; the agent picks from a declared list and Pane draws the view

**Status:** Proposed (Matt, 2026-12-12)
**Date:** 2026-12-12
**Author:** Matt Carano (decisions)
**Supersedes:** None
**Related:** ADR-0064 (web tools, taint), ADR-0068 (Pane runtime), ADR-0071 (MCP client and secrets store), §4.8.3 (`docs/spec/ai-integration.md`, screen reachability), §42 (`docs/spec/home-views.md`)

## Context

Matt wants Home to become the place where he works with his agents: ask for something in the chat and see it beside the chat, without leaving Home. His examples: "show me my task list for today" and "show me the X project kanban". It should also look good, with a short animation as a view arrives and leaves.

Today an agent can only move the whole window. `navigate`, `show_view`, and the `navigate_*` family each replace the page (§4.8.3), so asking from Home takes the user off Home and the chat becomes the right-hand sidebar. There is no panel on Home, no list of views a tool can choose from, and no view of what is due today outside a block inside a note. One of those tools, `navigate_kanban`, reports success and does nothing (#800).

Two earlier rulings bound the answer. #3043: the agent can open only screens a user can open. #3044: every chat message goes to the real agent, and chat is not a second command parser.

If we did not decide: each new "show me" request would add another full-page navigation tool, Home would stay a chat that sends the user away, and Extensions (the Dev board, the ledger) would each invent their own way to appear.

## Decision

1. **Home gets the Desk, a panel to the right of the chat.** The Cabinet is where things are kept; the Desk is where the thing being worked on sits. Home only. A project page already has its content beside the chat. The left menu and every existing page are unchanged.
2. **One read-only tool opens a view.** The agent calls `show_on_desk` with the name of a view and that view's parameters. Pane draws the view from local data. The model never writes interface code, and no model is involved in drawing.
3. **Views come from a declared list.** One list in Rust (the tool's schema) and one in TypeScript (the components), pinned to each other by a test, the same pattern as `SHOW_VIEW_SCREENS`. The first list is `due_today`, `project_cards`, and `note` (a sheet is a note of type sheet). Adding a view means adding one entry on each side and one component. Extensions add views the same way.
4. **Only what a user can already open.** Each view names the existing user-reachable place it shows: the Due Today block, a project's board, and the note or sheet editor. A view with no such place cannot be added. This is #3043 applied to the Desk.
5. **One view at a time.** It stays open until the user closes it or another view replaces it. If one reply asks for more than one view, the first is shown, the tool result for the others says so, and Pane tells the user in one line that only one view shows at a time.
6. **Views are live and editable, by the user and by agents.** A view reads and writes the same data through the same commands as the place it shows. There is no copy and no second write path. Ticking an item in `due_today` marks the real task or task-list item done. Agents change things with their existing tools, and the view updates.
7. **Nothing lives in Home.** The Desk is a window onto a note, sheet, or project that lives in a project. When the user asks from Home for something new and names no project, the agent asks which project to use or offers to create one. The existing refusal to save into Home stays.
8. **A note the agent creates from Home opens on the Desk.** Today Pane navigates to a note an agent creates, which takes the user off Home. On Home that jump is replaced: the new note or sheet opens on the Desk and the user stays. A project chat keeps opening the new note in the project. A sheet is treated exactly as a note in both places. Edits to an existing note do not open the Desk.
9. **The agent knows what is open.** Each Home chat message carries the Desk's current view, so "mark the second one done" or "tighten that intro" refers to what the user is looking at.
10. **No fallback and no new buttons.** A model that cannot call tools cannot open a view. There is no typed command (#3044 stands) and no button row.
11. **Taint and background jobs.** `show_on_desk` is a reads tool: it is allowed after a turn has read untrusted content and it is never in `MUTATE_EXISTING_TOOLS`. In a background job it does nothing and says so, like the navigation tools, and decision 8 does not apply.
12. **History keeps a chip, not a snapshot.** Each reply that opened a view shows a chip under it. Clicking it opens the view again, live. If the note or project is gone, the chip says so. The chip is derived from the saved tool call, so no table changes.
13. **Home's layout changes to make room.** The Sessions column leaves Home and becomes a switcher inside the composer that shows each session's captain. The Jobs panel can be collapsed to a strip and expanded again by the user. Expanded, it pushes the chat and the Desk over, like the pinned menu, and never draws over them. It collapses by itself when a view opens and returns to the user's last choice when the view closes. Project chats keep their own session control.
14. **Motion is plain CSS.** The Desk slides in from the right and fades in, with a brief teal edge that fades. Closing reverses it. With reduced motion on, there is no animation.

## Consequences

### Positive
- Home becomes a working surface. The user stays in the conversation while looking at, and editing, what the conversation is about.
- One mechanism for every future view. The Dev board, the ledger, generated images, and job results use the same Desk and the same list.
- Showing a view costs a few dozen tokens whatever its size, because Pane draws it.
- No new data, no migration, and no new write path.

### Negative
- A second way for an agent to put something on screen now exists beside full-page navigation. The agent's instructions must say which to use: the Desk on Home, navigation elsewhere.
- Home loses the always-visible Sessions column. Switching sessions takes one more click.
- The note view shares the editor's single active-note slot, so the Desk and a project page cannot both edit a note at once. On Home this cannot happen, which is one reason the Desk is Home only.
- Models that cannot call tools get nothing from this feature.

### Risks
- **Steering by untrusted content.** A turn that read untrusted content can still choose which view opens and with which parameters. It is display only: no data changes and nothing leaves the machine. Same class as the accepted reads residual in §41.
- **A new note replacing the current view could surprise.** It happens only on a create in a Home chat turn the user started, never in a background job, and it is less of a jump than today's navigation away from Home.
- **The Kanban refresh history.** The project's board has a record of save and remount loops (#2050, #2929, #2951). `project_cards` is a new, simpler list over the same data and does not mount the board component, to stay clear of it.
- **Layout at small widths.** Home already has special rules below 900px and for a pinned menu (#771, C65). The Desk must hold to them. Proven by Matt's live look, since jsdom has no layout.

## Alternatives Considered

- **Extend full-page navigation** (add a today filter to All Tasks, fix `navigate_kanban`). About a third of the work, but the user still leaves Home and nothing surfaces. Rejected: it does not deliver the ask.
- **Mount the real Kanban board on the Desk.** Rejected for now by Matt: the board's content is what matters, a card list shows it, and the board component is tied to its page and to the refresh history above. A full board on Home can come later.
- **Let the agent write the view** (generated HTML, as chat products do). Rejected: it runs model-written code inside Pane, costs tokens in proportion to the view, and cannot be edited as real Pane data.
- **A typed command or a row of buttons for models without tools.** Rejected by Matt: it reopens what #3044 removed, and nothing that a user cannot already open is being built.
- **Accept and reject for agent edits.** Dropped by Matt: the Desk and the project show the same note, and agent edits are already live.
- **Do nothing.** Home stays a chat with a Jobs list, and each "show me" keeps sending the user away.

## References

- Tracking issue: #799. Kitteh's source read and scope: first comment on #799.
- Related issues: #800 (`navigate_kanban` does nothing), #890 (Desk zoom, later), #3043, #3044, #771.
- Spec section: §42 (`docs/spec/home-views.md`), with amendments to §4.8.3, `ui-layout.md`, §30.3, §36.5.3, and §41.
- Design: `docs/design/home/home-views-design.html` (approved 2026-12-12).
- Related ADRs: ADR-0064, ADR-0068, ADR-0071.
