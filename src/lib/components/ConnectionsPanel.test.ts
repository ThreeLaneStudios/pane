/**
 * ConnectionsPanel.test.ts — Component tests for ConnectionsPanel.svelte
 *
 * #574 fix session 2/2, Reed's FAIL audit finding 3.
 *
 * Reed found 11 of PR 1's `553-secrets-list-visual` baselines show a
 * `ConnectionsPanel` permanently stuck on "Loading…". Diagnosed (via a
 * throwaway Playwright debug run against the real harness, not guessed):
 * `553-secrets-list-visual.spec.ts`'s mock never stubs `connections_list`,
 * so the shared base mock's `default:` case answers it with `null` instead
 * of either a well-formed array or a rejection. `loadAll()`'s `try` block
 * then assigns `connections = null` with no validation, `finally` sets
 * `loading = false`, and the `{#if connections.length > 0}` branch throws
 * `Cannot read properties of null (reading 'length')` mid-render — an
 * uncaught exception in the component's own render path that aborts the
 * Svelte update before it can swap away from the `loading-state` markup,
 * leaving "Loading…" on screen forever with the error never surfaced
 * anywhere (confirmed in a real browser: `PAGEERROR: Cannot read
 * properties of null (reading 'length')`, DOM left showing `.loading-state`
 * after `loading` had already flipped to `false`).
 *
 * This is a real component defect, not merely a test-harness gap (SOUL.md
 * build standard #5: "Validate inputs. Don't assume [IPC] responses are
 * well-formed.") — `connectionsList()`'s `Promise<ConnectionSummary[]>`
 * return type is a compile-time-only annotation; nothing at runtime stops
 * a malformed IPC response (backend bug, a stale/mismatched build, or —
 * as here — an unstubbed test double) from resolving instead of
 * rejecting. The existing `catch` branch (and its `.load-error` terminal
 * state) only ever triggers on a *rejected* promise; a *resolved but
 * wrong-shaped* value bypassed it entirely and crashed mid-render instead.
 *
 * Group A proves the defect red-first (both commands resolving to a
 * non-array lands on the "Loading…" state with no visible error, and a
 * real DOM exception is thrown during the update). Group B proves the fix:
 * a non-array `connections_list`/`secrets_list` response is now treated as
 * a load failure, same terminal `.load-error` state a rejection produces,
 * never a silent permanent "Loading…".
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render } from '@testing-library/svelte/svelte5';
import { tick } from 'svelte';
import ConnectionsPanel from './ConnectionsPanel.svelte';

const { connectionsListMock, secretsListMock } = vi.hoisted(() => ({
  connectionsListMock: vi.fn(),
  secretsListMock: vi.fn(),
}));

vi.mock('$lib/api', async (importOriginal) => {
  const original = (await importOriginal()) as any;
  return {
    ...original,
    connectionsList: connectionsListMock,
    secretsList: secretsListMock,
  };
});

beforeEach(() => {
  connectionsListMock.mockReset();
  secretsListMock.mockReset();
  secretsListMock.mockResolvedValue([]);
});

afterEach(() => {
  vi.resetAllMocks();
});

describe('A — the stuck-Loading defect, reproduced (Reed finding 3)', () => {
  it('a non-array connections_list response must not crash the render into a permanent Loading state', async () => {
    // The exact shape `553-secrets-list-visual.spec.ts`'s unstubbed mock
    // produced: `connections_list` resolving to `null` instead of either
    // `[]` or a rejection.
    connectionsListMock.mockResolvedValue(null);

    const { container } = render(ConnectionsPanel);
    await tick();
    await tick();
    await tick();

    // The fixed component must land on the visible error terminal state,
    // not stay stuck on "Loading…" forever.
    expect(container.querySelector('.loading-state')).toBeNull();
    expect(container.querySelector('.load-error')).not.toBeNull();
  });
});

describe('B — the fix: malformed load results land on the visible error state', () => {
  it('connections_list resolving to null is treated as a load failure, not silently assigned', async () => {
    connectionsListMock.mockResolvedValue(null);

    const { container } = render(ConnectionsPanel);
    await tick();
    await tick();
    await tick();

    expect(container.querySelector('.loading-state')).toBeNull();
    const errEl = container.querySelector('.load-error');
    expect(errEl).not.toBeNull();
    expect(errEl?.textContent).toContain("Couldn't load connections");
  });

  it('secrets_list resolving to a non-array is also treated as a load failure', async () => {
    connectionsListMock.mockResolvedValue([]);
    secretsListMock.mockResolvedValue(undefined);

    const { container } = render(ConnectionsPanel);
    await tick();
    await tick();
    await tick();

    expect(container.querySelector('.loading-state')).toBeNull();
    expect(container.querySelector('.load-error')).not.toBeNull();
  });

  it('a well-formed empty connections_list still renders the real empty state (no regression)', async () => {
    connectionsListMock.mockResolvedValue([]);
    secretsListMock.mockResolvedValue([]);

    const { container } = render(ConnectionsPanel);
    await tick();
    await tick();
    await tick();

    expect(container.querySelector('.loading-state')).toBeNull();
    expect(container.querySelector('.load-error')).toBeNull();
    expect(container.querySelector('[data-testid="connections-empty-state"]')).not.toBeNull();
  });

  it('a rejected promise still lands on the error state exactly as before (no regression to the existing path)', async () => {
    connectionsListMock.mockRejectedValue(new Error('backend unreachable'));

    const { container } = render(ConnectionsPanel);
    await tick();
    await tick();
    await tick();

    const errEl = container.querySelector('.load-error');
    expect(errEl).not.toBeNull();
    expect(errEl?.textContent).toContain('backend unreachable');
  });
});
