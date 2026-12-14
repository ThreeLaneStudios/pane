/**
 * #941 PR B: when saving an AI behaviour number fails, the box goes back to the
 * last saved number and says so. The real Settings.svelte is mounted. Only the
 * Tauri `invoke` is faked, and a save's outcome is decided by the test.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, fireEvent, cleanup } from '@testing-library/svelte/svelte5';

const { invokeMock } = vi.hoisted(() => ({ invokeMock: vi.fn() }));
vi.mock('@tauri-apps/api/core', () => ({ invoke: invokeMock }));
vi.mock('@tauri-apps/api/event', () => ({
  listen: vi.fn(() => Promise.resolve(() => {})),
  emit: vi.fn(() => Promise.resolve()),
}));
vi.mock('@tauri-apps/api/app', () => ({ getVersion: vi.fn(() => Promise.resolve('0.0.0-test')) }));
vi.mock('$lib/refreshEvent', () => ({
  REASON_CREATED: 'created',
  ENTITY_CATEGORY: 'category',
  subscribeDataChanged: vi.fn(() => Promise.resolve(() => {})),
}));
vi.mock('$lib/stores/authStore', async () => {
  const { writable } = await import('svelte/store');
  return {
    isAuthenticated: writable(false),
    userEmail: writable(null),
    signIn: vi.fn(),
    signUp: vi.fn(),
    signOut: vi.fn(),
    isAccountEnabled: vi.fn(() => Promise.resolve(false)),
  };
});
vi.mock('$lib/stores/syncStore', async () => {
  const { writable } = await import('svelte/store');
  return { autoSyncEnabled: writable(false), startAutoSync: vi.fn(), stopAutoSync: vi.fn(), lastSyncTime: writable(null) };
});
vi.mock('$lib/sync', () => ({
  subscribeSyncStatus: vi.fn(() => () => {}),
  getSyncHistory: vi.fn(() => []),
  syncWithPeer: vi.fn(),
}));
vi.mock('@tauri-apps/plugin-dialog', () => ({ open: vi.fn() }));
vi.mock('@tauri-apps/plugin-updater', () => ({ check: vi.fn(() => Promise.resolve(null)) }));
vi.mock('@tauri-apps/plugin-process', () => ({ relaunch: vi.fn() }));


const LINE = "Pane couldn't save that number. It is back to the last saved one.";
const SAVED_VALUES: Record<string, string> = {
  max_tool_iterations: '20',
  loop_timeout_seconds: '90',
  job_ceiling_tool_calls: '300',
  job_concurrency: '3',
};
const FIELDS = [
  { label: 'Checkpoint', key: 'max_tool_iterations', value: '12' },
  { label: 'No-progress timeout', key: 'loop_timeout_seconds', value: '60' },
  { label: 'Overall job ceiling', key: 'job_ceiling_tool_calls', value: '250' },
  { label: 'Concurrent jobs', key: 'job_concurrency', value: '5' },
];

type Deferred = { resolve: () => void; reject: (e: unknown) => void };

describe('#941: a failed save of an AI behaviour number', { timeout: 20000 }, () => {
  let saved: Record<string, string>;
  // Decides what each set_ai_setting does. Default: succeeds.
  let onSave: (key: string, value: string) => Promise<unknown>;
  const saves = (key: string) =>
    invokeMock.mock.calls.filter(([c, a]) => c === 'set_ai_setting' && a?.key === key).map(([, a]) => a.value);

  beforeEach(() => {
    saved = { ...SAVED_VALUES };
    onSave = async () => null;
    invokeMock.mockReset().mockImplementation(async (cmd: string, args: any) => {
      if (['get_agents', 'connections_list', 'secrets_list', 'ai_list_runtime_connections'].includes(cmd)) return [];
      if (cmd === 'ai_load_config') return {};
      if (cmd === 'get_ai_setting') return saved[args.key] ?? null;
      if (cmd === 'set_ai_setting') {
        const r = await onSave(args.key, args.value);
        saved[args.key] = args.value; // what the database holds after a completed save
        return r;
      }
      return null;
    });
    vi.spyOn(console, 'warn').mockImplementation(() => {});
  });
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  function deferred(): Deferred & { promise: Promise<unknown> } {
    let resolve!: () => void;
    let reject!: (e: unknown) => void;
    const promise = new Promise<unknown>((res, rej) => { resolve = () => res(null); reject = rej; });
    return { promise, resolve, reject };
  }

  async function open() {
    const Settings = (await import('./Settings.svelte')).default;
    const view = render(Settings, { props: { onClose: () => {} } });
    await fireEvent.click(Array.from(view.container.querySelectorAll('button.seg-btn')).find((b) => b.textContent?.trim() === 'AI')!);
    const rowFor = (label: string) =>
      Array.from(view.container.querySelectorAll('.form-row')).find((r) =>
        r.querySelector('.form-row-label')?.textContent?.toLowerCase().includes(label.toLowerCase()) && r.querySelector('input[type="number"]'))!;
    const inputFor = (label: string) => rowFor(label)?.querySelector('input[type="number"]') as HTMLInputElement;
    // Wait until the saved numbers are loaded into the boxes.
    for (const f of FIELDS) {
      await vi.waitFor(() => expect(inputFor(f.label)?.value).toBe(saved[f.key]));
    }
    return { view, rowFor, inputFor };
  }

  async function type(input: HTMLInputElement, value: string) {
    input.value = value;
    await fireEvent.input(input);
  }

  for (const f of FIELDS) {
    it(`${f.key}: a failed save puts the last saved number back and shows the line`, async () => {
      onSave = async () => { throw new Error('disk full: /secret/path'); };
      const { rowFor, inputFor } = await open();
      const input = inputFor(f.label);
      await type(input, f.value);
      await fireEvent.change(input);
      await vi.waitFor(() => expect(rowFor(f.label).textContent).toContain(LINE));
      expect(input.value).toBe(saved[f.key]);
      // Raw error text never reaches the screen.
      expect(document.body.textContent).not.toContain('disk full');
      // The line is in the error colour, not the Saved green.
      const line = Array.from(rowFor(f.label).querySelectorAll('span')).find((s) => s.textContent === LINE)!;
      expect(line.getAttribute('style')).not.toContain('#22C55E');
    });
  }

  it('the in-flight case: a second blur returns early, then the first save fails', async () => {
    const d = deferred();
    onSave = () => d.promise;
    const { rowFor, inputFor } = await open();
    const input = inputFor('Concurrent jobs');
    await type(input, '5');
    await fireEvent.change(input);
    await fireEvent.blur(input);
    expect(saves('job_concurrency')).toEqual(['5']);
    expect(rowFor('Concurrent jobs').textContent).not.toContain(LINE);
    d.reject(new Error('disk'));
    await vi.waitFor(() => expect(rowFor('Concurrent jobs').textContent).toContain(LINE));
    expect(input.value).toBe('3');
  });

  it('a newer value typed while the save was in flight is not overwritten, and no line is drawn', async () => {
    const a = deferred();
    onSave = () => a.promise;
    const { rowFor, inputFor } = await open();
    const input = inputFor('Concurrent jobs');
    await type(input, '5');
    await fireEvent.change(input);
    await type(input, '7');
    a.reject(new Error('disk'));
    await vi.waitFor(() => expect(console.warn).toHaveBeenCalled());
    await Promise.resolve();
    expect(input.value).toBe('7');
    expect(rowFor('Concurrent jobs').textContent).not.toContain(LINE);
  });

  it('a newer value that is saved after the first one failed ends in Saved with no line', async () => {
    const a = deferred();
    let n = 0;
    onSave = () => (n++ === 0 ? a.promise : Promise.resolve(null));
    const { rowFor, inputFor } = await open();
    const input = inputFor('Concurrent jobs');
    await type(input, '5');
    await fireEvent.change(input);
    await type(input, '7');
    await fireEvent.change(input);
    a.reject(new Error('disk'));
    await vi.waitFor(() => expect(rowFor('Concurrent jobs').textContent).toContain('Saved'));
    expect(input.value).toBe('7');
    expect(rowFor('Concurrent jobs').textContent).not.toContain(LINE);
  });

  it('a good save shows Saved and no line', async () => {
    const { rowFor, inputFor } = await open();
    const input = inputFor('Concurrent jobs');
    await type(input, '5');
    await fireEvent.change(input);
    await vi.waitFor(() => expect(rowFor('Concurrent jobs').textContent).toContain('Saved'));
    expect(rowFor('Concurrent jobs').textContent).not.toContain(LINE);
  });

  it('the line goes away on the next edit', async () => {
    onSave = async () => { throw new Error('disk'); };
    const { rowFor, inputFor } = await open();
    const input = inputFor('Concurrent jobs');
    await type(input, '5');
    await fireEvent.change(input);
    await vi.waitFor(() => expect(rowFor('Concurrent jobs').textContent).toContain(LINE));
    await type(input, '6');
    expect(rowFor('Concurrent jobs').textContent).not.toContain(LINE);
  });

  it('the line goes away on the next good save', async () => {
    let fail = true;
    onSave = async () => { if (fail) throw new Error('disk'); return null; };
    const { rowFor, inputFor } = await open();
    const input = inputFor('Concurrent jobs');
    await type(input, '5');
    await fireEvent.change(input);
    await vi.waitFor(() => expect(rowFor('Concurrent jobs').textContent).toContain(LINE));
    fail = false;
    // A save that does not go through an input event: the change event alone.
    input.value = '6';
    await fireEvent.change(input);
    await vi.waitFor(() => expect(rowFor('Concurrent jobs').textContent).toContain('Saved'));
    expect(rowFor('Concurrent jobs').textContent).not.toContain(LINE);
    expect(input.value).toBe('6');
  });

  // Rule: a box shows what is saved for it. `saved` is the mocked database, so
  // it stands for what a reload would show.
  const reloadMatches = (inputFor: (l: string) => HTMLInputElement) => {
    for (const f of FIELDS) expect(inputFor(f.label).value).toBe(saved[f.key]);
  };

  it('ceiling clamp, ceiling saved then checkpoint fails: ceiling keeps its saved number, checkpoint goes back with the line', async () => {
    saved = { ...SAVED_VALUES, job_ceiling_tool_calls: '25' };
    onSave = async (key) => { if (key === 'max_tool_iterations') throw new Error('disk'); return null; };
    const { rowFor, inputFor } = await open();
    const iter = inputFor('Checkpoint');
    await type(iter, '28');
    await fireEvent.change(iter);
    await vi.waitFor(() => expect(rowFor('Checkpoint').textContent).toContain(LINE));
    expect(iter.value).toBe('20');
    expect(inputFor('Overall job ceiling').value).toBe('28');
    expect(rowFor('Overall job ceiling').textContent).not.toContain(LINE);
    expect(Number(saved.job_ceiling_tool_calls)).toBeGreaterThanOrEqual(Number(saved.max_tool_iterations));
    reloadMatches(inputFor);
  });

  it('ceiling clamp, ceiling save fails: checkpoint is not sent, both boxes go back, both lines show', async () => {
    saved = { ...SAVED_VALUES, job_ceiling_tool_calls: '25' };
    onSave = async (key) => { if (key === 'job_ceiling_tool_calls') throw new Error('disk'); return null; };
    const { rowFor, inputFor } = await open();
    const iter = inputFor('Checkpoint');
    await type(iter, '28');
    await fireEvent.change(iter);
    await vi.waitFor(() => expect(rowFor('Overall job ceiling').textContent).toContain(LINE));
    expect(rowFor('Checkpoint').textContent).toContain(LINE);
    expect(saves('max_tool_iterations')).toEqual([]);
    expect(iter.value).toBe('20');
    expect(inputFor('Overall job ceiling').value).toBe('25');
    reloadMatches(inputFor);
  });

  it('after a partial save the checkpoint can be saved again, and only the checkpoint is sent', async () => {
    saved = { ...SAVED_VALUES, job_ceiling_tool_calls: '25' };
    let failIter = true;
    onSave = async (key) => { if (key === 'max_tool_iterations' && failIter) throw new Error('disk'); return null; };
    const { rowFor, inputFor } = await open();
    const iter = inputFor('Checkpoint');
    await type(iter, '28');
    await fireEvent.change(iter);
    await vi.waitFor(() => expect(rowFor('Checkpoint').textContent).toContain(LINE));
    failIter = false;
    await type(iter, '28');
    await fireEvent.change(iter);
    await vi.waitFor(() => expect(saved.max_tool_iterations).toBe('28'));
    expect(saves('job_ceiling_tool_calls')).toEqual(['28']);
    expect(rowFor('Checkpoint').textContent).not.toContain(LINE);
    reloadMatches(inputFor);
  });

  it('the ceiling box alone: a failed save puts it back and shows the line on its own row', async () => {
    onSave = async (key) => { if (key === 'job_ceiling_tool_calls') throw new Error('disk'); return null; };
    const { rowFor, inputFor } = await open();
    const box = inputFor('Overall job ceiling');
    await type(box, '400');
    await fireEvent.change(box);
    await vi.waitFor(() => expect(rowFor('Overall job ceiling').textContent).toContain(LINE));
    expect(box.value).toBe('300');
    expect(rowFor('Checkpoint').textContent).not.toContain(LINE);
    reloadMatches(inputFor);
  });

  it('after a partial save, a later failed ceiling save puts the box back to the ceiling that was saved', async () => {
    saved = { ...SAVED_VALUES, job_ceiling_tool_calls: '25' };
    let failCeiling = false;
    onSave = async (key) => {
      if (key === 'max_tool_iterations') throw new Error('disk');
      if (key === 'job_ceiling_tool_calls' && failCeiling) throw new Error('disk');
      return null;
    };
    const { rowFor, inputFor } = await open();
    const iter = inputFor('Checkpoint');
    await type(iter, '28');
    await fireEvent.change(iter);
    await vi.waitFor(() => expect(rowFor('Checkpoint').textContent).toContain(LINE));
    failCeiling = true;
    const box = inputFor('Overall job ceiling');
    await type(box, '400');
    await fireEvent.change(box);
    await vi.waitFor(() => expect(rowFor('Overall job ceiling').textContent).toContain(LINE));
    expect(box.value).toBe('28');
    reloadMatches(inputFor);
  });
});
