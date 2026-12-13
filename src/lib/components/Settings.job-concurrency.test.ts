/**
 * #3050 PR 8 — Settings → AI, "Concurrent jobs" row.
 *
 * §36.2.2: `ai_settings.job_concurrency` already exists and is already
 * read by `scheduler_tick` — this PR adds ONLY the Settings UI row.
 * Unlike the ceiling/checkpoint pair (`job_ceiling_tool_calls` >=
 * `max_tool_iterations`, PR 3's own clamp), `job_concurrency` has no
 * cross-field relationship — a plain bounded numeric value (min 1: a 0
 * would silently stall the entire scheduler).
 *
 * Same "faithful extraction, not a re-implementation" test-double
 * pattern `Settings.ctx-window-override.test.ts` already established for
 * this file (Settings.svelte requires a full Tauri window context and is
 * ~5700 lines — mounting it is impractical for this one row's logic).
 * The extraction below mirrors `handleAbBlur`'s real body verbatim for
 * the `job_concurrency`/`job_ceiling_tool_calls`/`max_tool_iterations`
 * branches it exercises.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, fireEvent, cleanup } from '@testing-library/svelte/svelte5';

// #938: the real Settings.svelte is mounted for the one-press test at the end
// of this file. The mocks below are the same ones Settings.consentDeepLink.test.ts
// uses. Only the Tauri `invoke` is observed; commands are counted by name.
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

function makeAbBehaviorHarness(invokeImpl: (cmd: string, args: any) => Promise<any>) {
  let abMaxIter = 30;
  let abJobCeiling = 200;
  let abJobConcurrency = 2;
  let abJobConcurrencySaved: number | null = null;

  async function handleAbBlur(
    key: 'max_tool_iterations' | 'loop_timeout_seconds' | 'job_ceiling_tool_calls' | 'job_concurrency',
    rawValue: number | string,
    min: number,
    max: number,
    defaultVal: number
  ) {
    let num = typeof rawValue === 'string' ? parseInt(rawValue, 10) : rawValue;
    if (isNaN(num) || rawValue === '') {
      num = key === 'job_concurrency' ? (abJobConcurrencySaved ?? defaultVal) : defaultVal;
    }
    num = Math.max(min, Math.min(max, num));

    // §36.2.2 Ruling 4 — ceiling >= checkpoint, clamped both directions.
    // job_concurrency has NO cross-field clamp.
    let ceilingToSave: number | null = null;
    if (key === 'job_ceiling_tool_calls' && num < abMaxIter) {
      num = abMaxIter;
    } else if (key === 'max_tool_iterations' && num > abJobCeiling) {
      ceilingToSave = num;
    }

    if (key === 'max_tool_iterations') {
      abMaxIter = num;
    } else if (key === 'job_concurrency') {
      abJobConcurrency = num;
    } else {
      abJobCeiling = num;
    }
    if (ceilingToSave !== null) {
      abJobCeiling = ceilingToSave;
    }

    await invokeImpl('set_ai_setting', { key, value: String(num) });
    if (ceilingToSave !== null) {
      await invokeImpl('set_ai_setting', { key: 'job_ceiling_tool_calls', value: String(ceilingToSave) });
    }
    if (key === 'job_concurrency') {
      abJobConcurrencySaved = num;
    }
  }

  return {
    handleAbBlur,
    get abMaxIter() { return abMaxIter; },
    set abMaxIter(v: number) { abMaxIter = v; },
    get abJobCeiling() { return abJobCeiling; },
    set abJobCeiling(v: number) { abJobCeiling = v; },
    get abJobConcurrency() { return abJobConcurrency; },
  };
}

describe('#3050 PR 8 — Settings "Concurrent jobs" round-trips to ai_settings', () => {
  let savedCalls: { key: string; value: string }[] = [];
  let invokeMock: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    savedCalls = [];
    invokeMock = vi.fn(async (cmd: string, args: any) => {
      if (cmd === 'set_ai_setting') {
        savedCalls.push({ key: args.key, value: args.value });
      }
      return undefined;
    });
  });

  it('saves job_concurrency via set_ai_setting with the entered value', async () => {
    const h = makeAbBehaviorHarness(invokeMock);
    await h.handleAbBlur('job_concurrency', 5, 1, 20, 2);
    expect(savedCalls).toEqual([{ key: 'job_concurrency', value: '5' }]);
    expect(h.abJobConcurrency).toBe(5);
  });

  it('clamps to the minimum (1) — a 0 would stall the entire scheduler', async () => {
    const h = makeAbBehaviorHarness(invokeMock);
    await h.handleAbBlur('job_concurrency', 0, 1, 20, 2);
    expect(h.abJobConcurrency).toBe(1);
    expect(savedCalls).toEqual([{ key: 'job_concurrency', value: '1' }]);
  });

  it('clamps to the maximum (20)', async () => {
    const h = makeAbBehaviorHarness(invokeMock);
    await h.handleAbBlur('job_concurrency', 999, 1, 20, 2);
    expect(h.abJobConcurrency).toBe(20);
  });

  it('reverts to the last-saved value on an empty/NaN blur', async () => {
    const h = makeAbBehaviorHarness(invokeMock);
    await h.handleAbBlur('job_concurrency', 7, 1, 20, 2);
    await h.handleAbBlur('job_concurrency', '', 1, 20, 2);
    expect(h.abJobConcurrency).toBe(7);
  });

  /** Mutation guard: if `set_ai_setting` were never called (the save
   *  call swapped for a no-op), this test's own round-trip assertion
   *  catches it — proving the test actually exercises the save path,
   *  not just in-memory state. */
  it('mutation guard: the save call must actually reach set_ai_setting (not a stale in-memory-only value)', async () => {
    const h = makeAbBehaviorHarness(invokeMock);
    await h.handleAbBlur('job_concurrency', 4, 1, 20, 2);
    expect(invokeMock).toHaveBeenCalledWith('set_ai_setting', { key: 'job_concurrency', value: '4' });
  });
});

