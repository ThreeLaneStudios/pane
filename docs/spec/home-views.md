# §42 One chat, one Desk

> **Status: DRAFT v3 (2026-12-12). Nothing in this section is built.** Written in the coordination session with Matt from his rulings on #799 (Dec 10 and Dec 12, 2026), Kitteh's source reads and scopes on that issue (v3, v3.1, and v3.2), and the frames he reviewed on Dec 12. Decisions: ADR-0072.
>
> **v3 replaces v2.** v2 described an interim: a view panel on Home only, opened by a `show_on_desk` tool. Matt ruled on Dec 12 that the interim is not built and the sprint goes straight to the end state. Nothing from v2 that conflicts with this text survives.
>
> **Design:** `docs/design/home/home-views-design.html` (frames A to K). The in-repo file is the reference. A working copy that Matt can edit is at https://claude.ai/artifact/7bqKzVXm5ETUTeH3SdDqny, a convenience that may not open for other readers. Where a frame and this text disagree, this text wins.
>
> **Section ownership:** §42 lives in this file. It amends, by cross-reference only until each piece is built: §4.8.3 (`ai-integration.md`), `ui-layout.md` (§3.2, §3.3, and the Home layout), §30.3 (`sessions.md`), §36.3.8 and §36.5.3 (`runtime.md`), §5 (`memory-pipeline.md`), and §41's taint table (`mcp-and-secrets.md`).
>
> **What was checked.** The code facts below were read from the source at `fc3d037` by Kitteh, with spot-checks by the coordinator. No test was run for this draft.

## 42.1 What this is

Pane has **one chat**, in one place, on every page except Settings. Beside it is **the Desk**: the app's main region, where the thing being worked on sits. The user puts something on the Desk by clicking it in the left menu or by asking an agent. Either way the chat stays where it is and keeps its session.

**The name (Matt, Dec 12).** The Cabinet is where things are kept, and the Desk is where the thing being worked on sits. "Desk" is the name in the interface, in the agent's instructions, and in code.

**The Desk is the existing main region**, the area `CanvasRenderer.svelte` draws. No second panel is built. The board, a note, a sheet, and project settings already live there and are already reachable from the left menu, so nothing is re-hosted.

