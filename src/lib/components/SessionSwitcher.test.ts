/**
 * SessionSwitcher.test.ts: #905 piece 905b (part of #799), spec
 * `docs/spec/home-views.md` §42.8.
 *
 * The one session switcher, in the chat's band (#1215). Assertions are on rendered rows
 * and attributes, not on `groupSessions`. The old header and drawer are not
 * mounted here.
 */
import { describe, it, expect, vi, beforeAll, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor, within, cleanup } from '@testing-library/svelte/svelte5';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { get } from 'svelte/store';
import type { Agent, Project, Session, SessionListItem } from '$lib/types';

const calls: string[] = [];

vi.mock('$lib/api', async (orig) => ({
  ...(await orig<typeof import('$lib/api')>()),
  getAgents: vi.fn(),
  listRuntimeConnections: vi.fn(),
  listCategories: vi.fn(async () => []),
  listAllSessions: vi.fn(),
  listSessions: vi.fn(async () => []),
  switchSession: vi.fn(),
  hideSession: vi.fn(async () => {}),
  unhideSession: vi.fn(async () => {}),
  renameSession: vi.fn(async () => {}),
  createSession: vi.fn(),
  createSessionWithCrew: vi.fn(),
  updateSessionCrew: vi.fn(),
  listScheduledJobs: vi.fn(async () => []),
}));
vi.mock('$lib/services/openInChat', () => ({
  openSessionInChat: vi.fn(async (s: Session) => { calls.push(`open:${s.id}`); }),
}));

import * as api from '$lib/api';
import { openSessionInChat } from '$lib/services/openInChat';
import { projects, activeChatThreadId, jobSessionBackTarget, activeSessionOrigin, activeSessionProjectId } from '$lib/stores/app';
import { openSessionRecord } from '$lib/stores/openSessionRecord';
import { canvasState } from '$lib/stores/canvas';
import { sessionStore } from '$lib/stores/sessionStore';
import { resetSessionGroups, sessionGroupsFailed } from '$lib/stores/sessionGroups';
import type { ScheduledJobRow } from '$lib/scheduledPanel';
import SessionSwitcher from './SessionSwitcher.svelte';

beforeAll(() => {
  globalThis.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} } as any;
  // vitest-setup replaces `window` with a bare stub (dispatchEvent is a no-op there).
  const win = globalThis.window as any;
  if (!win.addEventListener) win.addEventListener = globalThis.addEventListener?.bind(globalThis) ?? (() => {});
  if (!win.removeEventListener) win.removeEventListener = globalThis.removeEventListener?.bind(globalThis) ?? (() => {});
  if (!win.document) win.document = globalThis.document;
});

const tick = () => new Promise<void>((r) => setTimeout(r, 0));

let n = 0;
function item(o: Partial<SessionListItem> = {}): SessionListItem {
  n += 1;
  return {
    id: `s${n}`, project_id: 'workspace', title: `Title ${n}`, origin: 'user',
    created_at: '2026-12-01T10:00:00Z', last_active_at: `2026-12-01T10:00:${String(10 + n).padStart(2, '0')}Z`,
    hidden_at: null, is_active: false, agent_id: 'ag1', crew_agent_ids: null, has_messages: true, ...o,
  } as SessionListItem;
}
function agent(o: Partial<Agent> = {}): Agent {
  return {
    id: 'ag1', name: 'Zorblat Prime', slug: 'zp', role: 'main', is_default: true, is_active: true,
    workspace_path: '', config_json: '{}', source: 'local', runtime_type: 'openrouter', runtime_ref: null,
    created_at: '', updated_at: '', ...o,
  } as Agent;
}
const proj = (id: string, name: string) => ({ id, name, sort_order: 0, created_at: '', updated_at: '' }) as Project;

let items: SessionListItem[] = [];

/** The Jobs page's rows for these sessions. */
function jobRows(...list: [session_id: string, status: string, waiting?: boolean][]): void {
  vi.mocked(api.listScheduledJobs).mockResolvedValue(
    list.map(([session_id, status, waiting]) => ({ id: `job_${session_id}`, session_id, status, waiting_on_you: !!waiting }) as ScheduledJobRow),
  );
}
const jobsGroup = () => screen.queryByRole('group', { name: 'Jobs' });
const jobsHead = () => within(jobsGroup()!).getByRole('button', { name: /^Jobs, / });
/** The Jobs group starts closed. */
async function openJobs() {
  await waitFor(() => expect(jobsGroup()).not.toBeNull());
  await fireEvent.click(jobsHead());
}

function openIt(s: SessionListItem | Session, origin: string | null = null) {
  activeChatThreadId.set(s.id);
  activeSessionOrigin.set((origin ?? s.origin) as any);
  openSessionRecord.set(s as Session);
}

async function mount(props: Record<string, unknown> = {}) {
  const r = render(SessionSwitcher, { props });
  await tick();
  return r;
}
async function openPanel() {
  await fireEvent.click(screen.getByTestId('ss-trigger'));
  await tick();
  await tick();
}

beforeEach(() => {
  vi.clearAllMocks();
  calls.length = 0;
  n = 0;
  resetSessionGroups();
  sessionStore.reset();
  jobSessionBackTarget.set(null);
  activeChatThreadId.set(null);
  activeSessionOrigin.set(null);
  activeSessionProjectId.set(null);
  openSessionRecord.set(null);
  projects.set([proj('p1', 'Pane Marketing'), proj('p2', 'Pane App')]);
  items = [];
  vi.mocked(api.listScheduledJobs).mockResolvedValue([]);
  canvasState.set({ view: 'home', data: {}, context: {} });
  vi.mocked(api.listAllSessions).mockImplementation(async () => [...items]);
  vi.mocked(api.getAgents).mockResolvedValue([agent(), agent({ id: 'ag2', name: 'Quill Second', is_default: false })]);
  vi.mocked(api.listRuntimeConnections).mockResolvedValue([
    { runtime_type: 'openrouter', connected: true, masked_credential: null, endpoint: null, error: null, agents: [] } as any,
  ]);
  vi.mocked(openSessionInChat).mockImplementation(async (s: Session) => { calls.push(`open:${s.id}`); });
  vi.mocked(api.switchSession).mockImplementation(async (id: string) => {
    calls.push(`switch:${id}`);
    const found = items.find((i) => i.id === id);
    return (found ?? item({ id })) as unknown as Session;
  });
});
afterEach(() => { cleanup(); resetSessionGroups(); });

describe('closed state', () => {
  it('shows the open session name from the open record, and nothing else (#1215: the band names the place)', async () => {
    const a = item({ id: 'A', title: 'Week 50 planning' });
    items = [a];
    openIt(a);
    await mount();
    await screen.findByTestId('ss-crew-add-btn'); // the captain has loaded: its initials would show by now
    expect(screen.getByTestId('ss-trigger').textContent?.trim()).toBe('Week 50 planning');
  });

  it('reads the open record, not sessionStore.activeSession', async () => {
    const a = item({ id: 'A', title: 'The open one' });
    const other = item({ id: 'B', title: 'Header session' });
    items = [a, other];
    openIt(a);
    sessionStore.setActiveSessionFromSwitch(other as unknown as Session);
    await mount();
    expect(screen.getByTestId('ss-trigger').textContent).toContain('The open one');
    expect(screen.getByTestId('ss-trigger').textContent).not.toContain('Header session');
  });

  it('names a project session by its project', async () => {
    const a = item({ id: 'A', title: 'Launch plan', project_id: 'p1' });
    items = [a];
    openIt(a);
    await mount();
    expect(screen.getByTestId('ss-trigger').getAttribute('aria-label')).toContain('Pane Marketing');
  });

  it('shows a neutral line when no session is open', async () => {
    await mount();
    expect(screen.getByTestId('ss-trigger').textContent).toContain('Choose a session');
  });

  it('a job session open shows the job cue and its name, and the list does not hold it', async () => {
    const job = item({ id: 'J', title: 'Daily digest', origin: 'schedule', project_id: 'p1' });
    const normal = item({ id: 'N', title: 'Normal chat' });
    items = [normal]; // the backend leaves out a job that is not on the Jobs page
    openIt(job);
    await mount();
    expect(screen.getByTestId('ss-job-cue').textContent).toBe('Job');
    expect(screen.getByTestId('ss-trigger').textContent).toContain('Daily digest');
    await openPanel();
    const panel = screen.getByTestId('ss-panel');
    expect(within(panel).queryByText('Daily digest')).toBeNull();
    expect(within(panel).getByText('Normal chat')).toBeTruthy();
  });

  it('no job cue for an ordinary session', async () => {
    const a = item({ id: 'A' });
    items = [a];
    openIt(a);
    await mount();
    expect(screen.queryByTestId('ss-job-cue')).toBeNull();
  });
});

