# ADR-0072: One chat and one Desk; the main region is the Desk, and a session belongs to a place

**Status:** Proposed (Matt, 2026-12-12)
**Date:** 2026-12-12
**Author:** Matt Carano (decisions)
**Supersedes:** None
**Related:** ADR-0064 (web tools, taint), ADR-0068 (Pane runtime), ADR-0071 (MCP client and secrets store), §4.8.3 (`docs/spec/ai-integration.md`, screen reachability), §42 (`docs/spec/home-views.md`)

## Context

Matt wants to work with his agents in one conversation: ask for something in the chat and see it beside the chat. His examples: "show me my task list for today" and "show me the X project kanban". It should also look good, with a short animation as a view arrives.

Today the chat belongs to the page. Each project has its own chat sessions, Home has its own, and every navigation switches the session to the page it lands on. An agent asked from Home to show something can only move the whole window, which also swaps the conversation. One of the tools for that, `navigate_kanban`, reports success and does nothing (#800).

An earlier draft of this ADR (and §42 v2) added a view panel to Home only, opened by a new tool. While reviewing it, Matt worked through what Home and project sessions are for: everything lives in projects; a project session becomes an expert through its project's memory; a Home session can work everywhere. That made the Home-only panel an interim, and he ruled that the interim is not built: "If we know where we're going, we make it happen."

Two earlier rulings bound the answer. #3043: the agent can open only screens a user can open. #3044: every chat message goes to the real agent, and chat is not a second command parser.

If we did not decide: Home would stay a chat that sends the user away, each project would keep a separate conversation that cannot look at anything else, and Extensions would each invent their own way to appear.

## Decision

1. **One chat, in one place, on every page except Settings.** It keeps its session while what is beside it changes. *Amended by #1215 (Dec 22 and 23, 2026):* every session belongs to Home or one project. A project's session only ever sits beside its own project's things, and Home's can sit beside anything, so opening another project's item by hand from a project's session moves the chat to that project.
2. **The Desk is the app's existing main region.** The Cabinet is where things are kept; the Desk is where the thing being worked on sits. No second panel is built, so the board, notes, sheets, and project settings are not re-hosted.
3. **Clicking and asking do the same thing.** Clicking a project in the left menu opens it on the Desk, exactly as asking an agent does. Neither changes the session. *Amended by #1215 (Dec 22, 2026):* a place's name (a project, or Home) moves the user there, and the chat opens the last session used in it. An agent opening something never moves the chat.
4. **A project on the Desk is its board, and folders are tabs that narrow it.** The old two-column folder view is retired in the same sprint. Folders also leave the left menu, which lists categories and projects only; folders are added, renamed, and deleted on the tab row (#912).
5. **A note or sheet fills the Desk by itself**, however it was opened. Its Board control always returns to the note's own project board.
6. **Sessions are one list grouped by project, plus Home.** The group and the captain are chosen at creation and fixed. Hide is the only tidy-up action. Job sessions stay out of the list and are opened from Jobs. *Amended by #1215 (Dec 22, 2026):* the list shows the current project's sessions and Home's (on Home, only Home's), and the sessions of jobs on the Jobs page are in it with a "Job" tag. *Amended by #1254 and #1255 (Dec 24, 2026):* A project's chat lists that project's sessions and Home's. Home's chat lists Home's, plus the Desk project's when one of its items is on the Desk (with "New session in <project>" if it has none). Active jobs' sessions are in one closed group, Jobs.
7. **Write limits stay, and follow the session.** Any session reads anything. A project's session shows its own project; a Home session shows anything. An agent changes things only in its session's project. A Home session changes things anywhere and can create projects. The user can always edit by hand. *Amended by #1215 (Dec 22, 2026):* a project's session used to show anything too. Asked for another project's item, or for Home, its agent now leaves the Desk alone and gives a button that goes there.
8. **Context follows the session, with the Desk as a second input.** A project session gets its own project's brief, pinned notes, and memory. A Home session gets those for the project on the Desk, for that message.
9. **There is no Home memory.** A Home session's facts are stamped with the project on the Desk when the message is sent, and otherwise go to the agent's own memory. The router is unchanged.
10. **The agent's view tools are the existing navigation tools**, pointed at the board and the note view, plus one new reads tool for what is due today. Three tools that do nothing or point at removed screens are retired: `navigate_kanban`, `set_filter`, and `navigate_calendar`.
11. **Only what a user can already open.** The one named exception is the due-today view, which shows what the Due Today block already shows inside a note.
12. **No fallback and no new buttons.** A model that cannot call tools does not get the agent side of this. Clicking still works for everyone.
13. **Layout.** Chat on the left and Desk on the right by default, with a setting to swap. One divider resizes both. Below its minimum the chat snaps shut to a strip. The chat is never drawn over the Desk. *Amended by #925 (Piece A, Dec 19, 2026):* the side is one property (the `chatSide` store, written as `data-chat-side` on `.app`), so the swap setting (#926) only sets it; the minimums are measured CSS tokens read by one pure rule (`resolveChatLayout`), with a real-engine test that fails if a token is below what the real boxes need; and fold is derived each pass from the user's intent and the room, never stored, so a saved width is never rewritten by a clamp (#1108). *Amended by #1215 (Dec 22, 2026):* the chat has a band at its top with the Desk band's look, level with it, and the session controls are in it, not in the composer; the default width is 500, and the maximum is half the window (#1223).
14. **Jobs moves into the left menu**, under Home, and opens as a column that pushes. Opening a job switches the chat and leaves the Desk alone. **Amendment, Dec 21 (Matt, #927):** Jobs is a page on the Desk, not a column that pushes. The menu item and count stay, the agent can show the page (`navigate_jobs`, #928), and "New job" is a window over the Desk only.
15. **The Calendar page is removed.** Due dates stay.
16. **History keeps a chip, not a snapshot.** A reply that opened something shows a chip that opens it again, live.
17. **Motion is plain CSS**, and off with reduced motion. (Amendment, #925 Piece B: the Desk's opening and closing is one phase machine in the page, `closed`, `opening`, `open`, `leaving`, and the Desk is hidden only after the frame's `animationend`, never by Home itself. The chat's glide is a width transition keyed by `data-desk-glide` on `.app`. Home's chat is a width, the window less the rail, not `flex: 1`. While the glide runs the Desk is out of the flow, inset by the chat's final outer width (`--desk-glide-inset`), so it is its final box from the first frame and a page that measures once on mount never sees a half-grown column.)

## Consequences

### Positive
- One conversation can look at, and work on, anything, without losing its thread.
- A user who likes working from Home never has to leave it, and a user who likes project sessions keeps them. Both are the same mechanism.
- No view is re-hosted. The board and the editor stay mounted where they are today, which avoids the board's save and remount history (#2050, #2929, #2951).
- Three dead or doomed agent tools go, and #800 is closed by removal.
- One mechanism for future views: the Dev board, the ledger, generated images, and job results use the same Desk and the same declared list.

### Negative
- It is a large change: 32 pull requests in Kitteh's scope, touching every message, every navigation, and every way a note opens.
- The board loses its side-by-side editor. Reading a card and seeing the board at once now takes the Board control.
- The always-visible Sessions column on Home goes. Switching sessions takes one more click.
- The Calendar page goes.
- Models that cannot call tools get the layout and the clicking, and nothing from the agent side.

### Risks
- **The write limit keys off the page today.** With one chat the page and the session can differ. If navigation stopped switching sessions before the limit moved to the session, a project session looking at Home would briefly get write-anywhere. The build order puts the rekey first.
- **A migration on the memory path.** The Desk stamp is a new nullable column on the local chat message table. It must never be written to the message's own project, or Home conversations would leak into a project's chat reads.
- **Every note-open path moves** when the old folder view is retired. The view they move to already exists and already opens any note by id, which is why this route was chosen over opening notes in the board's panel.
- **Steering by untrusted content.** A turn that read untrusted content can still choose what the Desk shows. It is display only: no data changes and nothing leaves the machine. Same class as the accepted reads residual in §41.
- **Layout at small widths.** No jsdom layout, visual baselines, and the #771, C64, and C65 history. Proven by Matt's live look.

## Alternatives Considered

- **A view panel on Home only, opened by a new tool** (this ADR's first draft, §42 v2). Rejected by Matt as an interim: it would be built and then replaced.
- **A second panel beside the main region.** Rejected on Kitteh's source read: it would re-host the board and the folder view, which are tied to page state, and that is exactly the remount hazard. The main region already is the Desk.
- **Keep the folder view and open notes in the board's side panel.** Rejected by Matt: he dislikes the two-column folder view, and a note should fill the Desk.
- **A history Back in place of the Board control.** Rejected by Matt on Dec 12 for a Board control that always does the same thing. Amended Dec 22: the Desk's header has both. Back, at its left, goes to whatever was on the Desk before, and Board still always goes to the board (#1222).
- **A Home memory.** Not a thing: only the agent's memory and project memory exist.
- **Extend full-page navigation only** (fix `navigate_kanban`, add a today filter). Rejected: the conversation still moves with the page.
- **Let the agent write the view** (generated HTML). Rejected: it runs model-written code inside Pane, costs tokens in proportion to the view, and is not real Pane data.
- **A typed command or a row of buttons for models without tools.** Rejected by Matt: it reopens what #3044 removed.
- **Accept and reject for agent edits.** Dropped by Matt: agent edits are already live.

## References

- Tracking issue: #799. Kitteh's source reads and scopes: the v3, v3.1, and v3.2 comments on #799.
- Related issues: #800 (`navigate_kanban` does nothing), #890 (Desk zoom, later), #894 (list view, later), #3043, #3044, #771.
- Spec section: §42 (`docs/spec/home-views.md`), with amendments to §4.8.3, `ui-layout.md`, §30.3, §36.3.8, §36.5.3, `memory-pipeline.md` §5, and §41.
- Design: `docs/design/home/home-views-design.html` (frames A to K).
- Related ADRs: ADR-0064, ADR-0068, ADR-0071.