Rules that hold for everything below (Matt, #799):

1. **Only what a user can already open** (§4.8.3's #3043 ruling). No screen is invented for the agent, with the one named exception in §42.6.
2. **No typed commands and no new buttons for agent features** (§4.8.3's #3044 ruling stands). A model that cannot call tools does not get them.
3. **Everything lives in a project.** The Desk is a window onto data that lives in a project. Home holds nothing.
4. **Nothing hardcoded.** The set of Desk views is a declared list.
5. **Nothing throwaway.** Every piece is the permanent form.
6. **Write limits stay** (§42.9).

## 42.2 One chat

- **One chat column**, mounted once, on every page except Settings. Settings still has no chat.
- **The Desk changes, and the session does not.** Clicking a project, a folder, Home, All Tasks, Trash, or All Projects, or an agent opening something, changes what the main region shows. It never changes the open session. Today `navigateTo` re-resolves the session from the page it lands on (`navigation.ts:129-131`); that default is removed.
- **The session changes only** through the session switcher (§42.8), by opening a job (§42.12), or by the job back button.
- **The chat keys off its session, not the page.** Every project-dependent thing the chat does (the project on each saved message, the write limit, the context, Save to Memory, attachments, the greeting) reads the open session's own project. The project on the Desk is sent separately.
- **The open session is remembered.** At launch Pane opens the last open session. It never reopens a job session: it opens the last one that is not a job session. Hiding a session never makes a job session the next open one, and a stale job flag is healed on read (§30.2.4, §30.2.5; #1080).
- **Home clears the Desk and keeps the session.**

## 42.3 The Desk

**What can be on the Desk.** `DESK_VIEWS` is declared once in `canvas.ts` and pinned to the Rust tool enums by a parity test with an injection proof, following `canvas.showViewParity.test.ts`.

| View | Shows | Opened by |
|---|---|---|
| `kanban` | One project's board, all cards or one folder (§42.4) | The left menu, the agent, the Board control |
| `note_editor` | One note or one sheet, alone (§42.5) | A card click, a link, a notification, Due Today, pinned notes, the quick switcher, the audio player's go-to-note arrow, Cmd+N, the agent |
| `project_config` | A project's settings: brief, pinned notes, and project memory | The gear on the board, the project's right-click menu, the agent |
| `due_today` | Tasks and task-list items due on one date, from every project (§42.6) | The agent only |

- **A Desk view carries a project** (or, for `due_today`, none). That project is "the project on the Desk" in §42.9 and §42.10.
- **Other pages are not Desk views.** All Tasks, Trash, and All Projects draw in the main region with the chat still beside them, as pages. They carry no Desk project. All Tasks keeps its own side editor in this sprint.
- **One thing at a time.** A new view replaces the current one. Sending a message does not change the Desk. Switching session does not change the Desk.
- **Home with nothing on the Desk** shows the chat centered, as Home does today.
- **Motion.** When the Desk goes from empty to showing something, it slides in 56px and fades in over 0.22s, and its edge shows a teal line that fades over 0.7s (the Softer level Matt chose). Leaving reverses it over 0.18s. Plain CSS. With `prefers-reduced-motion: reduce` there is no animation.
- **Zoom.** The app-wide zoom applies. A zoom that scales only the Desk is #890, later.

## 42.4 A project on the Desk

- **Clicking a project in the left menu opens its board on the Desk**, the same as asking an agent for it. The chat does not move.
- **The board is the real board** (`KanbanBoard.svelte`), in the one place it is mounted today. Dragging cards works as today.
- **Folders are tabs that narrow the board (Matt, Dec 12; BUILT, #910).** Under the board's header there is a row with "All cards" first and then one tab per folder, each with its count. The tabs are the project's folders: direct children of the project that are not system folders, ordered by name (Matt, Dec 17). The row is always shown for an open project: All cards, one tab per folder, and "+" (Matt, Dec 17, #912). A project with one folder, or none, shows it too. "All cards" is selected when a project opens: the selected tab is kept in `context.folderId` and is not remembered after the user leaves the board. A tab filters the cards already loaded. It does not reload the board: the board's query has no folder filter and every card already carries its folder. A card with no folder, or in a folder that is not a tab, shows under "All cards" only and is never lost. A selected folder that is not a tab (system, another project's, deleted, or stale) falls back to "All cards", and the context is corrected once `$projects` holds the project. The agent opens the board on a tab through `show_view`'s `folder_id` (§42.7, #1104). Cabinet reorder on a tab swaps the shown cards into the slots they hold in the whole cabinet and renumbers it all. 
- **Folders are made, renamed, and deleted on this row (Matt, Dec 17; BUILT, #912 Part 1).** A "+" button after the last tab (and More) opens a "New folder" window: the shared prompt dialog with an error line under the field. The name is checked as it is typed against the project's direct folders, system folders included, ignoring case, and against the backend's rules (not empty, no `/` or `\`, not `.` or `..`); Create stays off with the reason showing. The new folder is merged into `$projects` first, then selected, so the selection holds. A failed create keeps the window open with the reason. The "+" is one normal tab stop after the selected tab, and its width is the real measured box the fit reserves, never a number. Right-click a folder tab or a folder under More, or press the Menu key or Shift+F10 on it, to open a menu with Edit Name and Delete Folder; nothing opens on All cards. The key path is handled in the component and does not rely on a `contextmenu` event. In the menu the first item has focus; Up, Down, Home, and End move; Escape closes it and returns focus to the tab. Edit Name opens "Rename folder" (a change of case alone is allowed); `update_folder` emits no data-changed event, so the board reads the folder again and patches `$projects` itself, and a renamed selected tab refreshes `context.folderName`. Delete Folder asks first and says how many notes and sheets move to the project's default folder, by its real name, read when the window opens; a failed delete keeps the window open with the error. The default folder's Delete is off and shows its reason ("project settings", lower case) as a line, and the handler refuses it too. The tab menu, its windows, and the More list are painted above the chat panel and kept inside the window by measuring.
- **Too many folders (BUILT, #910).** Which tabs fit is decided from measured boxes (`pickVisibleFolderTabs`), never from a window width. The rest sit under a "More" menu at the end, which shows the number of folders under it. "All cards" never goes under More, and the selected folder is always visible: choosing one from More brings it into the row. A name too long for the row is cut with an ellipsis. The row follows the keyboard pattern for tabs: Left, Right, Home, and End move and select, and the tab with focus is the only one in the tab order. Enter, Space, or Down on More opens its menu, and Escape closes it and returns focus.
- **Folders are not in the left menu (Matt, Dec 17; BUILT, #912).** The left menu lists categories and projects only: no folder rows, no expand arrow on a project, no folder highlight, and no "New Folder" in a project's right-click menu. A project row stays highlighted whenever its board is open, on any tab (a folder tab writes `context.folderId`, and the row ignores it). Project names keep the column they had. Clicking a folder to open the old folder view is gone; the tab row replaces it. The left menu keeps its folder and project data-changed handler, because the tab row builds its list from `$projects` and the left menu is always mounted to keep it current.
- **New cards (BUILT, #911).** New Note, New Sheet, and Cmd+N on a folder tab create the card in that folder. On "All cards" the card goes to the project's default folder, as today. The board sends the selected folder only when it is a tab, never a raw or stale id. Since #917 (BUILT) the new item then opens on the Desk, in that folder, and Board returns to that tab, where the card is.
- **A gear in the board header (BUILT, #913)** opens that project's settings (brief, pinned notes, project memory) on the Desk in place of the board. It is a 32 by 32 button, the last child of the header's actions at every header width (it never folds into the "More create options" caret menu), titled and labelled "Project settings" with a lower-case s: the pane-driver's `getByTitle('Settings')` is a case-sensitive substring match, and a title with the capital-S word would make it match two elements. The header gives way in the name (cut with an ellipsis), never in the actions. The gear passes no `sessionId`: the open chat keeps its session while the Desk changes (§42.2). The back link on that page reads "Board" and returns to the same folder tab when the page was opened from the gear; opened any other way (the project's right-click menu, All Projects) it reads "All Projects", as before (§42.7). The page stays mounted while its project loads (BUILT, #1123), so the record the gear wrote is still there when the link is used. A created project's settings page, or a different project's, opens as a fresh page at the top of the Desk, and the same project's page is not rebuilt while it loads (BUILT, #1123).
- **The board header has no back arrow (Matt, Dec 18; BUILT, #1121).** Its first item is a small dot in the project's category colour, the same colour source as the left menu (`api.listCategories()`), grey (`var(--fg-4)`) for a project with no category, with the category name (or "Uncategorized") as its hover and accessible text; then the project name. The dot is the size of the left menu's group dot, never a button, and not focusable. Until the project and the category list have loaded it keeps its place hidden, so the name never moves. It follows a category change, rename, recolour, or delete with no reload. A long name is cut with an ellipsis and the dot is never cut. Nothing in the app says "Notebook".
- **"Move to…" (BUILT, #914)** is on a board card's right-click menu, above "Move to Trash", since All Tasks (`AllTasksView`) also has a move menu. Choosing it turns the menu into the New session window's project dropdown (one shared component, `GroupedSearchSelect.svelte`, §42.8): a field you type in and a list under it, opening with the field focused. This project's folders come first, with the card's current folder shown but not selectable; then every other project as a heading with its folders under it. Typing filters across folder and project names. Another folder in this project and a folder in another project are both offered; system projects, system folders, the Home sentinel, and "Pane System" never are. It sends the one `move_note` command (no `update_note`, no new command), and the card is patched in place after the command resolves: no reload, the same DOM nodes, status, priority, and sort order untouched, a card moved to another project leaves the board. The board has no open note to close (#917); a note open on the Desk handles its own move through its Folder pill (#916: the note stays open and its header shows the new folder). A failed move leaves the list open with a short message. The card menu, in both of its states (the item list and the move list), is clamped into the window by measuring the rendered box, never from a guessed size, and sits above the chat panel. Keys: Up, Down, Enter, and Escape as in the New session window; Escape closes the menu and returns focus to the card, and after a move that removes the card, focus goes to the selected tab, never to the page body. A polite line says where the card went.
- **Scroll comes back (Matt, Dec 18; BUILT from a card, #915, and from the gear, #1123).** The board returns to its scroll position only when the user comes back with the "Board" button from a card, or with the back link ("Board") of the project settings reached from the gear: sideways across the columns where the window is too narrow for them, and up and down within each column that was scrolled. Through the gear the board returns to the same folder tab and the same scroll (BUILT, #1123): the gear writes the scroll through the same helper, and the settings page stays on screen while its project loads (the render gate no longer swaps it for the loading placeholder, which used to destroy it and clear the return record, so the link read "All Projects"); a real-engine round trip measures the tab, the row's sideways scroll, and two columns' scroll before leaving and after the board has rendered. Opening the board any other way (the left menu, a notification, the agent) shows it from the top left. It is one trip: nothing is remembered beyond it. The position is kept in pixels as measured and is clamped by the engine to the new size if the window changed; it is dropped when the folder tab it belonged to no longer exists or another tab was picked before the cards loaded. A column that is collapsed when the board returns has nothing to restore. The board is not prioritized over other views: "Board" on a note is a way out to its project, not a "back" button.
- **The old folder view is deleted (BUILT, #918 and #920).** It was the two-column Cabinet and Tasks layout in `ui-layout.md` §3.2 (`notes_browser`). Every path that opened it was re-routed first (#918): no click, shortcut, link, or agent request opens it. Then it was deleted (#920): no component, store, listener, or saved-state reader remains. The old collapse and width settings it saved are left in place and never read. Cmd+Shift+B did only one thing, collapsing its card list, so it does nothing now. The quick switcher and the audio player's go-to-note arrow open the note on the Desk with one navigation and no wait, and "Open" in a project's right-click menu does what clicking the project does (its board). After one of those two opens a note, Board goes to All cards, as for a notification (`DeskNote.test.ts`, `NavPlayer.test.ts`).
- **Later:** a list view beside the card view (#894). The folder filter lives in one pure helper so a list view can reuse it.

## 42.5 A note or a sheet on the Desk

- **A note or sheet fills the Desk by itself (Matt, Dec 12).** This holds for every way of opening one: a card click on the board, the agent, a chat link, a wiki link, a notification, Due Today, pinned notes, the quick switcher, and Cmd+N. The board's side editor panel goes away (BUILT, #917): a card click opens the note or sheet filling the Desk, and the board has no side panel and no resize handle.
- **The view already exists.** It is `note_editor`, which loads any note by id and finds its project. It has one small host of its own, `DeskNote` (BUILT, #916), with the real `Editor`: title row (Folder, status, priority, due date), toolbar, and footer. A sheet is the same view, since `Editor` switches to the sheet grid by note type. System notes stay read-only, which `Editor` enforces. The host stays mounted while a note switch briefly has no note, so the Desk does not flash. A card click on the board opens the note view (BUILT, #917), through the one opener `openCardOnDesk`, which also serves New Note, New Sheet, and Cmd+N. It passes no `sessionId`: opening or closing a card never changes the chat session, and Escape does nothing new on an open note. A task clicked in the search results opens its note on the Desk the same way; if it cannot be opened (a failed navigation, or a task with no project) the failure is caught and logged, and the Desk says "This task could not be opened." until the view changes, unless the Desk is already showing that task's note (BUILT, #1123).
- **The header (BUILT, #916)** shows the note's own project and folder (from the note, not from the view's context), and a **Board** control.
- **Board always goes to the note's own project board (Matt, Dec 12; BUILT, #916).** It is not a history Back. The board does not read its cards while a save from the closing note is in flight, so a card never shows a stale title, status, priority, due date, or folder (BUILT, #1123): every save the Editor starts is tracked, and the wait is in the board's first load, so the Board button, the left menu, and the agent share it; the board shows "Loading tasks..." for the moment the save takes, with no timer. A failed save ends the wait; telling the user is #1124. It lands on the folder tab the user left if they came from that board, and otherwise on "All cards" (`goToBoard`, §42.7). Returning to an earlier view, such as Due today, is done from that view's chip in the chat (§42.14). On a load failure it goes to the project the view was opened for. A note with no project has no board, so Board goes to Home (Matt, Dec 17, D2): agent system notes (daily logs, memory, soul, rules) carry no project, no opener can show one as an open note, and they reach the note view only as a load failure.
- **After Board (BUILT, #916)**, no note is open, and the agent is no longer told one is. The chat and its session are untouched by opening or closing a note.
- **A new note made while a note fills the Desk** starts in the project's default folder (BUILT; `createNewNote`, pinned by a test in #916), and it ends the board trip, so Board then opens on "All cards", where the new note is (BUILT, #1114). The Folder pill in the note's title row moves it, and the note stays open with the header showing the new folder (BUILT, #916).
- **Escape does nothing new** on an open note (BUILT, #916: the host has no Escape handler). Board is the way out, so a stray key cannot lose the user's place.
- **A note trashed while it is open (BUILT, #916)**, from the agent, the Trash page, another window, or its own menu, closes once. The Desk shows that note's project board, with the card gone, and "Moved to Trash" in a small box in the bottom right corner of the Desk, with a close button (`role="status"`). The message has no timer: it stays until it is closed or the Desk shows another view. The trash is heard through the data-change event for the open id (note or sheet, matched on the id only, data-refresh §34.5).
- **The Desk's message is neutral and sits inside the Desk (BUILT, #916).** It is information, not an error, so it uses the app's neutral surface, border, and text variables, not red or teal. It is placed from the Desk's own bottom right corner whichever side the chat is on, never takes a size from the chat, and can float over the last card of the board, as the app's error message does. The close button removes it.
- **A note that cannot be loaded (BUILT, #916)** shows "This note could not be opened." with the Board control, never a blank Desk: an unknown id, a note with no project the loader can use, and a load that returns nothing. A note left open from before is closed, so it is not shown under the new id. A note already open with no project (opened by selecting it) is shown as it is.
- **The header when the Desk is narrow (BUILT, #916).** Board never shrinks, moves, or goes into a menu. The project and folder names take the room left, give way together, and are cut with an ellipsis. No width breakpoints and no sizes guessed: proven with measured boxes in the real engine.
- **The note's popovers are above the chat (BUILT, #916).** The Folder picker, the status and priority menus, the date picker, the note's "more" menu, the save-as-template dialogs and their scrim, and the `[[` wiki-link list use one shared value, `--z-above-chat` in `src/app.css`, which stays above the chat panel's z-index. The note host starts no stacking context of its own. Popovers inside the note's child components (the link window, attachment, checklist, Due Today, and sheet menus) are #1107's.
- **Opening a subtask from a notification or Due Today** highlights it once the note has mounted, without a timer (BUILT, #919). The request is held in `pendingSubtaskHighlight` and set before the note opens. The checklist block, and a Due Today block that holds the item, flash the row once the note's list has loaded and holds it, scroll it into view (Matt, Dec 18), and end the flash when the row's CSS animation ends. A request for an item that no longer exists flashes nothing and is dropped when the Desk moves on. The `pane-highlight-subtask` window event is gone.
- **While an agent is writing into the open note**, the footer shows "Your agent is writing". The text arrives through the normal data-change path.

## 42.6 Due today

- **Agent only.** No menu item opens it (Matt's Dec 10 ruling). It is the named exception to rule 1: it stays out of `USER_REACHABLE_VIEWS`, and the place it shows is the Due Today block a user can already put in a note (§31.2).
- **Data:** the existing `get_due_today_items(date)` query: tasks from `notes` and task-list items from `subtasks` whose due date equals the date. Exact date only. The query gains the category color for each row. No schema change.
- **Groups:** Tasks, then Task-list items, then Done, each with a count, each sorted A to Z.
- **A row shows:** a checkbox, the title, for a task-list item the note it belongs to, the project's name with the color dot of the project's category, and the due date as a pill.
- **Ticking** marks the real task or task-list item done through `update_note` or `update_subtask`. It is the same item, so it is done everywhere.
- **Clicking a title** opens that note on the Desk (§42.5).
- **Live.** It follows data changes. The in-note block is unchanged.
- **No Desk project.** It spans every project.

## 42.7 What the agent can do

- **Opening a project (BUILT, #909):** `navigate({project_id})` opens the board (`kanban`), as a click on the project in the left menu does. `navigate` has no folder parameter: a `folder_id` passed to it is refused, with a pointer to `show_view` (#1104). A folder's tab is `show_view`'s.
- **Back from project settings (BUILT, #913):** `src/lib/stores/boardReturn.ts` holds the one record `{ projectId, folderId }` of a board the user left for that project's settings. The gear writes it with the effective folder tab (never a raw or stale id); the settings page reads it to say "Board" and to go back to the same tab through `returnToBoard`, the only return `navigateTo({ view: 'kanban' ... })`. It is cleared when used, when any board mounts, and when the settings page closes by any other route. It never outlives its trip (BUILT, #1123): the record is dropped as soon as the Desk shows any view but the board, a note, or the project settings, by the one `canvasState` subscription in the file (shared with the scroll holder), so an open that another navigation overtook before its note view mounted leaves nothing behind; the one residual is an open overtaken straight into the other trip's view (a card open overtaken by the project settings, or the gear overtaken by a note) before its view mounts. #916's Board control reuses it. It lives under `stores/`, not `services/`.
- **The note view's Board (BUILT, #916):** `goToBoard(projectId)` in the same file returns through the record when it is for that project (and clears it), else opens the board on All cards; a record for another project is left alone. `returnToBoard` and `goToBoard` share one private opener, which holds the file's only `kanban` navigation. The note view clears the record when it goes away to any view but another note or the board (the board clears it on mount). The board writes the record when it opens a card, a new note, a new sheet, or Cmd+N (BUILT, #917), with the effective folder tab, before it navigates. It clears the record if the open fails, and writes nothing if the user left the board while a create was running. A note opened any other way (a notification, Due Today, the agent, a search result) has no record, so Board lands on All cards.
- **The scroll rides in the same record (BUILT for a card, #915, and the gear, #1123).** `rememberBoardReturn(projectId, folderId, scroll?)` takes an optional `BoardScroll` (the columns row's `left` and `top`, and each expanded column's `top` keyed by its status), read from the live DOM by the board's one helper when a card or the gear is used (the gear path too, #1123). The key is absent when no scroll was given, so a record is exactly `{ projectId, folderId }` then. `returnToBoard` and `goToBoard` move the scroll, through their shared opener, into a one-shot holder; the mounting board calls `takeBoardScroll(projectId)` in `onMount` before it clears the record. The holder is dropped when navigation fails, when the Desk moves to another view or project before the board takes it, and when a new record is written. The scroll never rides in the navigation destination or the canvas context. The board applies it once, when the cards have loaded, the collapse state has arrived, the project is in `$projects`, and the folder tab still matches.
- **Opening a note or sheet (BUILT, #909):** `navigate({note_id})` and chat note links open `note_editor`, with no timer. The note view's way out is its Board control (#916), which goes to the note's project board.
- **`show_view` (BUILT, #909):** its screen list swaps `notes_browser` for `kanban`, in Rust and TypeScript in one change. Its default is `kanban`, and its `tab` parameter is gone; the `folder_id` that replaces it is BUILT in #1104. The project is the one named, else the session's own project, else (in a Home session) the project open on the Desk, checked to be a real top-level project. If none can be found, the tool says a project must be named and nothing navigates; it never opens a blank board. `notes_browser` is refused visibly like any unknown view. **`folder_id` (BUILT, #1104):** an optional folder ID or name (name case-insensitive, an ID wins, surrounding spaces ignored, a blank value is absent) that opens the board on that folder's tab, with that tab selected. The folder must be a tab of the resolved project: a direct child that is not a system folder, the board's own tab rule, with no hide handling. A folder that is not a tab (system, another project's, nested, missing) is refused with the same text, which lists the project's real tabs or says none, and nothing navigates, so a corrected call in the same reply still works. Two folders with the same name are refused and the agent is asked for the ID. `folder_id` with `settings` or `project_config`, or a non-text value, is refused, never ignored. The result says `Showing board, folder '<name>'`. The session and write limits do not change, and the selected tab is not remembered after the user leaves the board.
- **Page tools (BUILT, #909, #1093):** `navigate_home`, `navigate_all_projects`, `navigate_all_tasks`, and `navigate_trash` move the screen once, through the stream's done event. The `pane-navigate` event and both of its listeners are gone, so the page changes when the reply finishes, is ignored if the user moved to another session, and an agent reply cannot pull the user out of Settings. `navigate_home` means the chat with nothing on the Desk, and the session stays as it is.
- **Due today:** one new reads tool with an optional `date`. It joins `NAV_TOOLS`.
- **Removed (BUILT, #907):** `navigate_calendar` (§42.13), `navigate_kanban` (#800: it reports success and nothing happens), and `set_filter` (nothing listens for it, so it has never done anything). A repeated call to one of them is refused: "Tool 'X' is not available in this session."
- **Pins that move.** The tool count goes from 45 to 42 when the three are removed (BUILT, #907), then to 43 with the due-today tool. `NAV_TOOLS` goes from 9 to 6 (BUILT, #907), then to 7. `MUTATE_EXISTING_TOOLS` stays at 23. #909 moves no count: it changes tool text, the `show_view` schema, and hashes only.
- **One view per reply, and the user is told.** The first view opened in a reply wins. Later ones are refused with a truthful result (BUILT for `navigate` and `show_view`, #909, #1088: a `navigate` for the same target answers "Already opening", and one for a different target says only one view opens per reply), and Pane shows one plain line under that reply, drawn by Pane: "Only one view shows at a time." The line itself is #921.
- **A note or sheet the agent creates opens on the Desk (BUILT, #909).** `create_note` already did this. `create_sheet` is treated exactly the same, through one shared helper: notes and sheets are the same content container. The agent's rules tell it not to call `navigate` after either.
- **Where a new note goes.** Unchanged: `create_note` and `create_sheet` need a real project. From a Home session with no project named, the agent asks which project to use or offers to create one.
- **Edits to an existing note do not open it.** The agent opens it when showing it helps.
- **What the agent is told.** Each message carries what is on the Desk: the view, its project's name, and the open note's id and title. The agent's instructions call it the Desk.
- **Background jobs.** In a proactive turn the view tools are offered and do nothing, and say so (§36.5.3). A job cannot move the Desk.
- **Taint.** The view tools are reads tools: allowed after a turn has read untrusted content, never in `MUTATE_EXISTING_TOOLS` (§41).
- **Every provider.** No runtime filter. For OpenClaw the calls are dispatched in Pane.

## 42.8 Sessions

- **One list, grouped by project, plus a group called Home.** Home is first, then projects. A session under a project is the same session wherever it is opened.
- **The group is chosen when the session is created**, in the New session window, from one searchable dropdown: Home first, then projects grouped by category. The default is Home.
- **The project dropdown is a shared component (#913).** The searchable, grouped dropdown (the ARIA combobox, the keys, the scrolling) is `src/lib/components/GroupedSearchSelect.svelte`; the New session window and the board's "Move to…" (§42.4) both mount it. The window keeps its data (`sessionGroupOptions.ts`) and its own Escape rule; look, keys, class names, and test ids are unchanged.
- **The New session window (#906).** From the top: a Name field (optional; "Optional. You can rename it later."), then Project, then Captain, then Crew, then a footer. A blank Name leaves the title `''`, so the session shows as "Session <date>" as it does today; a given Name is trimmed and stored as the title by the same create call (`create_session_with_crew` takes an optional `title`; no second write). Project is one combobox, not bubbles: Home first, then projects under their category (named categories A to Z, projects A to Z within each, uncategorized last under "Other"); folders, system projects, and "Pane System" are not offered; typing narrows the list, and a search with no match says so. It always opens on Home, whichever session is open. Keys: ArrowUp and ArrowDown move the highlight, Enter picks, Escape closes the list first and a second Escape closes the window. The footer line leads with the group: "Home · <captain> · works alone", "<project> · <captain> · works alone", and the same lead on the "+ N crew" and "own crew" forms. The project and the captain are fixed once the session starts; the crew can change. The list is built by `src/lib/utils/sessionGroupOptions.ts` and the window is `NewSessionSheet.svelte`, mounted only by `SessionSwitcher.svelte`. The read-only notice's "Start new session" does not open the window; it creates in the open session's project with no title.
- **Fixed once it starts:** the session's project and its captain. The crew can change.
- **No moving sessions between groups.**
- **Hide is the only tidy-up action.** Each group has a Hidden list. Hide stays reversible.
- **Sessions with no messages are left out of the list**, except the open one.
- **The session switcher lives in the composer** and is the only session control. It replaces the Sessions column on Home and the session dropdown on project pages. It shows the open session's captain (initials in the agent's ring), its name, and its group. Its list has search, the groups, and each session's captain; "+ New session" is the one button in the composer line, not repeated in the list. Each row's "…" menu has Rename and Hide.
- **One backend command feeds the list (#902).** `list_all_sessions` returns every non-job session (`origin NOT IN ('spawn','schedule')`), hidden or not, across Home, recovered, and every existing project, newest-opened first. Sessions of a deleted project and workshop-scope rows are left out. Each row is the `Session` JSON plus a flat `has_messages`, which is true when the session holds any conversation row except the app's own greeting (not synthetic, not continued, not a consent card). A session where an agent wrote first and the user never replied counts as having messages. **Greeting contract:** greeting rows are told apart only by id prefix (`greeting-`, `project-greeting-`). The frontend builds those ids with `newGreetingId` in `src/lib/constants.ts`, the backend builds its SQL from `GREETING_ID_PREFIXES` in `chat.rs`, a Rust test ties the two lists together, and a vitest source-scan fails on any inline greeting id. An old greeting row without the prefix counts as a message, which errs toward showing the session.
- **The frontend store (#903)** is `src/lib/stores/sessionGroups.ts`. A pure `groupSessions(items, projects, openSessionId)` builds Home first, then the projects in the projects store's order, each with a visible list and a Hidden list (by `hidden_at`), sorted by `last_active_at` newest first with the open session first. A row with `has_messages` false is left out unless it is the open one; the store trusts the backend and never reads message ids or text. Recovered sessions go in Home's Hidden list. A session whose project is unknown is left out. Rows keep `agent_id`, and groups keep the project id; no agent or project name is stored. The store makes no backend call until first subscribed, then re-fetches (coalesced to one call per tick) on session create, rename, hide, unhide, crew change, switch, first message sent (ChatSidebar asks for it once the user's message is saved), and project change (a rename or delete; the store keeps no names, so a rename re-fetches only to be safe). If a fetch fails, the store keeps the last good list and sets `sessionGroupsFailed` until the next success; `refreshSessionGroups()` resolves false for that call. Only a flag is kept, never the error text.
- **The open session's lock and agent name (#905a).** The chat shows the lock banner, the read-only composer, and the bound agent's name for the open session on every page, not only on Home. It reads them from the open session's record (`src/lib/stores/openSessionRecord.ts`), which is kept from the moment the session opens until the thread changes, so a later session-list reload for another session does not replace it. A non-job session with no record is looked up as its own project's active session, and only if the ids match. A job session is never looked up that way. Every thread change clears the previous session's lock and name at once. When the thread changes, "load older" starts again from the newest page, and a reply still being written for the new thread is re-attached.
- **The switcher (#905b).** `src/lib/components/SessionSwitcher.svelte`, mounted in `ChatPanel.svelte` in the composer's one row under the message box (attach, the switcher line, "+ New session", Send at the right end, as in frames A and F), and still mounted when the composer is read-only. The list opens above the composer box. The closed line reads the open session's record (`openSessionRecord`), never the list: captain initials in the ring, the name first and then the group ("Week 50 planning · Home", or the project's name), and a "Job session" cue when the open session is a job's. The name is capped at 32 characters (`32ch`) and then truncates by itself. The trigger's tooltip and accessible name carry the name and the group, and "Job session" for a job session. The list has a "SESSIONS" title and no button of its own. The list subscribes to `sessionGroups` only while it is open, and the store stops watching and fetching when the last subscriber leaves. When `sessionGroupsFailed` is true the list shows a plain "Could not refresh" line with Try again, and the last good list stays. Picking a row sends `switch_session`, clears the job back target, then hands the session to `openSessionInChat`; nothing else opens a session from the switcher. "+ New session" creates through `createSessionInGroup(projectId, agentId, crew)` in the open session's group (Home for a Home or recovered session) until #906, then opens the result. Hide is disabled on the open row, with a short reason shown, and on a group's only visible session. A crew chip on the closed line opens the existing crew popover (an OpenClaw captain shows "own crew" and no button). A temporary fold button sits in the chat's top corner wherever the chat can fold (every page except Home, whose chat is always open); #925 removes it.
- **The trigger's floor (#1078).** The session trigger keeps a minimum width of 96px as the composer row narrows, 80px from compaction level 5, and 64px at the last level (7) (`SessionSwitcher.svelte`).
- **The old session controls are gone (#905c).** The Sessions column on Home (`SessionsDrawer.svelte`) and the session header on project pages (`SessionDropdownHeader.svelte`) are deleted, with the exported `handleSessionSwitch`, the `chatSidebarRef` hand-off in `+page.svelte`, and `ChatPanel`'s `onSessionSwitch` and `showHeader` props. The switcher is the one place to switch, rename, hide, unhide, start a session, and edit the crew, on every page. The chat decides whether to mount it from an explicit `showSessionSwitcher` prop: the real chat (`ChatSidebar`) turns it on, and the onboarding workshop chat leaves it off, so onboarding has no switcher. Hide's disabled item says why (the open row, or a group's only visible session). Enter or Space on a row's inner buttons or rename box acts on that control only; it picks the row only when the row itself has focus. The lock banner, the composer-off state, and the bound agent's name for the open session come from `ChatSidebar` alone (§42.8, 905a), since no header sets them any more.
- **Job sessions are not in the list (Matt, Dec 12).** That is how `list_sessions` works today, and it stays. The user opens them from Jobs (§42.12).
- **The composer** keeps today's behavior: it grows with the message up to its existing cap, then scrolls.

## 42.9 Write limits and context

**Write limits stay (Matt).**

- Any session can read and show anything.
- An agent changes things only in its session's project.
- A Home session can change things in any project and can create projects.
- The user can always edit by hand, on anything.
- **Asked to change another project's content**, the agent says it cannot, and tells the user to use that project's session or a Home session.
- **The limit follows the session, not the page.** Today the frontend sends the page's project as the permission key (`ChatSidebar.svelte:1502`), which is correct only because the page and the session always agree. With one chat they can differ, so the key becomes the session's own project. This lands before navigation stops switching sessions.
- **The project open on the Desk is also read for one navigation choice (#909).** When a Home session asks `show_view` for the board and names no project, the board shown is the project open on the Desk, checked to be a real top-level project first; nothing else reads it for navigation, and it is never used for a write, a permission, memory, or context (context has its own read, below).

**Context.**

- A project session gets its project's brief, pinned notes, and project memory, as today.
- A Home session with a project's item on the Desk gets that project's brief, pinned notes, and memory for that message, and keeps Home's cross-project index.
- A project session with another project on the Desk is told that project's name and the open note. It is not given that project's brief or memory.
- In a Home session the project open on the Desk is named in the context for that message, and the context says it overrides what earlier messages in the conversation were about, and that the agent should not ask which project is meant. Home sends no project name (#1081).

## 42.10 Memory

**There is no Home memory.** A Home session's agent has the agent's own memory, and the same agent may be used in every project. Routing is unchanged (`memory-pipeline.md` §5): by category, a fact goes to the agent's memory or to a project's Memory note, and everything also goes to the daily logs.

- **A project session's facts** file to its project.
- **A Home session's facts** are stamped with the project that was on the Desk when the message was sent. With nothing on the Desk, or a view that spans projects, they go to the agent's memory.
- **Save to Memory by hand** files under the project that was on the Desk when that message was sent. It works on older messages, so the stamp lives on the message row.
- **The stamp is a new nullable column** on the local, unsynced chat message table. It is never written to the message's own project, so a Home conversation does not leak into a project's chat reads.
- **Daily logs are unchanged.**

## 42.11 Layout

- **Chat on the left, Desk on the right, by default.** A setting in Settings swaps the sides.
- **One divider** between the chat and the Desk: a hairline, teal on hover. Dragging it grows one side and shrinks the other.
- **Each side has a minimum width.** The chat's minimum keeps the session switcher and Send visible. When the composer row does not fit, it shrinks in order, and the session name leads the label and is the last to give way: the group is dropped, then "+ New session" becomes a "+", then the crew chip compacts, then Send and Stop show only the icon, then the switcher trigger tightens, then the captain ring and the "Job session" tag hide, and only then may the name truncate with an ellipsis. Each step applies only when the steps before it were not enough, so the words stay whenever they fit. The row is measured from the real boxes of its items and of the parts inside them, so a part that paints past its own item counts, and the same row never overlaps itself.
- **A message with no text shows no empty bubble (#1083).** A message with empty or whitespace-only text and an attachment shows only its attachments. A streaming message (its cursor or "thinking"), the "..." placeholder, and a message with no attachment at all keep their bubble.
- **Dragged below its minimum, the chat snaps shut to a strip.** There is no half-collapsed state. Clicking the strip, or dragging it back, restores the last width. Double-clicking the divider resets to the one default width.
- **When the window cannot fit both minimums, the chat folds to its strip by itself.**
- **The chat is never drawn over the Desk.** This replaces today's narrow-window chat overlay and fixed 900px auto-close for the chat. The left menu's own narrow-window rules are unchanged.
- **Widths are remembered.**
- **The left menu** lists categories and projects only (#912), and is otherwise unchanged: pinned open it pushes the page (#771), and by hover it overlays.
- **The exact minimum widths** are set when the switcher is built, by measuring the composer.

## 42.12 Jobs

- **Jobs is an item in the left menu, directly under Home**, with a stopwatch icon and a badge: the count of active jobs, and a signal when a job needs the user's OK. The badge shows on every page.
- **Clicking it opens the Jobs column**, on any page. The column pushes the chat and the Desk over and never draws over them. It has a close control. There is no separate Jobs strip.
- **Narrow windows.** When the Jobs column, the chat, and the Desk cannot all fit, the chat folds to its strip first, then Jobs closes.
- **Opening a job's session switches the chat and leaves the Desk as it was (Matt, Dec 12).** This holds from the Jobs column, from a notification, and from the back button. Today each of those also moves the page to Home or the job's project board; that jump is removed.
- **If the chat is folded**, opening a job unfolds it. **From Settings**, opening a job closes Settings and shows Home. That is the only case where opening a job changes the Desk.
- **One open path (#904).** `openSessionInChat` (`src/lib/services/openInChat.ts`) is the one way a given session is put in the chat. The Jobs row, a notification, a job receipt, the back button, and "Just Start Chatting" each send `switch_session`, then hand it the session. It sets the open session, tells the backend that session is being viewed, unfolds the chat, and never moves the Desk except to leave Settings for Home. `navigateTo` no longer takes a session.
- **Creating a job from a session does not navigate.** The "Scheduled" chip and the update in that session stay as today.
- **A job that fires raises a notification** that routes to the job's session, with today's exceptions (no finished bell while that session is open, for example).
- **A job session's limits follow its job's group**, Home or a project, like any session.

## 42.13 Calendar is removed

**BUILT (#908).** The Calendar page, its menu item, and the `navigate_calendar` tool are removed (Matt, Dec 12). The tool went in #907 and the page and menu item went in #908. Due dates and the date pickers stay.

## 42.14 History chips

- A reply that opened something on the Desk shows one chip under it: the view's icon and label, and "Showing" while that is what the Desk shows, or "Open" otherwise.
- **Clicking a chip** opens it again, live. A chip is never a snapshot. Chips are how the user returns to an earlier view.
- **Derived, not stored.** The chip is drawn from the reply's saved tool call. No column and no migration. It is drawn from Pane-controlled data, never from the reply's text.
- **If the target is gone**, the chip is dimmed, reads "No longer available", and does nothing.
- **OpenClaw sessions.** Chips work there: an OpenClaw agent's Pane tool calls are dispatched in Pane and saved with the reply by the same code as every provider. Read from the code, not run. The build's live test includes one OpenClaw session.

## 42.15 Not in this section

Accept and reject for agent edits (dropped, Matt, Dec 12); a list view for a project (#894, later); Desk-only zoom (#890, later); All Tasks, Trash, and All Projects as Desk views; generated images, job results, and Extension views on the Desk; agent-written pages; moving a session between groups; and a Home inbox.

## 42.16 Tests and proofs

Written red first. Kitteh's scopes on #799 name the red tests, the tests that must not change, and the audit fail conditions for each piece. The ones that guard the whole design:

- **Session and page apart:** with the Desk on project B and the session on A, the request carries A as its project and B as the Desk project, and a write to B is refused.
- **Navigation never switches the session:** navigating to a project keeps the thread id.
- **Opening a job never moves the Desk**, and marks the job's session as being viewed.
- **One note host:** `note_editor` is drawn only by `DeskNote`, and no editor remains inside the board (BUILT, #917).
- **The board does not reload on a tab switch**, and a data change patches the card in place (the board has no open editor since #917; the open note's own survival is DeskNote's, #916). A tab switch calls `listNotesForKanban` zero more times, never shows "Loading tasks...", and keeps the columns' DOM nodes (`KanbanBoard.folderTabs.test.ts`: "a tab switch calls listNotesForKanban zero more times", "a tab switch with no note open keeps the columns' DOM node", and "a canvasState write that only changes folderId does not re-run the load").
- **No timers in navigation paths.** The scroll restore and the subtask highlight wait for events (the cards loaded, the list loaded, `animationend`), never a delay (BUILT, #915, #919; `KanbanBoard.scrollReturn.test.ts`, `ChecklistNodeView.highlight.test.ts`, `DueTodayNodeView.highlight.test.ts`, `NotificationPanel.subtaskHighlight.test.ts`, and the c65 real-engine tests).
- **The view lists agree** across Rust and TypeScript, with an injection proof.
- **Nothing opens the old folder view (BUILT, #918).** No non-test file writes `view: 'notes_browser'` or dispatches `pane-select-note`; `notes_browser` is in neither `USER_REACHABLE_VIEWS` nor `RENDERED_CANVAS_VIEWS`, so a stray agent payload naming it is a visible error; the quick switcher has no timer; right-click "Open" lands on the board with no note open (`CanvasRenderer.noFolderViewCallers.test.ts`, `canvas.showViewParity.test.ts`, `navigationDispatch.test.ts`, `quickSwitcherOpen.test.ts`, `page.quickSwitcher-direct.test.ts`, `Sidebar.noFolders.test.ts`).
- **The old folder view is gone (BUILT, #920 and #1121).** `noFolderView.sourceScan.test.ts` (tests 1 to 9: no component, view id, store, listener, event, shortcut, or capital-N "Notebook" word is left in `src`, and the deleted files do not exist), `KanbanBoard.noBackArrow.test.ts` (tests 10 and 12 to 15: no back arrow; the header dot's colour source, its no-category and loading states, its live update, and its accessible name), and the c65 real-engine tests named "#1121" (test 11: the dot and the name lead the header at 700, 800, 1000, and 1400 wide and at the tier edges, measured). The deleted view's tests are gone on purpose; the board and All Tasks keep their own.
- **Never silent:** every view request ends in a concrete action or a visible message.
- **The chat is never drawn over the Desk**, and Jobs is never an overlay.
- **Layout and motion** are proven by Matt's live check, since jsdom has no layout: the pinned and unpinned menu, a narrow window, sides swapped, Jobs open, and reduced motion on.

## 42.17 Build order

One pull request each, after this docs PR merges. Each piece gets Kitteh's scope on #799 and Matt's go before it starts. One kind of work per piece. The list and its ordering constraints are Kitteh's v3.2 scope on #799.

1. This section, ADR-0072, the design file, and the cross-references (docs only).
2. The chat keys off its session's project.
3. Home session context from the Desk, and the refusal wording.
4. The Desk changes, the session does not.
5. The Desk stamp on the message row (migration).
6. Write the stamp, and Save to Memory by message.
7. The grouped session list (backend).
8. The session group store.
9. Opening a job switches only the chat.
10. The session switcher.
11. The New session group picker.
12. Retire `navigate_calendar`, `navigate_kanban`, and `set_filter` (BUILT, #907).
13. Remove the Calendar page (BUILT, #908).
14. Agent navigation lands on the board and the note view (BUILT, #909).
15. Board folder tabs, with "More" (BUILT, #910).
16. New cards go into the selected folder (BUILT, #911).
17. Folders leave the left menu; folder create, rename, and delete move to the board's tab row (#912). Part 1, the "+" and the tab menu, is BUILT; Part 2, removing folders from the left menu, is BUILT (#912).
18. The gear in the board header (BUILT, #913).
19. `DeskNote` draws the note view, with the Board control (BUILT, #916).
20. The board opens cards on the Desk, and its side panel goes (BUILT, #917).
21. "Move to…" on board cards (BUILT, #914).
22. Re-route the remaining callers of the old folder view (BUILT, #918).
23. Subtask highlight without a timer (BUILT, #919).
24. Delete the old folder view (BUILT, #920), and the board header's dead back arrow (BUILT, #1121).
25. The due-today tool.
26. The Desk view list.
27. Layout: sides, one divider, snap, and minimums.
28. The chat-side setting.
29. The Jobs store, menu item, and badge.
30. The Jobs column pushes, on any page.
31. The due-today view.
32. History chips.

Added by Matt's rulings after that scope, to be scoped by Kitteh with their neighbors: the board's scroll position (after 20; BUILT, #915), the trashed-while-open behavior (with 19), and opening a job from Settings or with the chat folded (with 9 and 27).

Later, tracked in the same milestone: Desk zoom (#890), and a list view (#894).

## 42.18 Rulings (Matt)

Recorded on #799: the issue body (Dec 10), the Dec 12 rulings comment, and the ruling lists at the top of Kitteh's v3, v3.1, and v3.2 scopes. Rulings made after v3.2 was posted, all Dec 12:

1. A new note made while a note fills the Desk starts in the default folder, and the Folder pill moves it.
2. The board returns to its scroll position (from a card: BUILT, #915; from the gear: BUILT, #1123; Dec 18: only through "Board").
3. Escape does nothing new on an open note.
4. All Tasks keeps its own side editor this sprint.
5. A note trashed elsewhere while open closes to its board, with a short message.
6. Launch never reopens a job session.
7. Opening a job unfolds a folded chat, and from Settings it closes Settings and shows Home.
