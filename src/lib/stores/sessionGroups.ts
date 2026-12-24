/**
 * sessionGroups.ts — #903 (ADR-0072, §42.8): the grouped session list.
 *
 * One list of sessions, grouped by project plus Home. Each group has a visible
 * list and a Hidden list. Sessions with no messages are left out, except the
 * open one. The backend decides `has_messages` (#902); nothing here looks at
 * message ids or text. Names are never stored: rows keep `agent_id` and groups
 * keep `projectId`, and the component resolves names, so a rename cannot go
 * stale.
 *
 * It makes no backend call until first subscribed. It stops watching and
 * fetching when the last subscriber leaves (#905b: the switcher subscribes only
 * while its list is open), and starts again on the next subscriber.
 */

import { derived, get, writable, type Readable } from 'svelte/store';
import { listAllSessions } from '$lib/api';
import { projects, activeChatThreadId } from '$lib/stores/app';
import { isJobSessionOrigin } from '$lib/services/openSession';
import type { Project, SessionListItem } from '$lib/types';

/** Home's project id. */
export const HOME_PROJECT_ID = 'workspace';
/** Recovered sessions live under this id; they go in Home's Hidden list. */
export const RECOVERED_PROJECT_ID = '__recovered__';

/** The place a session's project id names (#1215): Home for the home and recovered scopes, else the project. */
export function placeOf(projectId: string | null | undefined): string {
  return !projectId || projectId === RECOVERED_PROJECT_ID ? HOME_PROJECT_ID : projectId;
}

export interface SessionGroup {
  /** `'workspace'` for Home, otherwise a project id. */
  projectId: string;
  visible: SessionListItem[];
  hidden: SessionListItem[];
}

function sortRows(rows: SessionListItem[], openSessionId: string | null): SessionListItem[] {
  return [...rows].sort((a, b) => {
    if (openSessionId !== null) {
      if (a.id === openSessionId && b.id !== openSessionId) return -1;
      if (b.id === openSessionId && a.id !== openSessionId) return 1;
    }
    return a.last_active_at < b.last_active_at ? 1 : a.last_active_at > b.last_active_at ? -1 : 0;
  });
}

/**
 * Pure grouping. Home first, then `projects` in order. A session with an
 * unknown project is dropped. A session with `has_messages === false` is
 * dropped unless it is the open one. Recovered sessions go in Home's hidden
 * list. A job's session (#1215) cannot be hidden, so it is always with the
 * visible ones. Dropped means "not in the list", never deleted or hidden.
 */
export function groupSessions(
  items: SessionListItem[],
  projectList: Project[],
  openSessionId: string | null,
): SessionGroup[] {
  const order = [HOME_PROJECT_ID];
  for (const p of projectList) {
    if (p.id !== HOME_PROJECT_ID && p.id !== RECOVERED_PROJECT_ID && !order.includes(p.id)) order.push(p.id);
  }
  const buckets = new Map<string, { visible: SessionListItem[]; hidden: SessionListItem[] }>(
    order.map((id) => [id, { visible: [], hidden: [] }]),
  );

  for (const item of items) {
    if (!item.has_messages && item.id !== openSessionId) continue;
    if (item.project_id === RECOVERED_PROJECT_ID) {
      buckets.get(HOME_PROJECT_ID)!.hidden.push(item);
      continue;
    }
    const bucket = buckets.get(item.project_id);
    if (!bucket) continue;
    (item.hidden_at === null || isJobSessionOrigin(item.origin) ? bucket.visible : bucket.hidden).push(item);
  }

  return order.map((projectId) => {
    const b = buckets.get(projectId)!;
    return {
      projectId,
      visible: sortRows(b.visible, openSessionId),
      hidden: sortRows(b.hidden, openSessionId),
    };
  });
}

/**
 * What the switcher lists in `place` (#1215): that project's sessions and then Home's. On Home, Home's,
 * then those of `beside`, the project whose item is on the Desk (#1255). A project's list ignores `beside`.
 */
export function groupsForPlace(groups: SessionGroup[], place: string, beside: string | null = null): SessionGroup[] {
  const at = (id: string) => groups.filter((g) => g.projectId === id);
  if (place !== HOME_PROJECT_ID) return [...at(place), ...at(HOME_PROJECT_ID)];
  return [...at(HOME_PROJECT_ID), ...(beside && beside !== HOME_PROJECT_ID ? at(beside) : [])];
}

/**
 * #1254: jobs' sessions leave their places' groups for one list of their own. `activeIds` are the session
 * ids of the Jobs page's Active tab (`partitionScheduledJobs`), so a job that is done is in neither. The
 * list is newest first, the open one first.
 */
