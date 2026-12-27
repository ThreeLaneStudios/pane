/**
 * helpTour.test.ts: #1303 (Part of #1182). The store that reads `help_tour_state`.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { get } from 'svelte/store';
import { helpTour, refreshHelpTour } from './helpTour';

const { invokeMock } = vi.hoisted(() => ({ invokeMock: vi.fn() }));
vi.mock('@tauri-apps/api/core', () => ({ invoke: invokeMock }));

const tour = (lesson_number: number) => ({ status: 'active', lesson_number, lessons: [] }) as any;

beforeEach(() => {
  invokeMock.mockReset();
  helpTour.set({ tour: null, loaded: false, error: null });
  vi.spyOn(console, 'error').mockImplementation(() => {});
});

describe('#1303 the help tour store', () => {
  it('reads the state with `help_tour_state`', async () => {
    invokeMock.mockResolvedValue(tour(2));
    await refreshHelpTour();
    expect(invokeMock.mock.calls.map((c) => c[0])).toEqual(['help_tour_state']);
    expect(get(helpTour)).toEqual({ tour: tour(2), loaded: true, error: null });
  });

  it('no tour is loaded with no error', async () => {
    invokeMock.mockResolvedValue(null);
    await refreshHelpTour();
    expect(get(helpTour)).toEqual({ tour: null, loaded: true, error: null });
  });

  it('a failed read keeps the last tour and says why, and the next good read clears it', async () => {
    invokeMock.mockResolvedValueOnce(tour(2)).mockRejectedValueOnce('database is locked').mockResolvedValueOnce(tour(3));
    await refreshHelpTour();
    await refreshHelpTour();
    expect(get(helpTour)).toEqual({ tour: tour(2), loaded: true, error: 'database is locked' });
    await refreshHelpTour();
    expect(get(helpTour)).toEqual({ tour: tour(3), loaded: true, error: null });
  });

  it('a slow older read never replaces a newer one, whether it answers or fails', async () => {
    let answer!: (value: unknown) => void;
    let fail!: (reason: unknown) => void;
    invokeMock
      .mockReturnValueOnce(new Promise((resolve) => (answer = resolve)))
      .mockReturnValueOnce(new Promise((_, reject) => (fail = reject)))
      .mockResolvedValueOnce(tour(5));
    const first = refreshHelpTour();
    const second = refreshHelpTour();
    await refreshHelpTour();
    answer(tour(1));
    fail('late failure');
    await Promise.all([first, second]);
    expect(get(helpTour)).toEqual({ tour: tour(5), loaded: true, error: null });
  });
});
