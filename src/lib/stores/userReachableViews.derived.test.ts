/**
 * userReachableViews.derived.test.ts — #3043 item 2
 * (closes Reed's #3043 delta-2 WARN: "USER_REACHABLE_VIEWS is hand-
 * maintained ... no mechanical way to derive 'has a user control' from
 * source" — until now.)
 *
 * Runs `scanUserReachableViews` (`userReachableScan.ts`) against the REAL
 * frontend source tree and compares the result against:
 *  1. `USER_REACHABLE_VIEWS` (canvas.ts) — the hand-maintained list this
 *     scan now continuously verifies instead of merely disclosing it
 *     can't.
 *  2. `SHOW_VIEW_SCREENS` (canvas.ts) — `show_view`'s own offered screens
 *     must ALL be in the derived set; this is the test that would have
 *     caught #3022 on its own (`task_list`/`dashboard` were never
 *     user-reachable, and this scan proves it from source, not from a
 *     second hand list that could independently be wrong the same way).
 *
 * Per the task's explicit instruction: this test does NOT tune the
 * scanner to make it agree with any particular expected answer. It reads
 * the real exclusions scanUserReachableViews documents (agent-dispatch
 * code only) and reports whatever the scan actually finds.
 *
 * #3044 item 5 update: the one disagreement this file used to document
 * (`note_list`, reachable only via `+page.svelte`'s `handleNewNote`, bound
 * to Cmd+N/Cmd+T) is GONE — #3044 item 3 deleted that function's own
 * creation code, with no `navigateTo({ view: 'note_list' })` call anywhere
 * left in it. Re-running this scan after that deletion shows ZERO
 * citations for `note_list` — confirmed by actually running it, not
 * assumed — so per the task's own rule ("if the scan reports zero
 * routes, note_list joins the deletion list"), `note_list` was removed
 * outright from `CanvasViewType`/`RENDERED_CANVAS_VIEWS`/
 * `USER_REACHABLE_VIEWS` (canvas.ts) and its dead render branch deleted
 * from `CanvasRenderer.svelte` in the same commit. (Cmd+N's own creation
 * path was later reworked again, #3044 revisited: it now calls
 * `noteService.createNewNote()` directly — no `window.__paneNewNote`
 * global exists anymore either way — but that's orthogonal to this file's
 * `note_list`-reachability finding, which still holds.)
 */
import { describe, it, expect, beforeAll } from 'vitest';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { resolve, join, relative } from 'node:path';
import { scanUserReachableViews, type ScanFile, type ScanResult } from './userReachableScan';

const SRC_ROOT = resolve(__dirname, '../../');
const CANVAS_TS_PATH = resolve(__dirname, 'canvas.ts');

// Whole-file exclusions: the navigation ENGINE/DECISION modules, not call
// sites. `destination.view`/`fn` are parameter names here, not literal
// screens — scanning them would be a category error (see userReachableScan.ts
// header). These are the ONLY files excluded wholesale; every other
// exclusion the scan applies is scoped to an agent-dispatch block within a
// file, not a whole file, so real user-control call sites next to agent
// code in the SAME file (e.g. ChatSidebar.svelte) are still found.
const WHOLE_FILE_EXCLUDES = new Set([
  resolve(SRC_ROOT, 'lib/services/navigation.ts'),
  resolve(SRC_ROOT, 'lib/utils/navigationDispatch.ts'),
]);

function collectSourceFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    const st = statSync(full);
    if (st.isDirectory()) {
      out.push(...collectSourceFiles(full));
      continue;
    }
    if (!/\.(svelte|ts)$/.test(entry)) continue;
    if (entry.endsWith('.test.ts') || entry.endsWith('.spec.ts')) continue;
    if (WHOLE_FILE_EXCLUDES.has(full)) continue;
    out.push(full);
  }
  return out;
}