export function splitJobSessions(
  groups: SessionGroup[],
  activeIds: ReadonlySet<string>,
  openSessionId: string | null,
): { groups: SessionGroup[]; jobs: SessionListItem[] } {
  const jobs = groups.flatMap((g) => g.visible).filter((s) => isJobSessionOrigin(s.origin) && activeIds.has(s.id));
  return {
    groups: groups.map((g) => ({ ...g, visible: g.visible.filter((s) => !isJobSessionOrigin(s.origin)) })),
    jobs: sortRows(jobs, openSessionId),
  };
}

// ─── Store ───────────────────────────────────────────────────────────────────

const rawItems = writable<SessionListItem[]>([]);

const groups = derived(
  [rawItems, projects, activeChatThreadId],
  ([$items, $projects, $open]) => groupSessions($items, $projects, $open),
);

let started = false;
let scheduledPromise: Promise<boolean> | null = null;
let inFlight = false;
let dirty = false;
let unsubs: Array<() => void> = [];
/** Live subscribers. The store watches only while this is above zero. */
let subscribers = 0;
/** Bumped by a reset, so an unsubscribe from before the reset cannot lower the new count. */
let epoch = 0;

/** True when the last refresh failed. The last good list stays; the next success clears it. */
const failed = writable(false);
export const sessionGroupsFailed: Readable<boolean> = { subscribe: failed.subscribe };

let current: Promise<boolean> | null = null;

/** True from the first good read on (#1255): until then an empty group says nothing about its sessions. */
const loaded = writable(false);
export const sessionGroupsLoaded: Readable<boolean> = { subscribe: loaded.subscribe };

/** One fetch loop. Resolves true when the last fetch of the loop succeeded. */
async function runFetch(): Promise<boolean> {
  if (inFlight && current) {
    dirty = true;
    return current;
  }
  inFlight = true;
  current = (async () => {
    let ok = true;
    try {
      do {
        dirty = false;
        try {
          rawItems.set(await listAllSessions());
          loaded.set(true);
          failed.set(false);
          ok = true;
        } catch (err: any) {
          // Log for the terminal. Only a flag reaches the store, never the text.
          console.error(`[sessionGroups] list_all_sessions failed: ${err?.message ?? err}`);
          failed.set(true);
          ok = false;
        }
      } while (dirty);
    } finally {
      inFlight = false;
      current = null;
    }
    return ok;
  })();
  return current;
}

/**
 * Ask for a re-fetch. A no-op until the store has been subscribed. Several
 * calls in one tick become one backend call. Resolves false when the fetch
 * failed; true otherwise, and true when the store has not started.
 */
export function refreshSessionGroups(): Promise<boolean> {
  if (!started) return Promise.resolve(true);
  if (scheduledPromise) return scheduledPromise;
  scheduledPromise = Promise.resolve().then(() => {
    scheduledPromise = null;
    return runFetch();
  });
  return scheduledPromise;
}

const projectKey = (list: Project[]) => list.map((p) => `${p.id}\u0000${p.name}`).join('\u0001');

function start(): void {
  started = true;
  let lastKey = projectKey(get(projects));
  let lastOpen = get(activeChatThreadId);
  // Project rename or delete, and every session switch, re-fetch. The first
  // emission of each subscription is the current value, not a change.
  unsubs = [
    projects.subscribe((list) => {
      const key = projectKey(list);
      if (key === lastKey) return;
      lastKey = key;
      void refreshSessionGroups();
    }),
    activeChatThreadId.subscribe((id) => {
      if (id === lastOpen) return;
      lastOpen = id;
      void refreshSessionGroups();
    }),
  ];
  void refreshSessionGroups();
}

/** Stop watching. The loaded list is kept, so the next open shows it while the fresh one loads. */
function stop(): void {
  for (const u of unsubs) u();
  unsubs = [];
  started = false;
  scheduledPromise = null;
  dirty = false; // an in-flight fetch finishes, but starts no second loop
}

/** The grouped list. First subscription starts the store; the last unsubscribe stops it. */
export const sessionGroups: Readable<SessionGroup[]> = {
  subscribe(run, invalidate) {
    subscribers += 1;
    if (!started) start();
    const unsubscribe = groups.subscribe(run, invalidate);
    const mine = epoch;
    let done = false;
    return () => {
      if (done) return;
      done = true;
      unsubscribe();
      if (mine !== epoch) return; // a reset already stopped this store
      subscribers -= 1;
      if (subscribers <= 0) {
        subscribers = 0;
        stop();
      }
    };
  },
};

/** Test and teardown helper: stop watching and forget the loaded list. */
export function resetSessionGroups(): void {
  stop();
  subscribers = 0;
  epoch += 1;
  failed.set(false);
  loaded.set(false);
  rawItems.set([]);
}