describe('the open list', () => {
  it('#1215 in a project the picker lists it and Home; on Home, only Home', async () => {
    items = [
      item({ id: 'a', title: 'In app', project_id: 'p2' }),
      item({ id: 'b', title: 'In marketing', project_id: 'p1' }),
      item({ id: 'c', title: 'In home', project_id: 'workspace' }),
    ];
    const names = () => screen.getAllByRole('group').map((g) => g.getAttribute('aria-label'));
    openIt(items[0]);
    const { unmount } = await mount();
    await openPanel();
    expect(names(), 'the current place first, then Home').toEqual(['Pane App', 'Home']);
    expect(screen.queryByText('In marketing')).toBeNull();
    unmount();
    openIt(items[2]);
    await mount();
    await openPanel();
    expect(names()).toEqual(['Home']);
    expect(within(screen.getByTestId('ss-panel')).queryByText('In app')).toBeNull();
  });

  it('#1215 a job\'s session is tagged Job and has no Rename or Hide', async () => {
    const chat = item({ id: 'c', title: 'Only chat', project_id: 'p1' });
    items = [chat, item({ id: 'J', title: 'Weekly report', project_id: 'p1', origin: 'schedule' })];
    openIt(item({ id: 'h', title: 'Elsewhere', project_id: 'p1', hidden_at: '2026-12-02T00:00:00Z' }));
    jobRows(['J', 'pending']);
    await mount();
    await openPanel();
    await openJobs();
    const row = screen.getByText('Weekly report').closest('.session-row') as HTMLElement;
    expect(within(row).getByTestId('session-row-job').textContent).toBe('Job');
    expect(within(row).queryByLabelText('Session options')).toBeNull();
    await fireEvent.dblClick(within(row).getByText('Weekly report'));
    expect(within(row).queryByLabelText('Rename session')).toBeNull();
    // The job does not count as another session to fall back to: the only chat still cannot be hidden.
    const chatRow = screen.getByText('Only chat').closest('.session-row') as HTMLElement;
    expect(within(chatRow).queryByTestId('session-row-job')).toBeNull();
    await fireEvent.click(within(chatRow).getByLabelText('Session options'));
    expect((within(chatRow).getByRole('menuitem', { name: /Hide/ }) as HTMLButtonElement).disabled).toBe(true);
  });

  it('lists the open empty session, and leaves out another empty one', async () => {
    const open = item({ id: 'o', title: 'Open and empty', has_messages: false });
    const other = item({ id: 'e', title: 'Other empty', has_messages: false });
    items = [open, other];
    openIt(open);
    await mount();
    await openPanel();
    const panel = screen.getByTestId('ss-panel');
    expect(within(panel).getAllByText('Open and empty').length).toBeGreaterThan(0);
    expect(within(panel).queryByText('Other empty')).toBeNull();
  });

  it('puts hidden sessions in each group\'s Hidden list, and recovered ones in Home\'s', async () => {
    const open = item({ id: 'o', title: 'Open', project_id: 'p1' });
    items = [
      open,
      item({ id: 'h1', title: 'Hidden in project', project_id: 'p1', hidden_at: '2026-12-02T00:00:00Z' }),
      item({ id: 'r1', title: 'Recovered one', project_id: '__recovered__', hidden_at: '2026-12-02T00:00:00Z', origin: 'recovered' }),
    ];
    openIt(open);
    await mount();
    await openPanel();
    const panel = screen.getByTestId('ss-panel');
    // Hidden rows are not shown until the group's Hidden list is opened.
    expect(within(panel).queryByText('Recovered one')).toBeNull();
    const home = within(panel).getByRole('group', { name: 'Home' });
    await fireEvent.click(within(home).getByRole('button', { name: /Hidden \(1\)/ }));
    expect(within(home).getByText('Recovered one')).toBeTruthy();
    const proj1 = within(panel).getByRole('group', { name: 'Pane Marketing' });
    expect(within(proj1).queryByText('Recovered one')).toBeNull();
    await fireEvent.click(within(proj1).getByRole('button', { name: /Hidden \(1\)/ }));
    expect(within(proj1).getByText('Hidden in project')).toBeTruthy();
  });

  it('search narrows the rows by title and drops groups with no match', async () => {
    const open = item({ id: 'o', title: 'Brand ideas', project_id: 'p1' });
    items = [item({ id: 'a', title: 'Weekly planning' }), open, item({ id: 'c', title: 'Taxes' })];
    openIt(open);
    await mount();
    await openPanel();
    const panel = screen.getByTestId('ss-panel');
    await fireEvent.input(within(panel).getByRole('searchbox', { name: 'Search sessions' }), { target: { value: 'brand' } });
    expect(within(panel).getByText('Brand ideas')).toBeTruthy();
    expect(within(panel).queryByText('Weekly planning')).toBeNull();
    expect(within(panel).queryByText('Taxes')).toBeNull();
    expect(within(panel).queryByRole('group', { name: 'Home' })).toBeNull();
    await fireEvent.input(within(panel).getByRole('searchbox'), { target: { value: 'zzz-no-match' } });
    expect(within(panel).getByText(/No sessions match/)).toBeTruthy();
  });

  it('each row shows its captain', async () => {
    const a = item({ id: 'a', title: 'Alpha', agent_id: 'ag2' });
    items = [a];
    openIt(a);
    await mount();
    await openPanel();
    const row = within(screen.getByTestId('ss-panel')).getByText('Alpha').closest('.session-row') as HTMLElement;
    expect(within(row).getByTestId('session-row-crew-cluster').textContent).toContain('QS');
  });
});

describe('the Jobs group (#1254)', () => {
  const job = (id: string, title: string, o: Partial<SessionListItem> = {}) => item({ id, title, origin: 'schedule', ...o });
  function seed() {
    const open = item({ id: 'o', title: 'Open chat', project_id: 'p1' });
    items = [
      open,
      item({ id: 'h', title: 'Home chat' }),
      job('Jp', 'Pending report', { project_id: 'p1' }),
      job('Js', 'Paused digest'),
      job('Jd', 'Finished sweep', { project_id: 'p1' }),
      job('Jw', 'Waiting on you', { origin: 'spawn' }),
    ];
    openIt(open);
    jobRows(['Jp', 'pending'], ['Js', 'paused'], ['Jd', 'done'], ['Jw', 'done', true]);
    return open;
  }

  it('#1254 the Jobs group holds only Active jobs, is last, and starts closed', async () => {
    seed();
    await mount();
    await openPanel();
    await waitFor(() => expect(jobsGroup()).not.toBeNull());
    const panel = screen.getByTestId('ss-panel');
    expect(screen.getAllByRole('group').map((g) => g.getAttribute('aria-label'))).toEqual(['Pane Marketing', 'Home', 'Jobs']);
    expect(jobsHead().getAttribute('aria-expanded')).toBe('false');
    expect(jobsHead().getAttribute('aria-label')).toBe('Jobs, 3 sessions');
    expect(jobsHead().getAttribute('title'), 'the pane-driver finds "Jobs" by title').toBeNull();
    for (const t of ['Pending report', 'Paused digest', 'Waiting on you', 'Finished sweep']) expect(within(panel).queryByText(t)).toBeNull();
    for (const name of ['Pane Marketing', 'Home']) {
      expect(within(panel).getByRole('group', { name }).querySelector('.ss-count')!.textContent, `${name} counts its chats only`).toBe('1');
    }
    await fireEvent.click(jobsHead());
    const rows = Array.from(jobsGroup()!.querySelectorAll('.session-row'));
    expect(rows, 'only the Jobs page\'s Active ones').toHaveLength(3);
    expect(rows.every((r) => !!r.querySelector('[data-testid="session-row-job"]'))).toBe(true);
    expect(within(panel).queryByText('Finished sweep')).toBeNull();
  });

  it('#1254 search opens the Jobs group, and a search with no job drops it', async () => {
    seed();
    await mount();
    await openPanel();
    await waitFor(() => expect(jobsGroup()).not.toBeNull());
    const box = screen.getByRole('searchbox');
    await fireEvent.input(box, { target: { value: 'digest' } });
    expect(jobsHead().getAttribute('aria-expanded')).toBe('true');
    expect(within(jobsGroup()!).getByText('Paused digest')).toBeTruthy();
    expect(within(jobsGroup()!).queryByText('Pending report')).toBeNull();
    expect(screen.queryByText(/No sessions match/), 'a job is a match').toBeNull();
    await fireEvent.input(box, { target: { value: 'Home chat' } });
    expect(jobsGroup()).toBeNull();
    await fireEvent.input(box, { target: { value: 'zzz' } });
    expect(screen.getByText(/No sessions match/)).toBeTruthy();
    await fireEvent.input(box, { target: { value: '' } });
    expect(jobsHead().getAttribute('aria-expanded'), 'closed again').toBe('false');
  });

  it('#1254 an open job session leaves the group closed', async () => {
    seed();
    openIt(items[2]); // the pending job of the project
    await mount();
    await openPanel();
    await waitFor(() => expect(jobsGroup()).not.toBeNull());
    expect(jobsHead().getAttribute('aria-expanded')).toBe('false');
  });

  it('#1254 the group stays as you left it while the chat stays on screen', async () => {
    seed();
    await mount();
    await openPanel();
    await openJobs();
    await fireEvent.click(screen.getByTestId('ss-trigger'));
    await openPanel();
    await waitFor(() => expect(jobsGroup()).not.toBeNull());
    expect(jobsHead().getAttribute('aria-expanded')).toBe('true');
  });

  it('#1254 a click on the group\'s head during a search changes nothing after it', async () => {
    seed();
    await mount();
    await openPanel();
    await openJobs();
    const box = screen.getByRole('searchbox');
    await fireEvent.input(box, { target: { value: 'digest' } });
    await fireEvent.click(jobsHead());
    expect(jobsHead().getAttribute('aria-expanded')).toBe('true');
    await fireEvent.input(box, { target: { value: '' } });
    expect(jobsHead().getAttribute('aria-expanded'), 'still open, as it was left').toBe('true');
  });

  it('#1254 no Active job draws no group', async () => {
    seed();
    jobRows(['Jd', 'done']);
    await mount();
    await openPanel();
    await waitFor(() => expect(api.listScheduledJobs).toHaveBeenCalled());
    await tick(); await tick();
    expect(jobsGroup()).toBeNull();
    expect(screen.queryByText('Finished sweep')).toBeNull();
  });

  it('#1254 a failed jobs read says so', async () => {
    seed();
    const err = vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.mocked(api.listScheduledJobs).mockRejectedValue(new Error('db locked'));
    await mount();
    await openPanel();
    const failed = await screen.findByTestId('ss-failed');
    expect(failed.textContent).toMatch(/could not refresh the session list/i);
    expect(failed.textContent).not.toContain('db locked');
    jobRows(['Js', 'paused']);
    await fireEvent.click(within(failed).getByRole('button', { name: /Try again/ }));
    await waitFor(() => expect(screen.queryByTestId('ss-failed')).toBeNull());
    await waitFor(() => expect(jobsGroup()).not.toBeNull());
    err.mockRestore();
  });
});