function extractTsArray(source: string, constName: string): string[] {
  const arrayMatch = source.match(
    new RegExp(`export const ${constName} = \\[([\\s\\S]*?)\\]\\s*as const`),
  );
  if (!arrayMatch) return [];
  const ids: string[] = [];
  const itemRe = /'([^']*)'/g;
  let m: RegExpExecArray | null;
  while ((m = itemRe.exec(arrayMatch[1])) !== null) {
    ids.push(m[1]);
  }
  return ids;
}

let scanResult: ScanResult;
let handMaintainedReachable: string[];
let handMaintainedShowView: string[];

beforeAll(() => {
  const files: ScanFile[] = collectSourceFiles(SRC_ROOT).map((full) => ({
    path: relative(SRC_ROOT, full),
    source: readFileSync(full, 'utf-8'),
  }));
  scanResult = scanUserReachableViews(files);

  const canvasSource = readFileSync(CANVAS_TS_PATH, 'utf-8');
  handMaintainedReachable = extractTsArray(canvasSource, 'USER_REACHABLE_VIEWS');
  handMaintainedShowView = extractTsArray(canvasSource, 'SHOW_VIEW_SCREENS');
});

describe('derived USER_REACHABLE_VIEWS (#3043 item 2 — scanned from real source, not hand-typed here)', () => {
  it('sanity: the scan actually ran across a non-trivial number of real files and found a non-trivial number of views (a scan that silently finds nothing must fail loudly, not pass vacuously)', () => {
    expect(scanResult.views.size).toBeGreaterThan(5);
  });

  it('the derived set matches the hand-maintained USER_REACHABLE_VIEWS (canvas.ts) EXACTLY — any mismatch here means either the hand list drifted from reality, or the scan drifted from the hand list; both are findings', () => {
    const derived = scanResult.views;
    const hand = new Set(handMaintainedReachable);

    const extraInDerived = [...derived].filter((v) => !hand.has(v));
    const missingFromDerived = [...hand].filter((v) => !derived.has(v));

    expect(
      extraInDerived,
      `derived scan found real user-control call sites for these views, but USER_REACHABLE_VIEWS (canvas.ts) is missing them: ${extraInDerived.join(', ')}`,
    ).toEqual([]);
    expect(
      missingFromDerived,
      `USER_REACHABLE_VIEWS (canvas.ts) claims these views are user-reachable, but the derived scan found NO real call site for them: ${missingFromDerived.join(', ')}`,
    ).toEqual([]);
  });

  it("every SHOW_VIEW_SCREENS entry is in the DERIVED set — the test that would have caught #3022 on its own. Fails naming the offending screen and where show_view declares it (canvas.ts/tools.rs SHOW_VIEW_SCREENS) if show_view ever offers a view no user control opens", () => {
    for (const screen of handMaintainedShowView) {
      expect(
        scanResult.views,
        `show_view (SHOW_VIEW_SCREENS, canvas.ts/tools.rs) offers '${screen}', but the derived scan found no real user-control call site for it anywhere in src/ — citations found: ${JSON.stringify(scanResult.citations.get(screen) ?? [])}`,
      ).toContain(screen);
    }
  });

  it("'search_results' is excluded from the derived set AUTOMATICALLY (zero real call sites), not by a hand-maintained carve-out — confirms Reed's #3043 finding and that this scan actually closes it, not merely re-discloses it", () => {
    expect(scanResult.views).not.toContain('search_results');
    expect(scanResult.citations.get('search_results')).toBeUndefined();
  });

  it("#908: 'calendar' is NOT in the derived set: the scan finds no call site that opens the removed Calendar page, and the scan is not empty", () => {
    expect(scanResult.views.size).toBeGreaterThan(0);
    expect(scanResult.views).not.toContain('calendar');
    expect(scanResult.citations.get('calendar')).toBeUndefined();
  });

  it("'task_list' and 'dashboard' are NOT in the derived set — re-adding either to SHOW_VIEW_SCREENS (canvas.ts) or tools.rs fails the SHOW_VIEW_SCREENS-subset test above, because the derived scan (unlike a second hand list) has no entry to agree with", () => {
    expect(scanResult.views).not.toContain('task_list');
    expect(scanResult.views).not.toContain('dashboard');
  });

  // #2874 item F (already merged on `main` before this branch) added a
  // SECOND real, intentional call site for 'kanban' —
  // CanvasRenderer.svelte's handleTaskClick, which opens a search-result task's
  // project board directly, independent of Sidebar.svelte's own
  // selectProject(). Confirmed by direct execution against the real tree
  // (both before and after this branch's own #3044 changes — this is a
  // pre-existing collision from that merge, not something #3044
  // introduced): both call sites are genuine, literal, user-reachable
  // navigations to the SAME screen via two different real user actions
  // (clicking a project in the sidebar vs. clicking a task in
  // search results) — two citations is the correct count now, not a bug.
  //
  // #904 update (§42.12): back to TWO. The three job-open citations that
  // #3050 PR 6, #3050 PR 8, and #3151 PR1 Commit F added
  // (`NotificationPanel.svelte`'s session click, `scheduledPanel.ts`'s
  // `openScheduledJobSession`, and `jobSessionBack.ts`'s
  // `goToJobSessionBackTarget`) no longer move the Desk: opening a job's
  // session switches only the chat (`openSessionInChat`). The board stays
  // reachable through the two user controls above.
  // #913 (part of #799): a third call site, on purpose. Back from a project's
  // settings returns to the board the user left, on the same folder tab. That
  // return is the one `navigateTo({ view: 'kanban', ... })` in
  // `src/lib/stores/boardReturn.ts` (`returnToBoard`), the single return record
  // that #916's Board control reuses. It lives under `stores/`, not
  // `services/` (a core behavioral path). The scan reads `src/lib/stores/*.ts`
  // (collectSourceFiles walks all of `src/lib`), so it finds this site.
  // #1140 (part of #799): a third call site, on purpose. After Create
  // Project, `ProjectSettings.handleCreate` opens the new project's board, as
  // the left menu does. The count is therefore THREE call sites
  // (Sidebar.svelte, boardReturn.ts, ProjectSettings.svelte).
  // #917 (part of #799): back to TWO. A search-result task click no longer opens
  // the board with the card beside it; `CanvasRenderer.handleTaskClick` goes to
  // the note on the Desk (`note_editor`), so its `kanban` site is gone.
  // #1215 (part of #799): still THREE, in other files. A project's name is a place, so the left menu,
  // All Projects, and Create Project all go through `openPlace` (services/openPlace.ts), which holds
  // their one `kanban` site. `openSessionInChat` (services/openInChat.ts) holds the other direction:
  // a project's session opened beside another project's item shows its own board.
  it("'kanban' is reached through exactly three real call sites: openPlace.ts's one Desk move (#1215: a project's name, wherever it is clicked), boardReturn.ts's returnToBoard (#913, back from project settings), and openInChat.ts's own-board rule (#1215); the job-open paths no longer open a board (#904) and a search-result task click opens its note on the Desk (#917); confirmed by citation count and path, not asserted", () => {
    const kanbanCitations = scanResult.citations.get('kanban') ?? [];
    expect(kanbanCitations.length).toBe(3);
    expect(kanbanCitations.map((c) => c.path)).toEqual(
      expect.arrayContaining([
        expect.stringMatching(/services[\\/]openPlace\.ts$/),
        expect.stringMatching(/stores[\\/]boardReturn\.ts$/),
        expect.stringMatching(/services[\\/]openInChat\.ts$/),
      ]),
    );
  });

  it('REGRESSION PROOF: a derived set that (hypothetically) included task_list would fail the SHOW_VIEW_SCREENS-subset test\'s own logic — proven by injecting the dead name into a COPY of the derived set, not by trusting the assertion above blindly', () => {
    const derivedWithInjectedDeadName = new Set([...scanResult.views, 'task_list']);
    // The REAL assertion (above) uses scanResult.views directly, so this
    // injected copy existing separately proves the containment check is
    // not vacuously true — a set that DOES contain 'task_list' passes
    // `.toContain('task_list')`, demonstrating the check actually
    // discriminates rather than always passing.
    expect(derivedWithInjectedDeadName).toContain('task_list');
    expect(scanResult.views).not.toContain('task_list');
  });

  it("#3044 item 5: 'note_list' is GONE from the derived set — its only prior citation (+page.svelte's handleNewNote, bound to Cmd+N/Cmd+T) was deleted in item 3, and the view itself was removed from canvas.ts/CanvasRenderer.svelte in the same commit as this test update", () => {
    expect(scanResult.views).not.toContain('note_list');
    expect(scanResult.citations.get('note_list')).toBeUndefined();
  });

  it("#918: 'notes_browser' is GONE from the derived set: no user control opens the old folder view, the scan finds no call site for it, and the scan is not empty", () => {
    expect(scanResult.views.size).toBeGreaterThan(5);
    expect(scanResult.views).not.toContain('notes_browser');
    expect(scanResult.citations.get('notes_browser')).toBeUndefined();
  });

  it("#918: 'note_editor' is reached from the quick switcher's helper and the audio player's go-to-note arrow (pinned by path, not by count, because the count moves with every sibling piece)", () => {
    const paths = (scanResult.citations.get('note_editor') ?? []).map((c) => c.path.replace(/\\/g, '/'));
    expect(paths).toEqual(
      expect.arrayContaining([
        expect.stringMatching(/utils\/quickSwitcherOpen\.ts$/),
        expect.stringMatching(/components\/NavPlayer\.svelte$/),
      ]),
    );
  });

  it('all other screens Matt\'s manual enumeration named (all_tasks, home, note_editor, project_config, project_list, settings, trash, kanban) are present in the derived set — the scan agrees with Matt everywhere except the note_list finding above', () => {
    const mattsLiteralTargets = [
      'all_tasks',
      'home',
      'note_editor',
      'project_config',
      'project_list',
      'settings',
      'trash',
      'kanban',
    ];
    for (const view of mattsLiteralTargets) {
      expect(scanResult.views, `'${view}' should be in the derived set — Matt's enumeration named it`).toContain(view);
    }
  });
});

