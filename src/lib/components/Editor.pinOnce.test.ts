/**
 * Editor.pinOnce.test.ts: #1225, the note's "..." menu lists "Pin note" once.
 *
 * The narrow editor adds a Formatting group to the menu. That group had its own Pin note, beside
 * the one the menu always has. Mounts the real Editor. jsdom has no layout, so the toolbar's
 * widths are given and the Editor's own ResizeObserver callback decides narrow or wide from them.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, cleanup, fireEvent, waitFor } from '@testing-library/svelte/svelte5';
import Editor from './Editor.svelte';
import type { NoteMeta } from '$lib/types';

// vitest-setup.ts replaces globalThis.window with a plain object; bind the real jsdom globals
// through (the same polyfill as Editor.mount-no-dirty.test.ts).
const win = globalThis.window as any;
for (const name of ['addEventListener', 'removeEventListener', 'dispatchEvent'] as const) {
  if (typeof win[name] !== 'function') win[name] = (globalThis as any)[name].bind(globalThis);
}
win.DOMParser ??= DOMParser;
win.setTimeout ??= setTimeout;
win.clearTimeout ??= clearTimeout;
win.document ??= document;

const observers: Array<{ callback: () => void; targets: Element[] }> = [];
class FakeResizeObserver {
  private entry: { callback: () => void; targets: Element[] };
  constructor(callback: () => void) {
    this.entry = { callback, targets: [] };
    observers.push(this.entry);
  }
  observe(el: Element) { this.entry.targets.push(el); }
  unobserve() {}
  disconnect() { this.entry.targets = []; }
}

vi.mock('$lib/api', () => ({
  saveNote: vi.fn().mockResolvedValue({}),
  resolveAttachmentSrc: vi.fn().mockResolvedValue('asset://x'),
  listTasksByNote: vi.fn().mockResolvedValue([]),
  getBacklinks: vi.fn().mockResolvedValue([]),
  fetchLinkPreview: vi.fn().mockResolvedValue(null),
  getCachedLinkPreview: vi.fn().mockResolvedValue(null),
  readNote: vi.fn().mockResolvedValue(null),
  rebuildNoteLinks: vi.fn().mockResolvedValue(undefined),
  listFolders: vi.fn().mockResolvedValue([]),
}));

const meta: NoteMeta = {
  id: 'note-pin', title: 'A note', notebook: 'Notes', slug: 'a-note',
  created_at: '2026-01-01T00:00:00Z', updated_at: '2026-01-01T00:00:00Z', preview: '',
};

let savedResizeObserver: unknown;
beforeEach(() => {
  savedResizeObserver = (globalThis as any).ResizeObserver;
  (globalThis as any).ResizeObserver = FakeResizeObserver;
  win.ResizeObserver = FakeResizeObserver;
  observers.length = 0;
});
afterEach(() => {
  cleanup();
  (globalThis as any).ResizeObserver = savedResizeObserver;
  win.ResizeObserver = savedResizeObserver;
});

/** The menu's item names, with the editor's toolbar given `contentWidth` of content in a 400px box. */
async function menuItems(contentWidth: number): Promise<string[]> {
  const { container } = render(Editor, { props: { content: 'Text', title: 'A note', slug: 'a-note', noteId: 'note-pin', noteMeta: meta, currentProject: 'Notes' } });
  const toolbar = await waitFor(() => {
    const el = container.querySelector('.editor-toolbar');
    expect(el).toBeTruthy();
    return el as HTMLElement;
  });
  Object.defineProperty(toolbar, 'clientWidth', { configurable: true, value: 400 });
  Object.defineProperty(toolbar, 'scrollWidth', { configurable: true, value: contentWidth });
  const mine = observers.filter((o) => o.targets.includes(toolbar));
  expect(mine.length, 'the Editor watches its toolbar').toBeGreaterThan(0);
  mine.forEach((o) => o.callback());
  await fireEvent.click(container.querySelector('.tpl-more-btn')!);
  return Array.from(container.querySelectorAll('.tpl-menu [role="menuitem"]')).map((el) => (el.textContent ?? '').trim());
}

describe('#1225 Pin note appears once, narrow and wide', () => {
  it('#1225 Pin note appears once, narrow: the Formatting group is there, with no Pin note of its own', async () => {
    const items = await menuItems(520);
    expect(items, 'narrow: the Formatting group shows').toContain('Checklist');
    expect(items.filter((t) => t === 'Pin note')).toEqual(['Pin note']);
  });

  it('#1225 Pin note appears once, wide: no Formatting group', async () => {
    const items = await menuItems(300);
    expect(items, 'wide: no Formatting group').not.toContain('Checklist');
    expect(items.filter((t) => t === 'Pin note')).toEqual(['Pin note']);
  });
});
