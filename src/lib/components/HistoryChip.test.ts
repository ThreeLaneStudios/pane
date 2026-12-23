/**
 * HistoryChip.test.ts: #924 (Part of #799), spec `docs/spec/home-views.md` §42.14.
 * Mounts the real chip and drives it through its states and clicks.
 */
import { describe, it, expect, vi, beforeAll, beforeEach } from 'vitest';
import { render, fireEvent, waitFor } from '@testing-library/svelte/svelte5';
import HistoryChip from './HistoryChip.svelte';
import { projects } from '$lib/stores/app';
import { canvasState } from '$lib/stores/canvas';
import { _resetHistoryChipCachesForTest, readOffers, readOpened } from '$lib/utils/historyChip';

const { invokeMock } = vi.hoisted(() => ({ invokeMock: vi.fn() }));
vi.mock('@tauri-apps/api/core', () => ({ invoke: invokeMock }));
vi.mock('@tauri-apps/api/event', () => ({ listen: vi.fn().mockResolvedValue(() => {}) }));

// vitest-setup.ts's `window` is a stub: bind its events to the real globalThis, as other suites here do.
beforeAll(() => {
  const win = globalThis.window as any;
  win.addEventListener ??= globalThis.addEventListener.bind(globalThis);
  win.removeEventListener ??= globalThis.removeEventListener.bind(globalThis);
  win.document ??= globalThis.document;
});

const PROJECTS = [
  { id: 'p-1', name: 'Alpha', parent_id: null, category: 'Work' },
  { id: 'p-2', name: 'Beta', parent_id: null },
] as any[];

let note: any;
let listed: any[];

beforeEach(() => {
  globalThis.ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} } as any;
  _resetHistoryChipCachesForTest();
  note = { id: 'n-1', title: 'Plan', project_id: 'p-1', folder_id: null, deleted_at: null, note_type: null };
  listed = PROJECTS;
  invokeMock.mockReset();
  invokeMock.mockImplementation(async (cmd: string) => {
    if (cmd === 'get_note_ref') {
      if (note instanceof Error) throw note.message;
      return note;
    }
    if (cmd === 'get_projects') return listed;
    if (cmd === 'list_categories') return [{ category: 'Work', color: '#3366cc' }];
    return null;
  });
  projects.set(PROJECTS);
  canvasState.set({ view: 'home', data: {}, context: {} });
});

const BOARD = { view: 'kanban', project_id: 'p-1' };
const NOTE = { note_id: 'n-1', project_id: 'p-1', note_title: 'Saved' };

function mount(opened: Record<string, unknown>) {
  const onOpen = vi.fn();
  const target = readOpened(JSON.stringify([{ name: 't', params: {}, opened }]))!;
  const r = render(HistoryChip, { chip: target, onOpen });
  const chip = () => r.container.querySelector('button.history-chip') as HTMLButtonElement;
  const status = () => r.container.querySelector('.history-chip__status')!.textContent?.trim();
  const label = () => r.container.querySelector('.history-chip__label')!.textContent?.trim();
  return { ...r, onOpen, chip, status, label };
}

/** The same control for a target that was not shown: the call is saved with `offered`. */
function mountOffer(offered: Record<string, unknown>) {
  const onOpen = vi.fn();
  const target = readOffers(JSON.stringify([{ name: 't', params: {}, offered }]))[0];
  const r = render(HistoryChip, { chip: target, offered: true, onOpen });
  return { ...r, onOpen, chip: () => r.container.querySelector('button.history-chip') as HTMLButtonElement };
}

const changed = (entity_id: string, entity_type: string, reason: string) =>
  globalThis.dispatchEvent(new CustomEvent('pane-data-changed', { detail: { entity_id, entity_type, reason, origin_tag: 't' } }));