describe("#3050 PR 8 — adding 'Concurrent jobs' does NOT perturb PR 3's existing ceiling >= checkpoint clamp", () => {
  let invokeMock: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    invokeMock = vi.fn(async () => undefined);
  });

  it('job_ceiling_tool_calls is still clamped up to max_tool_iterations when saved lower', async () => {
    const h = makeAbBehaviorHarness(invokeMock);
    h.abMaxIter = 30;
    await h.handleAbBlur('job_ceiling_tool_calls', 10, h.abMaxIter, 5000, 200);
    expect(h.abJobCeiling).toBe(30);
  });

  it('max_tool_iterations raised above the current (lower) ceiling also raises the ceiling to match', async () => {
    const h = makeAbBehaviorHarness(invokeMock);
    h.abJobCeiling = 10; // below checkpoint's own [1,30] range, so this is reachable
    await h.handleAbBlur('max_tool_iterations', 25, 1, 30, 30);
    expect(h.abJobCeiling).toBe(25);
  });

  it('a job_concurrency save does not touch abJobCeiling/abMaxIter at all — the regression check this PR must pass, not a new clamp target', async () => {
    const h = makeAbBehaviorHarness(invokeMock);
    h.abJobCeiling = 200;
    h.abMaxIter = 30;
    await h.handleAbBlur('job_concurrency', 8, 1, 20, 2);
    expect(h.abJobCeiling).toBe(200);
    expect(h.abMaxIter).toBe(30);
  });
});

// ── #938: one change, one save (the real Settings.svelte) ────────────────────
//
// Typing a value and pressing Tab fires `change` and then `blur`. Both call
// `handleAbBlur`, and each used to send `set_ai_setting`. Mutation (actually
// run): removed the in-flight record from `handleAbBlur`. Failure: the
// "same value" tests redden with a count of 2.

