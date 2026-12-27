/**
 * helpTour.ts: #1303 (Part of #1182), spec `docs/spec/onboarding.md` §6.8.
 *
 * The Pane Help tour as `help_tour_state` last gave it. The tour commands emit no event, so
 * whatever changes the tour calls `refreshHelpTour()` afterwards.
 */
import { writable } from 'svelte/store';
import * as api from '$lib/api';

export interface HelpTourRead {
  /** The last tour read, or null when there is none. */
  tour: api.HelpTourState | null;
  /** True once a read has finished, so "no tour" is never shown before it is known. */
  loaded: boolean;
  /** Why the last read failed. A failed read is not "no tour". */
  error: string | null;
}

export const helpTour = writable<HelpTourRead>({ tour: null, loaded: false, error: null });

let latest = 0;

/** Reads the tour again. Only the newest read is applied. */
export async function refreshHelpTour(): Promise<void> {
  const mine = ++latest;
  try {
    const tour = await api.helpTourState();
    if (mine === latest) helpTour.set({ tour, loaded: true, error: null });
  } catch (e) {
    console.error('[HELP-TOUR] Could not read the tour:', e);
    if (mine === latest) helpTour.update((read) => ({ ...read, loaded: true, error: e instanceof Error ? e.message : String(e) }));
  }
}