describe('a Home chat beside a project (#1255)', () => {
  const desk = (view: string, projectId?: string) =>
    canvasState.set({ view, data: {}, context: projectId ? { projectId, noteId: 'n1' } : {} } as any);
  const names = () => screen.getAllByRole('group').map((g) => g.getAttribute('aria-label'));
  function seed() {
    items = [
      item({ id: 'h', title: 'Home chat' }),
      item({ id: 'a', title: 'In app', project_id: 'p2' }),
      item({ id: 'b', title: 'In marketing', project_id: 'p1' }),
    ];
    openIt(items[0]);
  }
  const newBeside = () => screen.queryByTestId('ss-new-beside');

  it.each([['kanban'], ['note_editor'], ['project_config']])('#1255 a Home chat beside a project lists Home, then that project (%s)', async (view) => {
    seed();
    desk(view, 'p2');
    await mount();
    await openPanel();
    expect(names()).toEqual(['Home', 'Pane App']);
    expect(within(screen.getByRole('group', { name: 'Pane App' })).getByText('In app'), 'open by default').toBeTruthy();
    expect(screen.queryByText('In marketing')).toBeNull();
    expect(newBeside(), 'it has sessions, so no row').toBeNull();
    expect(screen.getByTestId('ss-new-here').textContent, 'New session stays on the chat\'s place').toBe('New session in Home');
  });

  it.each([['all_tasks'], ['home'], ['trash']])('#1255 with no project on the Desk, only Home (%s)', async (view) => {
    seed();
    // A page that spans projects may still carry the last one in its context. It is not "beside".
    desk(view, 'p2');
    await mount();
    await openPanel();
    expect(names()).toEqual(['Home']);
    expect(newBeside()).toBeNull();
  });

  it('#1255 a project chat beside another project\'s item is unchanged', async () => {
    seed();
    openIt(items[2]);
    desk('kanban', 'p2');
    await mount();
    await openPanel();
    expect(names()).toEqual(['Pane Marketing', 'Home']);
    expect(screen.queryByText('In app')).toBeNull();
    expect(newBeside()).toBeNull();
  });

  it('#1255 the list follows the Desk while it is open', async () => {
    seed();
    await mount();
    await openPanel();
    expect(names()).toEqual(['Home']);
    desk('kanban', 'p1');
    await waitFor(() => expect(names()).toEqual(['Home', 'Pane Marketing']));
  });

  it('#1255 picking the project\'s session switches to it and leaves the Desk', async () => {
    seed();
    desk('note_editor', 'p2');
    const before = get(canvasState);
    await mount();
    await openPanel();
    await fireEvent.click(within(screen.getByTestId('ss-panel')).getByText('In app'));
    await waitFor(() => expect(calls).toEqual(['switch:a', 'open:a']));
    expect(api.switchSession).toHaveBeenCalledWith('a');
    expect(get(canvasState)).toBe(before);
  });

  it('#1255 a project with no past sessions gets a "New session in <project>" row, which opens the window on it', async () => {
    seed();
    items = items.filter((s) => s.project_id !== 'p2');
    // A greeting-only session is not a past session.
    items.push(item({ id: 'g', project_id: 'p2', has_messages: false }));
    desk('kanban', 'p2');
    await mount();
    await openPanel();
    const row = await screen.findByTestId('ss-new-beside');
    expect(row.textContent?.trim()).toBe('New session in Pane App');
    expect(names()).toEqual(['Home']);
    expect(screen.getByTestId('ss-new-here').textContent).toBe('New session in Home');
    await fireEvent.click(row);
    await waitFor(() => expect((screen.getByRole('combobox') as HTMLInputElement).value).toBe('Pane App'));
    expect(screen.queryByTestId('ss-panel')).toBeNull();
  });

  it('#1255 the list\'s last row still opens the window on Home, after the project\'s row was used', async () => {
    seed();
    items = items.filter((s) => s.project_id !== 'p2');
    desk('kanban', 'p2');
    await mount();
    await openPanel();
    await fireEvent.click(await screen.findByTestId('ss-new-beside'));
    await waitFor(() => expect(screen.getByTestId('ns-sheet')).toBeTruthy());
    await fireEvent.keyDown(screen.getByTestId('ns-name'), { key: 'Escape' });
    await waitFor(() => expect(screen.queryByTestId('ns-sheet')).toBeNull());
    await openPanel();
    await fireEvent.click(screen.getByTestId('ss-new-here'));
    await waitFor(() => expect((screen.getByRole('combobox') as HTMLInputElement).value).toBe('Home'));
  });

  describe('a session made there', () => {
    beforeEach(() => {
      vi.mocked(api.createSessionWithCrew).mockImplementation(async (projectId: string) => item({ id: 'made', project_id: projectId }) as unknown as Session);
    });
    async function seedBesideNote() {
      seed();
      items = items.filter((s) => s.project_id !== 'p2');
      desk('note_editor', 'p2');
      await mount();
      return get(canvasState);
    }
    const start = async () => {
      await fireEvent.click(screen.getByTestId('ns-start-btn'));
      await waitFor(() => expect(openSessionInChat).toHaveBeenCalled());
    };
    const choose = async (name: RegExp) => {
      await fireEvent.click(screen.getByRole('combobox'));
      await fireEvent.click(screen.getByRole('option', { name }));
    };

    it('#1255 from the row, the note stays on the Desk', async () => {
      const before = await seedBesideNote();
      await openPanel();
      await fireEvent.click(await screen.findByTestId('ss-new-beside'));
      await waitFor(() => expect(screen.getByTestId('ns-sheet')).toBeTruthy());
      await start();
      expect(vi.mocked(api.createSessionWithCrew).mock.calls[0][0]).toBe('p2');
      expect(get(canvasState)).toBe(before);
    });

    it('#1255 from the row, another project chosen in the window moves you there', async () => {
      await seedBesideNote();
      await openPanel();
      await fireEvent.click(await screen.findByTestId('ss-new-beside'));
      await waitFor(() => expect(screen.getByTestId('ns-sheet')).toBeTruthy());
      await choose(/Pane Marketing/);
      await start();
      await waitFor(() => expect(get(canvasState).view).toBe('kanban'));
      expect(get(canvasState).context.projectId).toBe('p1');
    });

    it('#1255 from the band\'s button the same project moves you to its board, even after the row was used', async () => {
      await seedBesideNote();
      await openPanel();
      await fireEvent.click(await screen.findByTestId('ss-new-beside'));
      await waitFor(() => expect(screen.getByTestId('ns-sheet')).toBeTruthy());
      await fireEvent.keyDown(screen.getByTestId('ns-name'), { key: 'Escape' });
      await waitFor(() => expect(screen.queryByTestId('ns-sheet')).toBeNull());
      await fireEvent.click(screen.getByTestId('ss-new-line'));
      await waitFor(() => expect(screen.getByTestId('ns-sheet')).toBeTruthy());
      await choose(/Pane App/);
      await start();
      await waitFor(() => expect(get(canvasState).view).toBe('kanban'));
      expect(get(canvasState).context.projectId).toBe('p2');
    });
  });

  it('#1255 hidden sessions are past sessions, a job\'s is not, and a search shows no row', async () => {
    seed();
    items = items.filter((s) => s.project_id !== 'p2');
    items.push(item({ id: 'x', title: 'Tucked', project_id: 'p2', hidden_at: '2026-12-02T00:00:00Z' }));
    desk('kanban', 'p2');
    const { unmount } = await mount();
    await openPanel();
    await waitFor(() => expect(names()).toEqual(['Home', 'Pane App']));
    expect(newBeside(), 'it has a hidden session').toBeNull();
    unmount();
    resetSessionGroups();
    items = items.filter((s) => s.id !== 'x');
    items.push(item({ id: 'J', title: 'App job', project_id: 'p2', origin: 'schedule' }));
    jobRows(['J', 'pending']);
    await mount();
    await openPanel();
    await waitFor(() => expect(jobsGroup()).not.toBeNull());
    expect(newBeside(), 'a job\'s session is not one of them').not.toBeNull();
    await fireEvent.input(screen.getByRole('searchbox'), { target: { value: 'Home' } });
    expect(newBeside()).toBeNull();
  });

  it('#1255 no row before the session list has been read, or when it could not be', async () => {
    seed();
    desk('kanban', 'p2');
    const err = vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.mocked(api.listAllSessions).mockRejectedValue(new Error('no'));
    await mount();
    await openPanel();
    await screen.findByTestId('ss-failed');
    expect(newBeside()).toBeNull();
    err.mockRestore();
  });

  it.each([['deleted'], ['sys']])('#1255 a Desk project that is not offered for a session adds nothing (%s)', async (id) => {
    seed();
    projects.update((all) => [...all, { ...proj('sys', 'Built in'), is_system: true } as Project]);
    desk('kanban', id);
    await mount();
    await openPanel();
    await tick(); await tick();
    expect(names()).toEqual(['Home']);
    expect(newBeside()).toBeNull();
  });
});