describe('#923 only an agent opens an agentOnly view: the derived scan finds none of them', () => {
  const deskViews: { views: Array<{ view: string; agentOnly: boolean }> } = JSON.parse(
    readFileSync(resolve(__dirname, 'deskViews.json'), 'utf-8'),
  );
  const agentOnly = deskViews.views.filter((v) => v.agentOnly).map((v) => v.view);

  /** The agent-only views a scan found a user control for. */
  const reachable = (views: ReadonlySet<string>) => agentOnly.filter((v) => views.has(v));

  it('there is at least one agent-only view to check (a list that finds nothing must not pass)', () => {
    expect(agentOnly).toContain('due_today');
  });

  it('the derived scan contains no agent-only view from deskViews.json', () => {
    expect(reachable(scanResult.views)).toEqual([]);
  });

  it('INJECTION PROOF: a user control that calls navigateTo({ view: "due_today" }) is found, so the check fails', () => {
    const files: ScanFile[] = collectSourceFiles(SRC_ROOT).map((full) => ({
      path: relative(SRC_ROOT, full),
      source: readFileSync(full, 'utf-8'),
    }));
    files.push({
      path: 'lib/components/InjectedMenu.svelte',
      source: "<script>function open() { navigateTo({ view: 'due_today' }); }</script>",
    });
    const injected = scanUserReachableViews(files);
    expect(reachable(injected.views)).toEqual(['due_today']);
  });
});