describe('#924 the chip', () => {
  it('is a button named "<label>, <status>", with no role=status while open', async () => {
    const c = mount(BOARD);
    expect(c.chip().getAttribute('type')).toBe('button');
    expect(c.chip().getAttribute('aria-label')).toBe('Alpha, Open');
    expect(c.chip().hasAttribute('aria-current')).toBe(false);
    expect(c.chip().hasAttribute('aria-disabled')).toBe(false);
    expect(c.container.querySelector('[role="status"]')).toBeNull();
  });

  it('shows the category dot once loaded, holding its space before; a page chip has none', async () => {
    const c = mount(BOARD);
    const dot = c.container.querySelector('.history-chip__dot') as HTMLElement;
    expect(dot.classList.contains('history-chip__dot--pending')).toBe(true);
    await waitFor(() => expect(dot.classList.contains('history-chip__dot--pending')).toBe(false));
    expect(dot.style.backgroundColor).not.toBe('');
    const page = mount({ view: 'trash' });
    expect(page.container.querySelector('.history-chip__dot')).toBeNull();
  });

  it('a project with no category gets the grey dot', async () => {
    const c = mount({ view: 'kanban', project_id: 'p-2' });
    await waitFor(() => expect(c.container.querySelector('.history-chip__dot--none')).not.toBeNull());
  });

  it('Showing follows the Desk, and clicking it does nothing', async () => {
    const c = mount(BOARD);
    canvasState.set({ view: 'kanban', data: {}, context: { projectId: 'p-1' } });
    await waitFor(() => expect(c.status()).toBe('Showing'));
    expect(c.chip().getAttribute('aria-current')).toBe('true');
    await fireEvent.click(c.chip());
    await Promise.resolve();
    expect(c.onOpen).not.toHaveBeenCalled();
    canvasState.set({ view: 'home', data: {}, context: {} });
    await waitFor(() => expect(c.status()).toBe('Open'));
  });

  it('an open chip click sends the live target once and keeps focus', async () => {
    const c = mount(BOARD);
    await fireEvent.click(c.chip());
    await waitFor(() => expect(c.onOpen).toHaveBeenCalledTimes(1));
    expect(c.onOpen.mock.calls[0][0]).toEqual({ view: 'kanban', project_id: 'p-1', project_name: 'Alpha' });
    expect(document.activeElement).toBe(c.chip());
  });

  it('a note chip takes the live title and opens a moved note where it is now', async () => {
    const c = mount(NOTE);
    await waitFor(() => expect(c.label()).toBe('Plan'));
    note = { ...note, project_id: 'p-2' };
    await fireEvent.click(c.chip());
    await waitFor(() => expect(c.onOpen).toHaveBeenCalledTimes(1));
    expect(c.onOpen.mock.calls[0][0]).toMatchObject({ note_id: 'n-1', project_id: 'p-2', project_name: 'Beta' });
  });

  it('asks only get_note_ref, never the full note read, on draw and on click (#1183)', async () => {
    const c = mount(NOTE);
    await waitFor(() => expect(c.label()).toBe('Plan'));
    await fireEvent.click(c.chip());
    await waitFor(() => expect(c.onOpen).toHaveBeenCalledTimes(1));
    const asked = invokeMock.mock.calls.map((x) => x[0]);
    expect(asked).toContain('get_note_ref');
    expect(asked).not.toContain('get_note');
  });

  it('a deleted note is gone on first draw: dimmed, aria-disabled, not disabled, inert, focus kept', async () => {
    note = new Error('Note not found');
    const c = mount(NOTE);
    await waitFor(() => expect(c.status()).toBe('No longer available'));
    expect(c.label()).toBe('Saved');
    expect(c.chip().classList.contains('history-chip--gone')).toBe(true);
    expect(c.chip().getAttribute('aria-disabled')).toBe('true');
    expect(c.chip().disabled).toBe(false);
    expect(c.container.querySelector('[role="status"]')?.textContent?.trim()).toBe('No longer available');
    await fireEvent.click(c.chip());
    await Promise.resolve();
    expect(c.onOpen).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(c.chip());
  });

  it('a note deleted since the draw is caught by the check on click', async () => {
    const c = mount(NOTE);
    await waitFor(() => expect(c.label()).toBe('Plan'));
    note = { ...note, deleted_at: '2026-12-01' };
    await fireEvent.click(c.chip());
    await waitFor(() => expect(c.status()).toBe('No longer available'));
    expect(c.onOpen).not.toHaveBeenCalled();
  });

  it('a data change naming the note updates it, deleted and restored', async () => {
    const c = mount(NOTE);
    await waitFor(() => expect(c.label()).toBe('Plan'));
    note = { ...note, title: 'Renamed' };
    changed('n-1', 'note', 'edited');
    await waitFor(() => expect(c.label()).toBe('Renamed'));
    note = new Error('Note not found');
    changed('n-1', 'note', 'deleted');
    await waitFor(() => expect(c.status()).toBe('No longer available'));
    note = { id: 'n-1', title: 'Back', project_id: 'p-1', deleted_at: null };
    changed('n-1', 'note', 'created');
    await waitFor(() => expect(c.status()).toBe('Open'));
  });

  it('a change naming another note asks nothing', async () => {
    const c = mount(NOTE);
    await waitFor(() => expect(c.label()).toBe('Plan'));
    const before = invokeMock.mock.calls.filter((x) => x[0] === 'get_note_ref').length;
    changed('n-9', 'note', 'edited');
    await Promise.resolve();
    expect(invokeMock.mock.calls.filter((x) => x[0] === 'get_note_ref').length).toBe(before);
  });

  it('any other lookup failure stays Open and the click still tries', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    note = new Error('Failed to query note: database is locked');
    const c = mount(NOTE);
    await waitFor(() => expect(invokeMock).toHaveBeenCalledWith('get_note_ref', { noteId: 'n-1' }));
    await fireEvent.click(c.chip());
    await waitFor(() => expect(c.onOpen).toHaveBeenCalledTimes(1));
    expect(c.status()).toBe('Open');
    expect(c.onOpen.mock.calls[0][0]).toMatchObject({ note_id: 'n-1', project_id: 'p-1' });
    expect(warn).toHaveBeenCalled();
    warn.mockRestore();
  });

  it('a board whose project leaves the store is gone, and comes back with it', async () => {
    const c = mount(BOARD);
    expect(c.status()).toBe('Open');
    projects.set(PROJECTS.slice(1));
    await waitFor(() => expect(c.status()).toBe('No longer available'));
    projects.set(PROJECTS);
    await waitFor(() => expect(c.status()).toBe('Open'));
  });

  it('a project missing from a fresh list is caught on click (settings too)', async () => {
    for (const opened of [BOARD, { view: 'project_config', project_id: 'p-1' }]) {
      const c = mount(opened);
      listed = [];
      await fireEvent.click(c.chip());
      await waitFor(() => expect(c.status()).toBe('No longer available'));
      expect(c.onOpen).not.toHaveBeenCalled();
      c.unmount();
      listed = PROJECTS;
    }
  });

  it('an empty store is not proof of anything', () => {
    projects.set([]);
    expect(mount(BOARD).status()).toBe('Open');
  });

  it('due and page chips are never gone', async () => {
    projects.set([]);
    for (const opened of [{ view: 'due_today', date: '2026-12-12' }, { view: 'all_tasks' }]) {
      const c = mount(opened);
      await fireEvent.click(c.chip());
      await waitFor(() => expect(c.onOpen).toHaveBeenCalledTimes(1));
      expect(c.status()).toBe('Open');
      c.unmount();
    }
  });
});

