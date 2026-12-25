/**
 * jobs.ts: #927 + #928 (Part of #799), spec `docs/spec/home-views.md` §42.12.
 *
 * The one reader of the jobs list. The left menu's count and the Jobs page both read this store, so
 * they can never disagree. It starts on the first subscriber (one read, and the two events that
 * change a job) and clears when the last one leaves.
 */
import { listen } from '@tauri-apps/api/event';
import { get, writable } from 'svelte/store';
import * as api from '$lib/api';
import { partitionScheduledJobs, rowVisualState, type ScheduledJobRow } from '$lib/scheduledPanel';

export interface JobsState {
  rows: ScheduledJobRow[];
  /** True from the first good read on (#957). */
  loaded: boolean;
  /** The latest read failed. A flag, never the rejection's text (#957). */
  loadFailed: boolean;
}

/** What the strip, the divider, and the Jobs page say when there is no room for the chat. */
export const NO_ROOM_MESSAGE = 'Not enough room for the chat. Unpin the menu or make the window wider.';

/** #927: true while the window has no room for the chat beside the Desk. `+page.svelte` sets it. */
export const chatNoRoom = writable(false);

const EMPTY: JobsState = { rows: [], loaded: false, loadFailed: false };
const EVENTS = ['pane-chip-changed', 'pane-consent-changed'];

// Numbers each read, so a read that is not the latest is ignored (#957).
let latest = 0;

const state = writable<JobsState>(EMPTY, () => {
  void refreshJobs();
  let stopped = false;
  const unlisteners: (() => void)[] = [];
  for (const name of EVENTS) {
    const failed = (e: unknown) => console.warn('[JOBS] Could not listen for', name, e);
    try {
      Promise.resolve(listen(name, () => void refreshJobs()))
        .then((off) => {
          if (stopped) off?.();
          else unlisteners.push(off);
        })
        .catch(failed);
    } catch (e) {
      failed(e);
    }
  }
  return () => {
    stopped = true;
    unlisteners.forEach((off) => off?.());
    latest++;
    state.set(EMPTY);
  };
});

export const jobs = { subscribe: state.subscribe };

/** Reads the list again. A failure keeps the last rows and sets `loadFailed`. */
export async function refreshJobs(): Promise<void> {
  const seq = ++latest;
  try {
    const rows = await api.listScheduledJobs();
    if (!Array.isArray(rows)) throw new Error('list_scheduled_jobs did not return a list');
    if (seq !== latest) return;
    state.set({ rows, loaded: true, loadFailed: false });
  } catch (e) {
    console.error('[JOBS] listScheduledJobs failed:', e);
    if (seq !== latest) return;
    state.set({ ...get(state), loadFailed: true });
  }
}

/** The menu's numbers: the Active tab's rows, and those among them whose pill says "Needs your OK",
 *  "Blocked", or "Failed" (#1219). */
export function jobBadge(rows: ScheduledJobRow[]): { active: number; needsOk: number; blocked: number; failed: number } {
  const states = partitionScheduledJobs(rows).active.map(rowVisualState);
  return {
    active: states.length,
    needsOk: states.filter((s) => s === 'needs_ok').length,
    blocked: states.filter((s) => s === 'blocked').length,
    failed: states.filter((s) => s === 'failed').length,
  };
}