describe('row menu', () => {
  it('has exactly Rename and Hide, and no move item', async () => {
    const open = item({ id: 'o', title: 'Open' });
    const b = item({ id: 'b', title: 'Other row' });
    items = [open, b];
    openIt(open);
    await mount();
    await openPanel();
    const row = within(screen.getByTestId('ss-panel')).getByText('Other row').closest('.session-row') as HTMLElement;
    await fireEvent.click(within(row).getByRole('button', { name: 'Session options' }));
    const menu = within(row).getByRole('menu');
    const labels = within(menu).getAllByRole('menuitem').map((m) => m.textContent!.replace(/\s+/g, ' ').trim());
    expect(labels).toEqual(['✏ Rename', 'Hide — reversible']);
    expect(menu.textContent!.toLowerCase()).not.toMatch(/move|delete|remove/);
  });

  it('a hidden row offers Unhide and nothing else', async () => {
    const open = item({ id: 'o', title: 'Open' });
    items = [open, item({ id: 'h', title: 'Tucked away', hidden_at: '2026-12-02T00:00:00Z' })];
    openIt(open);
    await mount();
    await openPanel();
    const panel = screen.getByTestId('ss-panel');
    await fireEvent.click(within(panel).getByRole('button', { name: /Hidden \(1\)/ }));
    const row = within(panel).getByText('Tucked away').closest('.session-row') as HTMLElement;
    expect(within(row).getByRole('button', { name: 'Unhide session' })).toBeTruthy();
    expect(within(row).queryByRole('button', { name: 'Session options' })).toBeNull();
  });

  it('Hide is disabled on the open row and a short reason shows', async () => {
    const open = item({ id: 'o', title: 'Open row' });
    items = [open, item({ id: 'b', title: 'Second' })];
    openIt(open);
    await mount();
    await openPanel();
    const row = within(screen.getByTestId('ss-panel')).getAllByText('Open row')[0].closest('.session-row') as HTMLElement;
    await fireEvent.click(within(row).getByRole('button', { name: 'Session options' }));
    const hide = within(row).getByRole('menuitem', { name: /Hide/ }) as HTMLButtonElement;
    expect(hide.disabled).toBe(true);
    expect(screen.getByTestId('ss-open-note').textContent).toMatch(/open/i);
    await fireEvent.click(hide);
    expect(api.hideSession).not.toHaveBeenCalled();
  });

  it('the open row\'s disabled Hide gives the real reason, not the only-visible text (#905c)', async () => {
    const open = item({ id: 'o', title: 'Open row' });
    items = [open, item({ id: 'b', title: 'Second' })];
    openIt(open);
    await mount();
    await openPanel();
    const row = within(screen.getByTestId('ss-panel')).getAllByText('Open row')[0].closest('.session-row') as HTMLElement;
    await fireEvent.click(within(row).getByRole('button', { name: 'Session options' }));
    const hide = within(row).getByRole('menuitem', { name: /Hide/ }) as HTMLButtonElement;
    expect(hide.title).toBe('This session is open. Switch to another session to hide it.');
    expect(hide.title).not.toMatch(/only visible/);
  });

  it('a group\'s only visible session that is not open keeps the only-visible reason (#905c)', async () => {
    const open = item({ id: 'o', title: 'Open', project_id: 'p1' });
    const lone = item({ id: 'l', title: 'Lone Home row' });
    items = [open, lone];
    openIt(open);
    await mount();
    await openPanel();
    const panel = screen.getByTestId('ss-panel');
    const row = within(panel).getByText('Lone Home row').closest('.session-row') as HTMLElement;
    await fireEvent.click(within(row).getByRole('button', { name: 'Session options' }));
    const hide = within(row).getByRole('menuitem', { name: /Hide/ }) as HTMLButtonElement;
    expect(hide.title).toBe('Cannot hide the only visible session');
  });

  it('Enter in a row\'s rename box renames it and does not switch to it (#905c)', async () => {
    const open = item({ id: 'o', title: 'Open one' });
    const b = item({ id: 'b', title: 'Other row' });
    items = [open, b];
    openIt(open);
    await mount();
    await openPanel();
    const row = within(screen.getByTestId('ss-panel')).getByText('Other row').closest('.session-row') as HTMLElement;
    await fireEvent.click(within(row).getByRole('button', { name: 'Session options' }));
    await fireEvent.click(within(row).getByRole('menuitem', { name: /Rename/ }));
    const input = within(row).getByLabelText('Rename session') as HTMLInputElement;
    await fireEvent.input(input, { target: { value: 'Renamed' } });
    await fireEvent.keyDown(input, { key: 'Enter' });
    await waitFor(() => expect(api.renameSession).toHaveBeenCalledWith('b', 'Renamed'));
    expect(api.switchSession).not.toHaveBeenCalled();
  });

  it('Hide is disabled for the only visible session of a group', async () => {
    const open = item({ id: 'o', title: 'Open', project_id: 'p1' });
    const lone = item({ id: 'l', title: 'Lone Home row' });
    items = [open, lone];
    openIt(open);
    await mount();
    await openPanel();
    const panel = screen.getByTestId('ss-panel');
    const row = within(panel).getByText('Lone Home row').closest('.session-row') as HTMLElement;
    await fireEvent.click(within(row).getByRole('button', { name: 'Session options' }));
    expect((within(row).getByRole('menuitem', { name: /Hide/ }) as HTMLButtonElement).disabled).toBe(true);
  });

  it('hide, unhide, and rename each cause one list refresh and call the backend', async () => {
    const open = item({ id: 'o', title: 'Open' });
    const b = item({ id: 'b', title: 'Row B' });
    const c = item({ id: 'c', title: 'Row C' });
    const h = item({ id: 'h', title: 'Row H', hidden_at: '2026-12-02T00:00:00Z' });
    items = [open, b, c, h];
    openIt(open);
    await mount();
    await openPanel();
    const panel = screen.getByTestId('ss-panel');
    const listCalls = () => vi.mocked(api.listAllSessions).mock.calls.length;

    let before = listCalls();
    let row = within(panel).getByText('Row B').closest('.session-row') as HTMLElement;
    await fireEvent.click(within(row).getByRole('button', { name: 'Session options' }));
    await fireEvent.click(within(row).getByRole('menuitem', { name: /Hide/ }));
    await waitFor(() => expect(api.hideSession).toHaveBeenCalledWith('b'));
    await tick(); await tick();
    expect(listCalls()).toBe(before + 1);

    await fireEvent.click(within(panel).getByRole('button', { name: /Hidden/ }));
    before = listCalls();
    row = within(panel).getByText('Row H').closest('.session-row') as HTMLElement;
    await fireEvent.click(within(row).getByRole('button', { name: 'Unhide session' }));
    await waitFor(() => expect(api.unhideSession).toHaveBeenCalledWith('h'));
    await tick(); await tick();
    expect(listCalls()).toBe(before + 1);

    before = listCalls();
    row = within(panel).getByText('Row C').closest('.session-row') as HTMLElement;
    await fireEvent.click(within(row).getByRole('button', { name: 'Session options' }));
    await fireEvent.click(within(row).getByRole('menuitem', { name: /Rename/ }));
    const input = within(row).getByLabelText('Rename session') as HTMLInputElement;
    await fireEvent.input(input, { target: { value: 'Row C renamed' } });
    await fireEvent.keyDown(input, { key: 'Enter' });
    await waitFor(() => expect(api.renameSession).toHaveBeenCalledWith('c', 'Row C renamed'));
    await tick(); await tick();
    expect(api.switchSession).not.toHaveBeenCalled(); // Enter in the rename box must not also pick the row
    expect(listCalls()).toBe(before + 1);
  });

  it('a failed rename keeps the old title on the closed line and in the open record, and shows the error', async () => {
    const open = item({ id: 'o', title: 'Old title' });
    items = [open];
    openIt(open);
    vi.mocked(api.renameSession).mockRejectedValueOnce(new Error('disk full'));
    const err = vi.spyOn(console, 'error').mockImplementation(() => {});
    await mount();
    await openPanel();
    const panel = screen.getByTestId('ss-panel');
    const row = within(panel).getByText('Old title').closest('.session-row') as HTMLElement;
    await fireEvent.click(within(row).getByRole('button', { name: 'Session options' }));
    await fireEvent.click(within(row).getByRole('menuitem', { name: /Rename/ }));
    const input = within(row).getByLabelText('Rename session') as HTMLInputElement;
    await fireEvent.input(input, { target: { value: 'Unsaved new name' } });
    await fireEvent.keyDown(input, { key: 'Enter' });
    await waitFor(() => expect(api.renameSession).toHaveBeenCalledWith('o', 'Unsaved new name'));
    await tick(); await tick();
    expect(screen.getByText('Could not rename that session.')).toBeTruthy();
    expect(get(openSessionRecord)?.title).toBe('Old title');
    expect(screen.getByTestId('ss-trigger').textContent).toContain('Old title');
    expect(screen.getByTestId('ss-trigger').textContent).not.toContain('Unsaved new name');
    err.mockRestore();
  });

  it('after a row action in another project, the open session is still the one in the header store', async () => {
    const open = item({ id: 'o', title: 'Open in a project', project_id: 'p1' });
    const other = item({ id: 'x', title: 'Home row' });
    const other2 = item({ id: 'y', title: 'Second Home row' });
    items = [open, other, other2];
    openIt(open);
    sessionStore.setActiveSessionFromSwitch(open as unknown as Session);
    // The store reload for Home would make its own active session the header's session.
    vi.mocked(api.listSessions).mockResolvedValue([{ ...other, is_active: true } as unknown as Session]);
    await mount();
    await openPanel();
    const panel = screen.getByTestId('ss-panel');
    const row = within(panel).getByText('Home row').closest('.session-row') as HTMLElement;
    await fireEvent.click(within(row).getByRole('button', { name: 'Session options' }));
    await fireEvent.click(within(row).getByRole('menuitem', { name: /Hide/ }));
    await waitFor(() => expect(api.hideSession).toHaveBeenCalledWith('x'));
    await tick(); await tick();
    expect(get(sessionStore).activeSession?.id).toBe('o');
    expect(get(openSessionRecord)?.id).toBe('o');
  });
});

