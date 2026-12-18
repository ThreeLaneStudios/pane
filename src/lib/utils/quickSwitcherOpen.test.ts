/**
 * #918: picking a note in the quick switcher (Cmd+K) opens it on the Desk
 * with one direct navigateTo to note_editor. No timer, no event, no project
 * lookup by name: navigateTo resolves the project from the note id.
 *
 * The tests call the real openNoteFromSwitcher (the #2995 lesson).
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { openNoteFromSwitcher } from './quickSwitcherOpen';
import { navigateTo } from '$lib/services/navigation';
import type { NoteMeta } from '$lib/types';

vi.mock('$lib/services/navigation', () => ({
  navigateTo: vi.fn().mockResolvedValue(undefined),
}));
const navigate = navigateTo as unknown as ReturnType<typeof vi.fn>;

const note = (over: Record<string, unknown> = {}): NoteMeta =>
  ({ id: 'n-1', slug: 'n-1', title: 'A note', project_id: 'p-1', ...over }) as any;

beforeEach(() => {
  navigate.mockReset();
  navigate.mockResolvedValue(undefined);
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('#918 openNoteFromSwitcher', () => {
  it('1: picking a result calls navigateTo once with note_editor and the note id', async () => {
    await openNoteFromSwitcher(note());
    expect(navigate).toHaveBeenCalledTimes(1);
    expect(navigate.mock.calls[0][0]).toMatchObject({ view: 'note_editor', noteId: 'n-1' });
  });

  it('2: no timer stands in and no pane-select-note event is sent', async () => {
    vi.useFakeTimers();
    const sent = vi.spyOn(window, 'dispatchEvent');
    await openNoteFromSwitcher(note());
    // paired with the success: the open really happened, so zero timers is not vacuous
    expect(navigate).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(0);
    const types = sent.mock.calls.map((c) => (c[0] as Event).type);
    expect(types).not.toContain('pane-select-note');
  });

  it('3: a result with no project fields (a search hit) still opens: the note id, no projectId', async () => {
    await openNoteFromSwitcher(note({ project_id: '', id: 'hit-1', slug: 'hit-1', notebook: 'Some name' }));
    expect(navigate).toHaveBeenCalledTimes(1);
    const arg = navigate.mock.calls[0][0];
    expect(arg).toMatchObject({ view: 'note_editor', noteId: 'hit-1' });
    expect(arg).not.toHaveProperty('projectId');
  });

  it('4: a result with a project id passes it through', async () => {
    await openNoteFromSwitcher(note({ project_id: 'p-9' }));
    expect(navigate).toHaveBeenCalledTimes(1);
    expect(navigate.mock.calls[0][0]).toEqual({ view: 'note_editor', noteId: 'n-1', projectId: 'p-9' });
  });

  it('5: a rejected navigateTo is logged with the [QUICK-SWITCHER] prefix and does not throw', async () => {
    const err = vi.spyOn(console, 'error').mockImplementation(() => {});
    navigate.mockRejectedValue(new Error('boom'));
    await expect(openNoteFromSwitcher(note())).resolves.toBeUndefined();
    expect(navigate).toHaveBeenCalledTimes(1);
    expect(err.mock.calls.some((c) => String(c[0]).startsWith('[QUICK-SWITCHER]'))).toBe(true);
  });

  it('falls back to the slug when the id is empty', async () => {
    await openNoteFromSwitcher(note({ id: '', slug: 'the-slug' }));
    expect(navigate).toHaveBeenCalledTimes(1);
    expect(navigate.mock.calls[0][0]).toMatchObject({ noteId: 'the-slug' });
  });
});
