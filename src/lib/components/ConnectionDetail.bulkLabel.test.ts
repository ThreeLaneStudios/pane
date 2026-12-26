/**
 * ConnectionDetail.bulkLabel.test.ts (#1220)
 *
 * Tick many tools and set their label together. The real component and the
 * real api layer run; only the Tauri `invoke` is mocked, by a small store
 * that behaves as the backend does (all or none).
 *
 * The safety rule under test: only a tool that is ticked and on screen is
 * written, and Pane asks first, naming every tool that would get a looser
 * label.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, fireEvent, cleanup } from '@testing-library/svelte/svelte5';
import ConnectionDetail from './ConnectionDetail.svelte';
import type { ConnectionToolRow } from '$lib/types';

const { invokeMock } = vi.hoisted(() => ({ invokeMock: vi.fn() }));
vi.mock('@tauri-apps/api/core', () => ({ invoke: invokeMock }));
vi.mock('@tauri-apps/api/event', () => ({
  listen: vi.fn().mockResolvedValue(() => {}),
  emit: vi.fn().mockResolvedValue(undefined),
}));

// ConfirmDialog listens for Escape on `window`, which vitest-setup.ts replaces
// with a plain object (same patch as ConfirmDialog.test.ts).
(globalThis.window as any).addEventListener = () => {};
(globalThis.window as any).removeEventListener = () => {};

const SUMMARY = {
  id: 'c1', name: 'Acme', slug: 'acme', url: 'https://mcp.acme.example', origin: 'https://mcp.acme.example',
  auth_type: 'none', enabled: true, status: 'connected', last_error: null, created_at: '2026-12-07 10:00:00',
  last_used_at: null, secret_name: null, tool_count: 0, changed_tool_count: 0, tool_list_unreadable: false, jobs_may_act: false,
};

const LABELS: Array<[string, string]> = [
  ['add_shelf', 'deletes'],
  ['count_shelves', 'reads'],
  ['listShelves', 'reads'],
  ['move_shelf', 'acts'],
  ['paint_shelf', 'deletes'],
  ['remove_shelf', 'deletes'],
  ['tidy_shelf', 'acts'],
  ['wipe_shelf', 'deletes'],
];

let tools: ConnectionToolRow[] = [];
let failure: string | null = null;

const writes = () => invokeMock.mock.calls.filter(([cmd]) => cmd === 'connection_set_tool_labels').map(([, args]) => args);
const text = (el: Element | null | undefined) => (el?.textContent ?? '').replace(/\s+/g, ' ').trim();

beforeEach(() => {
  failure = null;
  tools = LABELS.map(([remote_name, label]) => ({
    remote_name, pane_name: `acme__${remote_name}`, description: 'A tool', label, label_source: 'service', enabled: true, changed: false,
  }));
  invokeMock.mockReset().mockImplementation(async (cmd: string, args: any) => {
    if (cmd === 'connection_detail') return { summary: SUMMARY, tools: tools.map((t) => ({ ...t })), recent_activity: [] };
    if (cmd === 'connection_set_tool_labels') {
      if (failure) throw failure;
      tools = tools.map((t) => (args.paneNames.includes(t.pane_name) ? { ...t, label: args.label, label_source: 'user' } : t));
    }
    return null;
  });
});

afterEach(() => cleanup());

async function mount() {
  const view = render(ConnectionDetail, { props: { connectionId: 'c1', onBack: vi.fn() } });
  await view.findByTestId('tools-list');
  const row = (raw: string) => {
    const found = Array.from(view.container.querySelectorAll('.tool-row')).find((r) => text(r.querySelector('.tool-raw')) === raw);
    expect(found, `${raw} must be on screen`).toBeTruthy();
    return found as HTMLElement;
  };
  const box = (raw: string) => row(raw).querySelector('[data-testid="tool-select"]') as HTMLInputElement;
  return {
    view,
    row,
    box,
    dialog: () => view.container.querySelector('.confirm-modal') as HTMLElement | null,
    ticked: () => (view.queryAllByTestId('tool-select') as HTMLInputElement[]).filter((b) => b.checked).length,
    tick: async (...raws: string[]) => {
      for (const raw of raws) await fireEvent.click(box(raw));
    },
    set: (label: string) => fireEvent.click(view.getByTestId(`set-label-${label}`)),
  };
}

type Screen = Awaited<ReturnType<typeof mount>>;
const listed = (s: Screen) => Array.from(s.dialog()?.querySelectorAll('li') ?? []).map(text);
const button = (s: Screen, name: string) =>
  Array.from(s.dialog()!.querySelectorAll('button')).find((b) => text(b) === name) as HTMLButtonElement;

describe('ConnectionDetail: tick tools', () => {
  it('Select all shown ticks only the rows on screen, and only those are written', async () => {
    const s = await mount();
    expect(s.view.getAllByTestId('tool-select')).toHaveLength(6);
    await fireEvent.click(s.view.getByTestId('select-all-shown'));
    expect(s.ticked()).toBe(6);

    await s.set('deletes');
    await vi.waitFor(() => expect(writes()).toHaveLength(1));
    expect(writes()[0]).toEqual({ connectionId: 'c1', paneNames: LABELS.slice(0, 6).map(([n]) => `acme__${n}`), label: 'deletes' });
  });

  it('Select all shown follows the filter, and pressing it again clears', async () => {
    const s = await mount();
    await fireEvent.click(s.view.getByTestId('tool-quick-filter-acts'));
    const all = s.view.getByTestId('select-all-shown') as HTMLInputElement;
    await fireEvent.click(all);
    expect(s.box('move_shelf').checked && s.box('tidy_shelf').checked && all.checked).toBe(true);
    await fireEvent.click(all);
    expect(s.ticked()).toBe(0);
  });

  it.each<[string, (s: Screen) => Promise<unknown>]>([
    ['the filter', (s) => fireEvent.click(s.view.getByTestId('tool-quick-filter-deletes'))],
    ['the search', (s) => fireEvent.input(s.view.getByTestId('tool-filter-input'), { target: { value: 'shelf' } })],
  ])('changing %s clears the ticks, also after it is changed back', async (_what, change) => {
    const s = await mount();
    await s.tick('add_shelf', 'paint_shelf');
    expect(s.ticked()).toBe(2);
    await change(s);
    expect(s.box('add_shelf').checked).toBe(false);
    expect(s.ticked()).toBe(0);
    await fireEvent.click(s.view.getByTestId('tool-quick-filter-all'));
    await fireEvent.input(s.view.getByTestId('tool-filter-input'), { target: { value: '' } });
    expect(s.ticked()).toBe(0);
    expect((s.view.getByTestId('set-label-acts') as HTMLButtonElement).disabled).toBe(true);
  });

  it('with nothing ticked the label buttons are off', async () => {
    const s = await mount();
    for (const label of ['reads', 'acts', 'deletes']) {
      expect((s.view.getByTestId(`set-label-${label}`) as HTMLButtonElement).disabled, label).toBe(true);
    }
    await s.tick('move_shelf');
    expect((s.view.getByTestId('set-label-reads') as HTMLButtonElement).disabled).toBe(false);
  });

  it('there is no way to turn many tools on or off at once (ruling 19, #553)', async () => {
    const s = await mount();
    await fireEvent.click(s.view.getByTestId('select-all-shown'));
    expect(text(s.view.getByTestId('bulk-label-bar'))).not.toMatch(/\b(on|off|enable|disable)\b/i);
    expect(s.view.getByTestId('bulk-label-bar').querySelector('[role="switch"]')).toBeNull();
  });
});

describe('ConnectionDetail: set the label of the ticked tools', () => {
  it('making tools stricter writes at once, with no dialog, and clears the ticks', async () => {
    const s = await mount();
    await s.tick('count_shelves', 'move_shelf', 'add_shelf');
    await s.set('deletes');
    expect(s.dialog()).toBeNull();
    await vi.waitFor(() => expect(writes()).toHaveLength(1));
    expect(writes()[0].paneNames).toEqual(['acme__add_shelf', 'acme__count_shelves', 'acme__move_shelf']);
    await vi.waitFor(() => expect((s.row('move_shelf').querySelector('select') as HTMLSelectElement).value).toBe('deletes'));
    expect(s.ticked()).toBe(0);
  });

  it('making any tool looser asks first and lists every such tool, by both names, and no other', async () => {
    const s = await mount();
    await fireEvent.click(s.view.getByTestId('show-all-tools-btn'));
    await fireEvent.click(s.view.getByTestId('select-all-shown'));
    await s.set('acts');
    await vi.waitFor(() => expect(s.dialog()).toBeTruthy());
    expect(writes()).toEqual([]);
    expect(listed(s)).toEqual([
      'Add shelf add_shelf Deletes to Acts',
      'Paint shelf paint_shelf Deletes to Acts',
      'Remove shelf remove_shelf Deletes to Acts',
      'Wipe shelf wipe_shelf Deletes to Acts',
    ]);
    expect(text(s.dialog())).toContain('Make 4 tools less strict?');
    expect(text(s.dialog())).toContain('The other 4 selected tools get this label too.');

    await fireEvent.click(button(s, 'Set to Acts'));
    await vi.waitFor(() => expect(writes()).toHaveLength(1));
    expect(writes()[0].paneNames).toEqual(LABELS.map(([n]) => `acme__${n}`));
    expect(writes()[0].label).toBe('acts');
    await vi.waitFor(() => expect(s.dialog()).toBeNull());
    await vi.waitFor(() => expect(s.ticked()).toBe(0));
  });

  it('Acts to Reads is looser too, and a stored label Pane does not know counts as the strictest', async () => {
    tools[0].label = 'sometimes';
    const s = await mount();
    await s.tick('add_shelf', 'count_shelves', 'move_shelf');
    await s.set('reads');
    await vi.waitFor(() => expect(s.dialog()).toBeTruthy());
    expect(listed(s)).toEqual(['Add shelf add_shelf Unknown to Reads', 'Move shelf move_shelf Acts to Reads']);
  });

  it('Cancel writes nothing and keeps the ticks', async () => {
    const s = await mount();
    await s.tick('add_shelf');
    await s.set('reads');
    await vi.waitFor(() => expect(s.dialog()).toBeTruthy());
    await fireEvent.click(button(s, 'Cancel'));
    expect(s.dialog()).toBeNull();
    expect(writes()).toEqual([]);
    expect(s.box('add_shelf').checked).toBe(true);
  });

  it('two quick presses of the confirm button write once', async () => {
    const s = await mount();
    await s.tick('add_shelf');
    await s.set('reads');
    await vi.waitFor(() => expect(s.dialog()).toBeTruthy());
    const confirm = button(s, 'Set to Reads');
    confirm.click();
    confirm.click();
    await vi.waitFor(() => expect(writes()).toHaveLength(1));
    await s.view.findByTestId('tools-list');
    expect(writes()).toHaveLength(1);
  });
});

describe('ConnectionDetail: a label that could not be changed says so on the page', () => {
  it('for many', async () => {
    failure = 'No label was changed.';
    const s = await mount();
    await s.tick('count_shelves', 'move_shelf');
    await s.set('deletes');
    const line = await s.view.findByTestId('tool-label-error');
    expect(line.getAttribute('role')).toBe('alert');
    expect(text(line)).toBe("Couldn't change the label. No label was changed.");
    expect((s.row('move_shelf').querySelector('select') as HTMLSelectElement).value).toBe('acts');

    failure = null;
    await s.tick('move_shelf');
    await s.set('deletes');
    await vi.waitFor(() => expect(s.view.queryByTestId('tool-label-error')).toBeNull());
  });

  it('for one, and the dropdown goes back to the label that is stored', async () => {
    failure = 'No label was changed.';
    const s = await mount();
    const select = s.row('add_shelf').querySelector('select') as HTMLSelectElement;
    await fireEvent.change(select, { target: { value: 'reads' } });
    expect(text(await s.view.findByTestId('tool-label-error'))).toBe("Couldn't change the label. No label was changed.");
    expect(select.value).toBe('deletes');
    expect(writes()).toEqual([{ connectionId: 'c1', paneNames: ['acme__add_shelf'], label: 'reads' }]);
    expect(s.dialog()).toBeNull();
  });
});