describe('switching', () => {
  it('sends switch_session first, then clears the back target, then opens the session', async () => {
    const open = item({ id: 'o', title: 'Open' });
    const target = item({ id: 't', title: 'Target row' });
    items = [open, target];
    openIt(open);
    jobSessionBackTarget.set('prev');
    vi.mocked(openSessionInChat).mockImplementation(async (s: Session) => {
      calls.push(`open:${s.id};back=${get(jobSessionBackTarget)}`);
    });
    await mount();
    await openPanel();
    const panel = screen.getByTestId('ss-panel');
    await fireEvent.click(within(panel).getByText('Target row'));
    await waitFor(() => expect(calls.length).toBe(2));
    expect(calls).toEqual(['switch:t', 'open:t;back=null']);
    // The list closes after a pick.
    expect(screen.queryByTestId('ss-panel')).toBeNull();
  });

  it('hands over the session record that switch_session returned', async () => {
    const open = item({ id: 'o', title: 'Open' });
    const target = item({ id: 't', title: 'Target' });
    items = [open, target];
    openIt(open);
    const fresh = { ...target, title: 'Fresh from backend' } as unknown as Session;
    vi.mocked(api.switchSession).mockResolvedValue(fresh);
    await mount();
    await openPanel();
    await fireEvent.click(within(screen.getByTestId('ss-panel')).getByText('Target'));
    await waitFor(() => expect(openSessionInChat).toHaveBeenCalled());
    expect(vi.mocked(openSessionInChat).mock.calls[0][0]).toBe(fresh);
  });

  it('a failed switch opens nothing, keeps the back target, and tells the user', async () => {
    const open = item({ id: 'o', title: 'Open' });
    const target = item({ id: 't', title: 'Target' });
    items = [open, target];
    openIt(open);
    jobSessionBackTarget.set('prev');
    vi.mocked(api.switchSession).mockRejectedValue(new Error('boom'));
    const err = vi.spyOn(console, 'error').mockImplementation(() => {});
    await mount();
    await openPanel();
    await fireEvent.click(within(screen.getByTestId('ss-panel')).getByText('Target'));
    await waitFor(() => expect(screen.getByRole('alert').textContent).toMatch(/could not open/i));
    expect(openSessionInChat).not.toHaveBeenCalled();
    expect(get(jobSessionBackTarget)).toBe('prev');
    expect(err).toHaveBeenCalled();
    err.mockRestore();
  });

  it('#1215 picking a job\'s session is a visit: Back returns to the session you were in', async () => {
    const open = item({ id: 'o', title: 'Open' });
    items = [open, item({ id: 'J', title: 'A job', origin: 'schedule' })];
    openIt(open);
    jobRows(['J', 'pending']);
    await mount();
    await openPanel();
    await openJobs();
    await fireEvent.click(within(screen.getByTestId('ss-panel')).getByText('A job'));
    await waitFor(() => expect(calls).toEqual(['switch:J', 'open:J']));
    expect(get(jobSessionBackTarget)).toBe('o');
  });

  it('works when the open session is a job session', async () => {
    const job = item({ id: 'J', title: 'A job', origin: 'spawn' });
    const target = item({ id: 't', title: 'Back to chat' });
    items = [target];
    openIt(job);
    jobSessionBackTarget.set('t');
    await mount();
    await openPanel();
    await fireEvent.click(within(screen.getByTestId('ss-panel')).getByText('Back to chat'));
    await waitFor(() => expect(calls).toContain('open:t'));
    expect(get(jobSessionBackTarget)).toBeNull();
  });
});