describe('#924 "Due today" follows the calendar day', () => {
  it('a chip drawn before midnight stops saying "today" after it, and still opens its own date', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
    try {
      vi.setSystemTime(new Date(2026, 11, 12, 23, 59, 59));
      const c = mount({ view: 'due_today', date: '2026-12-12' });
      expect(c.label()).toBe('Due today › Saturday, December 12');

      await vi.advanceTimersByTimeAsync(2000);

      expect(c.label()).toBe('Due › Saturday, December 12');
      await fireEvent.click(c.chip());
      expect(c.onOpen.mock.calls[0][0]).toMatchObject({ date: '2026-12-12' });
      c.unmount();
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('#1215 an offer', () => {
  const OFFER_NOTE = { ...NOTE, project_name: 'Alpha' };
  const settled = (chip: () => HTMLButtonElement) =>
    waitFor(() => expect(chip().querySelector('.history-chip__dot--pending')).toBeNull());

  it('#1215 an offer reads "Open <project>", with no status, the project\'s dot, and an arrow', async () => {
    const { chip } = mountOffer(OFFER_NOTE);
    await settled(chip);
    expect(chip().textContent?.trim()).toBe('Open Alpha');
    expect(chip().getAttribute('aria-label')).toBe('Open Alpha');
    expect(chip().querySelector('.history-chip__status')).toBeNull();
    expect(chip().querySelector('.history-chip__icon')).toBeNull();
    expect((chip().querySelector('.history-chip__dot') as HTMLElement).style.backgroundColor).toBe('rgb(51, 102, 204)');
    expect(chip().querySelector('.history-chip__arrow')).not.toBeNull();
  });

  it('never reads Showing, and pressing it sends the item that was asked for', async () => {
    canvasState.set({ view: 'note_editor', data: {}, context: { projectId: 'p-1', noteId: 'n-1' } } as any);
    const { chip, onOpen } = mountOffer(OFFER_NOTE);
    await settled(chip);
    expect(chip().textContent).not.toContain('Showing');
    await fireEvent.click(chip());
    await waitFor(() => expect(onOpen).toHaveBeenCalledTimes(1));
    expect(onOpen.mock.calls[0][0]).toMatchObject({ note_id: 'n-1', project_id: 'p-1' });
  });

  it('Home: "Go to Home", Home\'s dot, and it is never gone', async () => {
    const { chip, onOpen } = mountOffer({ view: 'home' });
    expect(chip().textContent?.trim()).toBe('Go to Home');
    expect(chip().querySelector('.history-chip__dot--home')).not.toBeNull();
    projects.set([PROJECTS[1]]);
    await fireEvent.click(chip());
    await waitFor(() => expect(onOpen).toHaveBeenCalledWith({ view: 'home' }));
  });

  const gone = async (chip: () => HTMLButtonElement, onOpen: ReturnType<typeof vi.fn>) => {
    await waitFor(() => expect(chip().querySelector('.history-chip__status')?.textContent?.trim()).toBe('No longer available'));
    expect(chip().getAttribute('aria-disabled')).toBe('true');
    expect(chip().querySelector('.history-chip__arrow')).toBeNull();
    await fireEvent.click(chip());
    expect(onOpen).not.toHaveBeenCalled();
  };

  it('a deleted note reads "No longer available" and does nothing', async () => {
    note = new Error('Note not found');
    const { chip, onOpen } = mountOffer(OFFER_NOTE);
    await gone(chip, onOpen);
  });

  it('a deleted project does too, for its board and for a note in it', async () => {
    projects.set([PROJECTS[1]]);
    for (const offered of [{ ...BOARD, project_name: 'Alpha' }, OFFER_NOTE]) {
      const { chip, onOpen, unmount } = mountOffer(offered);
      await gone(chip, onOpen);
      expect(chip().querySelector('.history-chip__label')?.textContent).toBe('Open Alpha');
      unmount();
    }
  });

  it('a note whose project is missing from a fresh list is caught on click', async () => {
    listed = [PROJECTS[1]];
    const { chip, onOpen } = mountOffer(OFFER_NOTE);
    await settled(chip);
    await fireEvent.click(chip());
    await gone(chip, onOpen);
  });
});