describe('#938: the AI behaviour inputs save once per change, in the real Settings', () => {
  const FIELDS = [
    { label: 'Concurrent jobs', key: 'job_concurrency', value: '5' },
    { label: 'No-progress timeout', key: 'loop_timeout_seconds', value: '60' },
    { label: 'Overall job ceiling', key: 'job_ceiling_tool_calls', value: '250' },
    { label: 'Checkpoint', key: 'max_tool_iterations', value: '12' },
  ];
  const saves = (key: string) =>
    invokeMock.mock.calls.filter(([c, a]) => c === 'set_ai_setting' && a?.key === key).map(([, a]) => a.value);

  beforeEach(() => {
    invokeMock.mockReset().mockImplementation(async (cmd: string) => {
      if (['get_agents', 'connections_list', 'secrets_list', 'ai_list_runtime_connections'].includes(cmd)) return [];
      return null;
    });
  });
  afterEach(() => cleanup());

  async function inputFor(view: ReturnType<typeof render>, label: string, slug: string) {
    await fireEvent.click(Array.from(view.container.querySelectorAll('button.seg-btn')).find((b) => b.textContent?.trim() === 'AI')!);
    const rows = await vi.waitFor(() => {
      const found = Array.from(view.container.querySelectorAll('.form-row')).filter((r) =>
        r.querySelector('.form-row-label')?.textContent?.toLowerCase().includes(label.toLowerCase()) && r.querySelector('input[type="number"]'));
      expect(found.length, `${slug}: a row labelled ${label}`).toBeGreaterThan(0);
      return found;
    });
    return rows[0].querySelector('input[type="number"]') as HTMLInputElement;
  }

  for (const f of FIELDS) {
    it(`${f.key}: change then blur with the same value sends one set_ai_setting`, async () => {
      const Settings = (await import('./Settings.svelte')).default;
      const view = render(Settings, { props: { onClose: () => {} } });
      const input = await inputFor(view, f.label, f.key);
      input.value = f.value;
      await fireEvent.change(input);
      await fireEvent.blur(input);
      await vi.waitFor(() => expect(saves(f.key).length).toBeGreaterThan(0));
      expect(saves(f.key)).toEqual([f.value]);
    });
  }

  it('a new value after a save is saved again (the record is not a lock)', async () => {
    const Settings = (await import('./Settings.svelte')).default;
    const view = render(Settings, { props: { onClose: () => {} } });
    const input = await inputFor(view, 'Concurrent jobs', 'job_concurrency');
    input.value = '5';
    await fireEvent.change(input);
    await fireEvent.blur(input);
    await vi.waitFor(() => expect(saves('job_concurrency')).toEqual(['5']));
    input.value = '7';
    await fireEvent.change(input);
    await fireEvent.blur(input);
    await vi.waitFor(() => expect(saves('job_concurrency')).toEqual(['5', '7']));
  });

  it('a failed save is tried again on the next change of the same value', async () => {
    let fail = true;
    invokeMock.mockImplementation(async (cmd: string, args: any) => {
      if (['get_agents', 'connections_list', 'secrets_list', 'ai_list_runtime_connections'].includes(cmd)) return [];
      if (cmd === 'set_ai_setting' && args?.key === 'job_concurrency' && fail) throw new Error('disk');
      return null;
    });
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const Settings = (await import('./Settings.svelte')).default;
    const view = render(Settings, { props: { onClose: () => {} } });
    const input = await inputFor(view, 'Concurrent jobs', 'job_concurrency');
    input.value = '5';
    await fireEvent.change(input);
    await vi.waitFor(() => expect(warn).toHaveBeenCalledWith('[AIBehavior] Failed to save', 'job_concurrency', ':', expect.anything()));
    expect(saves('job_concurrency')).toEqual(['5']);
    fail = false;
    await fireEvent.blur(input);
    await vi.waitFor(() => expect(saves('job_concurrency')).toEqual(['5', '5']));
  });
});