describe('new session', () => {
  async function startNew(openItem: SessionListItem) {
    items = [openItem];
    openIt(openItem);
    await mount();
    await fireEvent.click(screen.getByTestId('ss-new-line'));
    await waitFor(() => expect(screen.getByTestId('ns-sheet')).toBeTruthy());
  }

  it('from a Home session creates in Home and opens the result', async () => {
    const created = item({ id: 'new1', title: '' }) as unknown as Session;
    vi.mocked(api.createSession).mockResolvedValue(created);
    vi.mocked(api.createSessionWithCrew).mockResolvedValue(created);
    await startNew(item({ id: 'o', title: 'Open' }));
    await fireEvent.click(screen.getByTestId('ns-start-btn'));
    await waitFor(() => expect(openSessionInChat).toHaveBeenCalled());
    expect(vi.mocked(api.createSessionWithCrew).mock.calls[0] ?? vi.mocked(api.createSession).mock.calls[0]).toBeTruthy();
    const call = (vi.mocked(api.createSessionWithCrew).mock.calls[0] ?? vi.mocked(api.createSession).mock.calls[0]) as unknown[];
    expect(call[0]).toBe('workspace');
  });

  it('#1215 from a project session the window opens on that project and creates there', async () => {
    vi.mocked(api.createSessionWithCrew).mockResolvedValue(item({ id: 'new2', project_id: 'p2' }) as unknown as Session);
    activeSessionProjectId.set('p2');
    await startNew(item({ id: 'o', title: 'Open', project_id: 'p2' }));
    expect((screen.getByRole('combobox') as HTMLInputElement).value).toBe('Pane App');
    await fireEvent.click(screen.getByTestId('ns-start-btn'));
    await waitFor(() => expect(openSessionInChat).toHaveBeenCalled());
    expect(vi.mocked(api.createSessionWithCrew).mock.calls[0][0]).toBe('p2');
  });

  it('#1215 the New session window stays open, with its choices, when the chat moves', async () => {
    await startNew(item({ id: 'o', title: 'Open' }));
    await fireEvent.input(screen.getByTestId('ns-name'), { target: { value: 'Launch' } });
    await fireEvent.click(screen.getByRole('combobox'));
    await fireEvent.click(screen.getByRole('option', { name: /Pane App/ }));
    openIt(item({ id: 'm', title: 'Moved', project_id: 'p1' }));
    await tick();
    expect((screen.getByTestId('ns-name') as HTMLInputElement).value).toBe('Launch');
    expect((screen.getByRole('combobox') as HTMLInputElement).value).toBe('Pane App');
  });

  it('#1215 the list and the crew box close when the chat moves', async () => {
    const o = item({ id: 'o', title: 'Open' });
    items = [o];
    openIt(o);
    await mount();
    await openPanel();
    openIt(item({ id: 'm', title: 'Moved', project_id: 'p1' }));
    await tick();
    expect(screen.queryByTestId('ss-panel')).toBeNull();
    await fireEvent.click(screen.getByTestId('ss-crew-add-btn'));
    await waitFor(() => expect(document.querySelector('.ecp-pop')).not.toBeNull());
    openIt(o);
    await tick();
    expect(document.querySelector('.ecp-pop')).toBeNull();
  });

  it('a chosen project and a typed name reach the create call (#906)', async () => {
    vi.mocked(api.createSessionWithCrew).mockResolvedValue(item({ id: 'new5', project_id: 'p2' }) as unknown as Session);
    await startNew(item({ id: 'o', title: 'Open' }));
    await fireEvent.input(screen.getByTestId('ns-name'), { target: { value: ' Launch ' } });
    await fireEvent.click(screen.getByRole('combobox'));
    await fireEvent.click(screen.getByRole('option', { name: /Pane App/ }));
    await fireEvent.click(screen.getByTestId('ns-start-btn'));
    await waitFor(() => expect(openSessionInChat).toHaveBeenCalled());
    expect(api.createSessionWithCrew).toHaveBeenCalledWith('p2', 'ag1', [], 'Launch');
  });

  it('the window no longer shows the open session\'s group under its title (#906)', async () => {
    await startNew(item({ id: 'o', title: 'Open', project_id: 'p2' }));
    expect(screen.getByTestId('ns-sheet').querySelector('.ns-h small')).toBeNull();
  });

  it('from a recovered session creates in Home', async () => {
    vi.mocked(api.createSessionWithCrew).mockResolvedValue(item({ id: 'new3' }) as unknown as Session);
    vi.mocked(api.createSession).mockResolvedValue(item({ id: 'new3' }) as unknown as Session);
    await startNew(item({ id: 'o', title: 'Open', project_id: '__recovered__', origin: 'recovered' }));
    await fireEvent.click(screen.getByTestId('ns-start-btn'));
    await waitFor(() => expect(openSessionInChat).toHaveBeenCalled());
    const call = (vi.mocked(api.createSessionWithCrew).mock.calls[0] ?? vi.mocked(api.createSession).mock.calls[0]) as unknown[];
    expect(call[0]).toBe('workspace');
  });

  it('a failed create shows a plain error and opens nothing', async () => {
    vi.mocked(api.createSessionWithCrew).mockRejectedValue(new Error('nope'));
    vi.mocked(api.createSession).mockRejectedValue(new Error('nope'));
    const err = vi.spyOn(console, 'error').mockImplementation(() => {});
    await startNew(item({ id: 'o', title: 'Open' }));
    await fireEvent.click(screen.getByTestId('ns-start-btn'));
    await waitFor(() => expect(screen.getByRole('alert').textContent).toMatch(/could not start/i));
    expect(openSessionInChat).not.toHaveBeenCalled();
    err.mockRestore();
  });

  it('New session keeps its words for screen readers when the band draws it as a plus', async () => {
    const o = item({ id: 'o', title: 'Open' });
    items = [o];
    openIt(o);
    await mount();
    const btn = screen.getByTestId('ss-new-line');
    expect(btn.textContent?.trim()).toBe('New session');
    expect(screen.getByRole('button', { name: 'New session' })).toBe(btn);
    expect(btn.getAttribute('title')).toBe('New session');
    // The icon form hides the words by clipping them, never by removing them.
    const src = readFileSync(resolve(__dirname, 'SessionSwitcher.svelte'), 'utf8');
    expect(src).toMatch(/data-compact[^{]*\.ss-word \{[^}]*clip-path: inset\(50%\)/);
    expect(src).not.toMatch(/\.ss-word\s*\{[^}]*display:\s*none/);
  });

  it('the trigger has a floor so the name cannot collapse to a bare caret', () => {
    const src = readFileSync(resolve(__dirname, 'SessionSwitcher.svelte'), 'utf8');
    expect(src).toMatch(/\.ss-trigger \{[^}]*min-width: var\(--chat-band-session-min\)/);
    expect(src).toMatch(/\.ss-name \{[^}]*text-overflow: ellipsis/);
  });

  it('#1215 the list\'s last row starts a session in the current place', async () => {
    const o = item({ id: 'o', title: 'Open', project_id: 'p1' });
    items = [o];
    openIt(o);
    await mount();
    await openPanel();
    const last = screen.getByTestId('ss-new-here');
    expect(last.textContent?.trim()).toBe('New session in Pane Marketing');
    expect(Array.from(screen.getByTestId('ss-panel').querySelectorAll('button')).at(-1)).toBe(last);
    await fireEvent.click(last);
    await waitFor(() => expect((screen.getByRole('combobox') as HTMLInputElement).value).toBe('Pane Marketing'));
    expect(screen.queryByTestId('ss-panel')).toBeNull();
  });

  it('the band\'s button works with the list open (#1079)', async () => {
    const o = item({ id: 'o', title: 'Open' });
    items = [o];
    openIt(o);
    await mount();
    await openPanel();
    expect(screen.queryByTestId('ss-new-panel')).toBeNull();
    await fireEvent.click(screen.getByTestId('ss-new-line'));
    await waitFor(() => expect(screen.getByTestId('ns-sheet')).toBeTruthy());
  });
});

describe('crew chip', () => {
  it('opens the crew popover and saves through updateSessionCrew', async () => {
    const o = item({ id: 'o', title: 'Open' });
    items = [o];
    openIt(o);
    vi.mocked(api.updateSessionCrew).mockResolvedValue({ ...o, crew_agent_ids: '["ag2"]' } as unknown as Session);
    await mount();
    const btn = await screen.findByTestId('ss-crew-add-btn');
    await fireEvent.click(btn);
    expect(screen.getByText(/Applies to the next job/)).toBeTruthy();
    await fireEvent.click(screen.getByText('Quill Second'));
    await fireEvent.click(screen.getByTestId('ecp-save-btn'));
    await waitFor(() => expect(api.updateSessionCrew).toHaveBeenCalledWith('o', ['ag2']));
    await waitFor(() => expect(get(openSessionRecord)?.crew_agent_ids).toBe('["ag2"]'));
  });

  it('shows the number of crew, and their names on hover, when the session has a crew (#1215)', async () => {
    const o = item({ id: 'o', title: 'Open', crew_agent_ids: '["ag2"]' });
    items = [o];
    openIt(o);
    await mount();
    const btn = await screen.findByTestId('ss-crew-btn');
    expect(btn.querySelector('.ss-crew-count')?.textContent).toBe('1');
    expect(btn.getAttribute('title')).toBe('Crew: Quill Second');
  });

  it('an OpenClaw captain shows "own crew" with no button', async () => {
    vi.mocked(api.getAgents).mockResolvedValue([agent({ id: 'oc', name: 'Gateway One', runtime_type: 'openclaw', runtime_ref: 'x' })]);
    const o = item({ id: 'o', title: 'Open', agent_id: 'oc' });
    items = [o];
    openIt(o);
    await mount();
    await waitFor(() => expect(screen.getByTestId('ss-own-crew')).toBeTruthy());
    expect(screen.queryByTestId('ss-crew-btn')).toBeNull();
    expect(screen.queryByTestId('ss-crew-add-btn')).toBeNull();
  });
});

describe('failed state', () => {
  it('shows a plain failed line with the last good list still visible, and Try again refreshes', async () => {
    const o = item({ id: 'o', title: 'Kept visible' });
    items = [o];
    openIt(o);
    await mount();
    await openPanel();
    const panel = screen.getByTestId('ss-panel');
    expect(within(panel).getByText('Kept visible')).toBeTruthy();
    expect(within(panel).queryByTestId('ss-failed')).toBeNull();
    const err = vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.mocked(api.listAllSessions).mockRejectedValueOnce(new Error('db locked'));
    const { refreshSessionGroups } = await import('$lib/stores/sessionGroups');
    await refreshSessionGroups();
    await waitFor(() => expect(get(sessionGroupsFailed)).toBe(true));
    const failed = await within(panel).findByTestId('ss-failed');
    expect(failed.textContent).toMatch(/could not refresh/i);
    expect(failed.textContent).not.toContain('db locked');
    expect(within(panel).getByText('Kept visible')).toBeTruthy();
    const before = vi.mocked(api.listAllSessions).mock.calls.length;
    await fireEvent.click(within(failed).getByRole('button', { name: /Try again/ }));
    await waitFor(() => expect(vi.mocked(api.listAllSessions).mock.calls.length).toBe(before + 1));
    await waitFor(() => expect(within(panel).queryByTestId('ss-failed')).toBeNull());
    err.mockRestore();
  });
});

describe('group store use', () => {
  it('makes no list call while the panel is closed, and stops watching after it closes', async () => {
    const o = item({ id: 'o', title: 'Open' });
    items = [o];
    openIt(o);
    await mount();
    expect(api.listAllSessions).not.toHaveBeenCalled();
    await openPanel();
    expect(api.listAllSessions).toHaveBeenCalledTimes(1);
    await fireEvent.keyDown(screen.getByTestId('ss-panel'), { key: 'Escape' });
    await tick();
    activeChatThreadId.set('another');
    await tick(); await tick();
    expect(api.listAllSessions).toHaveBeenCalledTimes(1);
  });
});

describe('keyboard and roles', () => {
  it('the trigger announces a popup and its state', async () => {
    const o = item({ id: 'o', title: 'Open' });
    items = [o];
    openIt(o);
    await mount();
    const t = screen.getByTestId('ss-trigger');
    expect(t.tagName).toBe('BUTTON');
    expect(t.getAttribute('aria-haspopup')).toBe('dialog');
    expect(t.getAttribute('aria-expanded')).toBe('false');
    expect(t.getAttribute('aria-label')).toMatch(/Switch session/);
    await openPanel();
    expect(t.getAttribute('aria-expanded')).toBe('true');
    const panel = screen.getByRole('dialog', { name: 'Sessions' });
    expect(panel).toBeTruthy();
  });

  it('opens with the keyboard, moves with arrows, selects with Enter, and Escape closes with focus back on the trigger', async () => {
    const open = item({ id: 'o', title: 'Open one' });
    const second = item({ id: 't', title: 'Second one' });
    items = [open, second];
    openIt(open);
    await mount();
    const trigger = screen.getByTestId('ss-trigger');
    trigger.focus();
    await fireEvent.keyDown(trigger, { key: 'Enter' }); // a button's Enter opens through click
    await fireEvent.click(trigger);
    await tick(); await tick();
    const panel = screen.getByTestId('ss-panel');
    const search = within(panel).getByRole('searchbox');
    await waitFor(() => expect(document.activeElement).toBe(search));
    await fireEvent.keyDown(panel, { key: 'ArrowDown' });
    const focusables = () => Array.from(panel.querySelectorAll<HTMLElement>('[data-ss-nav], .session-row'));
    expect(focusables().length).toBeGreaterThan(2);
    expect(document.activeElement).toBe(focusables()[1]);
    // Move down to the "Second one" row and press Enter.
    const rowEl = within(panel).getByText('Second one').closest('.session-row') as HTMLElement;
    while (document.activeElement !== rowEl) {
      const before = document.activeElement;
      await fireEvent.keyDown(panel, { key: 'ArrowDown' });
      if (document.activeElement === before) break;
    }
    expect(document.activeElement).toBe(rowEl);
    await fireEvent.keyDown(rowEl, { key: 'Enter' });
    await waitFor(() => expect(calls).toContain('open:t'));
    expect(screen.queryByTestId('ss-panel')).toBeNull();

    // Escape closes and returns focus to the trigger.
    await fireEvent.click(trigger);
    await tick();
    await fireEvent.keyDown(screen.getByTestId('ss-panel'), { key: 'Escape' });
    expect(screen.queryByTestId('ss-panel')).toBeNull();
    expect(document.activeElement).toBe(trigger);
  });

  it('ArrowUp from the first stop stays put, and arrows do not steal keys from the rename input', async () => {
    const open = item({ id: 'o', title: 'Open one' });
    const b = item({ id: 'b', title: 'Rename me' });
    items = [open, b];
    openIt(open);
    await mount();
    await openPanel();
    const panel = screen.getByTestId('ss-panel');
    const search = within(panel).getByRole('searchbox');
    await fireEvent.keyDown(panel, { key: 'ArrowUp' });
    expect(document.activeElement).toBe(search);
    const row = within(panel).getByText('Rename me').closest('.session-row') as HTMLElement;
    await fireEvent.click(within(row).getByRole('button', { name: 'Session options' }));
    await fireEvent.click(within(row).getByRole('menuitem', { name: /Rename/ }));
    const input = within(row).getByLabelText('Rename session') as HTMLInputElement;
    input.focus();
    await fireEvent.keyDown(input, { key: 'ArrowDown' });
    expect(document.activeElement).toBe(input);
    // Escape inside the rename input cancels the rename and leaves the panel open.
    await fireEvent.keyDown(input, { key: 'Escape' });
    expect(screen.getByTestId('ss-panel')).toBeTruthy();
  });

  it('Enter on a row\'s options button does not also pick the row', async () => {
    const open = item({ id: 'o', title: 'Open one' });
    const b = item({ id: 'b', title: 'Other row' });
    items = [open, b];
    openIt(open);
    await mount();
    await openPanel();
    const row = within(screen.getByTestId('ss-panel')).getByText('Other row').closest('.session-row') as HTMLElement;
    const opts = within(row).getByRole('button', { name: 'Session options' });
    await fireEvent.keyDown(opts, { key: 'Enter' });
    await fireEvent.keyDown(opts, { key: ' ' });
    expect(api.switchSession).not.toHaveBeenCalled();
    // Enter on the row itself still picks it.
    await fireEvent.keyDown(row, { key: 'Enter' });
    await waitFor(() => expect(api.switchSession).toHaveBeenCalledWith('b'));
  });

  it('every control has an accessible name', async () => {
    const open = item({ id: 'o', title: 'Open one' });
    items = [open, item({ id: 'h', title: 'Tucked', hidden_at: '2026-12-02T00:00:00Z' })];
    openIt(open);
    await mount();
    await openPanel();
    const nameless = Array.from(document.querySelectorAll('button, input')).filter((el) => {
      const label = el.getAttribute('aria-label') ?? '';
      return !label && !(el.textContent ?? '').trim() && !el.getAttribute('title') && !el.getAttribute('placeholder');
    });
    expect(nameless.map((e) => e.outerHTML)).toEqual([]);
  });
});

describe('copy', () => {
  it('names no specific agent or provider in the component source outside comments', () => {
    const src = readFileSync(resolve(__dirname, 'SessionSwitcher.svelte'), 'utf8');
    const code = src
      .replace(/<!--[\s\S]*?-->/g, '')
      .replace(/\/\*[\s\S]*?\*\//g, '')
      .split('\n')
      .filter((l) => !l.trim().startsWith('//'))
      .join('\n');
    expect(code).not.toMatch(/claude|gpt|openai|anthropic|gemini|mistral|llama|grok|kimi/i);
  });

  it('uses no emoji and no em dash in the component source', () => {
    const src = readFileSync(resolve(__dirname, 'SessionSwitcher.svelte'), 'utf8');
    expect(src).not.toMatch(/\p{Extended_Pictographic}/u);
    expect(src).not.toContain('—');
  });

  it('shows no agent name in static labels, placeholders, or titles', async () => {
    const o = item({ id: 'o', title: 'Open' });
    items = [o];
    openIt(o);
    await mount();
    await openPanel();
    const attrs = Array.from(document.querySelectorAll('[aria-label],[placeholder],[title]'))
      .map((e) => [e.getAttribute('aria-label'), e.getAttribute('placeholder')].join(' '))
      .join(' ');
    expect(attrs).not.toMatch(/Zorblat|Quill/);
  });
});

// ─── #905c: behaviours the deleted Sessions drawer and session header tests covered ──

describe('the New session picker lists only agents that can start a session (ported from the drawer and header tests, #905c)', () => {
  async function pickerNames(open: SessionListItem): Promise<string> {
    items = [open];
    openIt(open);
    await mount();
    await fireEvent.click(screen.getByTestId('ss-new-line'));
    await waitFor(() => expect(screen.getByTestId('ns-sheet')).toBeTruthy());
    return screen.getByTestId('ns-sheet').textContent ?? '';
  }
  const conn = (runtime_type: string, connected: boolean) =>
    ({ runtime_type, connected, masked_credential: null, endpoint: null, error: null, agents: [] }) as any;
  const gateway = (o: Partial<Agent> = {}) =>
    agent({ id: 'oc1', name: 'Gateway One', is_default: false, runtime_type: 'openclaw', runtime_ref: 'oc-main', source: 'openclaw', ...o });

  it('mixed scenario: agents of two connected runtimes both show', async () => {
    vi.mocked(api.getAgents).mockResolvedValue([agent(), gateway()]);
    vi.mocked(api.listRuntimeConnections).mockResolvedValue([conn('openrouter', true), conn('openclaw', true)]);
    const text = await pickerNames(item({ id: 'o', title: 'Open' }));
    expect(text).toContain('Zorblat Prime');
    expect(text).toContain('Gateway One');
  });

  it('a disconnected runtime leaves its agent out, and the other runtime\'s agent still shows', async () => {
    vi.mocked(api.getAgents).mockResolvedValue([agent(), gateway()]);
    vi.mocked(api.listRuntimeConnections).mockResolvedValue([conn('openrouter', true), conn('openclaw', false)]);
    const text = await pickerNames(item({ id: 'o', title: 'Open' }));
    expect(text).toContain('Zorblat Prime');
    expect(text).not.toContain('Gateway One');
  });

  it('an inactive agent is left out even on a connected runtime', async () => {
    vi.mocked(api.getAgents).mockResolvedValue([agent(), agent({ id: 'ina', name: 'Sleepy Agent', is_default: false, is_active: false })]);
    const text = await pickerNames(item({ id: 'o', title: 'Open' }));
    expect(text).toContain('Zorblat Prime');
    expect(text).not.toContain('Sleepy Agent');
  });

  it('real subagents (role sub with a runtime ref) are left out; local agents and non-sub agents with a runtime ref stay', async () => {
    vi.mocked(api.getAgents).mockResolvedValue([
      agent(),
      agent({ id: 'loc', name: 'Local Helper', is_default: false, role: 'sub', runtime_ref: null }),
      gateway({ id: 'oc2', name: 'Gateway Main', role: 'main' }),
      gateway({ id: 'sub1', name: 'Gateway Subagent', role: 'sub' }),
    ]);
    vi.mocked(api.listRuntimeConnections).mockResolvedValue([conn('openrouter', true), conn('openclaw', true)]);
    const text = await pickerNames(item({ id: 'o', title: 'Open' }));
    expect(text).toContain('Local Helper');
    expect(text).toContain('Gateway Main');
    expect(text).not.toContain('Gateway Subagent');
  });

  it('the list closes when New session starts (ported from the header\'s "dropdown closes after New Session")', async () => {
    const o = item({ id: 'o', title: 'Open' });
    items = [o];
    openIt(o);
    await mount();
    await openPanel();
    expect(screen.getByTestId('ss-panel')).toBeTruthy();
    await fireEvent.click(screen.getByTestId('ss-new-line'));
    await waitFor(() => expect(screen.getByTestId('ns-sheet')).toBeTruthy());
    expect(screen.queryByTestId('ss-panel')).toBeNull();
  });
});

describe('crew chip states beyond one member (ported from the header\'s crew-state tests, #905c)', () => {
  it('four crew members: the number 4, and the tooltip names all four', async () => {
    const names = ['Quill Second', 'Rune Third', 'Sage Fourth', 'Tern Fifth'];
    vi.mocked(api.getAgents).mockResolvedValue([
      agent(),
      ...names.map((name, i) => agent({ id: `c${i}`, name, is_default: false })),
    ]);
    const o = item({ id: 'o', title: 'Open', crew_agent_ids: JSON.stringify(names.map((_, i) => `c${i}`)) });
    items = [o];
    openIt(o);
    await mount();
    const btn = await screen.findByTestId('ss-crew-btn');
    expect(btn.querySelector('.ss-crew-count')?.textContent).toBe('4');
    for (const name of names) expect(btn.getAttribute('title')).toContain(name);
  });

  it('no crew: the "Crew" button shows with no number', async () => {
    const o = item({ id: 'o', title: 'Open', crew_agent_ids: null });
    items = [o];
    openIt(o);
    await mount();
    const add = await screen.findByTestId('ss-crew-add-btn');
    expect(add.textContent).toContain('Crew');
    expect(add.querySelector('.ss-crew-count')).toBeNull();
    expect(screen.queryByTestId('ss-crew-btn')).toBeNull();
  });
});

describe('the label is the session name (#1078, #1215)', () => {
  it('with no session open the label is still "Choose a session"', async () => {
    await mount();
    const t = screen.getByTestId('ss-trigger');
    expect(t.querySelector('.ss-name')?.textContent?.trim()).toBe('Choose a session');
  });

  it('the accessible name carries the name and the place, and no title does (#1215: the pane-driver matches titles by part)', async () => {
    const a = item({ id: 'A', title: 'Week 50 planning' });
    items = [a];
    openIt(a);
    await mount();
    const t = screen.getByTestId('ss-trigger');
    expect(t.getAttribute('aria-label')).toBe('Switch session. Open: Week 50 planning \u00b7 Home');
    expect(t.getAttribute('title')).toBeNull();
  });

  it('a job session adds "Job session" to the accessible name', async () => {
    const job = item({ id: 'J', title: 'Daily digest', origin: 'schedule', project_id: 'p1' });
    items = [];
    openIt(job);
    await mount();
    const t = screen.getByTestId('ss-trigger');
    expect(t.getAttribute('aria-label')).toBe('Switch session. Open: Daily digest \u00b7 Pane Marketing. Job session');
  });

  it('an ordinary session does not say "Job session" in its accessible name', async () => {
    const a = item({ id: 'A', title: 'Plain' });
    items = [a];
    openIt(a);
    await mount();
    expect(screen.getByTestId('ss-trigger').getAttribute('aria-label')).not.toMatch(/Job session/);
  });

  it('the name is capped at 32ch in one place', () => {
    const src = readFileSync(resolve(__dirname, 'SessionSwitcher.svelte'), 'utf8');
    expect(src.match(/32ch/g)?.length).toBe(1);
    expect(src).toMatch(/\.ss-name \{[^}]*max-width: 32ch/);
  });
});

describe('New session with the list open (#1079, #1215)', () => {
  it('with the list open, there is the band\'s button and the list\'s last row, and no other', async () => {
    const o = item({ id: 'o', title: 'Open' });
    items = [o];
    openIt(o);
    await mount();
    await openPanel();
    expect(screen.queryByTestId('ss-new-panel')).toBeNull();
    expect(screen.getAllByRole('button', { name: /New session/ }).map((b) => b.getAttribute('data-testid'))).toEqual(['ss-new-line', 'ss-new-here']);
    expect(screen.getByText('SESSIONS')).toBeTruthy();
  });

  it('the button in the band closes the list and opens the New session window', async () => {
    const o = item({ id: 'o', title: 'Open' });
    items = [o];
    openIt(o);
    await mount();
    await openPanel();
    await fireEvent.click(screen.getByTestId('ss-new-line'));
    await waitFor(() => expect(screen.getByTestId('ns-sheet')).toBeTruthy());
    expect(screen.queryByTestId('ss-panel')).toBeNull();
  });
});

describe('every shrink step is a live rule in the compiled stylesheet (#1078, #1215)', () => {
  it('SessionSwitcher.svelte keeps a live data-compact rule for the steps it owns', async () => {
    const { compile } = await import('svelte/compiler');
    const src = readFileSync(resolve(__dirname, 'SessionSwitcher.svelte'), 'utf8');
    const css = compile(src, { filename: 'SessionSwitcher.svelte', css: 'external' }).css?.code ?? '';
    const live = css.replace(/\/\*[\s\S]*?\*\//g, '');
    for (const level of [1, 2, 3, 4]) {
      expect(live, `level ${level} has a live rule`).toMatch(new RegExp(`data-compact=["']${level}["']`));
    }
    expect(css).not.toMatch(/\(unused\)[^\n]*data-compact/);
  });
});

describe('the panel shares no class with the band\'s shrink rules (#1162)', () => {
  it('no class named after a :global(.chat-band ...) selector appears in the panel markup', () => {
    const s = readFileSync(resolve(__dirname, 'SessionSwitcher.svelte'), 'utf8');
    const styleAt = s.indexOf('<style');
    const bandClasses = new Set<string>();
    for (const line of s.slice(styleAt).split('\n')) {
      if (!line.includes(':global(.chat-band')) continue;
      const selector = line.split('{')[0];
      const after = selector.slice(selector.lastIndexOf(')') + 1);
      for (const m of after.matchAll(/\.([a-z][\w-]*)/g)) bandClasses.add(m[1]);
    }
    expect(bandClasses.size, 'the scan found the shrink rules').toBeGreaterThan(3);
    const panelAt = s.indexOf('data-testid="ss-panel"');
    expect(panelAt, 'the panel marker is in the file').toBeGreaterThan(0);
    const panel = s.slice(panelAt, styleAt);
    const used = new Set<string>();
    for (const m of panel.matchAll(/class="([^"]*)"/g)) for (const c of m[1].split(/\s+/)) used.add(c);
    for (const m of panel.matchAll(/class:([\w-]+)/g)) used.add(m[1]);
    const clash = [...bandClasses].filter((c) => used.has(c));
    expect(clash, `panel classes also named by the band's rules: ${clash.join(', ')}`).toEqual([]);
  });
});
